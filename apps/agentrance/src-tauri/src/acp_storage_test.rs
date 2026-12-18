use super::*;
use agentrance_acp::{acp::{Client, EventSink}, AgentPreferences};
use std::time::Duration;
    fn test_python() -> String {
        if let Ok(path)=std::env::var("AGENTRANCE_TEST_PYTHON") { return path; }
        for name in ["python3","python"] {
            if std::process::Command::new(name).args(["-c","import sys; sys.exit(0 if sys.version_info.major == 3 else 1)"]).status().is_ok_and(|s|s.success()) { return name.into(); }
        }
        panic!("Install Python 3 or set AGENTRANCE_TEST_PYTHON to its absolute executable path");
    }
    #[tokio::test]
    async fn model_selection_uses_its_own_config_and_tracks_dependent_provider_updates() {
        tokio::time::timeout(Duration::from_secs(10),async{
            let script=r#"
import sys,json
model='auto'
agent='plan'
restoring=False
def config():return [{'id':'model','category':'model','type':'select','currentValue':model,'options':[{'value':'auto','name':'Auto'},{'value':'sonnet','name':'Claude Sonnet'},{'value':'unavailable','name':'Unavailable'}]}]
def send(v):print(json.dumps(v),flush=True)
for line in sys.stdin:
 m=json.loads(line);p=m.get('params',{});method=m['method']
 if method in ('session/new','session/resume'):
  restoring=method=='session/resume'
  if restoring: assert p['sessionId']=='r'
  result={'sessionId':'r','modes':{'currentModeId':agent,'availableModes':[{'id':'plan','name':'Plan'},{'id':'code','name':'Code'}]},'configOptions':config()}
 elif method=='session/set_config_option':
  assert p['sessionId']=='r' and p['configId']=='model'
  if p['value']=='unavailable':
   send({'jsonrpc':'2.0','id':m['id'],'error':{'code':-32602,'message':'Model unavailable'}});continue
  assert p['value']=='sonnet' and (not restoring or agent=='code');model='sonnet';result={'configOptions':config()}
 elif method=='session/set_mode':
  assert p['modeId']=='code';agent='code';model='auto'
  send({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':'r','update':{'sessionUpdate':'config_option_update','configOptions':config()}}})
  result={}
 elif method=='session/prompt':
  model='sonnet'
  send({'jsonrpc':'2.0','method':'session/update','params':{'sessionId':'r','update':{'sessionUpdate':'config_option_update','configOptions':config()}}})
  result={'stopReason':'end_turn'}
 else:raise AssertionError(method)
 send({'jsonrpc':'2.0','id':m['id'],'result':result})
"#;
            let p=Provider{id:"mock".into(),name:"Mock".into(),executable:test_python(),args:vec!["-u".into(),"-c".into(),script.into()],env:HashMap::new(),path_additions: Vec::new(), cwd:std::env::temp_dir().to_string_lossy().into_owned()};
            let db = Connection::open_in_memory().unwrap();
            storage::initialize(&db).unwrap();
            db.execute("INSERT INTO sessions(id,provider,cwd) VALUES('local','Mock','/tmp')", []).unwrap();
            let db = Arc::new(Mutex::new(db));
            let event_db = db.clone();
            let emit: EventSink = Arc::new(move |kind, snapshot| {
                if kind == "agent_state_live" {
                    storage::record_activity(&event_db.lock().unwrap(), "local", "agent_state", &snapshot, 0, true).unwrap();
                }
            });
            let c=Client::start_transport(&p,emit.clone()).await.unwrap();
            c.request("session/new",json!({})).await.unwrap();*c.remote.lock().await="r".into();
            c.enable_live_selections();
            assert!(c.set_model("plan").await.is_err());
            assert!(c.set_model("unavailable").await.unwrap_err().contains("Model unavailable"));
            assert_eq!(c.agent_snapshot().unwrap()["model"]["current"],"auto");
            let snapshot=c.set_model("sonnet").await.unwrap();assert_eq!(snapshot["model"]["current"],"sonnet");assert_eq!(snapshot["selection"]["current"],"plan");
            let snapshot=c.set_agent("code").await.unwrap();assert_eq!(snapshot["model"]["current"],"auto");assert_eq!(snapshot["selection"]["current"],"code");
            let saved = || storage::agent_preferences(&db.lock().unwrap(), "local").unwrap();
            assert_eq!(saved().agent.as_deref(), Some("code"));
            assert_eq!(saved().model.as_deref(), Some("auto"));
            c.request("session/prompt", json!({"sessionId":"r","prompt":[]})).await.unwrap();
            let preferences = saved();
            assert_eq!(preferences.agent.as_deref(), Some("code"));
            assert_eq!(preferences.model.as_deref(), Some("sonnet"));
            let idle=c.turn.lock().await;assert!(c.set_model("sonnet").await.is_err());drop(idle);c.shutdown();
            let resumed=Client::start_transport(&p,emit).await.unwrap();
            resumed.restore(&json!({"agentCapabilities":{"sessionCapabilities":{"resume":{}}}}),"r",&p.cwd).await.unwrap();
            assert_eq!(saved(), preferences);
            assert!(resumed.restore_preferences(&preferences).await.is_empty());
            let state=resumed.agent_snapshot().unwrap();
            assert_eq!(AgentPreferences::from_snapshot(&state),preferences);
            let warnings=resumed.restore_preferences(&AgentPreferences{agent:None,model:Some("unavailable".into())}).await;
            assert_eq!(warnings.len(),1);
            assert!(warnings[0].contains("Model unavailable"));
            assert_eq!(saved(), preferences);
            resumed.shutdown();
        }).await.expect("model selection timed out");
    }
