import React,{useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {absoluteProject} from '../projects';
import {ProjectField} from './ProjectField';
import {ProjectFileView} from './ProjectFileView';
import {OpenEditorButtons} from './OpenEditorButtons';

type Entry={name:string;directory:boolean};
type Listing={project:string;entries:Entry[];partial:boolean};
type Request={project:string;directory:string;showHidden:boolean};

export default function ProjectBrowserDialog({initialProject,projects,onClose}:{
 initialProject:string;projects:string[];onClose:()=>void;
}){
 const [project,setProject]=useState(initialProject);
 const [showHidden,setShowHidden]=useState(false);
 const [request,setRequest]=useState<Request|null>(()=>absoluteProject(initialProject)?
  {project:initialProject,directory:'',showHidden:false}:null);
 const [listing,setListing]=useState<Listing|null>(null);
 const [file,setFile]=useState('');
 const [error,setError]=useState('');
 const panel=useRef<HTMLDivElement>(null);
 const fileButton=useRef<HTMLButtonElement|null>(null);
 useEffect(()=>{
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
  setRequest(next);setListing(null);setFile('');setError('');
 }
 function openFolder(directory:string){
  if(!request)return;
  load({project:listing?.project??request.project,directory,showHidden});
 }
 function closeFile(){
  setFile('');
  fileButton.current?.focus();
 }
 const path=project.trim();
 const directory=request?.directory??'';
 const canOpenProject=absoluteProject(path)&&(!request||(!directory&&!!error));
 const parts=directory?directory.split('/'):[];
 return <div className="overlay help-overlay"><div className="history-dialog git-diff-dialog project-browser" ref={panel}
  role="dialog" aria-modal="true" aria-labelledby="project-browser-title" onKeyDown={event=>{
   if(event.key==='Escape'){event.preventDefault();if(file)closeFile();else onClose()}
   if(event.key==='Tab'){
    const visibleArea=panel.current?.querySelector('.project-file-view[data-expanded]')??panel.current;
    const controls=Array.from(visibleArea?.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled),[tabindex="0"]')??[]);
    if(event.shiftKey&&document.activeElement===controls[0]){event.preventDefault();controls.at(-1)?.focus()}
    else if(!event.shiftKey&&document.activeElement===controls.at(-1)){event.preventDefault();controls[0]?.focus()}
   }
  }}>
  <div className="git-diff-heading"><h2 id="project-browser-title">Project files</h2><button type="button" onClick={onClose}>Close</button></div>
  <form onSubmit={event=>{event.preventDefault();if(canOpenProject)load({project:path,directory:'',showHidden})}}>
   <ProjectField value={project} onChange={value=>{setProject(value);load(null)}} choices={projects}/>
   <div className="git-diff-controls">
    <button type="submit" disabled={!canOpenProject}>Open project</button>
    <label><input type="checkbox" checked={showHidden} onChange={event=>{
     const checked=event.target.checked;
     setShowHidden(checked);
     if(request)load({...request,showHidden:checked});
    }}/>Show hidden and ignored</label>
    {request&&<button type="button" onClick={()=>load({...request})}>Refresh folder</button>}
    {listing&&!file&&<OpenEditorButtons project={listing.project}/>}
   </div>
  </form>
  {request&&<nav className="project-breadcrumbs" aria-label="Folder path">
   {directory?<button type="button" onClick={()=>openFolder('')}>← Back to project root</button>:
    <span aria-current="location">Project root</span>}
   {parts.map((part,index)=>index===parts.length-1?
    <span key={index} aria-current="location">{part}</span>:
    <button key={index} type="button" onClick={()=>openFolder(parts.slice(0,index+1).join('/'))}>{part}</button>)}
  </nav>}
  {request&&!listing&&!error&&<p role="status">Loading folder…</p>}
  {error&&<p className="error" role="alert">{error}</p>}
  {listing?.partial&&<p role="status">Showing a partial listing. This folder reached the browsing limit.</p>}
  {listing&&<div className="git-diff-grid project-browser-grid">
   <nav className="git-diff-files" aria-label="Files and folders">
    {listing.entries.length===0&&<p>{listing.partial?'No visible files in the entries scanned.':'No visible files in this folder.'}</p>}
    {listing.entries.map(entry=>{
     const relative=directory?`${directory}/${entry.name}`:entry.name;
     return <button key={entry.name} type="button" title={entry.name} aria-current={file===relative?'true':undefined}
      onClick={event=>{if(entry.directory)openFolder(relative);else{fileButton.current=event.currentTarget;setFile(relative)}}}>
      {entry.name}{entry.directory&&<span aria-label="folder"> /</span>}
     </button>;
    })}
   </nav>
   <section className="git-diff-file project-browser-file" aria-label="Working file">
    {file?<ProjectFileView key={file} project={listing.project} location={{path:file,line:1}}
     headingId="project-browser-file-title" backLabel="Close file" onBack={closeFile}/>:<p>Select a file to view its contents.</p>}
   </section>
  </div>}
 </div></div>;
}
