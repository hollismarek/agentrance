import {useCallback, useEffect, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {startupErrors,reportSendFailure} from './comparisonErrors';
import {comparisonUnavailable} from './compareTargets';
import {chatTitle} from './history';
import type {Attachment} from './attachments';
import type {ActivityEvent} from './activity';
import {approvalEventKinds,pendingApprovals} from './approvalState';
import {appendLiveEvents,mergeEvents,connectionIsLive} from './sessionEvents';
import type {Provider, SavedSession, Session, TabColor} from './types';
export type SessionStartup={id?:string};
export function useSessions(onError: (message:string|string[]) => void, timeoutMinutes=30) {
  const [sessions,setSessions] = useState<Session[]>([]);
  const [past,setPast] = useState<SavedSession[]>([]);
  const [starting,setStarting] = useState(false);
  const switching = useRef(new Set<string>());
  const deleted = useRef(new Set<string>());
  const reconnecting = useRef(new Set<string>());
  const earlyEvents = useRef(new Map<string, ActivityEvent[]>());
  const pendingAcceptance=useRef(new Map<string,{id:string;accepted:()=>void}>());
  const activeSubmissions=useRef(new Map<string,string>());
  const corrections=useRef(new Map<string,string>());
  function accept(submissionId:string,id:string){
    const pending=pendingAcceptance.current.get(submissionId);
    if(!pending||pending.id!==id||deleted.current.has(id))return;
    pendingAcceptance.current.delete(submissionId);pending.accepted();
    return true;
  }
  const listenersReady = useRef<Promise<unknown>>(Promise.resolve());
  const refresh = useCallback(() => invoke<SavedSession[]>('history').then(rows => {
    const current=rows.filter(s => !deleted.current.has(s.id));
    setPast(current.filter(s=>s.keepInHistory!==false));
    setSessions(all => all.map(s => {const metadata=current.find(row => row.id===s.id);return metadata?{...s,...metadata}:s}));
  }).catch(e => onError(String(e))),[onError]);
  useEffect(() => {
    refresh();
    const deltas = new Map<string, ActivityEvent[]>();
    let deltaTimer: ReturnType<typeof setTimeout> | undefined;
    function flushDeltas(){
      clearTimeout(deltaTimer);
      deltaTimer=undefined;
      if(!deltas.size)return;
      const batch=new Map(deltas);
      deltas.clear();
      setSessions(all=>all.map(s=>{
        const events=batch.get(s.id);
        return events?{...s,items:appendLiveEvents(s.items,events)}:s;
      }));
    }
    const subscription = listen<ActivityEvent & {session:string}>('agent-event',({payload:e}) => {
      if(deleted.current.has(e.session))return;
      if(e.kind==='user')void refresh();
      // session/new may emit identity/activity before the invocation returns.
      const buffered = earlyEvents.current.get(e.session);
      if (buffered) buffered.push(e);
      if(e.kind==='delta'){
        if(buffered)return;
        const events=deltas.get(e.session)??[];
        if(!events.length)deltas.set(e.session,events);
        events.push(e);
        if(events.length>=256)flushDeltas();
        else deltaTimer??=setTimeout(flushDeltas,16);
        return;
      }
      flushDeltas();
      setSessions(all=>all.map(s=>{
        if(s.id!==e.session)return s;
        const items=appendLiveEvents(s.items,[e]);
        const live=['disconnected','session_closed'].includes(e.kind)?false:s.live;
        const ended=['done','disconnected','session_closed'].includes(e.kind);
        const finishedReply=e.kind==='done'&&typeof e.data?.stopReason==='string'&&e.data.stopReason!=='cancelled';
        const replyReady=finishedReply?true:e.kind==='user'?false:s.replyReady;
        return {...s,items,live,replyReady,busy:ended?false:s.busy,canCorrect:ended?false:s.canCorrect,
          approvals:approvalEventKinds.has(e.kind)?pendingApprovals(items,live):s.approvals,
          identity:e.kind==='identity'?e.data:s.identity};
      }));
    });
    const errors = listen<string>('history-error',({payload}) => onError(payload));
    const accepted=listen<{id:string;submissionId:string}>('prompt-accepted',({payload:{id,submissionId}})=>{
      if(!accept(submissionId,id))return;
      activeSubmissions.current.set(id,submissionId);
      if(corrections.current.get(id)===submissionId)corrections.current.delete(id);
      setSessions(all=>all.map(s=>s.id===id?{...s,busy:true,canCorrect:true,correcting:false}:s));
    });
    listenersReady.current = Promise.all([subscription,errors,accepted]);
    listenersReady.current.catch(e => onError(String(e)));
    return () => {flushDeltas();subscription.then(f => f()).catch(()=>{});errors.then(f => f()).catch(()=>{});accepted.then(f=>f()).catch(()=>{})};
  },[refresh,onError]);
  async function fresh(provider:Provider,attempt?:SessionStartup) {
    await listenersReady.current;
    // History replay fills the startup gap; events arriving during replay are
    // buffered by session id and deduplicated using persisted sequence numbers.
    const id = attempt?.id ?? await invoke<string>('new_session',{provider});
    if(attempt)attempt.id=id;
    await loadConnected(id,provider);
    return id;
  }
  async function loadConnected(id:string,provider:Provider,title?:string|null){
    const buffered:ActivityEvent[]=[];
    earlyEvents.current.set(id,buffered);
    try {
      const items = await invoke<ActivityEvent[]>('messages',{id});
      const events=mergeEvents(items,buffered);
      setSessions(all=>{
        const current=all.find(session=>session.id===id);
        const merged=current?mergeEvents(events,current.items):events;
        const live=connectionIsLive(merged);
        const approvals=pendingApprovals(merged,live);
        const metadata={id,provider:provider.name,cwd:provider.cwd,items:merged,busy:false,
          live,approvals,providerId:provider.id,canResume:true,...(title?{title}:{})};
        if(current)return all.map(session=>session.id===id?{...session,items:merged,live,approvals}:session);
        return [...all,metadata];
      });
    } finally {earlyEvents.current.delete(id)}
    void refresh();
  }
  async function openProviderSession(provider:Provider,remoteId:string,title:string|null,onOpened:(ids:string[],cwd:string)=>void){
    await listenersReady.current;
    const {id,cwd}=await invoke<{id:string;cwd:string}>('open_provider_session',{provider,remoteId,title});
    await loadConnected(id,{...provider,cwd},title);
    onOpened([id],cwd);
    return cwd;
  }
  async function start(provider:Provider,onOpened:(ids:string[])=>void,attempt?:SessionStartup) {
    setStarting(true);
    try{onOpened([await fresh(provider,attempt)])}finally{setStarting(false)}
  }
  async function send(ids:string[],text:string,attachments:Attachment[]=[],labels:Record<string,string>={},errors:string[]=[],onAccepted?:(id:string)=>void,interrupt=false) {
    if (!text.trim()&&!attachments.length) return [];
    return Promise.all(ids.map(async id => {
      if(corrections.current.has(id))return false;
      const submissionId=crypto.randomUUID();
      if(interrupt)corrections.current.set(id,submissionId);
      else activeSubmissions.current.set(id,submissionId);
      setSessions(all=>all.map(s=>s.id!==id?s:interrupt?{...s,correcting:true}:{...s,busy:true,canCorrect:false}));
      pendingAcceptance.current.set(submissionId,{id,accepted:()=>onAccepted?.(id)});
      try {
        await listenersReady.current;
        await invoke('prompt',{id,text,attachments,submissionId,timeoutMinutes,...(interrupt?{interrupt:true}:{})});
        accept(submissionId,id);
        return true;
      } catch(e) {
        reportSendFailure(errors,labels[id],e,onError);
        if(activeSubmissions.current.get(id)===submissionId)
          setSessions(all=>all.map(s=>s.id===id?{...s,busy:false,canCorrect:false}:s));
        return false;
      } finally {
        pendingAcceptance.current.delete(submissionId);
        if(activeSubmissions.current.get(id)===submissionId)activeSubmissions.current.delete(id);
        if(corrections.current.get(id)===submissionId){
          corrections.current.delete(id);
          setSessions(all=>all.map(s=>s.id===id?{...s,correcting:false}:s));
        }
      }
    }));
  }
  async function compactKiro(id:string) {
    if(switching.current.has(id))return;
    switching.current.add(id);
    setSessions(all=>all.map(s=>s.id===id?{...s,compacting:true}:s));
    try{await invoke('compact_kiro',{id})}
    catch(error){onError(String(error))}
    finally{
      switching.current.delete(id);
      setSessions(all=>all.map(s=>s.id===id?{...s,compacting:false}:s));
    }
  }
  async function compare(providers:Provider[],question:string,attachments:Attachment[],onOpened:(ids:string[])=>void) {
    if((!question.trim()&&!attachments.length) || !providers.length) return;
    setStarting(true);
    let results:PromiseSettledResult<string>[];
    try {
      results=await Promise.allSettled(providers.map(provider=>fresh(provider)));
    } finally {setStarting(false)}
    const ids=results.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
    const errors=startupErrors(results,providers);
    if(errors.length)onError([...errors]);
    const labels=Object.fromEntries(results.flatMap((r,i)=>r.status==='fulfilled'?[[r.value,providers[i].name]]:[]));
    if(ids.length)onOpened(ids);
    await send(ids,question,attachments,labels,errors);
  }
  async function open(saved:SavedSession,onOpened:(ids:string[])=>void) {
    try {
      if(!sessions.some(x => x.id === saved.id)) {
        const items=await invoke<ActivityEvent[]>('messages',{id:saved.id});
        setSessions(a => deleted.current.has(saved.id) || a.some(s => s.id === saved.id) ? a : [...a,{...saved,items,busy:false,live:false}]);
      }
      if(!deleted.current.has(saved.id))onOpened([saved.id]);
    } catch(e){onError(String(e))}
  }
  async function compareExisting(ids:string[],question:string,attachments:Attachment[]) {
    const labels:Record<string,string>={};
    const errors:string[]=[];
    const available:string[]=[];
    for(const id of new Set(ids)){
      const session=sessions.find(candidate=>candidate.id===id);
      if(!session||deleted.current.has(id)){
        errors.push('A selected conversation is no longer open.');
        continue;
      }
      labels[id]=`${chatTitle(session)} · ${session.provider}`;
      const unavailable=comparisonUnavailable(session);
      if(unavailable)errors.push(`${labels[id]}: ${unavailable}`);
      else available.push(id);
    }
    if(errors.length)onError([...errors]);
    await send(available,question,attachments,labels,errors);
  }
  async function restore(ids:string[],draftIds:string[]=[]):Promise<string[]> {
    if(!ids.length)return [];
    const history=await invoke<SavedSession[]>('history');
    const rows=history.filter(s=>ids.includes(s.id)&&(s.keepInHistory!==false||draftIds.includes(s.id))&&!deleted.current.has(s.id));
    const restored=await Promise.all(rows.map(async saved=>({...saved,
      items:await invoke<ActivityEvent[]>('messages',{id:saved.id}),busy:false,live:false})));
    setSessions(all=>[...all,...restored.filter(s=>!deleted.current.has(s.id)&&!all.some(existing=>existing.id===s.id))]);
    return restored.filter(s=>!deleted.current.has(s.id)).map(s=>s.id);
  }
  async function resume(saved:SavedSession,provider:Provider,replaceLive=false) {
    if(reconnecting.current.has(saved.id))return;
    reconnecting.current.add(saved.id);
    setSessions(a => a.map(s => s.id===saved.id ? {...s,resuming:true,resumeError:undefined} : s));
    try {
      await listenersReady.current;
      await invoke('resume_session',{id:saved.id,provider,...(replaceLive?{replaceLive}: {})});
      const items=await invoke<ActivityEvent[]>('messages',{id:saved.id});
      setSessions(all=>all.map(s=>{
        if(s.id!==saved.id)return s;
        const merged=mergeEvents(items,s.items);
        const live=connectionIsLive(merged);
        return {...s,items:merged,live,approvals:pendingApprovals(merged,live),canResume:true,resuming:false};
      }));
      void refresh();
    }catch(e){setSessions(a => a.map(s => s.id===saved.id ? {...s,resuming:false,resumeError:String(e)} : s))}
    finally{reconnecting.current.delete(saved.id)}
  }
  async function close(id:string) {
    try {
      await invoke('close_session',{id});
      setSessions(a => a.filter(s => s.id !== id));
    } catch(e){onError(String(e))}
  }
  async function rename(id:string,title:string){
    await invoke('rename_session',{id,title});await refresh();
  }
  async function setTabColor(id:string,color:TabColor|null){
    try{
      await invoke('set_session_tab_color',{id,color});
      setPast(all=>all.map(session=>session.id===id?{...session,tabColor:color}:session));
      setSessions(all=>all.map(session=>session.id===id?{...session,tabColor:color}:session));
    }catch(error){onError(String(error))}
  }
  async function remove(id:string){
    await invoke('delete_session',{id});
    deleted.current.add(id);
    setSessions(a=>a.filter(s=>s.id!==id));setPast(a=>a.filter(s=>s.id!==id));
    await refresh();
  }
  async function setAgent(id:string,agentId:string){
    if(switching.current.has(id))return;
    switching.current.add(id);
    setSessions(a=>a.map(s=>s.id===id?{...s,changingAgent:true}:s));
    try{await invoke('set_agent',{id,agentId})}catch(e){onError(String(e))}
    finally{switching.current.delete(id);setSessions(a=>a.map(s=>s.id===id?{...s,changingAgent:false}:s))}
  }
  async function setModel(id:string,modelId:string){
    if(switching.current.has(id))return;
    switching.current.add(id);setSessions(a=>a.map(s=>s.id===id?{...s,changingModel:true}:s));
    try{await invoke('set_model',{id,modelId})}catch(e){onError(String(e))}
    finally{switching.current.delete(id);setSessions(a=>a.map(s=>s.id===id?{...s,changingModel:false}:s))}
  }
  async function cancel(id:string) {try{await invoke('cancel',{id})}catch(e){onError(String(e))}}
  const markReplySeen=useCallback((id:string)=>{
    setSessions(all=>all.some(s=>s.id===id&&s.replyReady)
      ?all.map(s=>s.id===id?{...s,replyReady:false}:s)
      :all);
  },[]);
  return {sessions,past,markReplySeen,starting,start,send,compactKiro,compare,compareExisting,open,openProviderSession,restore,close,cancel,resume,rename,remove,setTabColor,setAgent,setModel};
}
