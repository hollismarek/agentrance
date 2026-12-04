import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {activityKinds, commandText, elapsed, operationOutput, reduceActivity, type ActivityEvent} from './activity';
import type {ChatTurn} from './conversation';
import {formatCredits,formatTokens} from './turnUsage';
import {PermissionDetails} from './components/PermissionDetails';
const labels: Record<string,string> = {pending:'Pending', running:'Running', awaiting:'Awaiting approval', completed:'Completed', failed:'Failed', interrupted:'No final result', declined:'Declined'};
export function ActivityPanel({events, live, provider, onPermission, agentControl, turns=[]}: {
  turns?:ChatTurn[];
  events: ActivityEvent[]; live: boolean; provider: string; agentControl?: React.ReactNode;
  onPermission: (request: any, option: string | null) => Promise<void>;
}) {
  const scrollBody=useRef<HTMLDivElement>(null);
  const followLatest=useRef(true);
  const [open, setOpen] = useState(false);
  const [expanded,setExpanded]=useState(false);
  const [now, setNow] = useState(Date.now());
  const [sending, setSending] = useState<string[]>([]);
  const [error, setError] = useState('');
  const activity = useMemo(() => events.filter(e => activityKinds.has(e?.kind)), [events]);
  const operations = useMemo(() => reduceActivity(activity, live), [activity, live]);
  const usage = useMemo(() => {
    let prompt = 0;
    return turns.flatMap(turn => {
      if(turn.question!==null)prompt++;
      return turn.usage||turn.kiroCredits!==undefined?[{turn,prompt}]:[];
    });
  }, [turns]);
  const awaiting = operations.reduce((n, op) => n + op.approvals.filter(a => !a.decision && !a.expired).length, 0);
  const running = operations.filter(op => op.status === 'running').length;
  function latest(){
    followLatest.current=true;
    const body=scrollBody.current;
    if(body)body.scrollTop=body.scrollHeight;
  }
  useLayoutEffect(()=>{
    if(open&&followLatest.current)latest();
  },[activity,open,expanded,usage]);
  // Active approvals are presented outside the collapsible inspector.
  useEffect(() => {
    if (!open || !operations.some(op => op.started !== undefined && ['running','awaiting','pending'].includes(op.status))) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [open, operations]);
  async function decide(request: any, option: string | null) {
    const key = JSON.stringify(request);
    setSending(a => [...a, key]);setError('');
    try {await onPermission(request, option)} catch (e) {setError(String(e))}
    finally {setSending(a => a.filter(x => x !== key))}
  }
  return <section className={`activity-panel${open&&expanded?' activity-expanded':''}`} aria-label={`${provider} activity inspector`}>
    <div className="activity-toolbar"><button className="activity-toggle" aria-expanded={open} onClick={() => {followLatest.current=true;setExpanded(false);setOpen(!open)}}>
      <span>{open ? '▾' : '▸'} Activity <span className="activity-count">{operations.length}</span></span>
      <span>{awaiting > 0 && <span className="status awaiting">{awaiting} awaiting approval</span>} {running > 0 && <span className="status running">{running} running</span>}</span>
    </button>{open&&<><button className="activity-size" aria-pressed={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?'Shrink activity':'Expand activity'}</button><button className="activity-latest" onClick={latest}>Latest activity ↓</button></>}{agentControl}</div>
    {open && <div className="activity-body" ref={scrollBody} onScroll={e=>{
      const body=e.currentTarget;
      followLatest.current=body.scrollHeight-body.clientHeight-body.scrollTop<=8;
    }}>
      {error && <p role="alert" className="error">{error}</p>}
      {!operations.length&&!usage.length && <p className="muted">No activity reported yet.</p>}
      {operations.map(op => {
        const output = operationOutput(op);const command = commandText(op);
        return <details className={`operation ${op.status}`} key={op.id}>
          <summary><span className={`status ${op.status}`}>{labels[op.status]}</span><strong>{op.title}</strong><small>{elapsed(op, now)}</small></summary>
          <div className="operation-body">
            <small>{op.kind || 'Tool'} · {op.id} · {provider}</small>
            {command ? <><h4>Reported command</h4><pre>{command}</pre></> : op.kind === 'execute' && <p className="muted">Command not exposed by provider.</p>}
            <h4>Output</h4>
            {output.stdout !== undefined && <><h5>stdout</h5><pre>{output.stdout || '(empty)'}</pre></>}
            {output.stderr !== undefined && <><h5>stderr</h5><pre>{output.stderr || '(empty)'}</pre></>}
            {output.text && <><h5>Tool output · stream not identified by provider</h5><pre>{output.text}</pre></>}
            {output.stdout === undefined && output.stderr === undefined && <p className="muted">Raw stdout/stderr not exposed by provider.</p>}
            {!output.text && output.raw == null && <p className="muted">No output reported{['running','pending','awaiting'].includes(op.status) ? ' yet' : ''}.</p>}
            {output.terminals.length > 0 && <p className="muted">Provider referenced terminal {output.terminals.join(', ')}. Terminal output is unavailable; Agentrance does not offer a terminal execution capability.</p>}
            <small>Exit code: {output.exitCode ?? 'not reported'} · {elapsed(op, now)}</small>
            {op.approvals.filter(a=>a.decision||a.expired).map((a, i) => <div className="approval-record" key={i}>
              <h4>{a.decision ? 'Permission decision' : a.expired ? 'Past permission request' : 'Permission required'}</h4>
              <PermissionDetails params={a.params} provider={provider}/>
              {a.decision ? <p>{a.decision.optionName || (a.decision.option == null ? 'Denied / cancelled' : a.decision.option)}{a.decision.optionKind ? ` (${a.decision.optionKind})` : ''} · sent to provider</p> : a.expired ? <p className="muted">Request is no longer active.</p> : <div className="approval-buttons">{(a.params.options || []).map((o: any) => <button key={o.optionId} disabled={sending.includes(JSON.stringify(a.request))} onClick={() => decide(a.request,o.optionId)}>{o.name}<small>{o.kind}</small></button>)}<button disabled={sending.includes(JSON.stringify(a.request))} onClick={() => decide(a.request,null)}>Deny</button></div>}
            </div>)}
            <details><summary>Provider details and update history ({op.updates.length})</summary>
              {op.updates.map((u,i) => <div key={i}><small>{u.at ? new Date(u.at).toLocaleTimeString() : 'Timestamp unavailable'} · {u.kind}</small><pre>{JSON.stringify(u.data,null,2)}</pre></div>)}
            </details>
          </div>
        </details>;
      })}
      {!!usage.length&&<details className="operation">
        <summary><strong>Reported prompt usage</strong></summary>
        <div className="operation-body">
          <p className="muted">Reported token counts may cover the prompt or the whole session.</p>
          <ul>{usage.map(({turn,prompt})=><li key={turn.key}>
            <strong>Prompt {prompt}</strong> · {[
              turn.kiroCredits!==undefined&&`${formatCredits(turn.kiroCredits)} Kiro credits`,
              turn.usage?.inputTokens!==undefined&&`${formatTokens(turn.usage.inputTokens)} input tokens`,
              turn.usage?.outputTokens!==undefined&&`${formatTokens(turn.usage.outputTokens)} output tokens`,
              turn.usage?.totalTokens!==undefined&&`${formatTokens(turn.usage.totalTokens)} total tokens`,
            ].filter(Boolean).join(' · ')}
          </li>)}</ul>
        </div>
      </details>}
    </div>}
  </section>;
}
