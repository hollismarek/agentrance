import {useEffect,useMemo,useRef,useState,type Dispatch,type RefObject,type SetStateAction} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {parseRecovery,retainRecovery,serializeRecovery,recoveryWriter,workspaceSessions,type ProjectViews} from './workspaceRecovery';
import type {Workspaces,workspacesReducer} from './namedWorkspaces';
import type {Drafts} from './drafts';

export function useWorkspaceRecovery(workspaces:Workspaces,drafts:Drafts,dispatch:Dispatch<Parameters<typeof workspacesReducer>[1]>,
 setDrafts:Dispatch<SetStateAction<Drafts>>,restore:(ids:string[],draftIds:string[])=>Promise<string[]>,onError:(message:string)=>void,
 projectViews:RefObject<ProjectViews>,projectViewsVersion:number){
 const [ready,setReady]=useState(false),[writable,setWritable]=useState(false);
 const [recentProjects,setRecentProjects]=useState<string[]>([]);
 const [closing,setClosing]=useState(false),[closeError,setCloseError]=useState('');
 const closingRef=useRef(false);
 const closeFocus=useRef<HTMLElement|null>(null);
 const snapshot=()=>serializeRecovery(workspaces,drafts,recentProjects,projectViews.current);
 const raw=useMemo(snapshot,[workspaces,drafts,recentProjects,projectViewsVersion]);
 const latest=useRef({ready,writable,snapshot});
 latest.current={ready,writable,snapshot};
 const writer=useRef<ReturnType<typeof recoveryWriter>|null>(null);
 if(!writer.current)writer.current=recoveryWriter(raw=>invoke('save_workspace',{raw}),e=>onError(`Could not save workspace recovery: ${e}`));
 async function flushWorkspace(){
  if(!latest.current.ready||!latest.current.writable)return;
  let raw:string;
  do{raw=latest.current.snapshot();await writer.current!.flush(raw)}while(raw!==latest.current.snapshot());
 }
 async function requestClose(){
  if(closingRef.current)return;
  if(!latest.current.ready){onError('Workspace recovery is still loading. Please try closing again when it finishes.');return}
  if(!closeFocus.current)closeFocus.current=document.activeElement as HTMLElement|null;
  closingRef.current=true;setClosing(true);setCloseError('');
  try{
   if(!latest.current.writable)throw Error('Workspace recovery is unavailable; saved recovery has been preserved');
   await flushWorkspace();
   await invoke('finish_app_exit');
  }catch(e){setCloseError(`Could not save the latest workspace: ${e}. The window has been kept open.`);closingRef.current=false;setClosing(false)}
 }
 useEffect(()=>{
  let active=true;
  void (async()=>{
   try{
    const saved=parseRecovery(await invoke<string|null>('load_workspace'));
    const draftIds=Object.keys(saved.drafts).filter(id=>saved.drafts[id]?.text||saved.drafts[id]?.missingAttachments?.length);
    const ids=await restore(workspaceSessions(saved.workspaces),draftIds);
    if(!active)return;
    const recovered=retainRecovery(saved,ids);
    projectViews.current=recovered.projectViews;
    dispatch({type:'restore',workspaces:recovered.workspaces});setDrafts(recovered.drafts);
    setRecentProjects(recovered.recentProjects);setWritable(true);
   }catch(e){if(active)onError(`Workspace recovery could not be loaded: ${e}. Saved recovery is preserved; automatic workspace saving is disabled until restart.`)}
   finally{if(active)setReady(true)}
  })();
  return ()=>{active=false};
 },[]);
 useEffect(()=>{if(ready&&writable)writer.current?.(raw)},[ready,writable,raw]);
 useEffect(()=>{
  let active=true;let unlisten:(()=>void)|undefined;
  void listen('workspace-close-requested',requestClose).then(async stop=>{if(!active){stop();return}unlisten=stop;await invoke('enable_workspace_recovery_guard')})
   .catch(e=>onError(`Could not enable save-on-close: ${e}`));
  return ()=>{active=false;unlisten?.()};
 },[]);
 return {ready,flushWorkspace,closing,closeError,closeFocus,retryClose:requestClose,keepWorking:()=>{setCloseError('');closeFocus.current=null},quitWithoutSaving:()=>invoke('finish_app_exit').catch(e=>setCloseError(`Could not quit: ${e}`)),recentProjects,rememberProject:(path:string)=>setRecentProjects(all=>[path,...all.filter(p=>p!==path)].slice(0,20))};
}
