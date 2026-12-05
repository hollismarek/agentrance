import React from 'react';
import {sessionApprovals} from '../approvalState';
import {chatTitle} from '../history';
import type {Provider,Session} from '../types';
import {ProviderMark} from './ProviderMark';
export function ConversationTab({session,provider,selected,pane,canMove,onSelect,onClose,onTabDragStart,onTabDragEnd,onOpenMoveMenu}:{
 session:Session;provider?:Provider;selected:boolean;pane:number;canMove:boolean;onSelect:()=>void;onClose:()=>void;
 onTabDragStart:(id:string,pane:number)=>void;onTabDragEnd:()=>void;
 onOpenMoveMenu:(id:string,pane:number,trigger:HTMLButtonElement)=>void;
}){
 const title=chatTitle(session);
 const count=sessionApprovals(session).length;
 const label=`Waiting for approval (${count} ${count===1?'request':'requests'})`;
 return <div className={`session-tab${count?' awaiting-approval':''}`} data-tab-color={session.tabColor??undefined}>
  <button type="button" role="tab" aria-label={`${title} · ${session.provider}`} aria-haspopup={canMove?'menu':undefined} aria-selected={selected} data-session-tab={session.id}
   title={`${title} · ${session.provider}${canMove?' · Right-click or Shift+F10 for move options':''}`} className={selected?'active':''} draggable={canMove} onClick={onSelect}
   onDragStart={event=>{event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',session.id);onTabDragStart(session.id,pane)}}
   onDragEnd={onTabDragEnd}
   onContextMenu={event=>{if(canMove){event.preventDefault();onOpenMoveMenu(session.id,pane,event.currentTarget)}}}
   onKeyDown={event=>{if(canMove&&(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey)){event.preventDefault();onOpenMoveMenu(session.id,pane,event.currentTarget)}}}>
   <ProviderMark provider={provider} name={session.provider}/>
   {count>0&&<span className="tab-approval" role="img" aria-label={label} title={label}><span aria-hidden="true">! {count}</span></span>}
   <span className="tab-title">{title}</span>{!count&&session.busy&&<span className="tab-responding" role="img" aria-label="Responding" title="Responding">◌</span>}
  </button>
  <button type="button" className="session-tab-close" aria-label={`Close ${title}`} onClick={onClose}>×</button>
 </div>;
}
