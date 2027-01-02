use agentrance_acp::AgentPreferences;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{path::Path, sync::Mutex};
use tauri::State;

pub struct ChatHistory(Mutex<Connection>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedChat {
    pub id: String,
    pub provider_id: String,
    pub name: String,
    pub project: String,
    #[serde(skip)]
    pub remote: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    event_id: i64,
    bookmarked: bool,
    role: String,
    text: String,
}

impl ChatHistory {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS chats (
                 id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, name TEXT NOT NULL,
                 project TEXT NOT NULL, remote TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS chat_preferences (
                 chat_id TEXT PRIMARY KEY REFERENCES chats(id), agent TEXT, model TEXT
             );
             CREATE TABLE IF NOT EXISTS chat_events (
                 number INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id),
                 role TEXT NOT NULL, text TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS chat_events_by_chat ON chat_events(chat_id, number);
             CREATE TABLE IF NOT EXISTS chat_bookmarks (
                 event_id INTEGER PRIMARY KEY REFERENCES chat_events(number) ON DELETE CASCADE
             );",
        )?;
        Ok(Self(Mutex::new(db)))
    }

    fn query<T>(
        &self,
        operation: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> Result<T, String> {
        let db = self.0.lock().map_err(|error| error.to_string())?;
        operation(&db).map_err(|error| error.to_string())
    }

    pub fn create(&self, chat: &SavedChat) -> Result<(), String> {
        self.query(|db| {
            db.execute(
                "INSERT INTO chats(id, provider_id, name, project, remote) VALUES (?, ?, ?, ?, ?)",
                params![
                    chat.id,
                    chat.provider_id,
                    chat.name,
                    chat.project,
                    chat.remote
                ],
            )?;
            Ok(())
        })
    }

    pub fn chat(&self, id: &str) -> Result<SavedChat, String> {
        self.find_chat(id)?
            .ok_or_else(|| "Saved chat does not exist.".into())
    }

    fn find_chat(&self, id: &str) -> Result<Option<SavedChat>, String> {
        self.query(|db| {
            db.query_row(
                "SELECT id, provider_id, name, project, remote FROM chats WHERE id = ?",
                [id],
                |row| {
                    Ok(SavedChat {
                        id: row.get(0)?,
                        provider_id: row.get(1)?,
                        name: row.get(2)?,
                        project: row.get(3)?,
                        remote: row.get(4)?,
                    })
                },
            )
            .optional()
        })
    }

    pub fn preferences(&self, id: &str) -> Result<AgentPreferences, String> {
        self.query(|db| {
            Ok(db
                .query_row(
                    "SELECT agent, model FROM chat_preferences WHERE chat_id = ?",
                    [id],
                    |row| {
                        Ok(AgentPreferences {
                            agent: row.get(0)?,
                            model: row.get(1)?,
                        })
                    },
                )
                .optional()?
                .unwrap_or_default())
        })
    }

    pub fn save_preferences(&self, id: &str, preferences: &AgentPreferences) -> Result<(), String> {
        self.query(|db| {
            db.execute(
                "INSERT INTO chat_preferences(chat_id, agent, model) VALUES (?, ?, ?)
                 ON CONFLICT(chat_id) DO UPDATE SET agent = excluded.agent, model = excluded.model",
                params![id, preferences.agent, preferences.model],
            )?;
            Ok(())
        })
    }

    pub fn discard_empty(&self, id: &str) -> Result<(), String> {
        self.query(|db| {
            let transaction = db.unchecked_transaction()?;
            transaction.execute(
                "DELETE FROM chat_preferences WHERE chat_id = ? AND
                 NOT EXISTS (SELECT 1 FROM chat_events WHERE chat_id = ?)",
                [id, id],
            )?;
            transaction.execute(
                "DELETE FROM chats WHERE id = ? AND
                 NOT EXISTS (SELECT 1 FROM chat_events WHERE chat_id = ?)",
                [id, id],
            )?;
            transaction.commit()
        })
    }

    pub fn append(&self, id: &str, role: &str, text: &str) -> Result<i64, String> {
        self.query(|db| {
            db.execute(
                "INSERT INTO chat_events(chat_id, role, text) VALUES (?, ?, ?)",
                params![id, role, text],
            )?;
            Ok(db.last_insert_rowid())
        })
    }

    pub fn remove_event(&self, number: i64) -> Result<(), String> {
        self.query(|db| {
            db.execute("DELETE FROM chat_events WHERE number = ?", [number])?;
            Ok(())
        })
    }

    fn reply_to(&self, id: &str, event_id: i64) -> Result<String, String> {
        self.query(|db| {
            let mut statement = db.prepare(
                "SELECT reply.text FROM chat_events AS prompt
                 JOIN chat_events AS reply ON reply.chat_id = prompt.chat_id AND reply.number > prompt.number
                 WHERE prompt.chat_id = ?1 AND prompt.number = ?2 AND prompt.role = 'user'
                   AND reply.role = 'assistant'
                   AND reply.number < COALESCE((
                     SELECT MIN(number) FROM chat_events
                     WHERE chat_id = ?1 AND role = 'user' AND number > ?2
                   ), 9223372036854775807)
                 ORDER BY reply.number",
            )?;
            let chunks = statement.query_map(params![id, event_id], |row| row.get::<_, String>(0))?;
            let mut response = String::new();
            for chunk in chunks {
                response.push_str(&chunk?);
            }
            Ok(response)
        })
    }

    fn turns(&self, id: &str) -> Result<Vec<Turn>, String> {
        self.query(|db| {
            let mut statement =
                db.prepare("SELECT role, text, number, EXISTS (SELECT 1 FROM chat_bookmarks WHERE event_id = number) FROM chat_events WHERE chat_id = ? ORDER BY number")?;
            let mut rows = statement.query([id])?;
            let mut turns: Vec<Turn> = Vec::new();
            while let Some(row) = rows.next()? {
                let role: String = row.get(0)?;
                let text: String = row.get(1)?;
                match turns.last_mut() {
                    Some(last) if role == "assistant" && last.role == role => {
                        last.text.push_str(&text)
                    }
                    _ => turns.push(Turn { role, text, event_id: row.get(2)?, bookmarked: row.get(3)? }),
                }
            }
            Ok(turns)
        })
    }
}

#[tauri::command]
pub fn set_chat_bookmark(
    history: State<'_, ChatHistory>,
    id: String,
    event_id: i64,
    bookmarked: bool,
) -> Result<(), String> {
    history.set_bookmark(&id, event_id, bookmarked)
}

impl ChatHistory {
    fn set_bookmark(&self, id: &str, event_id: i64, bookmarked: bool) -> Result<(), String> {
        self.query(|db| {
            let valid: bool = db.query_row(
                "SELECT EXISTS (SELECT 1 FROM chat_events WHERE chat_id = ? AND number = ? AND role = 'user')",
                params![id, event_id], |row| row.get(0),
            )?;
            if !valid { return Err(rusqlite::Error::QueryReturnedNoRows); }
            let sql = if bookmarked {
                "INSERT OR IGNORE INTO chat_bookmarks(event_id) VALUES (?)"
            } else {
                "DELETE FROM chat_bookmarks WHERE event_id = ?"
            };
            db.execute(sql, [event_id])?;
            Ok(())
        })
    }
}

#[derive(Serialize)]
pub struct HistoryEntry {
    id: String,
    name: String,
    preview: String,
}

#[tauri::command]
pub fn list_chat_history(
    history: State<'_, ChatHistory>,
    project: String,
) -> Result<Vec<HistoryEntry>, String> {
    history.query(|db| {
        let mut statement = db.prepare(
            "SELECT chats.id, chats.name,
                COALESCE((SELECT substr(text, 1, 100) FROM chat_events
                          WHERE chat_id = chats.id AND role = 'user' ORDER BY number LIMIT 1), '')
             FROM chats JOIN chat_events ON chat_events.chat_id = chats.id
             WHERE project = ? GROUP BY chats.id ORDER BY max(chat_events.number) DESC",
        )?;
        let entries = statement
            .query_map([project], |row| {
                Ok(HistoryEntry {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    preview: row.get(2)?,
                })
            })?
            .collect();
        entries
    })
}

#[tauri::command]
pub fn read_chat_reply(
    history: State<'_, ChatHistory>,
    id: String,
    event_id: i64,
) -> Result<String, String> {
    history.reply_to(&id, event_id)
}

#[tauri::command]
pub fn read_chat_history(
    history: State<'_, ChatHistory>,
    id: String,
    allow_missing: Option<bool>,
) -> Result<Option<(SavedChat, Vec<Turn>)>, String> {
    match history.find_chat(&id)? {
        Some(chat) => Ok(Some((chat, history.turns(&id)?))),
        None if allow_missing.unwrap_or(false) => Ok(None),
        None => Err("Saved chat does not exist.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopens_local_transcript_and_provider_session_id() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("chat-history.sqlite3");
        {
            let history = ChatHistory::open(&path).unwrap();
            history
                .create(&SavedChat {
                    id: "local".into(),
                    provider_id: "provider".into(),
                    name: "Reviewer".into(),
                    project: "/project".into(),
                    remote: "remote".into(),
                })
                .unwrap();
            assert_eq!(
                history.preferences("local").unwrap(),
                AgentPreferences::default()
            );
            history
                .save_preferences(
                    "local",
                    &AgentPreferences {
                        agent: Some("review".into()),
                        model: Some("fast".into()),
                    },
                )
                .unwrap();
            let prompt = history.append("local", "user", "Review this").unwrap();
            assert!(history.set_bookmark("other", prompt, true).is_err());
            history.set_bookmark("local", prompt, true).unwrap();
            history.append("local", "assistant", "Looks ").unwrap();
            history.append("local", "assistant", "good").unwrap();
            let unsent = history.append("local", "user", "Try again").unwrap();
            history.remove_event(unsent).unwrap();
            history.discard_empty("local").unwrap();
            let mut empty = history.chat("local").unwrap();
            empty.id = "empty".into();
            history.create(&empty).unwrap();
            history
                .save_preferences("empty", &history.preferences("local").unwrap())
                .unwrap();
            history.discard_empty("empty").unwrap();
            assert!(history.chat("empty").is_err());
        }
        let history = ChatHistory::open(&path).unwrap();
        let saved = history.chat("local").unwrap();
        let preferences = history.preferences("local").unwrap();
        assert_eq!(preferences.agent.as_deref(), Some("review"));
        assert_eq!(preferences.model.as_deref(), Some("fast"));
        assert_eq!(saved.remote, "remote");
        assert_eq!(saved.project, "/project");
        let turns = history.turns("local").unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0].text, "Review this");
        assert!(turns[0].bookmarked);
        history
            .set_bookmark("local", turns[0].event_id, false)
            .unwrap();
        assert!(!history.turns("local").unwrap()[0].bookmarked);
        assert_eq!(turns[1].text, "Looks good");
        history.append("local", "user", "Another prompt").unwrap();
        history
            .append("local", "assistant", "Different response")
            .unwrap();
        assert_eq!(
            history.reply_to("local", turns[0].event_id).unwrap(),
            "Looks good"
        );
        assert_eq!(history.reply_to("other", turns[0].event_id).unwrap(), "");
    }
}
