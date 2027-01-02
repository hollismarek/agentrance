//! Shared Agent Client Protocol transport and provider settings.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

pub mod acp;
mod agents;
pub mod attachments;
pub mod diagnostics;
pub mod discovery;
pub mod platform;
pub mod provider_sessions;
pub mod resume;
pub mod settings;

#[derive(Clone, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub executable: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    #[serde(default, rename = "pathAdditions", skip_serializing_if = "Vec::is_empty")]
    pub path_additions: Vec<String>,
    pub cwd: String,
}

#[derive(Debug, Default, serde::Deserialize, serde::Serialize, PartialEq)]
pub struct AgentPreferences {
    pub agent: Option<String>,
    pub model: Option<String>,
}

impl AgentPreferences {
    pub fn from_snapshot(snapshot: &Value) -> Self {
        Self {
            agent: snapshot["selection"]["current"].as_str().map(str::to_owned),
            model: snapshot["model"]["current"].as_str().map(str::to_owned),
        }
    }
}

pub fn one_line(text: &str, limit: usize) -> String {
    let normalized = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.chars().count() > limit {
        format!(
            "{}…",
            normalized
                .chars()
                .take(limit.saturating_sub(1))
                .collect::<String>()
                .trim_end()
        )
    } else {
        normalized
    }
}
