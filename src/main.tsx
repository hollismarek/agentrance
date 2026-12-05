import {invoke} from '@tauri-apps/api/core';
import React, {useCallback, useEffect, useMemo, useRef, useState, useReducer, lazy, Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import {withSavedProviders} from './providerSetup';
import {useTheme} from './useTheme';
import {EditorPreference,useEditorPreference} from './useEditorPreference';
import {useProviders} from './useProviders';
import type {ProjectFileLocation} from './components/ProjectFileView';
import type {ConversationFindRequest} from './components/SessionPane';
import {WorkspaceLayout} from './components/WorkspaceLayout';
import {WorkspaceDialog} from './components/WorkspaceDialog';
import {WorkspaceSwitcher} from './components/WorkspaceSwitcher';
import {useSessions,type SessionStartup} from './useSessions';
import {sessionApprovals} from './approvalState';
import {useWorkspaceRecovery} from './useWorkspaceRecovery';
import {AppMenu} from './components/AppMenu';
import {ProviderSessionsDialog} from './components/ProviderSessionsDialog';
import {BackupDialog,type BackupProfileStatus} from './components/BackupDialog';
import {ProviderError} from './components/ProviderError';
import {WorkspaceOverview} from './components/WorkspaceOverview';
import {HelpDialog,type HelpTopic} from './components/HelpDialog';
import {Sidebar} from './components/Sidebar';
import {CompareDialog} from './components/CompareDialog';
import {NewSessionDialog} from './components/NewSessionDialog';
import {CloseRecoveryDialog} from './components/CloseRecoveryDialog';
import {projectChoices,initialProject,providersAtProject} from './projects';
import type {Provider} from './types';
import {ProviderSettings} from './components/ProviderSettings';
import {ErrorBoundary} from './components/ErrorBoundary';
import './style.css';
import {type LayoutMode,type WorkspaceAction,paneCount} from './workspace';
import {initialWorkspaces,workspacesReducer} from './namedWorkspaces';
import {type Drafts} from './drafts';
const ConversationSearchDialog=lazy(()=>import('./components/ConversationSearchDialog'));
const ProjectBrowserDialog=lazy(()=>import('./components/ProjectBrowserDialog'));
const ReferencedFileDialog=lazy(()=>import('./components/ReferencedFileDialog'));
const GitDiffDialog=lazy(()=>import('./components/GitDiffDialog'));

function App() {
  const [sidebarCollapsed,setSidebarCollapsed]=useState(false);
  const [drafts,setDrafts]=useState<Drafts>({});
  const [overview,setOverview]=useState(false);
  const [overviewJump,setOverviewJump]=useState<string|null>(null);
  const [windowFocused,setWindowFocused]=useState(()=>document.hasFocus());
  useEffect(()=>{
    const focus=()=>setWindowFocused(true),blur=()=>setWindowFocused(false);
    window.addEventListener('focus',focus);window.addEventListener('blur',blur);
    return()=>{window.removeEventListener('focus',focus);window.removeEventListener('blur',blur)};
  },[]);
  const [comparison,setComparison]=useState(false);
  const [gitDiff,setGitDiff]=useState(false);
  const [projectFiles,setProjectFiles]=useState(false);
  const [reference,setReference]=useState<{project:string;location:ProjectFileLocation}|null>(null);
  const openReference=useCallback((location:ProjectFileLocation,project:string)=>setReference({project,location}),[]);
  const [searchConversations,setSearchConversations]=useState(false);
  const [findRequest,setFindRequest]=useState<ConversationFindRequest|null>(null);
  const [newSession,setNewSession]=useState(false);
  const startupAttempts=useRef(new Map<string,SessionStartup>());
  const [workspaces,dispatchWorkspaces]=useReducer(workspacesReducer,initialWorkspaces);
  const [workspaceDialog,setWorkspaceDialog]=useState<'new'|'edit'|null>(null);
  const active=workspaces.entries.find(entry=>entry.id===workspaces.active)!;
  const workspace=active.layout;
  const dispatch=(action:WorkspaceAction)=>dispatchWorkspaces({type:'layout',id:active.id,action});
  const openInWorkspace=(ids:string[],project?:string)=>dispatchWorkspaces({type:'open',id:active.id,ids,project});
  const [error,setError] = useState<string|string[]>('');
  const [help,setHelp]=useState<{topic:HelpTopic;sessionId?:string}|null>(null);
  const [providerSessions,setProviderSessions]=useState(false);
  const [backup,setBackup]=useState(false);
  const [backupProfile,setBackupProfile]=useState<BackupProfileStatus|null>(null);
  const [cancellingRestore,setCancellingRestore]=useState(false);
  useEffect(()=>{
    void invoke<BackupProfileStatus>('backup_profile_status').then(setBackupProfile).catch(reason=>setError(String(reason)));
  },[]);
  async function cancelRestore(){
    setCancellingRestore(true);
    try{
      await invoke('cancel_backup_restore');
      setBackupProfile(profile=>profile&&{...profile,pending:false});
    }catch(reason){setError(String(reason))}
    finally{setCancellingRestore(false)}
  }
  const [settings,setSettings] = useState(false);
  const {ready,channel,providers,selected,setSelected,save,needsSetup,detected,detecting,discoveryError,discover}=useProviders(setError);
  const [timeoutMinutes,setTimeoutMinutes]=useState(30);
  const timeoutKey=`agentrance.promptTimeoutMinutes.${channel}`;
  useEffect(()=>{
    if(!channel)return;
    let saved=30;
    try{saved=Number(localStorage.getItem(timeoutKey)??'30')}catch{/* Use the default. */}
    setTimeoutMinutes(Number.isInteger(saved)&&saved>=1&&saved<=1440?saved:30);
  },[channel,timeoutKey]);
  function chooseTimeout(minutes:number){
    setTimeoutMinutes(minutes);
    if(channel)try{localStorage.setItem(timeoutKey,String(minutes))}catch{setError('The response timeout applies for this run only because Agentrance could not save the preference.')}
  }
  const desk = useSessions(setError,timeoutMinutes);
  function closeNewSession(){
    const abandoned=[...startupAttempts.current.values()];
    startupAttempts.current.clear();
    setNewSession(false);
    for(const attempt of abandoned){
      if(attempt.id)void desk.close(attempt.id);
    }
  }
  const pendingApprovalCount=useMemo(()=>desk.sessions.reduce((count,session)=>
    count+sessionApprovals(session).length,0),[desk.sessions]);
  useEffect(()=>{
    void invoke('set_pending_approval_badge',{count:pendingApprovalCount}).catch(error=>{
      console.debug('Unable to update the pending approval badge',error);
    });
  },[pendingApprovalCount]);
  const recovery=useWorkspaceRecovery(workspaces,drafts,dispatchWorkspaces,setDrafts,desk.restore,setError);
  const theme=useTheme(channel);
  const editor=useEditorPreference(channel);
  useEffect(()=>{if(needsSetup)setSettings(true)},[needsSetup]);
  const sessionIds=desk.sessions.map(s=>s.id).join(',');
  useEffect(()=>{if(!recovery.ready)return;dispatchWorkspaces({type:'retain',ids:desk.sessions.map(s=>s.id)});setDrafts(d=>Object.fromEntries(desk.sessions.map(s=>[s.id,d[s.id]??{text:'',revision:0,attachments:[]}])))},[sessionIds,recovery.ready]);
  const visible=workspace.selected.filter((id,p)=>id&&(p<paneCount(workspace.mode))) as string[];
  const workspaceTabs=workspace.groups.flat();
  const activeIds=new Set(workspaceTabs);
  const activeSessions=desk.sessions.filter(session=>activeIds.has(session.id));
  const projects=projectChoices(recovery.recentProjects,providers,desk.past);
  const focusedProject=activeSessions.find(session=>session.id===workspace.selected[workspace.focus])?.cwd;
  const workspaceProject=active.project||focusedProject||(active.id==='default'?recovery.recentProjects[0]:undefined);
  const defaultProject=(choices:Provider[])=>workspaceProject||initialProject(choices,[]);
  return <EditorPreference.Provider value={editor.editor}><div className="app" inert={recovery.closing||!!recovery.closeError?true:undefined}>
    <Sidebar collapsed={sidebarCollapsed} onToggle={()=>setSidebarCollapsed(value=>!value)} hasProviders={providers.length>0} providers={providers} past={desk.past} panes={visible} workspaceTabs={workspaceTabs} starting={desk.starting||!recovery.ready}
      busyIds={desk.sessions.filter(s=>s.busy||s.correcting||s.compacting||s.resuming||s.changingAgent||s.changingModel).map(s=>s.id)} onRename={desk.rename} onDelete={desk.remove}
      onSetTabColor={desk.setTabColor}
      onStart={()=>{withSavedProviders(ready&&recovery.ready,needsSetup,()=>setSettings(true),()=>setNewSession(true))}}
      onOpen={s => {if(recovery.ready)void desk.open(s,ids=>openInWorkspace(ids,s.cwd))}}/>
    <main>
      <header><div className="workspace-heading"><WorkspaceSwitcher workspaces={workspaces} sessions={desk.sessions} disabled={!recovery.ready}
        onSwitch={id=>dispatchWorkspaces({type:'switch',id})} onCreate={()=>setWorkspaceDialog('new')} onEdit={()=>setWorkspaceDialog('edit')}/>
        <button className="workspace-overview-action" type="button" disabled={!recovery.ready} onClick={()=>setOverview(true)}>Overview</button>
        {channel==='Development'&&<span className="development-badge">DEV</span>}</div><div className="header-actions">
        <button disabled={!recovery.ready||desk.starting||!providers.length} onClick={()=>{withSavedProviders(ready,needsSetup,()=>setSettings(true),()=>setComparison(true))}}>Compare…</button>
        <label className="layout-label">Layout <select aria-label="Conversation layout" value={workspace.mode} onChange={e=>dispatch({type:'mode',mode:e.target.value as LayoutMode})}><option value="single">Single pane</option><option value="columns">Side by side</option><option value="rows">Stacked</option><option value="three">Three panes</option><option value="grid">Four panes (grid)</option></select></label><AppMenu onSearchConversations={recovery.ready?()=>setSearchConversations(true):undefined} onProjectFiles={recovery.ready?()=>setProjectFiles(true):undefined} onGitDiff={recovery.ready?()=>setGitDiff(true):undefined} onProviderSession={ready&&recovery.ready&&!desk.starting?()=>withSavedProviders(ready,needsSetup,()=>setSettings(true),()=>setProviderSessions(true)):undefined} onBackup={()=>setBackup(true)} settingsReady={ready} onSettings={()=>setSettings(true)} onHelp={()=>setHelp({topic:'start'})}/></div>
      </header>
      {backupProfile?.pending&&<div className="restore-notice">
        <span role="status">Restore or profile switch pending. Reopen Agentrance to apply it.</span>
        <button disabled={cancellingRestore} onClick={()=>void cancelRestore()}>Cancel restore</button>
      </div>}
      {error && <div role="alert" className="error"><button onClick={() => setError('')}>Dismiss</button>{(typeof error==='string'?[error]:error).map((text,index)=><ProviderError key={index} text={text}/>)}</div>}
      <WorkspaceLayout canMarkReplySeen={windowFocused&&!overview} overviewJump={overviewJump} onOverviewJumpHandled={()=>setOverviewJump(null)} onOpenFile={openReference} findRequest={findRequest} onFindHandled={()=>setFindRequest(null)} workspaceId={active.id} workspace={workspace} dispatch={dispatch} desk={desk} providers={providers} drafts={drafts} setDrafts={setDrafts} onHelp={(id,topic)=>setHelp({topic:topic??'models',sessionId:id})}/>
    </main>
    {overview&&<WorkspaceOverview workspaces={workspaces} sessions={desk.sessions} onClose={()=>setOverview(false)}
      onOpen={(id,jumpToLatest)=>{
        if(jumpToLatest)setOverviewJump(id);
        desk.markReplySeen(id);
        openInWorkspace([id]);
        setOverview(false);
      }}/>}
    {workspaceDialog&&<WorkspaceDialog entry={workspaceDialog==='edit'?active:undefined} entries={workspaces.entries} projects={projects}
      onDelete={()=>{dispatchWorkspaces({type:'delete',id:active.id});setWorkspaceDialog(null)}}
      onClose={()=>setWorkspaceDialog(null)} onSave={(name,project)=>{
        if(workspaceDialog==='new')dispatchWorkspaces({type:'create',id:crypto.randomUUID(),name,project});
        else dispatchWorkspaces({type:'edit',id:active.id,name,project});
        setWorkspaceDialog(null);
      }}/>}
    {newSession&&<NewSessionDialog providers={providers} selected={selected} workspaceProject={workspaceProject} projects={projects}
      onClose={closeNewSession} onStart={async(provider,cwd)=>{
        if(!withSavedProviders(ready,needsSetup,()=>setSettings(true),()=>{})){
          closeNewSession();
          return;
        }
        const key=JSON.stringify([provider.id,cwd]);
        const attempt=startupAttempts.current.get(key)??{};
        startupAttempts.current.set(key,attempt);
        await desk.start(providersAtProject([provider],cwd)[0],ids=>openInWorkspace(ids,cwd),attempt);
        startupAttempts.current.delete(key);
        setSelected(provider.id);
        recovery.rememberProject(cwd);
        closeNewSession();
      }}/>}
    {comparison&&<CompareDialog providers={providers} sessions={activeSessions} projects={projects}
      initialProject={defaultProject(providers)} onClose={()=>setComparison(false)}
      onCompare={(text,attachments,cwd,selected)=>{setComparison(false);withSavedProviders(ready,needsSetup,()=>setSettings(true),()=>{recovery.rememberProject(cwd);void desk.compare(providersAtProject(selected,cwd),text,attachments,ids=>openInWorkspace(ids,cwd))})}}
      onExisting={(text,attachments,ids)=>{setComparison(false);void desk.compareExisting(ids,text,attachments)}}/>}
    {searchConversations&&<Suspense fallback={null}><ConversationSearchDialog onClose={()=>setSearchConversations(false)} onOpen={(session,query,turn)=>{
      setSearchConversations(false);
      void desk.open(session,ids=>{
        openInWorkspace(ids,session.cwd);
        setFindRequest(turn==null?null:{sessionId:session.id,query,turn});
      });
    }}/></Suspense>}
    {reference&&<Suspense fallback={null}><ReferencedFileDialog {...reference} onClose={()=>setReference(null)}/></Suspense>}
    {projectFiles&&<Suspense fallback={null}><ProjectBrowserDialog initialProject={focusedProject||defaultProject(providers)} projects={projects} onClose={()=>setProjectFiles(false)}/></Suspense>}
    {gitDiff&&<Suspense fallback={null}><GitDiffDialog initialProject={focusedProject||defaultProject(providers)} projects={projects} onClose={()=>setGitDiff(false)}/></Suspense>}
    {help&&<HelpDialog initialTopic={help.topic} initialSessionId={help.sessionId} sessions={activeSessions} onClose={()=>setHelp(null)}/>}
    {providerSessions&&<ProviderSessionsDialog providers={providers} selected={selected} workspaceProject={workspaceProject} projects={projects} onClose={()=>setProviderSessions(false)}
      onOpen={async(provider,id,title)=>{const cwd=await desk.openProviderSession(provider,id,title,openInWorkspace);recovery.rememberProject(cwd)}}/>}
    {backup&&<BackupDialog onClose={()=>setBackup(false)} flushWorkspace={recovery.flushWorkspace} profile={backupProfile}
      onStaged={()=>setBackupProfile(profile=>({pending:true,hasPrevious:profile?.hasPrevious??false}))}/>}
    {settings && ready && <ProviderSettings timeoutMinutes={timeoutMinutes} onTimeoutMinutes={chooseTimeout} editor={editor.editor} onEditor={editor.choose} providers={providers} detected={detected} detecting={detecting} discoveryError={discoveryError} onDiscover={discover} theme={theme.preference} onTheme={theme.choose} onSave={async providers=>{await save(providers);setSettings(false)}} onClose={() => setSettings(false)}/>}
  </div><CloseRecoveryDialog returnFocus={recovery.closeFocus} saving={recovery.closing} error={recovery.closeError} onRetry={()=>void recovery.retryClose()} onKeepWorking={recovery.keepWorking} onQuit={()=>void recovery.quitWithoutSaving()}/></EditorPreference.Provider>;
}
createRoot(document.getElementById('root')!).render(<ErrorBoundary label="Agentrance"><App/></ErrorBoundary>);
