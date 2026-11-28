import React,{useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {SourceToken} from '../sourceHighlight';

export type ProjectFileLocation={path:string;line:number};

export function ProjectFileView({project,location,onBack,headingId='git-diff-title',backLabel='Back to diff'}:{
 project:string;location:ProjectFileLocation;onBack:()=>void;headingId?:string;backLabel?:string;
}){
 const [text,setText]=useState<string|null>(null);
 const [error,setError]=useState('');
 const [highlighted,setHighlighted]=useState<SourceToken[][]|null>(null);
 const [line,setLine]=useState(location.line);
 const [jump,setJump]=useState(String(location.line));
 const target=useRef<HTMLSpanElement>(null);
 const back=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  back.current?.focus();
  let active=true;
  void invoke<string>('read_project_file',{project,file:location.path})
   .then(value=>{if(active)setText(value)})
   .catch(reason=>{if(active)setError(String(reason))});
  return()=>{active=false};
 },[project,location.path]);
 useEffect(()=>{
  if(!text)return;
  let active=true;
  void import('../sourceHighlight').then(({highlightSource})=>{
   if(active)setHighlighted(highlightSource(location.path,text));
  }).catch(()=>{/* Plain text remains available if highlighting fails. */});
  return()=>{active=false};
 },[text,location.path]);
 const lines=text?.split(/\r?\n/);
 useEffect(()=>{
  target.current?.scrollIntoView?.({block:'center'});
 },[text,line]);
 const requestedLine=Number(jump);
 const validLine=!!lines&&Number.isInteger(requestedLine)&&requestedLine>=1&&requestedLine<=lines.length;
 return <>
  <div className="git-diff-heading"><h2 id={headingId}>Working file</h2>
   <button ref={back} type="button" onClick={onBack}>{backLabel}</button></div>
  <p className="project-file-path" title={project}>{location.path}</p>
  {lines&&<form className="git-diff-controls" onSubmit={event=>{event.preventDefault();if(validLine){if(requestedLine===line)target.current?.scrollIntoView?.({block:'center'});else setLine(requestedLine)}}}>
   <label>Go to line <input type="number" min={1} max={lines.length} value={jump} onChange={event=>setJump(event.target.value)}/></label>
   <button type="submit" disabled={!validLine}>Go</button>
  </form>}
  {error?<p className="error" role="alert">{error}</p>:text===null?<p role="status">Loading working file…</p>:
   text===''?<p role="status">This file is empty.</p>:
    <pre className="project-file-text" tabIndex={0} aria-label="Read-only source code"><code>{lines?.map((content,index)=>{
     const selected=index+1===line;
     return <span className="project-file-line" key={index} data-line={index+1} data-selected={selected||undefined} ref={selected?target:undefined}>
      <span className="project-file-number" aria-hidden="true">{index+1}</span>{highlighted?.[index]?.map((token,position)=>token.className?
       <span key={position} className={token.className}>{token.text}</span>:token.text)??content}{'\n'}
     </span>;
    })}</code></pre>}
 </>;
}
