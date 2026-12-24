use crate::{platform, AgentPreferences, Provider};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{Arc, Mutex}};
use std::{
    process::Stdio,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, Command},
    sync::{oneshot, watch, Mutex as AsyncMutex, MutexGuard},
};
const KIRO_ACCOUNT_USAGE: &str = "_kiro/account/getUsage";
const DIAGNOSTIC_LIMIT: usize = 8192;
const ACP_RETAINED_BUFFER_LIMIT: usize = 256 * 1024;
#[derive(Default)]
struct DiagnosticTail(std::collections::VecDeque<u8>);
impl DiagnosticTail {
    fn push(&mut self, bytes: &[u8]) {
        for byte in bytes {
            if self.0.len() == DIAGNOSTIC_LIMIT { self.0.pop_front(); }
            self.0.push_back(*byte);
        }
    }
    fn describe(&self, message: &str) -> String {
        let bytes: Vec<u8> = self.0.iter().copied().collect();
        let text = String::from_utf8_lossy(&bytes);
        if text.trim().is_empty() { message.into() }
        else { format!("{message}\nProvider diagnostics (stderr, last {DIAGNOSTIC_LIMIT} bytes):\n{}", text.trim()) }
    }
}
pub struct PromptReply {
    pub result: Result<Value, String>,
    pub kiro_credits: Option<f64>,
}

struct Pending {
    tx: oneshot::Sender<PromptReply>,
    kiro_credits: Option<f64>,
    kiro_execution_id: Option<String>,
    permission_activity: Option<watch::Sender<Option<tokio::time::Instant>>>,
    method: String,
    revision: u64,
    mode: Option<String>,
}
pub type EventSink = Arc<dyn Fn(&str, Value) + Send + Sync>;
#[derive(Default)]
struct ImportedTranscript {
    session_id: String,
    bytes: usize,
    turns: Vec<(&'static str, Value)>,
}
impl ImportedTranscript {
    fn push(&mut self, kind: &'static str, text: &str) {
        self.bytes = self.bytes.saturating_add(text.len());
        if self.exceeds_limit() || text.is_empty() { return; }
        if let Some((last_kind, Value::String(last_text))) = self.turns.last_mut() {
            if *last_kind == kind { last_text.push_str(text); return; }
        }
        self.turns.push((kind, json!(text)));
    }

    fn push_context(&mut self, kind: &'static str, data: Value) {
        self.bytes = self.bytes.saturating_add(data.to_string().len());
        if !self.exceeds_limit() { self.turns.push((kind, data)); }
    }

    fn exceeds_limit(&self) -> bool { self.bytes > 16 * 1024 * 1024 || self.turns.len() >= 10_000 }
}
#[derive(Default)]
struct CommandAdvertisements {
    session: Option<String>,
    initial: HashMap<String, Value>,
}

fn advertised_commands(update: &Value, connection_id: &str) -> Option<Value> {
    let mut seen = std::collections::HashSet::new();
    let commands: Vec<_> = update["availableCommands"].as_array()?.iter().filter_map(|command| {
        let name = command["name"].as_str()?;
        let description = command["description"].as_str()?;
        if name.is_empty() || name.starts_with('/') || name.len() > 128
            || name.chars().any(|ch| ch.is_whitespace() || ch.is_control())
            || !seen.insert(name) {
            return None;
        }
        let hint = command["input"]["hint"].as_str().map(|hint| hint.chars().take(256).collect::<String>());
        Some(json!({"name":name,"description":description.chars().take(512).collect::<String>(),"hint":hint}))
    }).take(256).collect();
    Some(json!({"commands":commands,"agentranceConnectionId":connection_id}))
}
fn mcp_identifier(name: &str) -> bool {
    !name.is_empty() && name.len() <= 256
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn mcp_status(params: &Value) -> Option<Value> {
    let servers: Vec<_> = params["servers"].as_array()?.iter().take(128).filter_map(|server| {
        let name = server["name"].as_str().filter(|name| !name.is_empty() && name.len() <= 256)?;
        let status = match server["status"].as_str() {
            Some("connecting") => "connecting",
            Some("connected") => "connected",
            Some("disabled") => "disabled",
            Some("failed") if server["failedAuthorization"] == true => "authorization_required",
            Some("failed") => "failed",
            _ => "unknown",
        };
        let tools = server["tools"].as_array();
        let tool_count = tools.map(Vec::len);
        let mut tool_names = Vec::new();
        if status == "connected" && mcp_identifier(name) {
            for tool in tools.into_iter().flatten() {
                if let Some(tool_name) = tool.as_str().or_else(|| tool["name"].as_str())
                    .filter(|name| mcp_identifier(name))
                {
                    if !tool_names.contains(&tool_name) {
                        tool_names.push(tool_name);
                        if tool_names.len() == 512 {
                            break;
                        }
                    }
                }
            }
        }
        Some(json!({"name":name,"status":status,"toolCount":tool_count,"toolNames":tool_names}))
    }).collect();
    Some(json!(servers))
}

pub struct Client {
    pub launch_diagnostics: Value,
    pub launch_environment: Value,
    connection_id: String,
    kiro_compact: AtomicBool,
    kiro_account_usage: AtomicBool,
    commands: Arc<Mutex<CommandAdvertisements>>,
    mcp_status: Arc<Mutex<HashMap<String, Value>>>,
    agents: Arc<Mutex<crate::agents::State>>,
    replaying: Arc<AtomicBool>,
    live_selections: Arc<AtomicBool>,
    imported: Arc<Mutex<Option<ImportedTranscript>>>,
    stopped: Arc<AtomicBool>,
    connected: Arc<AtomicBool>,
    input: Arc<AsyncMutex<ChildStdin>>,
    pending: Arc<AsyncMutex<HashMap<u64, Pending>>>,
    permissions: Arc<AsyncMutex<HashMap<String, Value>>>,
    pub prompt_caps: Mutex<Value>,
    pub remote: Arc<AsyncMutex<String>>,
    pub turn: AsyncMutex<()>,
    turn_dispatch: AsyncMutex<()>,
    next: AtomicU64,
    child: Mutex<Child>,
    #[cfg(unix)]
    process_group: u32,
    emit: EventSink,
    emission_gate: Arc<Mutex<()>>,
    diagnostics: Arc<Mutex<DiagnosticTail>>,
    stderr_task: tokio::task::AbortHandle,
}
fn compaction_event(update: &Value) -> Option<(&'static str, Value)> {
    let id = update["compactionId"].as_str().filter(|id| !id.is_empty() && id.len() <= 4096)?;
    fn text(block: &Value) -> &str {
        block["text"].as_str().filter(|_| block["type"] == "text")
            .unwrap_or("[Unsupported summary content]")
    }
    match update["sessionUpdate"].as_str()? {
        "compaction_update" => {
            let status = update["status"].as_str().filter(|status| !status.is_empty() && status.len() <= 128)?;
            let mut data = json!({"compactionId":id,"status":status});
            if let Some(summary) = update.get("summary") {
                if summary.is_null() { data["summary"] = Value::Null; }
                else if let Some(blocks) = summary.as_array() {
                    let summary: String = blocks.iter().take(128).flat_map(|block| text(block).chars()).take(65_536).collect();
                    data["summary"] = json!(summary);
                }
            }
            if let Some(error) = update.get("error") {
                if error.is_null() { data["error"] = Value::Null; }
                else if let Some(error) = error.as_str() { data["error"] = json!(error.chars().take(4096).collect::<String>()); }
            }
            Some(("compaction", data))
        }
        "compaction_summary_chunk" => {
            let block = update.get("content")?.as_object()?;
            if !block.contains_key("type") { return None; }
            Some(("compaction_chunk", json!({"compactionId":id,"text":text(&update["content"]).chars().take(65_536).collect::<String>()})))
        }
        _ => None,
    }
}

fn kiro_compaction_event(update: &Value, active: &mut Option<uuid::Uuid>) -> Option<Value> {
    let meta = &update["_meta"]["kiro"];
    if meta["replay"] == true { return None; }
    let (id, status) = match meta["kind"].as_str()? {
        "summarization_started" => (*active.get_or_insert_with(uuid::Uuid::new_v4), "in_progress"),
        "summarization_completed" => (active.take().unwrap_or_else(uuid::Uuid::new_v4), "completed"),
        "summarization_failed" => (active.take().unwrap_or_else(uuid::Uuid::new_v4), "failed"),
        _ => return None,
    };
    Some(json!({"compactionId":id.to_string(),"status":status}))
}

fn kiro_context_report(update: &Value, connection_id: &str) -> Option<Value> {
    let meta = &update["_meta"]["kiro"];
    if meta["kind"] != "context_usage" || meta["replay"] == true { return None; }
    let percentage = [&meta["usagePercentage"], &meta["contextUsage"]["usagePercentage"]]
        .into_iter()
        .filter_map(Value::as_f64)
        .find(|value| (0.0..=100.0).contains(value))?;
    Some(json!({"percentage":percentage,"agentranceConnectionId":connection_id}))
}

fn kiro_turn_credits(update: &Value) -> Option<f64> {
    let meta = &update["_meta"]["kiro"];
    if meta["kind"] != "turn_completion" || meta["replay"] == true {
        return None;
    }
    kiro_credit_total(&meta["promptTurnSummaries"])
}

fn kiro_account_balance(data: &Value) -> Value {
    let mut quotas = data["usageBreakdowns"].as_array().into_iter().flatten()
        .filter(|entry| entry["resourceType"] == "CREDIT" && entry["hasLimit"] == true);
    let quota = quotas.next().filter(|_| quotas.next().is_none());
    let Some((used, limit)) = quota.and_then(|quota| quota["used"].as_f64().zip(quota["limit"].as_f64()))
        .filter(|(used, limit)| used.is_finite() && *used >= 0.0 && limit.is_finite() && *limit > 0.0)
    else {
        return Value::Null;
    };
    let reset = data["billingCycleReset"].as_str().filter(|date| {
        date.len() == 10 && date.bytes().enumerate().all(|(i, byte)| {
            if i == 4 || i == 7 { byte == b'-' } else { byte.is_ascii_digit() }
        })
    });
    json!({"used":used,"limit":limit,"remaining":(limit-used).max(0.0),"reset":reset})
}

fn kiro_session_credits(update: &Value) -> Option<f64> {
    let meta = &update["_meta"]["kiro"];
    if meta["kind"] != "session_usage" || meta["replay"] == true {
        return None;
    }
    kiro_credit_total(&meta["credits"])
}

fn kiro_credit_total(entries: &Value) -> Option<f64> {
    let summaries = entries.as_array()?;
    if summaries.len() > 256 {
        return None;
    }
    let mut total = None;
    for summary in summaries {
        if !matches!(summary["unit"].as_str(), Some("credit" | "credits")) {
            continue;
        }
        let usage = summary["usage"].as_f64().filter(|n| n.is_finite() && *n >= 0.0)?;
        total = Some(total.unwrap_or(0.0) + usage);
    }
    total.filter(|n: &f64| n.is_finite())
}

fn token_count(value: &Value) -> Option<u64> {
    const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
    value.as_u64().filter(|n| *n <= MAX_SAFE_INTEGER)
}

pub fn prompt_usage(reply: &Value) -> Option<Value> {
    let usage = &reply["usage"];
    let counts: serde_json::Map<String, Value> = ["inputTokens", "outputTokens", "totalTokens"]
        .into_iter()
        .filter_map(|key| token_count(&usage[key]).map(|count| (key.to_owned(), json!(count))))
        .collect();
    (!counts.is_empty()).then_some(Value::Object(counts))
}

fn usage_report(update: &Value, connection_id: &str) -> Option<Value> {
    let used = token_count(&update["used"])?;
    let size = token_count(&update["size"])?;
    let cost = &update["cost"];
    let cost = cost["amount"].as_f64().zip(cost["currency"].as_str())
        .filter(|(amount, unit)| *amount >= 0.0 && !unit.trim().is_empty() && unit.len() <= 32)
        .map(|(amount, unit)| json!({"amount":amount,"currency":unit}));
    Some(json!({"used":used,"size":size,"cost":cost,"agentranceConnectionId":connection_id}))
}

#[cfg(target_os = "linux")]
fn sample_process_memory(root: u32) -> Option<Value> {
    use std::{collections::HashSet, fs};

    let mut children = HashMap::<u32, Vec<u32>>::new();
    let mut members = vec![root];
    let mut root_found = false;
    for entry in fs::read_dir("/proc").ok()?.flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else { continue };
        let Ok(stat) = fs::read_to_string(entry.path().join("stat")) else { continue };
        // The command name can contain spaces and parentheses.
        let Some((_, fields)) = stat.rsplit_once(')') else { continue };
        let mut fields = fields.split_whitespace().skip(1);
        let Some(parent) = fields.next().and_then(|field| field.parse::<u32>().ok()) else { continue };
        let Some(group) = fields.next().and_then(|field| field.parse::<u32>().ok()) else { continue };
        root_found |= pid == root && group == root;
        if group == root { members.push(pid); }
        children.entry(parent).or_default().push(pid);
    }
    if !root_found { return None; }

    let mut seen = HashSet::new();
    let (mut pss, mut swap, mut sampled) = (0u64, 0u64, 0usize);
    while let Some(pid) = members.pop() {
        if !seen.insert(pid) { continue; }
        if let Some(descendants) = children.remove(&pid) { members.extend(descendants); }
        let Ok(rollup) = fs::read_to_string(format!("/proc/{pid}/smaps_rollup")) else { continue };
        let field = |name| rollup.lines().find_map(|line| {
            line.strip_prefix(name)?.split_whitespace().next()?.parse::<u64>().ok()
        });
        if let (Some(process_pss), Some(process_swap)) = (field("Pss:"), field("SwapPss:")) {
            pss += process_pss;
            swap += process_swap;
            sampled += 1;
        }
    }
    let sampled_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
    Some(json!({"providerPid":root,"sampledAtMs":sampled_at,"pssKiB":pss,"swapPssKiB":swap,"sampledProcesses":sampled,"observedProcesses":seen.len()}))
}

impl Drop for Client {
    fn drop(&mut self) {
        self.shutdown();
    }
}
impl Client {
    pub async fn start_transport(p: &Provider, emit: EventSink) -> Result<Arc<Self>, String> {
        let executable=platform::provider_executable(p)?;
        let (command, node_fallback) = platform::provider_command(p, &executable, true)?;
        let launch_diagnostics = crate::diagnostics::launch(&command, node_fallback, !p.path_additions.is_empty());
        let launch_environment = crate::diagnostics::launch_environment(&command);
        let mut command = Command::from(command);
        #[cfg(windows)]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW; stdio remains piped.
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("Cannot start {}: {e}. Check the executable, project directory and runtime installation in Menu → Settings.", p.name))?;
        let input = Arc::new(AsyncMutex::new(child.stdin.take().ok_or("No stdin")?));
        let out = child.stdout.take().ok_or("No stdout")?;
        let mut stderr = child.stderr.take().ok_or("No stderr")?;
        let diagnostics = Arc::new(Mutex::new(DiagnosticTail::default()));
        let captured = diagnostics.clone();
        let mut stderr_task = tokio::spawn(async move {
            let mut chunk = [0u8; 1024];
            while let Ok(size) = stderr.read(&mut chunk).await {
                if size == 0 { break; }
                captured.lock().unwrap_or_else(|e| e.into_inner()).push(&chunk[..size]);
            }
        });
        let pending = Arc::new(AsyncMutex::new(HashMap::<u64, Pending>::new()));
        let permissions = Arc::new(AsyncMutex::new(HashMap::new()));
        let live_selections = Arc::new(AtomicBool::new(false));
        let replaying = Arc::new(AtomicBool::new(false));
        let imported = Arc::new(Mutex::new(None::<ImportedTranscript>));
        let stopped = Arc::new(AtomicBool::new(false));
        let connected = Arc::new(AtomicBool::new(true));
        let emission_gate = Arc::new(Mutex::new(()));
        let disconnect_emit = emit.clone();
        let raw_emit = emit.clone();
        let emit: EventSink = {
            let stopped = stopped.clone();
            let gate = emission_gate.clone();
            Arc::new(move |kind, data| {
                let _guard = gate.lock().unwrap_or_else(|e| e.into_inner());
                if !stopped.load(Ordering::SeqCst) { raw_emit(kind, data); }
            })
        };
        let agents = Arc::new(Mutex::new(crate::agents::State::default()));
        let connection_id = uuid::Uuid::new_v4().to_string();
        let remote_session = Arc::new(AsyncMutex::new(String::new()));
        let commands = Arc::new(Mutex::new(CommandAdvertisements::default()));
        let mcp_snapshots = Arc::new(Mutex::new(HashMap::new()));
        let client = Arc::new(Self {
            launch_diagnostics,
            launch_environment,
            mcp_status: mcp_snapshots.clone(),
            commands: commands.clone(),
            connection_id: connection_id.clone(),
            kiro_compact: AtomicBool::new(false),
            kiro_account_usage: AtomicBool::new(false),
            prompt_caps:Mutex::new(Value::Null),
            agents: agents.clone(),
            replaying: replaying.clone(),
            live_selections: live_selections.clone(),
            imported: imported.clone(),
            stopped: stopped.clone(),
            connected: connected.clone(),
            input: input.clone(),
            pending: pending.clone(),
            permissions: permissions.clone(),
            remote: remote_session.clone(),
            turn: Default::default(),
            turn_dispatch: Default::default(),
            next: AtomicU64::new(1),
            #[cfg(unix)]
            process_group: child.id().ok_or("Provider process ID unavailable")?,
            child: Mutex::new(child),
            emit: disconnect_emit,
            emission_gate,
            diagnostics: diagnostics.clone(),
            stderr_task: stderr_task.abort_handle(),
        });
        let reader_client = Arc::downgrade(&client);
        tokio::spawn(async move {
            let mut stdout = BufReader::new(out);
            let mut line = Vec::new();
            let mut kiro_compaction = None;
            let mut leader_check = tokio::time::interval(Duration::from_millis(100));
            leader_check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            let mut drain_deadline = None;
            let exit_reason = loop {
                line.clear();
                let bytes = loop {
                    tokio::select! {
                        bytes = stdout.read_until(b'\n', &mut line) => break bytes,
                        _ = leader_check.tick(), if drain_deadline.is_none() => {
                            let Some(client) = reader_client.upgrade() else { return };
                            let exited = client.child.lock().ok().is_some_and(|mut child|
                                child.try_wait().is_ok_and(|status| status.is_some()));
                            if exited {
                                drain_deadline = Some(tokio::time::Instant::now() + Duration::from_millis(200));
                            }
                        }
                        _ = async {
                            if let Some(deadline) = drain_deadline {
                                tokio::time::sleep_until(deadline).await;
                            }
                        }, if drain_deadline.is_some() => break Ok(0),
                    }
                };
                match bytes {
                    Ok(0) => break "Provider process exited",
                    Err(_) => break "Could not read provider output",
                    Ok(_) => {}
                }
                let parsed = serde_json::from_slice::<Value>(&line);
                if line.capacity() > ACP_RETAINED_BUFFER_LIMIT {
                    line = Vec::new();
                }
                let Ok(v) = parsed else {
                    continue;
                };
                if stopped.load(Ordering::SeqCst) {
                    continue;
                }
                if let Some(method) = v["method"].as_str() {
                    if method == "_kiro/mcp/status" && v.get("id").is_none() {
                        let params = &v["params"];
                        let remote = remote_session.lock().await;
                        if let Some(session) = params["sessionId"].as_str().filter(|id| id.len() <= 4096) {
                            if !remote.is_empty() && *remote != session { continue; }
                            if let (Some(report), Ok(mut snapshots)) = (mcp_status(params), mcp_snapshots.lock()) {
                                if snapshots.get(session) != Some(&report)
                                    && (snapshots.len() < 16 || snapshots.contains_key(session) || *remote == session)
                                {
                                    if *remote == session { snapshots.clear(); }
                                    snapshots.insert(session.to_owned(), report);
                                    if !remote.is_empty() { emit("mcp_status", Value::Null); }
                                }
                            }
                        }
                    } else if method == "session/update" {
                        let u = &v["params"]["update"];
                        if imported.lock().is_ok_and(|replay| replay.as_ref().is_some_and(|history|
                            v["params"]["sessionId"].as_str() != Some(history.session_id.as_str()))) {
                            continue;
                        }
                        if u["sessionUpdate"] == "available_commands_update" {
                            if let Some(session) = v["params"]["sessionId"].as_str().filter(|id| id.len() <= 4096) {
                                if let Ok(mut state) = commands.lock() {
                                    match state.session.as_deref() {
                                        Some(active) if active == session => {
                                            if let Some(report) = advertised_commands(u, &connection_id) {
                                                emit("slash_commands", report);
                                            }
                                        }
                                        // An agent can advertise while setup or replay is still running.
                                        None if state.initial.len() < 16 || state.initial.contains_key(session) => {
                                            if let Some(report) = advertised_commands(u, &connection_id) {
                                                state.initial.insert(session.to_owned(), report);
                                            }
                                        }
                                        _ => {}
                                    }
                                }
                            }
                            continue;
                        }
                        // Restore mode/configuration reports even while history
                        // replay is suppressed. They describe current controls.
                        let snapshot = if let Ok(mut state) = agents.lock() {
                            let remember = live_selections.load(Ordering::SeqCst)
                                && matches!(
                                    u["sessionUpdate"].as_str(),
                                    Some("config_option_update" | "current_mode_update")
                                );
                            let before = remember.then(|| {
                                AgentPreferences::from_snapshot(&state.snapshot())
                            });
                            if state.update(u) {
                                let after = state.snapshot();
                                let changed = before.is_some_and(|before| {
                                    before != AgentPreferences::from_snapshot(&after)
                                });
                                Some((after, changed))
                            } else {
                                None
                            }
                        } else {
                            None
                        };
                        if let Some((snapshot, changed)) = snapshot {
                            let kind = if changed {
                                "agent_state_live"
                            } else {
                                "agent_state"
                            };
                            emit(kind, snapshot);
                        }
                        let compaction = match u["sessionUpdate"].as_str() {
                            Some("compaction_update" | "compaction_summary_chunk") => compaction_event(u),
                            _ => None,
                        };
                        if let Ok(mut history) = imported.lock() {
                            if let Some(history) = history.as_mut() {
                                let kind = match u["sessionUpdate"].as_str() {
                                    Some("user_message_chunk") => Some("user"),
                                    Some("agent_message_chunk") => Some("delta"),
                                    _ => None,
                                };
                                if let (Some(kind), Some(text)) = (kind, u["content"]["text"].as_str()) {
                                    history.push(kind, text);
                                } else if let Some((kind, data)) = compaction {
                                    history.push_context(kind, data);
                                }
                                continue;
                            }
                        }
                        if replaying.load(Ordering::SeqCst) {
                            continue;
                        }
                        if let Some((kind, data)) = compaction {
                            let remote = remote_session.lock().await;
                            if !remote.is_empty() && v["params"]["sessionId"].as_str() == Some(remote.as_str()) {
                                emit(kind, data);
                            }
                            continue;
                        }
                        match u["sessionUpdate"].as_str() {
                            Some("agent_message_chunk") => {
                                if let Some(t) = u["content"]["text"].as_str() {
                                    emit("delta", json!(t));
                                }
                            }
                            Some("tool_call") | Some("tool_call_update") => emit("tool", u.clone()),
                            Some("usage_update" | "session_info_update") => {
                                let matches_session = {
                                    let remote = remote_session.lock().await;
                                    !remote.is_empty() && v["params"]["sessionId"].as_str() == Some(remote.as_str())
                                };
                                if matches_session {
                                    let report = if u["sessionUpdate"] == "usage_update" {
                                        usage_report(u, &connection_id)
                                    } else {
                                        kiro_context_report(u, &connection_id)
                                    };
                                    if let Some(report) = report {
                                        emit("session_usage", report);
                                    } else if u["sessionUpdate"] == "session_info_update" {
                                        if let Some(credits) = kiro_session_credits(u) {
                                            emit("kiro_session_credits", json!(credits));
                                        } else if let Some(data) = kiro_compaction_event(u, &mut kiro_compaction) {
                                            emit("compaction", data);
                                        } else if matches!(u["_meta"]["kiro"]["kind"].as_str(), Some("turn_start" | "turn_completion")) {
                                            let meta = &u["_meta"]["kiro"];
                                            if meta["replay"] != true {
                                                let execution_id = meta["executionId"].as_str().filter(|id| !id.is_empty() && id.len() <= 256);
                                                if let Some(prompt) = pending.lock().await.values_mut()
                                                    .find(|request| request.method == "session/prompt")
                                                {
                                                    if meta["kind"] == "turn_start" {
                                                        prompt.kiro_execution_id = execution_id.map(str::to_owned);
                                                    } else if meta["executionId"].is_null() || execution_id.is_some_and(|id| prompt.kiro_execution_id.as_deref() == Some(id)) {
                                                        // Older ID-less reports use Kiro's normal notification-before-reply ordering.
                                                        if let Some(credits) = kiro_turn_credits(u) {
                                                            prompt.kiro_credits = Some(credits);
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    } else if method == "session/request_permission" {
                        let importing = imported.lock().is_ok_and(|history| history.is_some());
                        if importing {
                            let response = json!({"jsonrpc":"2.0","id":v["id"],"result":{"outcome":{"outcome":"cancelled"}}});
                            let _ = write(&input, response).await;
                            continue;
                        }
                        {
                            let mut permissions = permissions.lock().await;
                            permissions.insert(v["id"].to_string(), v["params"].clone());
                            for request in pending.lock().await.values() {
                                if let Some(activity) = &request.permission_activity {
                                    activity.send_replace(None);
                                }
                            }
                        }
                        emit(
                            "permission",
                            json!({"request":v["id"],"params":v["params"],"agentranceConnectionId":connection_id}),
                        );
                    } else if v.get("id").is_some() {
                        let response = json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"Unsupported client method; authentication stays with the CLI"}});
                        let _ = write(&input, response).await;
                    }
                } else if let Some(n) = v["id"].as_u64() {
                    let request = pending.lock().await.remove(&n);
                    if let Some(request) = request {
                        if request.method == "session/prompt" {
                            // Expire this turn's approvals before the next prompt can start.
                            let mut approvals = permissions.lock().await;
                            if !approvals.is_empty() {
                                approvals.clear();
                                emit("permissions_cleared", Value::Null);
                            }
                        }
                        if v.get("error").is_none() {
                            // Apply setup/configuration results in wire order,
                            // before waking callers, so later notifications win.
                            let snapshot = if let Ok(mut state) = agents.lock() {
                                let before = state.revision;
                                match request.method.as_str() {
                                    "session/new"
                                    | "session/load"
                                    | "session/resume"
                                    | "session/set_config_option" => state.setup(&v["result"]),
                                    "session/set_mode"
                                        if state.mode_revision == request.revision =>
                                    {
                                        if let Some(mode) = &request.mode {
                                            state.confirm(mode);
                                        }
                                    }
                                    _ => {}
                                }
                                let selection_reply = request.method == "session/set_mode"
                                    || (request.method == "session/set_config_option" && v["result"]["configOptions"].is_array());
                                if state.revision != before || selection_reply {
                                    Some((state.snapshot(), selection_reply))
                                } else {
                                    None
                                }
                            } else {
                                None
                            };
                            if let Some((snapshot, selection_reply)) = snapshot {
                                let kind = if selection_reply && live_selections.load(Ordering::SeqCst) {
                                    "agent_state_live"
                                } else {
                                    "agent_state"
                                };
                                emit(kind, snapshot);
                            }
                        }
                        let result = if v.get("error").is_some() {
                            Err(v["error"].to_string())
                        } else {
                            Ok(v["result"].clone())
                        };
                        let _ = request.tx.send(PromptReply { result, kiro_credits: request.kiro_credits });
                    }
                }
            };
            connected.store(false, Ordering::SeqCst);
            // stderr and stdout drain independently; allow final startup errors to
            // arrive without hanging on descendants that keep stderr open.
            let _ = tokio::time::timeout(Duration::from_millis(200), &mut stderr_task).await;
            stderr_task.abort();
            let diagnostic = diagnostics.lock().unwrap_or_else(|e| e.into_inner()).describe(exit_reason);
            for (_, request) in pending.lock().await.drain() {
                let _ = request.tx.send(PromptReply {
                    result: Err(diagnostic.clone()), kiro_credits: request.kiro_credits,
                });
            }
            if let Some(client) = reader_client.upgrade() {
                client.stop(true);
            }
        });
        Ok(client)
    }
    pub async fn initialize(&self) -> Result<Value, String> {
        let init = self.request("initialize", json!({
            "protocolVersion":1,
            "clientCapabilities":{"session":{"compaction":{}}},
            "clientInfo":{"name":"agent-desk","version":"0.1.0"}
        })).await?;
        let methods = init["agentCapabilities"]["_meta"]["kiro"]["extensionMethods"].as_array();
        let supports = |name: &str| methods.is_some_and(|methods| methods.iter().any(|method| method.as_str() == Some(name)));
        self.kiro_compact.store(supports("_kiro/session/compact"), Ordering::SeqCst);
        self.kiro_account_usage.store(supports(KIRO_ACCOUNT_USAGE), Ordering::SeqCst);
        Ok(init)
    }

    pub async fn kiro_account_usage(&self) -> Result<Value, String> {
        if !self.kiro_account_usage.load(Ordering::SeqCst) {
            return Err("This connection does not advertise Kiro account usage.".into());
        }
        let reply = self.request_with_timeout(KIRO_ACCOUNT_USAGE, json!({}), Duration::from_secs(15)).await?;
        if reply["success"] != true {
            return Err("Kiro could not retrieve account usage. Check your connection and sign-in.".into());
        }
        Ok(kiro_account_balance(&reply["data"]))
    }

    pub async fn compact_kiro(&self) -> Result<(), String> {
        if !self.kiro_compact.load(Ordering::SeqCst) {
            return Err("This connection does not advertise Kiro context compaction".into());
        }
        let _turn = self.turn.try_lock().map_err(|_| "A response is already running")?;
        if !self.permissions.lock().await.is_empty() {
            return Err("Resolve pending approvals before compacting context".into());
        }
        let remote = self.remote.lock().await.clone();
        if remote.is_empty() { return Err("Provider session is unavailable".into()); }
        let response = self.request("_kiro/session/compact", json!({"sessionId":remote})).await?;
        if response["success"] == false { return Err("Kiro declined to compact this session".into()); }
        Ok(())
    }

    pub fn recorded_handshake(&self, mut handshake: Value) -> Value {
        handshake["agentranceConnectionId"] = json!(self.connection_id);
        handshake
    }
    pub fn connection_id(&self) -> &str { &self.connection_id }
    pub fn is_connected(&self) -> bool {
        self.connected.load(Ordering::SeqCst) && !self.stopped.load(Ordering::SeqCst)
    }
    pub async fn process_memory(&self) -> Option<Value> {
        #[cfg(target_os = "linux")]
        {
            if !self.is_connected() { return None; }
            let pid = self.child.lock().ok()?.id()?;
            let sample = tokio::task::spawn_blocking(move || sample_process_memory(pid)).await.ok()?;
            self.is_connected().then_some(sample).flatten()
        }
        #[cfg(not(target_os = "linux"))]
        None
    }
    pub fn shutdown(&self) { self.stop(false); }
    fn stop(&self, notify: bool) {
        let _guard = self.emission_gate.lock().unwrap_or_else(|e| e.into_inner());
        if self.stopped.swap(true, Ordering::SeqCst) { return; }
        self.connected.store(false, Ordering::SeqCst);
        self.stderr_task.abort();
        if let Ok(mut child) = self.child.lock() {
            #[cfg(unix)]
            // The original process group can still contain helpers after the leader exits.
            unsafe { libc::kill(-(self.process_group as libc::pid_t), libc::SIGKILL); }
            let _ = child.start_kill();
        }
        if notify { (self.emit)("disconnected", Value::Null); }
    }
    pub async fn restore(&self, init: &Value, remote: &str, cwd: &str) -> Result<(), String> {
        let method = crate::resume::method(init)?;
        self.replaying
            .store(method == "session/load", Ordering::SeqCst);
        let result = self
            .request(
                method,
                json!({"sessionId":remote,"cwd":cwd,"mcpServers":[]}),
            )
            .await;
        self.replaying.store(false, Ordering::SeqCst);
        result?;
        *self.remote.lock().await = remote.to_string();
        Ok(())
    }
    pub async fn import_session(&self, remote: &str, cwd: &str) -> Result<Vec<(&'static str, Value)>, String> {
        *self.imported.lock().map_err(|e| e.to_string())? = Some(ImportedTranscript{session_id:remote.to_owned(),..ImportedTranscript::default()});
        let result = self.request("session/load", json!({"sessionId":remote,"cwd":cwd,"mcpServers":[]})).await;
        let history = self.imported.lock().map_err(|e| e.to_string())?.take()
            .ok_or("Session history capture is unavailable")?;
        result?;
        if history.exceeds_limit() {
            return Err("The provider replay exceeds the import limit (16 MB or 10,000 turns).".into());
        }
        *self.remote.lock().await = remote.to_string();
        Ok(history.turns)
    }
    pub async fn mcp_servers(&self) -> Option<Value> {
        let remote = self.remote.lock().await;
        self.mcp_status.lock().ok()?.get(remote.as_str()).cloned()
    }

    pub async fn publish_slash_commands(&self) {
        let remote = self.remote.lock().await.clone();
        if let Ok(mut state) = self.commands.lock() {
            let report = state.initial.remove(&remote);
            state.initial.clear();
            state.session = Some(remote);
            if let Some(report) = report {
                let _gate = self.emission_gate.lock().unwrap_or_else(|e| e.into_inner());
                if !self.stopped.load(Ordering::SeqCst) {
                    (self.emit)("slash_commands", report);
                }
            }
        }
    }
    pub fn enable_live_selections(&self) {
        self.live_selections.store(true, Ordering::SeqCst);
    }
    pub fn agent_snapshot(&self) -> Result<Value, String> {
        Ok(self.agents.lock().map_err(|e| e.to_string())?.snapshot())
    }
    pub async fn set_agent(&self, id: &str) -> Result<Value, String> {
        self.set_selection(id, false).await
    }
    pub async fn set_model(&self, id: &str) -> Result<Value, String> {
        self.set_selection(id, true).await
    }
    pub async fn restore_preferences(&self, preferences: &AgentPreferences) -> Vec<String> {
        let mut warnings = Vec::new();
        // Changing the agent can reset its model or change the list of models.
        for (kind, key, wanted) in [("agent", "selection", &preferences.agent), ("model", "model", &preferences.model)] {
            let Some(id) = wanted else { continue };
            if self.agent_snapshot().is_ok_and(|state| state[key]["current"].as_str() == Some(id.as_str())) {
                continue;
            }
            let result = if kind == "agent" { self.set_agent(id).await } else { self.set_model(id).await };
            match result {
                Ok(state) if state[key]["current"].as_str() == Some(id.as_str()) => {}
                Ok(_) => warnings.push(format!("The provider did not confirm the saved {kind} '{id}'. Check the conversation's selection before sending.")),
                Err(error) => warnings.push(format!("Could not restore saved {kind} '{id}': {error}")),
            }
        }
        warnings
    }
    async fn set_selection(&self, id: &str, model: bool) -> Result<Value, String> {
        if !self.is_connected() {
            return Err("Reconnect this conversation before changing its agent or model".into());
        }
        let _idle = self
            .turn
            .try_lock()
            .map_err(|_| "Wait for the current response or selection change to finish")?;
        let remote = self.remote.lock().await.clone();
        let (method, params) = {
            let state = self.agents.lock().map_err(|e| e.to_string())?;
            if model {
                state.request_model(&remote, id)?
            } else {
                state.request(&remote, id)?
            }
        };
        let result = self.request(&method, params).await?;
        if method == "session/set_config_option" && !result["configOptions"].is_array() {
            return Err("Provider did not report its updated session configuration".into());
        }
        self.agent_snapshot()
    }
    fn diagnostic_error(&self, message: &str) -> String {
        self.diagnostics.lock().unwrap_or_else(|e| e.into_inner()).describe(message)
    }
    pub async fn send(&self, v: Value) -> Result<(), String> {
        if !self.is_connected() { return Err(self.diagnostic_error("Provider disconnected; continue the conversation to reconnect")); }
        write(&self.input, v).await.map_err(|e| self.diagnostic_error(&e))
    }
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        let duration = Duration::from_secs(if method == "session/prompt" { 1800 } else { 60 });
        self.request_with_timeout(method, params, duration).await
    }
    async fn request_with_timeout(&self, method: &str, params: Value, duration: Duration) -> Result<Value, String> {
        self.request_dispatched(method, params, duration, None, || {}).await?.result.map_err(|error| {
            if matches!(method, "initialize" | "session/new" | "session/load" | "session/resume") && !error.contains("Provider diagnostics (stderr") {
                self.diagnostics.lock().unwrap_or_else(|e| e.into_inner()).describe(&error)
            } else { error }
        })
    }
    pub async fn begin_prompt(&self, interrupt: bool) -> Result<(MutexGuard<'_, ()>, MutexGuard<'_, ()>), String> {
        let dispatch = if interrupt {
            tokio::time::timeout(Duration::from_secs(10), self.turn_dispatch.lock()).await
                .map_err(|_| "The provider is still receiving the previous prompt. Your correction is in the draft.")?
        } else {
            self.turn_dispatch.try_lock().map_err(|_| "A response is already starting")?
        };
        let turn = match self.turn.try_lock() {
            Ok(turn) => turn,
            Err(_) if interrupt => {
                tokio::time::timeout(Duration::from_secs(10), async {
                    self.cancel_pending_prompt().await?;
                    Ok::<_, String>(self.turn.lock().await)
                }).await.map_err(|_| "The provider did not stop in time. Your correction is in the draft.")??
            }
            Err(_) => return Err("A response is already running".into()),
        };
        Ok((turn, dispatch))
    }
    async fn cancel_pending_prompt(&self) -> Result<(), String> {
        let prompting = self.pending.lock().await.values().any(|request| request.method == "session/prompt");
        if !prompting { return Ok(()); }
        let remote = self.remote.lock().await.clone();
        self.send(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":remote}})).await
    }
    pub async fn cancel_turn(&self) -> Result<(), String> {
        let _dispatch = self.turn_dispatch.lock().await;
        self.cancel_pending_prompt().await
    }
    pub async fn request_prompt(&self, params: Value, dispatch: MutexGuard<'_, ()>, duration: Duration, on_written: impl FnOnce()) -> Result<PromptReply, String> {
        self.request_dispatched("session/prompt", params, duration, Some(dispatch), on_written).await
    }
    async fn request_dispatched(&self, method: &str, params: Value, duration: Duration, dispatch: Option<MutexGuard<'_, ()>>, on_written: impl FnOnce()) -> Result<PromptReply, String> {
        if !self.is_connected() { return Err(self.diagnostic_error("Provider disconnected; continue the conversation to reconnect")); }
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (tx, mut rx) = oneshot::channel();
        let prompt = method == "session/prompt";
        let permissions = if prompt { Some(self.permissions.lock().await) } else { None };
        let initial_activity = permissions.as_ref().filter(|requests| !requests.is_empty())
            .is_none().then(tokio::time::Instant::now);
        let (permission_activity, mut approval_updates) = watch::channel(initial_activity);
        let revision = self.agents.lock().map_err(|e| e.to_string())?.mode_revision;
        let mode = params["modeId"].as_str().map(String::from);
        self.pending.lock().await.insert(
            id,
            Pending {
                tx,
                kiro_credits: None,
                kiro_execution_id: None,
                permission_activity: prompt.then_some(permission_activity),
                method: method.into(),
                revision,
                mode,
            },
        );
        drop(permissions);
        if let Err(e) = self
            .send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await
        {
            self.pending.lock().await.remove(&id);
            return Err(e);
        }
        on_written();
        // A cancellation can now follow this request in wire order.
        drop(dispatch);
        let started = tokio::time::Instant::now();
        let result = if prompt {
            loop {
                let deadline = (*approval_updates.borrow_and_update())
                    .map(|activity| activity.max(started) + duration);
                tokio::select! {
                    biased;
                    reply = &mut rx => break Some(reply),
                    Ok(()) = approval_updates.changed() => {}
                    () = async {
                        match deadline {
                            Some(deadline) => tokio::time::sleep_until(deadline).await,
                            None => std::future::pending().await,
                        }
                    } => break None,
                }
            }
        } else {
            tokio::time::timeout_at(started + duration, rx).await.ok()
        };
        let pending = self.pending.lock().await.remove(&id);
        let Some(result) = result else {
            if method == KIRO_ACCOUNT_USAGE {
                return Err("Kiro account usage lookup timed out. Try again.".into());
            }
            self.stop(true);
            self.permissions.lock().await.clear();
            for (_, request) in self.pending.lock().await.drain() {
                let _ = request.tx.send(PromptReply {
                    result: Err("Provider disconnected after timeout".into()), kiro_credits: request.kiro_credits,
                });
            }
            return Ok(PromptReply {
                result: Err(self.diagnostic_error("Provider response timed out; connection closed. Continue the conversation to reconnect.")),
                kiro_credits: pending.and_then(|request| request.kiro_credits),
            });
        };
        result.map_err(|_| "Provider disconnected".to_string())
    }
    pub async fn respond_permission(
        &self,
        request: Value,
        option: Option<String>,
    ) -> Result<Value, String> {
        let mut permissions = self.permissions.lock().await;
        let params = permissions
            .get(&request.to_string())
            .ok_or("Permission request expired")?;
        let selected = match &option {
            Some(id) => Some(
                params["options"]
                    .as_array()
                    .and_then(|options| {
                        options
                            .iter()
                            .find(|o| o["optionId"].as_str() == Some(id.as_str()))
                    })
                    .ok_or("Unknown permission option")?,
            ),
            None => None,
        };
        let decision = json!({"request":request,"option":option,"optionKind":selected.map(|o|o["kind"].clone()),"optionName":selected.map(|o|o["name"].clone()),"agentranceConnectionId":self.connection_id});
        self.send(json!({"jsonrpc":"2.0","id":request,"result":{"outcome":match &option{Some(o)=>json!({"outcome":"selected","optionId":o}),None=>json!({"outcome":"cancelled"})}}})).await?;
        permissions.remove(&request.to_string());
        {
            let _gate = self.emission_gate.lock().unwrap_or_else(|e| e.into_inner());
            if !self.stopped.load(Ordering::SeqCst) {
                (self.emit)("permission_resolved", decision.clone());
            }
        }
        if permissions.is_empty() {
            let decision_at = tokio::time::Instant::now();
            for pending in self.pending.lock().await.values() {
                if let Some(activity) = &pending.permission_activity {
                    activity.send_replace(Some(decision_at));
                }
            }
        }
        Ok(decision)
    }
}
async fn write(input: &AsyncMutex<ChildStdin>, v: Value) -> Result<(), String> {
    let mut input = input.lock().await;
    input
        .write_all(format!("{v}\n").as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    input.flush().await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_python() -> String {
        if let Ok(path)=std::env::var("AGENTRANCE_TEST_PYTHON") { return path; }
        for name in ["python3","python"] {
            if std::process::Command::new(name).args(["-c","import sys; sys.exit(0 if sys.version_info.major == 3 else 1)"]).status().is_ok_and(|s|s.success()) { return name.into(); }
        }
        panic!("Install Python 3 or set AGENTRANCE_TEST_PYTHON to its absolute executable path");
    }
    #[tokio::test]
    async fn kiro_account_usage_requires_advertisement_and_returns_only_the_credit_balance() {
        let script = r#"
import json, sys
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "initialize":
        result = {"agentCapabilities":{"_meta":{"kiro":{"extensionMethods":["_kiro/account/getUsage"]}}}}
    else:
        assert request["method"] == "_kiro/account/getUsage" and request["params"] == {}
        result = {"success": True, "data": {"billingCycleReset": "2027-01-01", "planName": "Example",
            "usageBreakdowns":[
                {"resourceType":"AGENTIC_REQUEST","hasLimit":True,"used":1,"limit":10},
                {"resourceType":"CREDIT","hasLimit":True,"used":25.25,"limit":100}
            ]}}
    print(json.dumps({"id": request["id"], "result": result}), flush=True)
"#;
        let provider = Provider {
            id: "mock".into(), name: "Mock".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()], env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let client = Client::start_transport(&provider, Arc::new(|_, _| {})).await.unwrap();
        assert!(client.kiro_account_usage().await.unwrap_err().contains("does not advertise"));
        client.initialize().await.unwrap();
        assert_eq!(client.kiro_account_usage().await.unwrap(), json!({
            "used":25.25,"limit":100.0,"remaining":74.75,"reset":"2027-01-01"
        }));
        assert!(kiro_account_balance(&Value::Null).is_null());
        assert_eq!(kiro_account_balance(&json!({"usageBreakdowns":[
            {"resourceType":"CREDIT","hasLimit":true,"used":101,"limit":100}
        ]}))["remaining"], 0.0);
    }

    #[tokio::test]
    async fn kiro_compaction_requires_advertisement_and_sends_the_session_id() {
        let script = r#"
import json, sys
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "initialize":
        result = {"agentCapabilities":{"_meta":{"kiro":{"extensionMethods":["_kiro/session/compact"]}}}}
    else:
        assert request["method"] == "_kiro/session/compact"
        assert request["params"] == {"sessionId":"chosen"}
        def status(session, kind, replay=False):
            print(json.dumps({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"session_info_update","_meta":{"kiro":{"kind":kind,"replay":replay}}}}}))
        status("unrelated", "summarization_completed")
        status("chosen", "summarization_completed", True)
        status("chosen", "summarization_started")
        status("chosen", "summarization_completed")
        result = {"success":True}
    print(json.dumps({"id":request["id"],"result":result}))
"#;
        let provider = Provider {
            id: "test".into(), name: "Test".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()], env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let captured = Arc::new(Mutex::new(Vec::new()));
        let sink = captured.clone();
        let client = Client::start_transport(&provider, Arc::new(move |kind, data| {
            if kind == "compaction" { sink.lock().unwrap().push(data); }
        })).await.unwrap();
        *client.remote.lock().await = "chosen".into();
        assert!(client.compact_kiro().await.is_err());
        tokio::time::timeout(Duration::from_secs(5), async {
            client.initialize().await.unwrap();
            client.compact_kiro().await.unwrap();
        }).await.unwrap();
        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["status"], "in_progress");
        assert_eq!(events[1]["status"], "completed");
        assert_eq!(events[0]["compactionId"], events[1]["compactionId"]);
    }

    #[test]
    fn prompt_usage_keeps_only_valid_reported_counts() {
        assert_eq!(prompt_usage(&json!({"usage":{
            "inputTokens":1200,"outputTokens":340,"totalTokens":1540,"extra":"ignored"
        }})), Some(json!({"inputTokens":1200,"outputTokens":340,"totalTokens":1540})));
        assert_eq!(prompt_usage(&json!({"usage":{
            "inputTokens":-1,"outputTokens":0,"totalTokens":9007199254740992_u64
        }})), Some(json!({"outputTokens":0})));
        assert_eq!(prompt_usage(&json!({"used":1200,"size":4000})), None);
    }

    #[test]
    fn kiro_context_reports_preserve_percentage_without_token_counts() {
        let mut report = json!({"_meta":{"kiro":{"kind":"context_usage","usagePercentage":7.5}}});
        assert_eq!(kiro_context_report(&report, "live"), Some(json!({"percentage":7.5,"agentranceConnectionId":"live"})));
        report["_meta"]["kiro"]["replay"] = json!(true);
        assert!(kiro_context_report(&report, "live").is_none());
        report["_meta"]["kiro"]["replay"] = json!(false);
        report["_meta"]["kiro"]["usagePercentage"] = json!("7.5");
        assert!(kiro_context_report(&report, "live").is_none());
    }

    #[tokio::test]
    async fn kiro_credit_snapshots_stay_with_the_pending_prompt() {
        let script = r#"
import json, sys
def send(message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)
def usage(session, amounts, replay=False, execution=None):
    send({"method": "session/update", "params": {"sessionId": session, "update": {
        "sessionUpdate": "session_info_update", "_meta": {"kiro": {
            "kind": "turn_completion", "replay": replay, "executionId": execution,
            "promptTurnSummaries": [{"unit": "credit", "usage": amount} for amount in amounts]
        }}
    }}})
def start(execution):
    send({"method":"session/update","params":{"sessionId":"remote","update":{
        "sessionUpdate":"session_info_update","_meta":{"kiro":{"kind":"turn_start","executionId":execution}}
    }}})
first = json.loads(sys.stdin.readline())
start("first-turn")
usage("remote", [.25], execution="first-turn")
usage("remote", [.25, .5], execution="first-turn")
usage("foreign", [8])
usage("remote", [9], replay=True)
send({"id": first["id"], "error": {"code": -32000, "message": "Prompt failed"}})
second = json.loads(sys.stdin.readline())
usage("remote", [4], execution="first-turn")
start("second-turn")
usage("remote", [5], execution="first-turn")
send({"id": second["id"], "result": {"stopReason": "end_turn"}})
sys.stdin.read()
"#;
        let provider = Provider {
            id: "mock".into(), name: "Mock".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()], env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let client = Client::start_transport(&provider, Arc::new(|_, _| {})).await.unwrap();
        *client.remote.lock().await = "remote".into();
        for expected in [Some(0.75), None] {
            let (_turn, dispatch) = client.begin_prompt(false).await.unwrap();
            let reply = client.request_prompt(
                json!({"sessionId":"remote"}), dispatch, Duration::from_secs(5), || {},
            ).await.unwrap();
            assert_eq!(reply.kiro_credits, expected);
            assert_eq!(reply.result.is_err(), expected.is_some());
        }
    }

    #[test]
    fn kiro_context_and_session_credits_are_read_as_separate_measurements() {
        let context = json!({"_meta":{"kiro":{"kind":"context_usage","contextUsage":{"usagePercentage":15.5}}}});
        assert_eq!(kiro_context_report(&context, "live"), Some(json!({"percentage":15.5,"agentranceConnectionId":"live"})));
        let mut credits = json!({"_meta":{"kiro":{"kind":"session_usage","credits":[{"unit":"credit","usage":2.5}]}}});
        assert_eq!(kiro_session_credits(&credits), Some(2.5));
        assert!(kiro_context_report(&credits, "live").is_none());
        assert!(kiro_turn_credits(&credits).is_none());
        credits["_meta"]["kiro"]["replay"] = json!(true);
        assert!(kiro_session_credits(&credits).is_none());
    }

    #[test]
    fn mcp_status_only_exposes_safe_summary_fields() {
        let snapshot = mcp_status(&json!({"servers":[
            {"name":"direct","status":"failed","failedAuthorization":true,"authorizationUrl":"https://example.test/private","errorMessage":"private"},
            {"name":"bridge","status":"connected","tools":[{"name":"search","description":"private"}],"resources":[{}]},
        ]})).unwrap();
        assert_eq!(snapshot, json!([
            {"name":"direct","status":"authorization_required","toolCount":null,"toolNames":[]},
            {"name":"bridge","status":"connected","toolCount":1,"toolNames":["search"]},
        ]));
    }

    #[test]
    fn diagnostics_are_bounded_even_without_newlines() {
        let mut tail=DiagnosticTail::default();
        tail.push(&vec![b'x'; DIAGNOSTIC_LIMIT * 4]);tail.push(b"final error");
        assert_eq!(tail.0.len(), DIAGNOSTIC_LIMIT);
        assert!(tail.describe("exited").ends_with("final error"));
        assert_eq!(DiagnosticTail::default().describe("exited"),"exited");
    }
    #[tokio::test]
    async fn correction_waits_for_the_cancelled_prompt_before_sending() {
        let script = r#"
import json, sys

def read(method):
    message = json.loads(sys.stdin.readline())
    assert message["method"] == method, message
    return message

def reply(request, reason):
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": {"stopReason": reason}}))

initial = read("session/prompt")
assert initial["params"]["prompt"][0]["text"] == "original"
cancel = read("session/cancel")
assert "id" not in cancel
assert cancel["params"]["sessionId"] == "remote"
reply(initial, "cancelled")
correction = read("session/prompt")
assert correction["params"]["prompt"][0]["text"] == "correction"
reply(correction, "end_turn")
sys.stdin.read()
"#;
        let provider = Provider {
            id: "mock".into(), name: "Mock".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()],
            env: HashMap::new(), path_additions: Vec::new(), cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let client = Client::start_transport(&provider, Arc::new(|_, _| {})).await.unwrap();
        *client.remote.lock().await = "remote".into();
        let params = |text| json!({"sessionId":"remote","prompt":[{"type":"text","text":text}]});
        let (turn, dispatch) = client.begin_prompt(false).await.unwrap();
        let original = async {
            let _turn = turn;
            client.request_prompt(params("original"), dispatch, Duration::from_secs(30), || {}).await.unwrap()
        };
        let interrupt = async {
            let (_turn, dispatch) = client.begin_prompt(true).await.unwrap();
            client.request_prompt(params("correction"), dispatch, Duration::from_secs(30), || {}).await.unwrap()
        };
        let (first, second) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(original, interrupt)
        }).await.expect("both turns should complete");
        assert_eq!(first.result.unwrap()["stopReason"], "cancelled");
        assert_eq!(second.result.unwrap()["stopReason"], "end_turn");
    }

    #[tokio::test]
    async fn slash_commands_capture_setup_and_replace_the_active_session_list() {
        let script = r#"
import json, sys
def advertise(session, commands):
    print(json.dumps({"jsonrpc": "2.0", "method": "session/update", "params": {
        "sessionId": session, "update": {"sessionUpdate": "available_commands_update", "availableCommands": commands}
    }}))
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "session/new":
        advertise("chosen", [{"name": "status", "description": "Show status", "input": {"hint": "scope"}}])
        result = {"sessionId": "chosen"}
    else:
        assert request["params"]["prompt"][0]["text"] == "/status workspace"
        advertise("another", [{"name": "elsewhere", "description": "Other session"}])
        advertise("chosen", [])
        result = {"stopReason": "end_turn"}
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}))
"#;
        let provider = Provider {
            id: "mock".into(), name: "Mock".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()],
            env: HashMap::new(), path_additions: Vec::new(), cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let captured = Arc::new(Mutex::new(Vec::new()));
        let sink = captured.clone();
        let client = Client::start_transport(&provider, Arc::new(move |kind, data| {
            if kind == "slash_commands" { sink.lock().unwrap().push(data); }
        })).await.unwrap();
        let timeout = Duration::from_secs(5);
        let setup = client.request_with_timeout("session/new", json!({}), timeout).await.unwrap();
        assert!(captured.lock().unwrap().is_empty());
        *client.remote.lock().await = setup["sessionId"].as_str().unwrap().into();
        client.publish_slash_commands().await;
        let prompt = json!({"sessionId":"chosen","prompt":[{"type":"text","text":"/status workspace"}]});
        client.request_with_timeout("session/prompt", prompt, timeout).await.unwrap();
        let captured = captured.lock().unwrap();
        assert_eq!(captured.len(), 2);
        assert_eq!(captured[0]["commands"], json!([{"name":"status","description":"Show status","hint":"scope"}]));
        assert_eq!(captured[0]["agentranceConnectionId"], client.connection_id);
        assert_eq!(captured[1]["commands"], json!([]));
    }

    #[tokio::test]
    async fn failed_prompt_write_does_not_acknowledge_the_draft() {
        let script = r#"
import json, os, sys, time
request = json.loads(sys.stdin.readline())
os.close(0)
print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": {}}))
time.sleep(15)
"#;
        let provider = Provider {
            id: "mock".into(), name: "Mock".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()],
            env: HashMap::new(), path_additions: Vec::new(), cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let client = Client::start_transport(&provider, Arc::new(|_, _| {})).await.unwrap();
        let (_turn, dispatch) = client.begin_prompt(true).await.unwrap();
        client.request_with_timeout("initialize", json!({}), Duration::from_secs(5)).await.unwrap();
        assert!(client.is_connected(), "the provider still has stdout open");
        let mut acknowledged = false;
        let result = tokio::time::timeout(Duration::from_secs(5), client.request_prompt(
            json!({"sessionId":"remote","prompt":[{"type":"text","text":"correction"}]}),
            dispatch,
            Duration::from_secs(30),
            || acknowledged = true,
        )).await.expect("writing to a closed pipe should fail promptly");
        assert!(result.is_err());
        assert!(!acknowledged);
    }

    #[tokio::test]
    async fn startup_exit_reports_stderr_without_tool_output() {
        let p=Provider{id:"broken".into(),name:"Broken".into(),executable:test_python(),args:vec!["-u".into(),"-c".into(),"import sys; sys.stdin.readline(); sys.stderr.write('Login required: run provider login'); sys.exit(2)".into()],env:HashMap::new(),path_additions: Vec::new(), cwd:std::env::temp_dir().to_string_lossy().into_owned()};
        let events=Arc::new(Mutex::new(Vec::new()));let captured=events.clone();
        let c=Client::start_transport(&p,Arc::new(move |kind,_|captured.lock().unwrap().push(kind.to_owned()))).await.unwrap();
        let error=c.request_with_timeout("initialize",json!({}),Duration::from_secs(3)).await.unwrap_err();
        assert!(error.contains("Provider diagnostics (stderr"),"{error}");
        assert!(error.contains("Login required: run provider login"),"{error}");
        assert!(!events.lock().unwrap().iter().any(|kind| kind=="tool" || kind=="delta"));
    }
    #[tokio::test]
    async fn pending_permissions_pause_the_prompt_deadline() {
        let script = r#"
import json, sys, time
def send(message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)
init = json.loads(sys.stdin.readline())
send({"id": init["id"], "result": {}})
prompt = json.loads(sys.stdin.readline())
time.sleep(.55)
for approval in ["first", "second"]:
    send({"id": approval, "method": "session/request_permission",
          "params": {"options": [{"optionId": "allow", "kind": "allow_once"}]}})
for approval in ["first", "second"]:
    decision = json.loads(sys.stdin.readline())
    assert decision["id"] == approval
    assert decision["result"]["outcome"]["optionId"] == "allow"
time.sleep(.6)
send({"id": prompt["id"], "result": {"stopReason": "end_turn"}})
sys.stdin.readline()
"#;
        let provider = Provider {
            id: "approval".into(), name: "Approval".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()], env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let requested = Arc::new(tokio::sync::Notify::new());
        let notify = requested.clone();
        let client = Client::start_transport(&provider, Arc::new(move |kind, data| {
            if kind == "permission" && data["request"] == "second" { notify.notify_one(); }
        })).await.unwrap();
        client.request_with_timeout("initialize", json!({}), Duration::from_secs(5)).await.unwrap();
        let (reply, ()) = tokio::join!(
            client.request_with_timeout("session/prompt", json!({}), Duration::from_secs(1)),
            async {
                tokio::time::timeout(Duration::from_secs(2), requested.notified()).await.unwrap();
                client.respond_permission(json!("first"), Some("allow".into())).await.unwrap();
                tokio::time::sleep(Duration::from_millis(1200)).await;
                client.respond_permission(json!("second"), Some("allow".into())).await.unwrap();
            },
        );
        assert_eq!(reply.unwrap()["stopReason"], "end_turn");
        assert!(client.is_connected());
    }

    #[tokio::test]
    async fn cancelled_prompt_does_not_pause_the_next_prompt_deadline() {
        let script = r#"
import json, sys, time
def receive():
    return json.loads(sys.stdin.readline())
def send(message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)
init = receive()
send({"id": init["id"], "result": {}})
prompt = receive()
send({"id": "unanswered", "method": "session/request_permission", "params": {}})
assert receive()["method"] == "session/cancel"
send({"id": prompt["id"], "result": {"stopReason": "cancelled"}})
assert receive()["method"] == "session/prompt"
time.sleep(10)
"#;
        let provider = Provider {
            id: "cancel".into(), name: "Cancel".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()], env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let requested = Arc::new(tokio::sync::Notify::new());
        let notify = requested.clone();
        let client = Client::start_transport(&provider, Arc::new(move |kind, _| {
            if kind == "permission" { notify.notify_one(); }
        })).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            client.request("initialize", json!({})).await.unwrap();
            let (reply, ()) = tokio::join!(
                client.request_with_timeout("session/prompt", json!({}), Duration::from_secs(2)),
                async {
                    requested.notified().await;
                    client.cancel_turn().await.unwrap();
                },
            );
            assert_eq!(reply.unwrap()["stopReason"], "cancelled");
            let error = client.request_with_timeout("session/prompt", json!({}), Duration::from_millis(100))
                .await.unwrap_err();
            assert!(error.contains("Provider response timed out"), "{error}");
        }).await.expect("An unanswered approval must not disable the next prompt timeout");
    }

    #[tokio::test]
    async fn prompt_timeout_preserves_reported_kiro_credits() {
        let script = r#"
import json, sys
init = json.loads(sys.stdin.readline())
print(json.dumps({"id": init["id"], "result": {}}), flush=True)
json.loads(sys.stdin.readline())
print(json.dumps({"method":"session/update","params":{"sessionId":"remote","update":{
  "sessionUpdate":"session_info_update","_meta":{"kiro":{
    "kind":"turn_completion","promptTurnSummaries":[{"unit":"credit","usage":0.5}]
  }}
}}}), flush=True)
sys.stdin.read()
"#;
        let provider = Provider {
            id: "mock".into(), name: "Mock".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into()], env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let client = Client::start_transport(&provider, Arc::new(|_, _| {})).await.unwrap();
        client.initialize().await.unwrap();
        *client.remote.lock().await = "remote".into();
        let (_turn, dispatch) = client.begin_prompt(false).await.unwrap();
        let reply = client.request_prompt(
            json!({"sessionId":"remote"}), dispatch, Duration::from_millis(500), || {},
        ).await.unwrap();
        assert!(reply.result.unwrap_err().contains("Provider response timed out"));
        assert_eq!(reply.kiro_credits, Some(0.5));
        assert!(!client.is_connected());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn shutdown_stops_provider_descendants() {
        let project = tempfile::tempdir().unwrap();
        let provider = Provider {
            id: "process-group".into(),
            name: "Process group".into(),
            executable: "/bin/sh".into(),
            args: vec!["-c".into(), r#"read -r request
                (while [ ! -e release ]; do sleep .01; done; touch survived) &
                printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":true}'
                wait"#.into()],
            env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: project.path().to_string_lossy().into_owned(),
        };
        let client = Client::start_transport(&provider, Arc::new(|_, _| {})).await.unwrap();
        assert_eq!(client.request_with_timeout("ready", json!({}), Duration::from_secs(2))
            .await.unwrap(), json!(true));
        #[cfg(target_os = "linux")]
        {
            let sample = client.process_memory().await.unwrap();
            assert!(sample["observedProcesses"].as_u64().unwrap() >= 2);
            assert!(sample["sampledProcesses"].as_u64().unwrap() >= 1);
            assert!(sample["pssKiB"].as_u64().unwrap() > 0);
        }
        client.shutdown();
        std::fs::write(project.path().join("release"), "").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!project.path().join("survived").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn provider_exit_cleans_up_helper_holding_stdout_open() {
        let project = tempfile::tempdir().unwrap();
        let provider = Provider {
            id: "exit-with-helper".into(),
            name: "Exit with helper".into(),
            executable: "/bin/sh".into(),
            args: vec!["-c".into(), r#"read -r request
                (while [ ! -e release ]; do sleep .01; done; touch survived) &
                printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":true}'
                exit 0"#.into()],
            env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: project.path().to_string_lossy().into_owned(),
        };
        let disconnected = Arc::new(tokio::sync::Notify::new());
        let notice = disconnected.clone();
        let client = Client::start_transport(&provider, Arc::new(move |kind, _| {
            if kind == "disconnected" { notice.notify_one(); }
        })).await.unwrap();
        assert_eq!(client.request_with_timeout("ready", json!({}), Duration::from_secs(2))
            .await.unwrap(), json!(true));
        tokio::time::timeout(Duration::from_secs(2), disconnected.notified()).await.unwrap();
        std::fs::write(project.path().join("release"), "").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!project.path().join("survived").exists());
    }

    #[tokio::test]
    async fn large_valid_frame_keeps_the_connection_live() {
        let provider = Provider {
            id: "large-frame".into(),
            name: "Large frame".into(),
            executable: test_python(),
            args: vec!["-u".into(), "-c".into(),
                r#"import sys, json
for line in sys.stdin:
 request = json.loads(line)
 result = "x" * (8 * 1024 * 1024 + 1) if request["method"] == "large" else "ok"
 print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}))"#.into()],
            env: HashMap::new(),
            path_additions: Vec::new(),
            cwd: std::env::temp_dir().to_string_lossy().into_owned(),
        };
        let client = Client::start_transport(&provider, Arc::new(|_, _| {})).await.unwrap();
        let reply = client.request_with_timeout("large", json!({}), Duration::from_secs(5))
            .await.unwrap();
        assert_eq!(reply.as_str().unwrap().len(), 8 * 1024 * 1024 + 1);
        assert_eq!(client.request("small", json!({})).await.unwrap(), json!("ok"));
        client.shutdown();
    }
    #[tokio::test]
    async fn timeout_disconnects_and_rejects_late_turns() {
        let p=Provider{id:"timeout".into(),name:"Timeout".into(),executable:test_python(),args:vec!["-u".into(),"-c".into(),"import sys,time; sys.stdin.readline(); time.sleep(.15); print('{\"method\":\"session/update\",\"params\":{\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"text\":\"late\"}}}}'); time.sleep(1)".into()],env:HashMap::new(),path_additions: Vec::new(), cwd:std::env::temp_dir().to_string_lossy().into_owned()};
        let events=Arc::new(Mutex::new(Vec::new()));let captured=events.clone();
        let c=Client::start_transport(&p,Arc::new(move |kind,data|captured.lock().unwrap().push((kind.to_owned(),data)))).await.unwrap();
        assert!(c.request_with_timeout("session/prompt",json!({}),Duration::from_millis(30)).await.unwrap_err().contains("timed out"));
        assert!(!c.is_connected());
        assert!(c.request("session/prompt",json!({})).await.unwrap_err().contains("disconnected"));
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(*events.lock().unwrap(),vec![("disconnected".into(),Value::Null)]);
        assert!(c.pending.lock().await.is_empty());
        c.shutdown();c.stop(true);
        assert_eq!(events.lock().unwrap().len(),1,"stopping twice must not emit a stale disconnect");
    }
    #[tokio::test]
    async fn lists_project_sessions_and_imports_only_the_chosen_transcript() {
        let script = r#"
import json,sys
cwd=sys.argv[1]
def send(value): print(json.dumps(value),flush=True)
def update(session,kind,text):
 send({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":kind,"content":{"type":"text","text":text}}}})
def compact(session,status):
 send({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"compaction_update","compactionId":"summary","status":status,"summary":[{"type":"text","text":"Retained notes"}]}}})
for line in sys.stdin:
 m=json.loads(line)
 params=m.get("params",{})
 if m["method"]=="initialize":
  assert params["clientCapabilities"]["session"]["compaction"] == {}
  result={"protocolVersion":1,"agentCapabilities":{"loadSession":True,"sessionCapabilities":{"list":{}}}}
 elif m["method"]=="session/list":
  assert params["cwd"]==cwd and params["cursor"]=="page-two"
  result={"sessions":[{"sessionId":"chosen","cwd":cwd,"title":"Test import"},{"sessionId":"unrelated","cwd":cwd+"/other"}],"nextCursor":"page-three"}
 elif m["method"]=="session/load":
  assert params["sessionId"]=="chosen" and params["cwd"]==cwd
  update("unrelated","user_message_chunk","other conversation")
  update("chosen","user_message_chunk","Old ")
  update("chosen","user_message_chunk","question")
  update("chosen","tool_call","old tool metadata")
  compact("unrelated","completed")
  compact("chosen","completed")
  update("chosen","agent_message_chunk","Old answer")
  send({"jsonrpc":"2.0","id":"old-permission","method":"session/request_permission","params":{"sessionId":"chosen"}})
  reply=json.loads(sys.stdin.readline())
  assert reply["id"]=="old-permission" and reply["result"]["outcome"]["outcome"]=="cancelled"
  result={}
 elif m["method"]=="session/prompt":
  assert params["sessionId"]=="chosen"
  compact("unrelated","completed")
  compact("chosen","in_progress")
  update("chosen","agent_message_chunk","Continued")
  result={}
 else: raise AssertionError(m["method"])
 send({"jsonrpc":"2.0","id":m["id"],"result":result})
"#;
        let cwd = std::env::temp_dir().to_string_lossy().into_owned();
        let provider = Provider {
            id: "mock".into(), name: "Mock".into(), executable: test_python(),
            args: vec!["-u".into(), "-c".into(), script.into(), cwd.clone()],
            env: HashMap::new(), path_additions: Vec::new(), cwd: cwd.clone(),
        };
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let client = Client::start_transport(&provider, Arc::new(move |kind, value|
            sink.lock().unwrap().push((kind.to_owned(), value)))).await.unwrap();
        let page = crate::provider_sessions::list_page(&client, &cwd, Some("page-two".into())).await.unwrap();
        let page = json!(page);
        assert_eq!(page["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(page["sessions"][0]["sessionId"], "chosen");
        assert_eq!(page["nextCursor"], "page-three");
        let transcript = client.import_session("chosen", &cwd).await.unwrap();
        assert_eq!(transcript, vec![("user", json!("Old question")), ("compaction", json!({"compactionId":"summary","status":"completed","summary":"Retained notes"})), ("delta", json!("Old answer"))]);
        assert!(events.lock().unwrap().is_empty());
        client.request("session/prompt", json!({"sessionId":"chosen"})).await.unwrap();
        assert_eq!(*events.lock().unwrap(), vec![("compaction".into(), json!({"compactionId":"summary","status":"in_progress","summary":"Retained notes"})), ("delta".into(), json!("Continued"))]);
    }
    #[tokio::test]
    async fn reconnects_exact_sessions_without_duplicate_replay_or_cross_talk() {
        tokio::time::timeout(Duration::from_secs(10), async {
            let script=r#"
import json,sys
remote=sys.argv[1]
mode=sys.argv[2]
def send(v): print(json.dumps(v),flush=True)
for line in sys.stdin:
 m=json.loads(line); method=m.get('method'); params=m.get('params',{})
 if method=='initialize':
  caps={'loadSession':True}
  if mode=='session/resume': caps['sessionCapabilities']={'resume':{}}
  result={'protocolVersion':1,'agentCapabilities':caps}
 elif method in ('session/load','session/resume'):
  assert method==mode and params['sessionId']==remote
  assert params['cwd']==sys.argv[3] and params['mcpServers']==[]
  if method=='session/load':
   send({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':remote,'update':{'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':'OLD REPLAY'}}}})
   send({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':remote,'update':{'sessionUpdate':'tool_call','toolCallId':'old','status':'completed'}}})
  result={'modes':{'currentModeId':'review','availableModes':[{'id':'review','name':'Review'}]}}
 elif method=='session/prompt':
  assert params['sessionId']==remote
  send({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':remote,'update':{'sessionUpdate':'agent_message_chunk','content':{'type':'text','text':'continued '+remote}}}})
  for session,used in [('another-session',999),(remote,2),(remote,-1)]:
   send({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':session,'update':{'sessionUpdate':'usage_update','used':used,'size':100,'cost':{'amount':0.25,'currency':'credits','extra':'ignored'}}}})
  result={'stopReason':'end_turn'}
 else: raise AssertionError('Unexpected method: '+str(method))
 send({'jsonrpc':'2.0','id':m['id'],'result':result})
"#;
            let mut clients=Vec::new();
            for (remote,method) in [("saved-a","session/load"),("saved-b","session/resume")] {
                let cwd=std::env::temp_dir().to_string_lossy().into_owned();
                let p=Provider{id:remote.into(),name:"Fake ACP".into(),executable:test_python(),
                    args:vec!["-u".into(),"-c".into(),script.into(),remote.into(),method.into(),cwd.clone()],env:HashMap::new(),path_additions: Vec::new(), cwd:cwd.clone()};
                let events=Arc::new(Mutex::new(Vec::<(String,Value)>::new()));
                let sink=events.clone();
                let client=Client::start_transport(&p,Arc::new(move |kind,data|sink.lock().unwrap().push((kind.into(),data)))).await.unwrap();
                let init=client.request("initialize",json!({"protocolVersion":1})).await.unwrap();
                client.restore(&init,remote,&cwd).await.unwrap();
                assert_eq!(*client.remote.lock().await,remote);
                assert_eq!(client.agent_snapshot().unwrap()["selection"]["current"],"review");
                assert!(events.lock().unwrap().iter().all(|(kind,_)|kind=="agent_state"),"load replay must not duplicate local history");
                events.lock().unwrap().clear();
                clients.push((client,events,remote));
            }
            for (client,events,remote) in &clients {
                client.request("session/prompt",json!({"sessionId":client.remote.lock().await.clone(),"prompt":[]})).await.unwrap();
                let tracked = events.lock().unwrap();
                assert_eq!(tracked.as_slice(), &[
                    ("delta".into(), json!(format!("continued {remote}"))),
                    ("session_usage".into(), json!({
                        "used": 2, "size": 100, "cost": {"amount": 0.25, "currency": "credits"},
                        "agentranceConnectionId": client.connection_id,
                    })),
                ]);
                client.shutdown();assert!(!client.is_connected());
            }
        }).await.expect("mock ACP reconnect timed out");
    }
    #[tokio::test]
    async fn permissions_emitted_during_restore_carry_the_transport_id() {
        tokio::time::timeout(Duration::from_secs(10), async {
            let script = r#"
import json,sys
def send(value): print(json.dumps(value), flush=True)
for line in sys.stdin:
 m=json.loads(line)
 if m['method']=='initialize':
  send({'jsonrpc':'2.0','id':m['id'],'result':{'protocolVersion':1,'agentCapabilities':{'loadSession':True}}})
 elif m['method']=='session/load':
  send({'jsonrpc':'2.0','id':7,'method':'session/request_permission','params':{'sessionId':'saved','toolCall':{'toolCallId':'read'},'options':[]}})
  if sys.argv[1]=='fail':
   send({'jsonrpc':'2.0','id':m['id'],'error':{'code':-32603,'message':'Restore failed'}})
  else:
   send({'jsonrpc':'2.0','id':m['id'],'result':{}})
"#;
            let mut successful_id = None;
            for outcome in ["success", "fail"] {
                let provider = Provider {
                    id: "mock".into(),
                    name: "Mock".into(),
                    executable: test_python(),
                    args: vec!["-u".into(), "-c".into(), script.into(), outcome.into()],
                    env: HashMap::new(),
                    path_additions: Vec::new(),
                    cwd: std::env::temp_dir().to_string_lossy().into_owned(),
                };
                let events = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
                let sink = events.clone();
                let client = Client::start_transport(&provider, Arc::new(move |kind, data| {
                    sink.lock().unwrap().push((kind.into(), data));
                })).await.unwrap();
                let init = client.request("initialize", json!({})).await.unwrap();
                let restored = client.restore(&init, "saved", &provider.cwd).await;
                assert_eq!(restored.is_ok(), outcome == "success");
                let events = events.lock().unwrap();
                let (_, permission) = events.iter().find(|(kind, _)| kind == "permission").unwrap();
                let handshake = client.recorded_handshake(init);
                let connection_id = permission["agentranceConnectionId"].as_str().unwrap();
                assert_eq!(handshake["agentranceConnectionId"], connection_id);
                if outcome == "success" {
                    successful_id = Some(connection_id.to_owned());
                } else {
                    assert_ne!(successful_id.as_deref(), Some(connection_id));
                }
            }
        }).await.expect("mock ACP restore timed out");
    }
    #[tokio::test]
    async fn agent_switches_are_confirmed_by_provider_and_preserve_errors_and_busy_state() {
        tokio::time::timeout(Duration::from_secs(10),async{
            let script=r#"
import sys,json
kind=sys.argv[1]
choices=[{'id':'review','name':'Review'},{'id':'code','name':'Code'},{'id':'fail','name':'Failure test'}]
def setup(current):
 if kind=='config': return {'configOptions':[{'id':'mode','name':'Agent','category':'mode','type':'select','currentValue':current,'options':[{'value':c['id'],'name':c['name']} for c in choices]}]}
 return {'modes':{'currentModeId':current,'availableModes':choices}}
def send(v):print(json.dumps(v),flush=True)
for line in sys.stdin:
 m=json.loads(line);method=m['method'];p=m.get('params',{})
 if method=='session/new':result=dict(sessionId='remote-agent',**setup('review'))
 elif method in ('session/set_mode','session/set_config_option'):
  assert p['sessionId']=='remote-agent'
  assert method==('session/set_config_option' if kind=='config' else 'session/set_mode')
  value=p['value'] if kind=='config' else p['modeId']
  if kind=='config':assert p['configId']=='mode'
  if value=='fail':
   send({'jsonrpc':'2.0','id':m['id'],'error':{'code':-32602,'message':'Agent unavailable'}});continue
  assert value=='code'
  result=setup('code') if kind=='config' else {}
 elif method=='session/prompt':
  update={'sessionUpdate':'config_option_update',**setup('review')} if kind=='config' else {'sessionUpdate':'current_mode_update','currentModeId':'review'}
  send({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':'remote-agent','update':update}})
  result={'stopReason':'end_turn'}
 else: raise AssertionError(method)
 send({'jsonrpc':'2.0','id':m['id'],'result':result})
"#;
            for kind in ["modes","config"]{
                let events=Arc::new(Mutex::new(Vec::<(String,Value)>::new()));let sink=events.clone();
                let p=Provider{id:"mock".into(),name:"Mock".into(),executable:test_python(),args:vec!["-u".into(),"-c".into(),script.into(),kind.into()],env:HashMap::new(),path_additions: Vec::new(), cwd:std::env::temp_dir().to_string_lossy().into_owned()};
                let c=Client::start_transport(&p,Arc::new(move|kind,data|sink.lock().unwrap().push((kind.into(),data)))).await.unwrap();
                let setup=c.request("session/new",json!({})).await.unwrap();
                *c.remote.lock().await="remote-agent".into();assert!(setup.is_object());
                let idle=c.turn.lock().await;assert!(c.set_agent("code").await.is_err());drop(idle);
                assert!(c.set_agent("invented").await.is_err());
                assert!(c.set_agent("fail").await.unwrap_err().contains("Agent unavailable"));
                assert_eq!(c.agent_snapshot().unwrap()["selection"]["current"],"review");
                assert_eq!(c.set_agent("code").await.unwrap()["selection"]["current"],"code");
                c.request("session/prompt",json!({"sessionId":"remote-agent"})).await.unwrap();
                assert_eq!(c.agent_snapshot().unwrap()["selection"]["current"],"review");
                assert!(events.lock().unwrap().iter().any(|(kind,data)|kind=="agent_state"&&data["selection"]["current"]=="review"));
                assert!(!events.lock().unwrap().iter().any(|(kind,_)|kind=="permission_resolved"));
                c.shutdown();
            }
        }).await.expect("mock agent selection timed out");
    }
}
