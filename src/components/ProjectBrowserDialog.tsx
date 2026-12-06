import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {absoluteProject} from '../projects';
import {ProjectSearch} from './ProjectSearch';
import {ProjectField} from './ProjectField';
import {ProjectFileView,type ProjectFileLocation,type ProjectFileScroll} from './ProjectFileView';
import {OpenEditorButtons} from './OpenEditorButtons';
import {FileActionIcon} from './FileActionIcon';

type Entry={name:string;directory:boolean};
type Listing={project:string;entries:Entry[];partial:boolean};
type Request={project:string;directory:string;showHidden:boolean};

export type ProjectBrowserState={
 project:string;showHidden:boolean;request:Request|null;file:ProjectFileLocation|null;fileScroll:ProjectFileScroll;
};

export default function ProjectBrowserDialog({initialProject,projects,onClose,embedded=false,view}:{
 initialProject:string;projects:string[];onClose:()=>void;embedded?:boolean;
 view?:{state?:ProjectBrowserState;onChange:(value:ProjectBrowserState)=>void;onScrollPositionChange?:()=>void};
}){
 const [project,setProject]=useState(view?.state?.project??initialProject);
 const [showHidden,setShowHidden]=useState(view?.state?.showHidden??false);
 const [request,setRequest]=useState<Request|null>(()=>view?.state?view.state.request:absoluteProject(initialProject)?
  {project:initialProject,directory:'',showHidden:false}:null);
 const [searching,setSearching]=useState(false);
 const searchButton=useRef<HTMLButtonElement>(null);
 const [listing,setListing]=useState<Listing|null>(null);
 const [file,setFile]=useState<ProjectFileLocation|null>(view?.state?.file??null);
 const [fileScroll,setFileScroll]=useState<ProjectFileScroll>(()=>view?.state?.fileScroll??{});
 useEffect(()=>{
  view?.onChange({project,showHidden,request,file,fileScroll});
 },[project,showHidden,request,file,fileScroll]);
 const [terminalOpening,setTerminalOpening]=useState(false);
 const [terminalError,setTerminalError]=useState('');
 async function openTerminal(project:string,directory:string){
  setTerminalOpening(true);
  setTerminalError('');
  try{await invoke('open_project_terminal',{project,directory})}
  catch(reason){setTerminalError(String(reason))}
  finally{setTerminalOpening(false)}
 }
 const [error,setError]=useState('');
 const panel=useRef<HTMLDivElement>(null);
 const returningToFolder=useRef(false);
 const fileButton=useRef<HTMLButtonElement|null>(null);
 useEffect(()=>{
  if(embedded)return;
  const previous=document.activeElement as HTMLElement|null;
  panel.current?.querySelector('input')?.focus();
  return()=>{if(previous?.isConnected)previous.focus()};
 },[]);
 useEffect(()=>{
  if(!request)return;
  let active=true;
  void invoke<Listing>('list_project_directory',request)
   .then(value=>{if(active)setListing(value)})
   .catch(reason=>{if(active)setError(String(reason))});
  return()=>{active=false};
 },[request]);
 function load(next:Request|null){
  if(next?.project!==request?.project||next?.showHidden!==request?.showHidden)setSearching(false);
  setTerminalError('');
  setRequest(next);setListing(null);setFile(null);setFileScroll({});setError('');
 }
 function openFolder(directory:string){
  if(!request)return;
  load({project:listing?.project??request.project,directory,showHidden});
 }
 useLayoutEffect(()=>{
  if(file||!returningToFolder.current)return;
  returningToFolder.current=false;
  const button=fileButton.current?.isConnected?fileButton.current:panel.current?.querySelector<HTMLElement>('.project-breadcrumbs button, input');
  button?.focus({preventScroll:true});
 },[file]);
 function closeFile(){
  returningToFolder.current=true;
  setFile(null);setFileScroll({});
 }
 const path=project.trim();
 const directory=request?.directory??'';
 const canOpenProject=absoluteProject(path)&&(!request||(!directory&&!!error));
 const parts=directory?directory.split('/'):[];
 const viewer=file&&request&&<ProjectFileView key={JSON.stringify([request.project,file.path,file.line])} project={request.project} location={file}
  scrollPosition={embedded?fileScroll:undefined} onScrollPositionChange={view?.onScrollPositionChange} headingId="project-browser-file-title" backFirst={embedded}
  backLabel={embedded?(searching?'Back to search results':'Back to folder'):'Close file'} onBack={closeFile}/>;
 const folder=<>
  <form onSubmit={event=>{event.preventDefault();if(canOpenProject)load({project:path,directory:'',showHidden})}}>
   <ProjectField value={project} onChange={value=>{setProject(value);load(null)}}
    onBrowseSelection={value=>{setProject(value);load({project:value,directory:'',showHidden})}} choices={projects}/>
   <div className="git-diff-controls">
    {canOpenProject&&<button type="submit">Open project</button>}
    <label><input type="checkbox" checked={showHidden} onChange={event=>{
     const checked=event.target.checked;
     setShowHidden(checked);
     if(request)load({...request,showHidden:checked});
    }}/>Show hidden and ignored</label>
    {request&&<button ref={searchButton} className="file-icon-button" type="button" aria-label="Search project files"
     title="Search project files" aria-expanded={searching} onClick={()=>setSearching(value=>!value)}><FileActionIcon name="find"/></button>}
    {request&&<button className="file-icon-button" type="button" aria-label="Refresh folder" title="Refresh folder" onClick={()=>load({...request})}><FileActionIcon name="refresh"/></button>}
    {listing&&!file&&<>
     <OpenEditorButtons project={listing.project}/>
     <button className="file-icon-button" type="button" aria-label="Open terminal here" title="Open terminal here"
      disabled={terminalOpening} onClick={()=>void openTerminal(listing.project,directory)}><FileActionIcon name="terminal"/></button>
    </>}
    {terminalError&&<span className="error editor-launch-error" role="alert">{terminalError}</span>}
   </div>
  </form>
  {searching&&request&&<ProjectSearch key={JSON.stringify([request.project,showHidden])} project={request.project}
   showHidden={showHidden} onOpen={(location,button)=>{fileButton.current=button;setFile(location);setFileScroll({})}}
   onClose={()=>{setSearching(false);searchButton.current?.focus({preventScroll:true})}}/>}
  {!searching&&request&&<nav className="project-breadcrumbs" aria-label="Folder path">
   {directory?<button className="file-icon-button" type="button" aria-label="Back to project root" title="Back to project root" onClick={()=>openFolder('')}><FileActionIcon name="back"/></button>:
    <span aria-current="location">Project root</span>}
   {parts.map((part,index)=>index===parts.length-1?
    <span key={index} aria-current="location">{part}</span>:
    <button key={index} type="button" onClick={()=>openFolder(parts.slice(0,index+1).join('/'))}>{part}</button>)}
  </nav>}
  {request&&!listing&&!error&&<p role="status">Loading folder…</p>}
  {error&&<p className="error" role="alert">{error}</p>}
  {listing?.partial&&<p role="status">Showing a partial listing. This folder reached the browsing limit.</p>}
  {(!searching&&listing||file&&request&&!embedded)&&<div className={searching?"project-browser-grid project-search-file":"git-diff-grid project-browser-grid"}>
   {!searching&&<nav className="git-diff-files" aria-label="Files and folders">
    {listing&&listing.entries.length===0&&<p>{listing.partial?'No visible files in the entries scanned.':'No visible files in this folder.'}</p>}
    {listing?.entries.map(entry=>{
     const relative=directory?`${directory}/${entry.name}`:entry.name;
     return <button key={entry.name} type="button" title={entry.name} aria-current={file?.path===relative?'true':undefined}
      onClick={event=>{if(entry.directory)openFolder(relative);else{fileButton.current=event.currentTarget;setFile({path:relative,line:1});setFileScroll({})}}}>
      {entry.name}{entry.directory&&<span aria-label="folder"> /</span>}
     </button>;
    })}
   </nav>}
   {!embedded&&<section className="git-diff-file project-browser-file" aria-label="Working file">
    {viewer||<p>Select a file to view its contents.</p>}
   </section>}
  </div>}
 </>;
 const browser=<div className={embedded?"project-browser project-browser-tab":"history-dialog git-diff-dialog project-browser"} ref={panel}
  role={embedded?undefined:"dialog"} aria-modal={embedded?undefined:true} aria-labelledby={embedded?undefined:"project-browser-title"} onKeyDown={event=>{
   if(embedded){
    if(file&&event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();closeFile()}
    return;
   }
   if(event.key==='Escape'){event.preventDefault();if(file)closeFile();else onClose()}
   if(event.key==='Tab'){
    const visibleArea=panel.current?.querySelector('.project-file-view[data-expanded]')??panel.current;
    const controls=Array.from(visibleArea?.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled),[tabindex="0"]')??[]);
    if(event.shiftKey&&document.activeElement===controls[0]){event.preventDefault();controls.at(-1)?.focus()}
    else if(!event.shiftKey&&document.activeElement===controls.at(-1)){event.preventDefault();controls[0]?.focus()}
   }
  }}>
  {!embedded&&<div className="git-diff-heading"><h2 id="project-browser-title">Project files</h2><button className="file-icon-button" type="button" aria-label="Close project files" title="Close" onClick={onClose}><FileActionIcon name="close"/></button></div>}
  {embedded?<div className="project-folder-view" hidden={!!viewer}>{folder}</div>:folder}
  {embedded&&viewer}
 </div>;
 return embedded?browser:<div className="overlay help-overlay">{browser}</div>;
}
