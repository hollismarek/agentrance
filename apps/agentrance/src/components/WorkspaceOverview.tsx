import React,{useEffect,useRef} from 'react';
import {chatTitle} from '../history';
import type {Workspaces} from '../namedWorkspaces';
import {sessionApprovals} from '../approvalState';
import type {Session} from '../types';

function status(session:Session):{label:string;priority:number;tone?:'working'|'approval'|'error';jumpToLatest?:boolean} {
 const approvals=sessionApprovals(session).length;
 if(approvals)return {label:approvals===1?'Needs approval':`${approvals} pending approvals`,priority:0,tone:'approval'};
 if(session.resuming)return {label:'Reconnecting',priority:3,tone:'working'};
 if(session.busy||session.correcting||session.compacting||session.changingAgent||session.changingModel)
  return {label:'Working',priority:3,tone:'working'};
 if(session.resumeError)return {label:'Connection failed',priority:1,tone:'error',jumpToLatest:true};
 for(let i=session.items.length-1;i>=0;i--){
  const {kind}=session.items[i];
  if(kind==='error')return {label:'Response failed',priority:1,tone:'error',jumpToLatest:true};
  if(kind==='disconnected')return {label:'Connection lost',priority:1,tone:'error',jumpToLatest:true};
  if(kind==='connection_started'||kind==='identity'||kind==='user'||kind==='session_closed')break;
 }
 if(session.replyReady)return {label:'Reply ready',priority:2,jumpToLatest:true};
 return session.live?{label:'Connected',priority:4}:{label:'Saved history',priority:5};
}

export function WorkspaceOverview({workspaces,sessions,onOpen,onClose}:{
 workspaces:Workspaces;sessions:Session[];
 onOpen:(id:string,jumpToLatest:boolean)=>void;onClose:()=>void;
}){
 const panel=useRef<HTMLDivElement>(null);
 const close=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null;
  close.current?.focus();
  return()=>{if(previous?.isConnected)previous.focus()};
 },[]);
 const byId=new Map(sessions.map(session=>[session.id,session]));
 const rows=workspaces.entries.flatMap(workspace=>workspace.layout.groups.flatMap(group=>group.flatMap(id=>{
  const session=byId.get(id);
  return session?[{workspace:workspace.name,session,...status(session)}]:[];
 }))).sort((a,b)=>a.priority-b.priority);
 const connected=rows.filter(row=>row.session.live||row.session.resuming);
 const disconnected=rows.filter(row=>!row.session.live&&!row.session.resuming);
 function list(entries:typeof rows){
  return <ul>{entries.map(row=><li key={row.session.id} data-disconnected={!row.session.live||undefined}>
   <button type="button" onClick={()=>onOpen(row.session.id,!!row.jumpToLatest)}>
    <span className="overview-chat"><strong>{chatTitle(row.session)}</strong><small>{row.workspace} · {row.session.provider}</small></span>
    <span className="overview-status" data-tone={row.tone}>{row.label}</span>
   </button>
  </li>)}</ul>;
 }
 return <div className="overlay help-overlay" onClick={event=>{if(event.target===event.currentTarget)onClose()}}>
  <div className="history-dialog workspace-overview" ref={panel} role="dialog" aria-modal="true" aria-labelledby="workspace-overview-title"
   onKeyDown={event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose()}
    if(event.key!=='Tab')return;
    const buttons=Array.from(panel.current?.querySelectorAll<HTMLElement>('button, summary')??[])
      .filter(control=>control.tagName==='SUMMARY'||!control.closest('details:not([open])'));
    if(event.shiftKey&&document.activeElement===buttons[0]){event.preventDefault();buttons.at(-1)?.focus()}
    else if(!event.shiftKey&&document.activeElement===buttons.at(-1)){event.preventDefault();buttons[0]?.focus()}
   }}>
   <div className="help-heading"><h2 id="workspace-overview-title">Workspace overview</h2><button type="button" ref={close} onClick={onClose}>Close</button></div>
   {connected.length?list(connected):<p>{disconnected.length?'No connected conversations.':'No open conversations.'}</p>}
   {!!disconnected.length&&<details>
    <summary>Disconnected conversations ({disconnected.length})</summary>
    {list(disconnected)}
   </details>}
  </div>
 </div>;
}
