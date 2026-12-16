import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {SourceToken} from '../sourceHighlight';
import {MAX_HIGHLIGHT_LENGTH} from '../sourceHighlightLimits';
import {FindBar,findPattern,useFind} from './FindBar';
import {AnswerMarkdown} from './AnswerMarkdown';
import {OpenEditorButtons} from './OpenEditorButtons';
import {FileActionIcon} from './FileActionIcon';

const LINES_PER_PAGE=1000;

type ProjectFile={kind:'text';text:string}|{kind:'image';src:string};

export type ProjectFileScroll={top?:number;left?:number;line?:number;preview?:boolean};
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

export function ProjectFileView({project,location,onBack,headingId='git-diff-title',backLabel='Back to diff',scrollPosition,onScrollPositionChange,backFirst=false}:{
 project:string;location:ProjectFileLocation;onBack:()=>void;headingId?:string;backLabel?:string;scrollPosition?:ProjectFileScroll;onScrollPositionChange?:()=>void;backFirst?:boolean;
}){
 const [content,setContent]=useState<ProjectFile|null>(null);
 const text=content?.kind==='text'?content.text:null;
 const [error,setError]=useState('');
 const [highlighted,setHighlighted]=useState<SourceToken[][]|null>(null);
 const [line,setLine]=useState(scrollPosition?.line??location.line);
 const [jump,setJump]=useState(String(scrollPosition?.line??location.line));
 const [expanded,setExpanded]=useState(false);
 const [preferPreview,setPreferPreview]=useState(scrollPosition?.preview===true);
 const [revision,setRevision]=useState(0);
 const [reloading,setReloading]=useState(false);
 const refreshScroll=useRef<{top:number;left:number}|undefined>(undefined);
 const [finding,setFinding]=useState(false);
 const findInput=useRef<HTMLInputElement>(null);
 const findButton=useRef<HTMLButtonElement>(null);
 const foundLine=useRef<HTMLSpanElement>(null);
 const markdown=/\.(md|markdown)$/i.test(location.path);
 const target=useRef<HTMLSpanElement>(null);
 const viewport=useRef<HTMLElement|null>(null);
 const restored=useRef(false);
 const back=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  if(!back.current?.closest('[hidden]'))back.current?.focus({preventScroll:true});
 },[project,location.path]);
 useEffect(()=>{
  let active=true;
  void invoke<ProjectFile>('read_project_file',{project,file:location.path})
   .then(value=>{if(active){
    if(viewport.current?.clientHeight&&revision)refreshScroll.current={top:viewport.current.scrollTop,left:viewport.current.scrollLeft};
    if(value.kind!=='text'||value.text!==text)setHighlighted(null);
    setContent(value);
   }})
   .catch(reason=>{if(active)setError(String(reason))})
   .finally(()=>{if(active)setReloading(false)});
  return()=>{active=false};
 },[project,location.path,revision]);
 useEffect(()=>{
  if(!text||text.length>MAX_HIGHLIGHT_LENGTH)return;
  let active=true;
  void import('../sourceHighlight').then(({highlightSource})=>{
   if(active)setHighlighted(highlightSource(location.path,text));
  }).catch(()=>{/* Plain text remains available if highlighting fails. */});
  return()=>{active=false};
 },[text,location.path]);
 const lines=React.useMemo(()=>text?.split(/\r?\n/)??null,[text]);
 const lineCount=lines?.length??0;
 const canPreview=markdown&&!!text&&text.length<=256*1024&&lineCount<=5000;
 const preview=preferPreview&&canPreview;
 const [previewBlocks,setPreviewBlocks]=useState<{element:HTMLElement;text:string}[]>([]);
 useLayoutEffect(()=>{
  const area=viewport.current;
  if(!finding||!preview||!area)return;
  const blocks:typeof previewBlocks=[];
  const walker=area.ownerDocument.createTreeWalker(area,4); // SHOW_TEXT
  for(let node=walker.nextNode();node;node=walker.nextNode()){
   const parent=node.parentElement;
   const value=node.textContent??'';
   if(!parent||parent.closest('.copy-action'))continue;
   const element=parent.closest<HTMLElement>('p,li,h1,h2,h3,h4,h5,h6,pre,td,th')??parent;
   const previous=blocks.at(-1);
   if(previous?.element===element)previous.text+=value;
   else blocks.push({element,text:value});
  }
  setPreviewBlocks(blocks.filter(block=>block.text.trim()));
 },[finding,preview,text]);
 const previewText=React.useMemo(()=>previewBlocks.map(block=>block.text),[previewBlocks]);
 const find=useFind(finding?(preview?previewText:lines??[]):[]);
 const activeMatch=finding&&!preview?find.active:undefined;
 const previewMatch=finding&&preview&&find.active!==undefined?previewBlocks[find.active]?.element:undefined;
 const visibleLine=activeMatch===undefined?line:activeMatch+1;
 const pageStart=Math.floor((Math.min(visibleLine,lineCount||1)-1)/LINES_PER_PAGE)*LINES_PER_PAGE;
 const pageEnd=Math.min(pageStart+LINES_PER_PAGE,lineCount);
 const pattern=React.useMemo(()=>finding?findPattern(find.query,true):null,[finding,find.query]);
 function centerLine(element:HTMLElement|null){
  const area=viewport.current;
  if(!area?.clientHeight||!element||!area.contains(element))return;
  const row=element.getBoundingClientRect();
  area.scrollTop+=row.top-area.getBoundingClientRect().top-area.clientTop+(row.height-area.clientHeight)/2;
 }
 useEffect(()=>{
  const area=viewport.current;
  if(!content||!area)return;
  function positionWhenVisible(){
   if(!area?.clientHeight||area.closest('[hidden]'))return false;
   if(refreshScroll.current){
    area.scrollTop=refreshScroll.current.top;
    area.scrollLeft=refreshScroll.current.left;
    refreshScroll.current=undefined;
   }else if(!restored.current&&scrollPosition?.top!==undefined){
    area.scrollTop=scrollPosition.top;
    area.scrollLeft=scrollPosition.left??0;
   }else{
    if(activeMatch!==undefined)centerLine(foundLine.current);
    else centerLine(target.current);
   }
   restored.current=true;
   if(!preview&&content?.kind==='text')saveScroll(area,visibleLine);
   return true;
  }
  if(positionWhenVisible())return;
  const observer=new ResizeObserver(()=>{
   if(positionWhenVisible())observer.disconnect();
  });
  observer.observe(area);
  return()=>observer.disconnect();
 },[content,line,preview,activeMatch]);
 useEffect(()=>{
  if(!previewMatch)return;
  previewMatch.dataset.findActive='true';
  centerLine(previewMatch);
  return()=>{delete previewMatch.dataset.findActive};
 },[previewMatch]);
 function saveScroll(area:HTMLElement,viewLine?:number){
  if(!scrollPosition||area.closest('[hidden]')||!area.clientHeight)return;
  const {scrollTop,scrollLeft}=area;
  if(scrollPosition.top===scrollTop&&scrollPosition.left===scrollLeft&&scrollPosition.line===viewLine)return;
  scrollPosition.line=viewLine;
  scrollPosition.top=scrollTop;
  scrollPosition.left=scrollLeft;
  onScrollPositionChange?.();
 }
 function rememberScroll(event:React.UIEvent<HTMLElement>){
  saveScroll(event.currentTarget,!preview&&content?.kind==='text'?visibleLine:scrollPosition?.line);
 }
 function goTo(next:number){
  setFinding(false);
  setJump(String(next));
  if(next===line&&!finding)centerLine(target.current);
  else setLine(next);
 }
 function closeFind(){
  if(activeMatch!==undefined)goTo(activeMatch+1);
  else setFinding(false);
 }
 const backButton=<button className="file-icon-button" ref={back} type="button" aria-label={backLabel} title={backLabel} onClick={onBack}><FileActionIcon name="back"/></button>;
 const requestedLine=Number(jump);
 const validLine=!!lines&&Number.isInteger(requestedLine)&&requestedLine>=1&&requestedLine<=lines.length;
 return <div className="project-file-view" data-expanded={expanded||undefined} onKeyDown={event=>{
  if(text&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){
   event.preventDefault();event.stopPropagation();setFinding(true);findInput.current?.focus({preventScroll:true});
  }
  if(expanded&&event.key==='Escape'){
   event.preventDefault();event.stopPropagation();setExpanded(false);
  }
 }}>
  <div className="git-diff-heading">{backFirst&&backButton}<h2 id={headingId}>Working file</h2>
   <div className="project-file-actions">
    <OpenEditorButtons project={project} file={location.path}/>
    {canPreview&&<button className="file-icon-button" type="button" aria-label={preview?'Show source':'Preview Markdown'} title={preview?'Show source':'Preview Markdown'} onClick={()=>{
     if(scrollPosition){
      scrollPosition.preview=!preview;
      scrollPosition.top=undefined;
      scrollPosition.left=undefined;
      onScrollPositionChange?.();
     }
     setPreferPreview(!preview);
    }}><FileActionIcon name={preview?'code':'markdown'}/></button>}
    {text&&<button className="file-icon-button" ref={findButton} type="button" aria-label="Find in file" title="Find in file" aria-expanded={finding} onClick={()=>{if(finding)closeFind();else setFinding(true)}}><FileActionIcon name="find"/></button>}
    <button className="file-icon-button" type="button" aria-label="Refresh file" title="Refresh file"
     disabled={reloading||(!content&&!error)} onClick={()=>{setError('');setReloading(true);setRevision(value=>value+1)}}>
     <FileActionIcon name="refresh"/>
    </button>
    <button className="file-icon-button" type="button" aria-label={expanded?'Exit full screen':'Full screen'} title={expanded?'Exit full screen':'Full screen'} aria-expanded={expanded} onClick={()=>setExpanded(value=>!value)}><FileActionIcon name={expanded?'collapse':'expand'}/></button>
    {!backFirst&&backButton}
   </div></div>
  <p className="project-file-path" title={project}>{location.path}</p>
  {finding&&<FindBar label="Find in file" find={find} inputRef={findInput} onClose={()=>{closeFind();findButton.current?.focus({preventScroll:true})}}/>}
  {lines&&!preview&&line>lines.length&&<p role="status">Line {line} is outside this version of the file.</p>}
  {lines&&!preview&&<form className="git-diff-controls project-file-jump" onSubmit={event=>{event.preventDefault();if(validLine)goTo(requestedLine)}}>
   <label>Go to line <input type="number" min={1} max={lines.length} value={jump} onChange={event=>setJump(event.target.value)}/></label>
   <button className="file-compact-button" type="submit" disabled={!validLine}>Go</button>
  </form>}
  {!preview&&lineCount>LINES_PER_PAGE&&<nav className="project-line-pages" aria-label="File pages">
   <button className="file-compact-button" type="button" disabled={pageStart===0} onClick={()=>goTo(pageStart-LINES_PER_PAGE+1)}>Previous lines</button>
   <span>Lines {pageStart+1}–{pageEnd} of {lineCount}</span>
   <button className="file-compact-button" type="button" disabled={pageEnd===lineCount} onClick={()=>goTo(pageEnd+1)}>Next lines</button>
  </nav>}
  {error&&<p className="error" role="alert">{error}</p>}
  {content===null?(error?null:<p role="status">Loading working file…</p>):
   content.kind==='image'?<div className="project-file-image" ref={element=>{viewport.current=element}} onScroll={rememberScroll}>
    <img src={content.src} alt={location.path} onError={()=>setError('Could not display the image preview.')}/>
   </div>:
   text===''?<p role="status">This file is empty.</p>:
   preview?<div className="project-markdown-preview" ref={element=>{viewport.current=element}} onScroll={rememberScroll} tabIndex={0} aria-label="Markdown preview"><AnswerMarkdown text={content.text}/></div>:
    <pre className="project-file-text" ref={element=>{viewport.current=element}} onScroll={rememberScroll} tabIndex={0} aria-label="Read-only source code"><code>{lines?.slice(pageStart,pageEnd).map((content,offset)=>{
     const index=pageStart+offset;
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
