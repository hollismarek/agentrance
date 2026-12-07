import React,{memo,useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {absoluteProject} from '../projects';
import {ProjectField} from './ProjectField';
import {FileActionIcon} from './FileActionIcon';
import {ProjectFileView,type ProjectFileLocation} from './ProjectFileView';

type Source='staged'|'unstaged'|'commit'|'baseline';
type Request={path:string;source:Source;revision?:string};
type ChangedFile={status:string;path:string};
type DiffFiles={cwd:string;commit:string|null;files:ChangedFile[];repository:string;untracked:string[];untrackedError?:string};
type RecentCommit={commit:string;subject:string;date:string};
type ReviewBaseline={repository:string;commit:string;subject:string};
const statusNames:Record<string,string>={A:'Added',D:'Deleted',M:'Modified',T:'Type changed',U:'Unmerged'};

const Patch=memo(function Patch({text,onOpenLine}:{text:string;onOpenLine?:(line:number)=>void}){
 const limit=5000;
 const lines=text.replace(/\n$/, '').split('\n',limit+1);
 let inHunk=false;
 return <>
  <pre className="git-patch" tabIndex={0} aria-label="Unified diff">{lines.slice(0,limit).map((line,index)=>{
   const hunk=line.startsWith('@@');
   if(hunk)inHunk=true;
   if(line.startsWith('diff --git '))inHunk=false;
   const kind=hunk?'hunk':inHunk&&line.startsWith('+')?'added':inHunk&&line.startsWith('-')?'removed':undefined;
   const workingLine=hunk?Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)?.[1]):0;
   return <span key={index} data-kind={kind}>{onOpenLine&&workingLine>0?
    <button type="button" className="patch-open-line" title={`Open working file at line ${workingLine}`} onClick={()=>onOpenLine(workingLine)}>{line}</button>:line}{'\n'}</span>;
  })}</pre>
  {lines.length>limit&&<p role="status">Showing the first {limit.toLocaleString()} lines of this diff.</p>}
 </>;
});

export default function GitDiffDialog({initialProject,projects,onClose,baselineScope='default'}:{
 initialProject:string;projects:string[];onClose:()=>void;baselineScope?:string;
}){
 const [project,setProject]=useState(initialProject);
 const [source,setSource]=useState<Source>('unstaged');
 const [revision,setRevision]=useState('HEAD');
 const [customOpen,setCustomOpen]=useState(false);
 const [customRef,setCustomRef]=useState('');
 const [recentCommits,setRecentCommits]=useState<RecentCommit[]>([]);
 const [recentCommitsUnavailable,setRecentCommitsUnavailable]=useState(false);
 const [repository,setRepository]=useState('');
 const [baselines,setBaselines]=useState<Record<string,ReviewBaseline>>({});
 const [pinning,setPinning]=useState(false);
 const [baselineError,setBaselineError]=useState('');
 const projectRevision=useRef(0);
 const preferredFile=useRef('');
 const storageKey=(repo:string)=>'agentrance.gitReviewBaseline.'+JSON.stringify([baselineScope,repo]);
 const baseline=baselines[repository];
 useEffect(()=>{
  if(!repository)return;
  try{
   const saved=JSON.parse(window.localStorage.getItem(storageKey(repository))??'null');
   if(saved?.repository===repository&&typeof saved.commit==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(saved.commit)&&typeof saved.subject==='string'){
    setBaselines(all=>Object.hasOwn(all,repository)?all:{...all,[repository]:saved});
   }
  }catch{/* A new pin can still be used during this run. */}
 },[repository,baselineScope]);
 const [request,setRequest]=useState<Request|null>(()=>absoluteProject(initialProject)?{path:initialProject,source:'unstaged'}:null);
 const [result,setResult]=useState<DiffFiles|null>(null);
 const [file,setFile]=useState('');
 const [patch,setPatch]=useState<string|null>(null);
 const [error,setError]=useState('');
 const [patchError,setPatchError]=useState('');
 const [fileAvailable,setFileAvailable]=useState<boolean|null>(null);
 const [viewFile,setViewFile]=useState<ProjectFileLocation|null>(null);
 const openFileButton=useRef<HTMLButtonElement>(null);
 const dialog=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null;
  dialog.current?.querySelector<HTMLSelectElement>('select')?.focus();
  return()=>{if(previous?.isConnected)previous.focus()};
 },[]);
 useEffect(()=>{
  if(!request)return;
  let active=true;
  void invoke<DiffFiles>('git_diff_files',request).then(report=>{
   if(!active)return;
   setResult(report);
   setRepository(report.repository??'');
   const preferred=preferredFile.current;
   setFile(report.files.some(entry=>entry.path===preferred)?preferred:report.files[0]?.path??'');
  }).catch(reason=>{if(active)setError(String(reason))});
  return()=>{active=false};
 },[request]);
 useEffect(()=>{
  if(!result?.repository)return;
  let active=true;
  setRecentCommitsUnavailable(false);
  void invoke<RecentCommit[]>('git_recent_review_commits',{path:result.repository})
   .then(commits=>{if(active)setRecentCommits(commits)})
   .catch(()=>{if(active)setRecentCommitsUnavailable(true)});
  return()=>{active=false};
 },[result]);
 useEffect(()=>{
  if(!request||!result||!file)return;
  let active=true;
  void invoke<boolean>('working_file_available',{project:result.cwd,file})
   .then(available=>{if(active)setFileAvailable(available)})
   .catch(()=>{if(active)setFileAvailable(false)});
  void invoke<string>('git_diff_file',{path:result.cwd,source:request.source,commit:result.commit,file})
   .then(text=>{if(active)setPatch(text)})
   .catch(reason=>{if(active)setPatchError(String(reason))});
  return()=>{active=false};
 },[request,result,file]);
 function selectFile(path:string){
  if(path===file)return;
  setFile(path);setPatch(null);setPatchError('');setFileAvailable(null);
 }
 function load(next:Request|null,keepFile=false){
  preferredFile.current=keepFile?file:'';
  setRequest(next);setResult(null);setFile('');setPatch(null);setError('');setPatchError('');setFileAvailable(null);
 }
 const path=project.trim();
 const canLoad=absoluteProject(path);
 function requestFor(next:Source):Request|null{
  if(!canLoad||next==='baseline'&&!baseline)return null;
  const ref=next==='baseline'?baseline.commit:next==='commit'?revision:undefined;
  return ref===undefined?{path,source:next}:{path,source:next,revision:ref};
 }
 async function pin(ref:string){
  if(!canLoad||pinning)return;
  const selection=projectRevision.current;
  setPinning(true);setBaselineError('');
  try{
   const value=await invoke<ReviewBaseline>('resolve_git_review_baseline',{path,revision:ref});
   if(selection!==projectRevision.current)return;
   setBaselines(all=>({...all,[value.repository]:value}));
   setRepository(value.repository);
   setCustomOpen(false);setCustomRef('');
   try{window.localStorage.setItem(storageKey(value.repository),JSON.stringify(value))}
   catch{setBaselineError('Agentrance could not save the baseline. You can use it while this dialog is open.')}
   setSource('baseline');
   load({path,source:'baseline',revision:value.commit},source==='baseline');
  }catch(reason){if(selection===projectRevision.current)setBaselineError(String(reason))}
  finally{setPinning(false)}
 }
 function clearBaseline(){
  setBaselineError('');
  try{window.localStorage.removeItem(storageKey(repository))}
  catch{setBaselineError('Could not clear the saved baseline.');return}
  setBaselines(all=>Object.fromEntries(Object.entries(all).filter(([repo])=>repo!==repository)));
  if(source==='baseline'){setSource('unstaged');load(requestFor('unstaged'))}
 }
 useEffect(()=>{
  if(!viewFile)openFileButton.current?.focus();
 },[viewFile]);
 return <div className="overlay help-overlay"><div ref={dialog} className="history-dialog git-diff-dialog" role="dialog" aria-modal="true" aria-labelledby="git-diff-title" onKeyDown={event=>{
  if(event.key==='Escape'){event.preventDefault();if(viewFile)setViewFile(null);else onClose()}
  if(event.key==='Tab'){
   const nodes=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled),input:not(:disabled),[tabindex="0"]')??[]).filter(node=>!node.closest('[hidden]'));
   if(event.shiftKey&&document.activeElement===nodes[0]){event.preventDefault();nodes.at(-1)?.focus()}
   if(!event.shiftKey&&document.activeElement===nodes.at(-1)){event.preventDefault();nodes[0]?.focus()}
  }
 }}>
  {viewFile&&result&&<ProjectFileView project={result.cwd} location={viewFile} onBack={()=>setViewFile(null)}/>}
  <div className="git-diff-content" hidden={!!viewFile}>
  <div className="git-diff-heading"><h2 id={viewFile?undefined:'git-diff-title'}>Git diff</h2><button className="file-icon-button" type="button" aria-label="Close Git diff" title="Close Git diff" onClick={onClose}><FileActionIcon name="close"/></button></div>
  <form onSubmit={event=>{event.preventDefault();const next=requestFor(source);if(next)load(next,!!result)}}>
   <ProjectField value={project} onChange={value=>{projectRevision.current++;setProject(value);setRepository('');setBaselineError('');setRecentCommits([]);setRecentCommitsUnavailable(false);setCustomOpen(false);setCustomRef('');if(source==='baseline')setSource('unstaged');load(null)}} choices={projects}/>
   <div className="git-diff-controls">
    <label>Changes <select value={source} onChange={event=>{
     const next=event.target.value as Source;
     setSource(next);
     load(next==='commit'?null:requestFor(next));
    }}>
     <option value="unstaged">Unstaged</option>
     <option value="staged">Staged</option>
     <option value="commit">Commit</option>
     <option value="baseline" disabled={!baseline}>Since baseline</option>
    </select></label>
    {source==='commit'&&<label>Commit or ref <input value={revision} onChange={event=>{setRevision(event.target.value);load(null)}} placeholder="HEAD" maxLength={1024}/></label>}
    <button type="submit" disabled={!canLoad||source==='baseline'&&!baseline} className={result?'file-icon-button':undefined}
     aria-label={result?'Refresh diff':undefined} title={result?'Refresh diff':undefined}>
     {result?<FileActionIcon name="refresh"/>:'Load diff'}
    </button>
   </div>
  </form>
  <form className="git-diff-controls" aria-label="Review baseline" onSubmit={event=>{
   event.preventDefault();if(customOpen&&customRef.trim())void pin(customRef);
  }}>
   <label>Baseline commit <select value={baseline?.commit??''} disabled={!canLoad||pinning} onChange={event=>{
    const choice=event.target.value;
    if(choice==='custom'){setCustomOpen(true);setBaselineError('')}
    else if(choice)void pin(choice);
   }}>
    <option value="" disabled>Choose a commit</option>
    <option value="HEAD">Current commit (HEAD)</option>
    {recentCommits.slice(1).map(commit=><option key={commit.commit} value={commit.commit}>
     {commit.subject||'(No commit subject)'} · {commit.commit.slice(0,8)} · {commit.date}
    </option>)}
    {baseline&&!recentCommits.slice(1).some(commit=>commit.commit===baseline.commit)&&
     <option value={baseline.commit}>{baseline.subject||'(No commit subject)'} · {baseline.commit.slice(0,12)}</option>}
    <option value="custom">Enter a commit, tag, or ref…</option>
   </select></label>
   {customOpen&&<>
    <label>Commit, tag, or ref <input value={customRef} onChange={event=>setCustomRef(event.target.value)} maxLength={1024} autoFocus/></label>
    <button type="submit" disabled={!canLoad||pinning||!customRef.trim()}>Apply ref</button>
    <button type="button" disabled={pinning} onClick={()=>{setCustomOpen(false);setCustomRef('');setBaselineError('')}}>Cancel</button>
   </>}
   {baseline&&<button type="button" disabled={pinning} onClick={clearBaseline}>Clear baseline</button>}
   {pinning&&<span role="status">Resolving baseline…</span>}
  </form>
  {recentCommitsUnavailable&&<p className="muted">Recent commits are unavailable. You can still enter a commit, tag, or ref.</p>}
  {baseline&&<p className="git-diff-commit">Review baseline <code title={baseline.commit}>{baseline.commit.slice(0,12)}</code> {baseline.subject}</p>}
  {baselineError&&<p role="alert" className="error">{baselineError}</p>}
  {request&&!result&&!error&&<p role="status">Loading changed files…</p>}
  {error&&<p className="error" role="alert">{error}</p>}
  {source==='commit'&&result?.commit&&<p className="git-diff-commit">Commit <code>{result.commit}</code></p>}
  {result&&!result.files.length&&<p role="status">{source==='baseline'?'No tracked changes since the baseline.':'No changes in this view.'}</p>}
  {source==='baseline'&&result&&result.cwd!==path&&<p className="muted">Comparing the checkout at {result.cwd}</p>}
  {source==='baseline'&&result?.untrackedError&&<p role="status">{result.untrackedError}</p>}
  {source==='baseline'&&!!result?.untracked?.length&&<details className="git-diff-untracked">
   <summary>Untracked files ({result.untracked.length})</summary>
   <ul>{result.untracked.map(path=><li key={path}>{path}</li>)}</ul>
  </details>}
  {!!result?.files.length&&<div className="git-diff-grid">
   <nav className="git-diff-files" aria-label="Changed files">{result.files.map(entry=><button key={entry.path} type="button" aria-current={entry.path===file?'true':undefined} title={entry.path} onClick={()=>selectFile(entry.path)}>
    {entry.path}<small>{statusNames[entry.status]??'Changed'}</small>
   </button>)}</nav>
   <section className="git-diff-file" aria-label="File diff">
    <h3>{file}</h3>
    {fileAvailable===false?<p className="muted">Working file unavailable.</p>:fileAvailable&&<button ref={openFileButton} type="button" className="git-working-file" onClick={()=>setViewFile({path:file,line:1})}>Open working file</button>}
    {patchError?<p role="alert" className="error">{patchError}</p>:patch===null?<p role="status">Loading file diff…</p>:
     patch?<Patch text={patch} onOpenLine={fileAvailable&&(source==='unstaged'||source==='baseline')?line=>setViewFile({path:file,line}):undefined}/>:<p role="status">{source==='commit'?'No patch available for this file in the selected commit.':'No patch available. Refresh if the index or working tree changed.'}</p>}
   </section>
  </div>}
  </div>
 </div></div>;
}
