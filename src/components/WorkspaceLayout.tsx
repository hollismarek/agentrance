import React, {useEffect,useRef,useState} from 'react';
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

const stackedPaneMinimum=360;
const dividerSize=7;

export function WorkspaceLayout({workspaceId='default',workspace,dispatch,desk,providers,drafts,setDrafts,onHelp,findRequest,onFindHandled,onOpenFile,canMarkReplySeen,overviewJump,onOverviewJumpHandled}:{
  workspaceId?:string;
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
  const focusedPane=maximized?workspace.focus:null;
  useEffect(()=>setMaximized(false),[workspaceId,workspace.mode]);
  const paneIndices=Array.from({length:count},(_,i)=>i).filter(p=>focusedPane===null||p===focusedPane);
  const [ratios,setRatios]=useState<Record<string,number>>({});
  const preferredRatio=ratios[workspaceId]??50;
  const setRatio=(ratio:number)=>setRatios(all=>({...all,[workspaceId]:ratio}));
  const [workspaceHeight,setWorkspaceHeight]=useState(0);
  const splitRef=useRef<HTMLDivElement>(null);
  const stacked=workspace.mode==='rows'&&focusedPane===null;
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
      <div className="workspace-frame"><div ref={splitRef} className={`workspace ${focusedPane!==null?'single':workspace.mode} ${count>2&&focusedPane===null?'multi':''}`}>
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
            <section aria-label={`Conversation pane ${p+1}`} className={`workspace-pane ${workspace.focus===p?'focused':''}`} style={{flex:`${count!==2||focusedPane!==null?1:p===0?ratio:100-ratio} 1 0%`,minHeight:stacked?stackedPaneMinimum:undefined}} onFocusCapture={()=>dispatch({type:'focus',pane:p})} onPointerDown={()=>dispatch({type:'focus',pane:p})}>
              <div className="pane-tabbar">
                <div className="tabs" role="tablist" aria-label={`Pane ${p+1} conversations`}>{workspace.groups[p].map(tabId=>{
                  const tab=desk.sessions.find(s=>s.id===tabId);if(!tab)return null;
                  return <ConversationTab key={tabId} session={tab} selected={tabId===id} onSelect={()=>dispatch({type:'select',pane:p,id:tabId})} onClose={()=>void desk.close(tabId)}/>;
                })}</div>
                <div className="pane-actions">
                  {count>1&&<button aria-pressed={maximized} onClick={()=>setMaximized(value=>!value)}>{!maximized?'Focus pane':'Show all panes'}</button>}
                  {session&&id&&<select aria-label={`Move conversation from pane ${p+1}`} value="" onChange={e=>{dispatch({type:'move',id,pane:Number(e.target.value)});setMaximized(false)}}><option value="" disabled>Move to…</option>{Array.from({length:Math.max(2,count)},(_,i)=>i).filter(i=>i!==p).map(i=><option key={i} value={i}>Pane {i+1}</option>)}</select>}
                </div>
              </div>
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
                </ErrorBoundary></>:<div className="empty"><h2>{workspace.groups.some(group=>group.length)?'Choose a conversation':'A second perspective starts here.'}</h2><p>{workspace.mode==='single'?'Start a session or open a chat from history.':'Click this pane, then start a session or open a chat from history.'}</p></div>}
            </section>
          </React.Fragment>;
        })}
      </div></div>
  );
}
