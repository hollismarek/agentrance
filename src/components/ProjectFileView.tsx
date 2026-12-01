import React,{useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {SourceToken} from '../sourceHighlight';
import {FindBar,findPattern,useFind} from './FindBar';
import {AnswerMarkdown} from './AnswerMarkdown';
import {OpenEditorButtons} from './OpenEditorButtons';

type ProjectFile={kind:'text';text:string}|{kind:'image';src:string};

export type ProjectFileLocation={path:string;line:number};

function renderLine(text:string,tokens:SourceToken[]|undefined,pattern:RegExp|null){
 if(!tokens&&!pattern)return text;
 const parts=tokens??[{text,className:''}];
 const matches:{start:number;end:number}[]=[];
 if(pattern){
  for(const match of text.matchAll(pattern)){
   matches.push({start:match.index,end:match.index+match[0].length});
   if(matches.length===512)break;
  }
 }
 let offset=0,matchIndex=0;
 return parts.map((part,index)=>{
  const end=offset+part.text.length;
  const segments:React.ReactNode[]=[];
  let cursor=offset;
  while(matchIndex<matches.length&&matches[matchIndex].start<end){
   const match=matches[matchIndex];
   const start=Math.max(cursor,match.start);
   const stop=Math.min(end,match.end);
   if(start>cursor)segments.push(part.text.slice(cursor-offset,start-offset));
   segments.push(<mark key={start}>{part.text.slice(start-offset,stop-offset)}</mark>);
   cursor=stop;
   if(match.end<=end)matchIndex++;
   else break;
  }
  if(cursor<end)segments.push(part.text.slice(cursor-offset));
  offset=end;
  return part.className?<span key={index} className={part.className}>{segments}</span>:
   <React.Fragment key={index}>{segments}</React.Fragment>;
 });
}

export function ProjectFileView({project,location,onBack,headingId='git-diff-title',backLabel='Back to diff'}:{
 project:string;location:ProjectFileLocation;onBack:()=>void;headingId?:string;backLabel?:string;
}){
 const [content,setContent]=useState<ProjectFile|null>(null);
 const text=content?.kind==='text'?content.text:null;
 const [error,setError]=useState('');
 const [highlighted,setHighlighted]=useState<SourceToken[][]|null>(null);
 const [line,setLine]=useState(location.line);
 const [jump,setJump]=useState(String(location.line));
 const [expanded,setExpanded]=useState(false);
 const [preview,setPreview]=useState(false);
 const [finding,setFinding]=useState(false);
 const findInput=useRef<HTMLInputElement>(null);
 const findButton=useRef<HTMLButtonElement>(null);
 const foundLine=useRef<HTMLSpanElement>(null);
 const markdown=/\.(md|markdown)$/i.test(location.path);
 const target=useRef<HTMLSpanElement>(null);
 const back=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  back.current?.focus();
  let active=true;
  void invoke<ProjectFile>('read_project_file',{project,file:location.path})
   .then(value=>{if(active)setContent(value)})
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
 const lines=React.useMemo(()=>text?.split(/\r?\n/)??null,[text]);
 const find=useFind(finding&&lines?lines:[]);
 const pattern=React.useMemo(()=>finding?findPattern(find.query,true):null,[finding,find.query]);
 useEffect(()=>{
  if(finding)foundLine.current?.scrollIntoView?.({block:'center'});
 },[finding,find.active,find.query]);
 useEffect(()=>{
  target.current?.scrollIntoView?.({block:'center'});
 },[text,line,preview]);
 const requestedLine=Number(jump);
 const validLine=!!lines&&Number.isInteger(requestedLine)&&requestedLine>=1&&requestedLine<=lines.length;
 return <div className="project-file-view" data-expanded={expanded||undefined} onKeyDown={event=>{
  if(text&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){
   event.preventDefault();event.stopPropagation();setPreview(false);setFinding(true);findInput.current?.focus();
  }
  if(expanded&&event.key==='Escape'){
   event.preventDefault();event.stopPropagation();setExpanded(false);
  }
 }}>
  <div className="git-diff-heading"><h2 id={headingId}>Working file</h2>
   <div className="project-file-actions">
    <OpenEditorButtons project={project} file={location.path}/>
    {markdown&&text&&<button type="button" onClick={()=>{setPreview(value=>!value);setFinding(false)}}>{preview?'Show source':'Preview Markdown'}</button>}
    {text&&<button ref={findButton} type="button" aria-expanded={finding} onClick={()=>{setPreview(false);setFinding(value=>!value)}}>Find in file</button>}
    <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}>{expanded?'Exit full screen':'Full screen'}</button>
    <button ref={back} type="button" onClick={onBack}>{backLabel}</button>
   </div></div>
  <p className="project-file-path" title={project}>{location.path}</p>
  {finding&&<FindBar label="Find in file" find={find} inputRef={findInput} onClose={()=>{setFinding(false);findButton.current?.focus()}}/>}
  {lines&&line>lines.length&&<p role="status">Line {line} is outside this version of the file.</p>}
  {lines&&!preview&&<form className="git-diff-controls" onSubmit={event=>{event.preventDefault();if(validLine){if(requestedLine===line)target.current?.scrollIntoView?.({block:'center'});else setLine(requestedLine)}}}>
   <label>Go to line <input type="number" min={1} max={lines.length} value={jump} onChange={event=>setJump(event.target.value)}/></label>
   <button type="submit" disabled={!validLine}>Go</button>
  </form>}
  {error?<p className="error" role="alert">{error}</p>:content===null?<p role="status">Loading working file…</p>:
   content.kind==='image'?<div className="project-file-image">
    <img src={content.src} alt={location.path} onError={()=>setError('Could not display the image preview.')}/>
   </div>:
   text===''?<p role="status">This file is empty.</p>:
   preview?<div className="project-markdown-preview" tabIndex={0} aria-label="Markdown preview"><AnswerMarkdown text={content.text}/></div>:
    <pre className="project-file-text" tabIndex={0} aria-label="Read-only source code"><code>{lines?.map((content,index)=>{
     const selected=index+1===line;
     return <span className="project-file-line" key={index} data-line={index+1} data-selected={selected||undefined} data-find-active={finding&&find.active===index||undefined} ref={element=>{
      if(selected)target.current=element;
      if(finding&&find.active===index)foundLine.current=element;
     }}>
      <span className="project-file-number" aria-hidden="true">{index+1}</span>{renderLine(content,highlighted?.[index],find.active===index?pattern:null)}{'\n'}
     </span>;
    })}</code></pre>}
 </div>;
}
