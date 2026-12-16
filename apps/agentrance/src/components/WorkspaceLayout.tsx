import React, {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {pendingReadCount} from '../attachmentReads';
import {invoke} from '@tauri-apps/api/core';
import {resumeProvider} from '../providers';
import type {Provider} from '../types';
import type {useSessions} from '../useSessions';
import {initialWorkspace,workspaceReducer,paneCount} from '../workspace';
import {editDraft,clearRecordedDraft,outstandingAttachments,setAttachments,type Drafts} from '../drafts';
import {chatTitle} from '../history';
import {SessionPane,type ConversationFindRequest} from './SessionPane';
import type {ProjectFileLocation} from './ProjectFileView';
import {Composer} from './Composer';
import {CompactContextButton,ContextMeter} from './ContextControls';
import {ErrorBoundary} from './ErrorBoundary';
import type {TranscriptPositions} from '../useTranscriptScroll';
import {ConversationTab} from './ConversationTab';

import type {ProjectBrowserState} from './ProjectBrowserDialog';

const ProjectBrowser=React.lazy(()=>import('./ProjectBrowserDialog'));
const stackedPaneMinimum=360;
const dividerSize=7;

export function WorkspaceLayout({workspaceId='default',projectTab,workspace,dispatch,desk,providers,drafts,setDrafts,onHelp,findRequest,onFindHandled,onOpenFile,canMarkReplySeen,overviewJump,onOverviewJumpHandled}:{
  workspaceId?:string;
  projectTab?:{id:string;revision:number;projects:string[];state?:ProjectBrowserState;
    onChange:(state:ProjectBrowserState)=>void;onScrollPositionChange:()=>void;onClose:()=>void};
  onOpenFile?:(location:ProjectFileLocation,project:string)=>void;
  workspace:typeof initialWorkspace;
  dispatch:React.Dispatch<Parameters<typeof workspaceReducer>[1]>;
  desk:ReturnType<typeof useSessions>;
  providers:Provider[];
  drafts:Drafts;
  setDrafts:React.Dispatch<React.SetStateAction<Drafts>>;
  onHelp:(id:string,topic?:'connection'|'usage')=>void;
  canMarkReplySeen?:boolean;
  overviewJump?:string|null;onOverviewJumpHandled?:()=>void;
  findRequest?:ConversationFindRequest|null;onFindHandled?:()=>void;
}) {
  const [fileLoading,setFileLoading]=useState<Record<string,number>>({});
  const scrollPositions=useRef<TranscriptPositions>(new Map());
  useEffect(()=>{for(const id of scrollPositions.current.keys())if(!desk.sessions.some(s=>s.id===id))scrollPositions.current.delete(id)},[desk.sessions]);
  const [maximized,setMaximized]=useState(false);
  const count=paneCount(workspace.mode);
  const [dropTargetPane,setDropTargetPane]=useState<number|null>(null);
  const [moveMenu,setMoveMenu]=useState<{id:string;pane:number;trigger:HTMLButtonElement;left:number;top:number}|null>(null);
  const tabDrag=useRef<{id:string;pointer:number;x:number;y:number;moving:boolean}|null>(null);
  const suppressTabClick=useRef(false);
  const moveMenuRef=useRef<HTMLDivElement>(null);
  const firstMoveOption=useRef<HTMLButtonElement>(null);
  const focusedPane=maximized?workspace.focus:null;
  useEffect(()=>setMaximized(false),[workspaceId,workspace.mode]);
  useLayoutEffect(()=>{if(moveMenu)firstMoveOption.current?.focus()},[moveMenu]);
  useEffect(()=>{
    if(!moveMenu)return;
    const dismiss=(event:MouseEvent)=>{
      if(!moveMenuRef.current?.contains(event.target as Node)&&!moveMenu.trigger.contains(event.target as Node))setMoveMenu(null);
    };
    const escape=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();setMoveMenu(null);moveMenu.trigger.focus()}
    };
    document.addEventListener('mousedown',dismiss);
    document.addEventListener('keydown',escape);
    return ()=>{document.removeEventListener('mousedown',dismiss);document.removeEventListener('keydown',escape)};
  },[moveMenu]);
  useEffect(()=>setMoveMenu(null),[workspaceId,workspace.mode]);
  useEffect(()=>{
    if(moveMenu&&(!workspace.groups.some(group=>group.includes(moveMenu.id))||(moveMenu.id!==projectTab?.id&&!desk.sessions.some(session=>session.id===moveMenu.id))))setMoveMenu(null);
  },[moveMenu,workspace.groups,desk.sessions,projectTab?.id]);
  const paneIndices=Array.from({length:count},(_,i)=>i).filter(p=>focusedPane===null||p===focusedPane);
  const [ratios,setRatios]=useState<Record<string,number>>({});
  const preferredRatio=ratios[workspaceId]??50;
  const setRatio=(ratio:number)=>setRatios(all=>({...all,[workspaceId]:ratio}));
  const [workspaceHeight,setWorkspaceHeight]=useState(0);
  const splitRef=useRef<HTMLDivElement>(null);
  const stacked=workspace.mode==='rows'&&focusedPane===null;
  function openMoveMenu(id:string,pane:number,trigger:HTMLButtonElement){
    const rect=trigger.getBoundingClientRect();
    const width=150,height=Math.max(1,count-1)*34+8;
    setMoveMenu({id,pane,trigger,left:Math.max(8,Math.min(rect.left,window.innerWidth-width-8)),top:Math.max(8,Math.min(rect.bottom,window.innerHeight-height-8))});
  }
  function moveTab(id:string,pane:number){
    if(!workspace.groups.some(group=>group.includes(id))||pane<0||pane>=count)return;
    dispatch({type:'move',id,pane});
    setMaximized(false);
    setMoveMenu(null);
    requestAnimationFrame(()=>Array.from(document.querySelectorAll<HTMLButtonElement>('[data-session-tab]')).find(tab=>tab.dataset.sessionTab===id)?.focus());
  }
  function cancelTabDrag(){
    const drag=tabDrag.current;
    tabDrag.current=null;
    const frame=splitRef.current;
    if(drag&&frame?.hasPointerCapture?.(drag.pointer))frame.releasePointerCapture(drag.pointer);
    setDropTargetPane(null);
  }
  useEffect(()=>{
    window.addEventListener('blur',cancelTabDrag);
    return ()=>window.removeEventListener('blur',cancelTabDrag);
  },[]);
  useEffect(()=>{cancelTabDrag()},[workspaceId,workspace.mode,maximized]);
  function startTabDrag(event:React.PointerEvent<HTMLDivElement>){
    suppressTabClick.current=false;
    if(event.button!==0||event.pointerType==='touch'||tabDrag.current)return;
    const tab=(event.target as Element).closest<HTMLElement>('[data-tab-movable]');
    if(!tab?.dataset.sessionTab)return;
    tabDrag.current={id:tab.dataset.sessionTab,pointer:event.pointerId,x:event.clientX,y:event.clientY,moving:false};
  }
  function tabDestination(event:React.PointerEvent<HTMLDivElement>,id:string){
    const pane=document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>('[data-workspace-pane]');
    if(!pane||!event.currentTarget.contains(pane))return null;
    const target=Number(pane.dataset.workspacePane);
    const source=workspace.groups.findIndex(group=>group.includes(id));
    return source>=0&&target>=0&&target<count&&target!==source?target:null;
  }
  function trackTabDrag(event:React.PointerEvent<HTMLDivElement>){
    const drag=tabDrag.current;
    if(!drag||event.pointerId!==drag.pointer)return;
    if((event.buttons&1)===0){cancelTabDrag();return}
    if(!drag.moving){
      if(Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6)return;
      drag.moving=true;
      suppressTabClick.current=true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    setDropTargetPane(tabDestination(event,drag.id));
  }
  function finishTabDrag(event:React.PointerEvent<HTMLDivElement>){
    const drag=tabDrag.current;
    if(!drag||event.pointerId!==drag.pointer)return;
    const destination=drag.moving?tabDestination(event,drag.id):null;
    cancelTabDrag();
    if(destination!==null)moveTab(drag.id,destination);
  }
  useEffect(()=>{
    const frame=splitRef.current;
    if(!stacked||!frame)return;
    const measure=()=>setWorkspaceHeight(frame.clientHeight);
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(frame);
    return ()=>observer.disconnect();
  },[stacked]);
  const minimum=stacked?Math.max(25,Math.min(50,Math.ceil(100*stackedPaneMinimum/Math.max(1,workspaceHeight-dividerSize)))):25;
  const maximum=100-minimum;
  const clampRatio=(value:number)=>Math.max(minimum,Math.min(maximum,value));
  const ratio=clampRatio(preferredRatio);
  const canResize=minimum<maximum;
  function resize(e:React.PointerEvent<HTMLDivElement>){
    const frame=splitRef.current;
    if(!frame||!canResize)return;
    const rect=frame.getBoundingClientRect();
    const position=stacked?e.clientY-rect.top+frame.scrollTop:e.clientX-rect.left+frame.scrollLeft;
    const length=stacked?frame.clientHeight:frame.clientWidth;
    setRatio(clampRatio(100*(position-dividerSize/2)/Math.max(1,length-dividerSize)));
  }
  return (
      <div className="workspace-frame"><div ref={splitRef} className={`workspace ${focusedPane!==null?'single':workspace.mode} ${count>2&&focusedPane===null?'multi':''}`}
        onPointerDown={startTabDrag} onPointerMove={trackTabDrag} onPointerUp={finishTabDrag}
        onPointerLeave={()=>{if(tabDrag.current&&!tabDrag.current.moving)cancelTabDrag()}}
        onPointerCancel={event=>{if(tabDrag.current?.pointer===event.pointerId)cancelTabDrag()}}
        onLostPointerCapture={event=>{if(tabDrag.current?.pointer===event.pointerId)cancelTabDrag()}}
        onDragStart={event=>{if((event.target as Element).closest('[data-session-tab]'))event.preventDefault()}}
        onKeyDown={event=>{if(event.key==='Escape'&&tabDrag.current){event.preventDefault();cancelTabDrag()}}}
        onClickCapture={event=>{if(suppressTabClick.current&&event.detail){suppressTabClick.current=false;event.stopPropagation()}}}>
        {paneIndices.map(p=>{
          const id=workspace.selected[p],session=desk.sessions.find(s=>s.id===id);
          const provider=session?resumeProvider(providers,session):undefined;
          const draft=id?drafts[id]:undefined;
          const text=draft?.text??'';
          const missing=outstandingAttachments(draft);
          const canSend=!missing.length&&!fileLoading[id??'']&&!!session?.live&&!session.compacting&&!session.correcting&&(!session.busy||session.canCorrect)&&!session.resuming&&!session.changingAgent&&!session.changingModel&&(!!text.trim()||!!drafts[id??'']?.attachments?.length);
          return <React.Fragment key={p}>
            {count===2&&focusedPane===null&&p===1&&<div className="pane-divider" role="separator" tabIndex={canResize?0:undefined} aria-label={canResize?'Resize conversation panes':'Conversation panes are at their minimum height'} aria-orientation={stacked?'horizontal':'vertical'} aria-disabled={!canResize||undefined} aria-valuemin={canResize?minimum:undefined} aria-valuemax={canResize?maximum:undefined} aria-valuenow={canResize?Math.round(ratio):undefined}
              style={{flexBasis:dividerSize}}
              onPointerDown={e=>{if(canResize){e.currentTarget.setPointerCapture(e.pointerId);resize(e)}}} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(e)}} onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId)}}
              onKeyDown={e=>{if(canResize&&['ArrowLeft','ArrowUp','ArrowRight','ArrowDown','Home'].includes(e.key)){e.preventDefault();setRatio(e.key==='Home'?50:clampRatio(ratio+(['ArrowLeft','ArrowUp'].includes(e.key)?-5:5)))}}}/>}
            <section data-workspace-pane={p} aria-label={`Conversation pane ${p+1}`} className={`workspace-pane ${workspace.focus===p?'focused':''}`} style={{flex:`${count!==2||focusedPane!==null?1:p===0?ratio:100-ratio} 1 0%`,minHeight:stacked?stackedPaneMinimum:undefined}} onFocusCapture={()=>dispatch({type:'focus',pane:p})} onPointerDown={()=>dispatch({type:'focus',pane:p})}>
              <div className={`pane-tabbar${dropTargetPane===p?' drop-target':''}`}>
                <div className="tabs" role="tablist" aria-label={`Pane ${p+1} tabs`}>{workspace.groups[p].map(tabId=>{
                  if(projectTab?.id===tabId)return <div className="session-tab" key={tabId}>
                    <button type="button" role="tab" aria-selected={tabId===id} aria-haspopup={count>1?'menu':undefined}
                      data-session-tab={tabId} className={tabId===id?'active':''} data-tab-movable={count>1&&!maximized||undefined}
                      onClick={()=>dispatch({type:'select',pane:p,id:tabId})}
                      onContextMenu={event=>{if(count>1){event.preventDefault();openMoveMenu(tabId,p,event.currentTarget)}}}
                      onKeyDown={event=>{if(count>1&&(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey)){event.preventDefault();openMoveMenu(tabId,p,event.currentTarget)}}}>
                      <span className="tab-title">Project files</span>
                    </button>
                    <button type="button" className="session-tab-close" aria-label="Close Project files" onClick={projectTab.onClose}>×</button>
                  </div>;
                  const tab=desk.sessions.find(s=>s.id===tabId);if(!tab)return null;
                  return <ConversationTab key={tabId} session={tab} provider={resumeProvider(providers,tab)} selected={tabId===id} pane={p} canMove={count>1}
                    onSelect={()=>dispatch({type:'select',pane:p,id:tabId})} onClose={()=>void desk.close(tabId)}
                    movable={!maximized}
                    onOpenMoveMenu={openMoveMenu}/>;
                })}</div>
                <div className="pane-actions">
                  {count>1&&<button type="button" className="focus-pane-button" aria-label={maximized?'Show all panes':'Focus pane'} title={maximized?'Show all panes':'Focus pane'} aria-pressed={maximized} onClick={()=>setMaximized(value=>!value)}>
                    <svg aria-hidden="true" viewBox="0 0 20 20"><path transform="translate(-2 -2)" d={maximized?'M16 8 8 16M8 9v7h7':'M8 16l8-8M9 8h7v7'}/></svg>
                  </button>}
                </div>
              </div>
              {projectTab&&workspace.groups[p].includes(projectTab.id)&&
                <div className="workspace-project-panel" role="tabpanel" aria-label="Project files" hidden={id!==projectTab.id}>
                  <React.Suspense fallback={<p role="status">Loading project files…</p>}>
                    <ProjectBrowser key={`${projectTab.id}:${projectTab.revision}`} embedded initialProject={projectTab.state?.project??''}
                      projects={projectTab.projects} onClose={projectTab.onClose} view={{state:projectTab.state,onChange:projectTab.onChange,onScrollPositionChange:projectTab.onScrollPositionChange}}/>
                  </React.Suspense>
                </div>}
              {session&&id?<>
                <ErrorBoundary key={id} label={`${session.provider} conversation`}>
                  <SessionPane onLatestSeen={canMarkReplySeen&&p===workspace.focus?()=>desk.markReplySeen(id):undefined} jumpToLatest={overviewJump===id} onJumpHandled={onOverviewJumpHandled} signInProvider={provider} retryBlocked={!!(text||drafts[id]?.attachments?.length||drafts[id]?.missingAttachments?.length||fileLoading[id])}
                    onRetryPrompt={prompt=>setDrafts(all=>{
                      const draft=all[id];
                      if(draft?.text||draft?.attachments?.length||draft?.missingAttachments?.length||fileLoading[id])return all;
                      return {...all,[id]:{...editDraft(all,id,prompt.text)[id],missingAttachments:prompt.attachmentNames}};
                    })}
                    onLoadTool={session.live&&!session.busy&&!session.compacting&&!session.correcting&&!session.resuming&&!session.changingAgent&&!session.changingModel
                    ?identifier=>void desk.send([id],`Load ${identifier}.`)
                    :undefined} onOpenFile={onOpenFile} findRequest={findRequest?.sessionId===id?findRequest:undefined} onFindHandled={onFindHandled} scrollPositions={scrollPositions.current} session={session} onHelp={()=>onHelp(id)} onConnectionDetails={()=>onHelp(id,'connection')} onUsage={()=>onHelp(id,'usage')} onModel={modelId=>void desk.setModel(id,modelId)} onAgent={agentId=>void desk.setAgent(id,agentId)} resumeAvailable={!!provider} onReconnect={()=>{if(provider)void desk.resume(session,provider,true)}}
                    onResume={()=>{if(provider)void desk.resume(session,provider)}} onPermission={async(request,option)=>{await invoke('permission',{id,request,option})}} onCancel={()=>void desk.cancel(id)}>
                    {!!missing.length&&<div className="draft-recovery">
                      <span role="status">Reattach before sending: {missing.join(', ')}.</span>{' '}
                      <button type="button" onClick={()=>setDrafts(all=>({...all,[id]:{...editDraft(all,id,all[id]?.text??'')[id],missingAttachments:[]}}))}>
                        Continue without missing files
                      </button>
                    </div>}
                    <Composer key={id} secondaryAction={<><ContextMeter session={session}/><CompactContextButton session={session} onCompact={route=>void (route==='kiro'?desk.compactKiro(id):desk.send([id],'/compact'))}/></>} commandEvents={session.live?session.items:undefined} onAttachmentBusy={busy=>setFileLoading(all=>{const next={...all};const count=pendingReadCount(next[id]??0,busy);if(count)next[id]=count;else delete next[id];return next})} attachments={drafts[id]?.attachments??[]} onAttachments={files=>setDrafts(d=>setAttachments(d,id,files))} text={text} onText={value=>setDrafts(d=>editDraft(d,id,value))} canSend={!!canSend} sendOnEnter={!session.busy&&!session.correcting} sendLabel={session.correcting?'Stopping…':session.busy&&session.canCorrect?'Stop and send correction':'Send'} label={`Message to ${session.provider}`} onSend={()=>{if(canSend){const revision=drafts[id]?.revision??0;const attachments=drafts[id]?.attachments??[];void desk.send([id],text,attachments,{},[],()=>setDrafts(d=>clearRecordedDraft(d,id,revision)),session.busy)}}}/>
                  </SessionPane>
                </ErrorBoundary></>:id===projectTab?.id?null:<div className="empty"><h2>{workspace.groups.some(group=>group.length)?'Choose a conversation':'A second perspective starts here.'}</h2><p>{workspace.mode==='single'?'Start a session or open a chat from history.':'Click this pane, then start a session or open a chat from history.'}</p></div>}
            </section>
          </React.Fragment>;
        })}
      </div>
      {moveMenu&&<div ref={moveMenuRef} role="menu" aria-label={moveMenu.id===projectTab?.id?'Move Project files to another pane':'Move conversation to another pane'} className="tab-move-menu" style={{left:moveMenu.left,top:moveMenu.top}}
        onKeyDown={event=>{
          const options=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
          const index=options.indexOf(document.activeElement as HTMLButtonElement);
          if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();options[(index+(event.key==='ArrowDown'?1:-1)+options.length)%options.length]?.focus()}
          else if(event.key==='Home'){event.preventDefault();options[0]?.focus()}
          else if(event.key==='End'){event.preventDefault();options.at(-1)?.focus()}
          else if(event.key==='Tab'){
            event.preventDefault();
            const focusable=Array.from(document.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])'))
              .filter(element=>!moveMenuRef.current?.contains(element));
            const triggerIndex=focusable.indexOf(moveMenu.trigger);
            const next=event.shiftKey?moveMenu.trigger:moveMenu.trigger.parentElement?.querySelector<HTMLElement>('.session-tab-close')
              ??focusable[triggerIndex+1]??focusable[0];
            setMoveMenu(null);
            next?.focus();
          }
        }}>
        {Array.from({length:count},(_,pane)=>pane).filter(pane=>pane!==moveMenu.pane).map((pane,index)=>
          <button key={pane} ref={index===0?firstMoveOption:null} type="button" role="menuitem" onClick={()=>moveTab(moveMenu.id,pane)}>Move to pane {pane+1}</button>
        )}
      </div>}
      </div>
  );
}
