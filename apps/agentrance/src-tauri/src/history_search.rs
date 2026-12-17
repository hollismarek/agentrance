use crate::{storage, AppState};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;

const RESULT_LIMIT: usize = 50;

#[derive(Serialize)]
struct SearchHit {
    session: Value,
    snippet: String,
    turn: Option<i64>,
}

#[derive(Serialize)]
pub struct SearchResults {
    hits: Vec<SearchHit>,
    limited: bool,
}

fn snippet(text: &str, query: &str) -> Option<String> {
    let lower = text.to_lowercase();
    let at = lower.find(query)?;
    let start = if lower.len() == text.len() && text.is_char_boundary(at) {
        text[..at]
            .char_indices()
            .rev()
            .nth(44)
            .map_or(0, |(index, _)| index)
    } else {
        0
    };
    let prefix = if start > 0 { "…" } else { "" };
    Some(format!(
        "{prefix}{}",
        storage::one_line(&text[start..], 260)
    ))
}

fn search_history(db: &Connection, query: &str) -> rusqlite::Result<SearchResults> {
    let history = storage::history(db)?;
    let mut events = db.prepare("SELECT kind,data,rowid FROM events WHERE session=?1 AND kind IN ('user','delta','error','done','disconnected','session_closed','connection_started') ORDER BY rowid")?;
    let mut hits = Vec::new();
    for session in history.as_array().into_iter().flatten().filter(|session| session["keepInHistory"] == true) {
        let mut rows = events.query([session["id"].as_str().unwrap_or_default()])?;
        let mut answer = String::new();
        let mut anchor = None;
        let mut found = None;
        while let Some(row) = rows.next()? {
            let kind: String = row.get(0)?;
            if kind != "delta" && kind != "error" {
                found = snippet(&answer, query);
                if found.is_some() {
                    break;
                }
                answer.clear();
                anchor = None;
            }
            if matches!(kind.as_str(), "user" | "delta" | "error") {
                let data: String = row.get(1)?;
                let Ok(value) = serde_json::from_str::<Value>(&data) else {
                    continue;
                };
                let prompt = (kind == "user").then(|| storage::prompt_display(&value)).flatten();
                let Some(text) = prompt.as_deref().or_else(|| value.as_str()).or_else(|| {
                    (kind == "error").then(|| value["message"].as_str().unwrap_or(data.as_str()))
                }) else {
                    continue;
                };
                if anchor.is_none() {
                    anchor = Some(row.get::<_, i64>(2)?);
                }
                if kind == "delta" {
                    answer.push_str(text);
                } else {
                    found = snippet(text, query);
                    if found.is_some() {
                        break;
                    }
                }
            }
        }
        if found.is_none() {
            found = snippet(&answer, query);
        }
        if found.is_none() {
            anchor = None;
            found = ["title", "provider", "cwd"]
                .into_iter()
                .find_map(|key| snippet(session[key].as_str().unwrap_or_default(), query));
        }
        if let Some(snippet) = found {
            if hits.len() == RESULT_LIMIT {
                return Ok(SearchResults {
                    hits,
                    limited: true,
                });
            }
            hits.push(SearchHit {
                session: session.clone(),
                snippet,
                turn: anchor,
            });
        }
    }
    Ok(SearchResults {
        hits,
        limited: false,
    })
}

#[tauri::command]
pub async fn search_conversations(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<SearchResults, String> {
    let query = query.trim().to_lowercase();
    if query.is_empty() || query.chars().count() > 200 {
        return Err("Enter a query between 1 and 200 characters.".into());
    }
    let path = state.profile.join("history.sqlite3");
    tauri::async_runtime::spawn_blocking(move || {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        search_history(&db, &query)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn searches_metadata_and_reply_text_across_stream_chunks() {
        let db = Connection::open_in_memory().unwrap();
        storage::initialize(&db).unwrap();
        db.execute_batch(
            "INSERT INTO sessions(id,provider,cwd,title) VALUES
            ('first','Codex','/one','First'),('second','Kiro','/two','Second')",
        )
        .unwrap();
        for (kind, text) in [
            ("delta", "Found the del"),
            ("delta", "ta here"),
            ("done", ""),
            ("tool", "secret"),
            ("error", "Provider quota exhausted"),
        ] {
            storage::append(&db, "first", kind, &json!(text), 1).unwrap();
        }
        let found = search_history(&db, "delta").unwrap();
        assert_eq!(found.hits[0].session["id"], "first");
        assert_eq!(found.hits[0].snippet, "Found the delta here");
        assert_eq!(found.hits[0].turn, Some(1));
        let error = search_history(&db, "quota").unwrap();
        assert_eq!(error.hits[0].snippet, "Provider quota exhausted");
        assert_eq!(error.hits[0].turn, Some(5));
        assert_eq!(search_history(&db, "kiro").unwrap().hits[0].turn, None);
        assert_eq!(
            search_history(&db, "kiro").unwrap().hits[0].session["id"],
            "second"
        );
        assert!(search_history(&db, "secret").unwrap().hits.is_empty());
    }
}
