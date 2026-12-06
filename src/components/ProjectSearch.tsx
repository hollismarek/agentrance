import React,{useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {ProjectFileLocation} from './ProjectFileView';

type Hit=ProjectFileLocation & {excerpt:string};
type SearchResult={hits:Hit[];limited:boolean};

export function ProjectSearch({project,showHidden,onOpen,onClose}:{
 project:string;showHidden:boolean;onOpen:(location:ProjectFileLocation,button:HTMLButtonElement)=>void;onClose:()=>void;
}){
 const [query,setQuery]=useState('');
 const [result,setResult]=useState<SearchResult>();
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const input=useRef<HTMLInputElement>(null);
 useEffect(()=>{input.current?.focus({preventScroll:true})},[]);
 async function search(){
  const needle=query.trim();
  if(!needle||busy)return;
  setBusy(true);setError('');setResult(undefined);
  try{setResult(await invoke<SearchResult>('search_project_files',{project,query:needle,showHidden}))}
  catch(reason){setError(String(reason))}
  finally{setBusy(false)}
 }
 return <section className="project-search" aria-label="Search project files">
  <form className="git-diff-controls" role="search" onSubmit={event=>{event.preventDefault();void search()}}>
   <input ref={input} type="search" aria-label="Search project files" placeholder="Search file contents" value={query}
    maxLength={200} readOnly={busy} onChange={event=>{setQuery(event.target.value);setResult(undefined);setError('')}}/>
   <button type="submit" disabled={busy||!query.trim()}>Search</button>
   <button type="button" onClick={onClose}>Back to files</button>
  </form>
  {busy&&<p role="status">Searching project…</p>}
  {error&&<p className="error" role="alert">{error}</p>}
  {result&&<>
   <p role="status">{result.hits.length?result.hits.length+' matching lines':'No matching lines'}{result.limited&&'. Search reached a size, time, or result limit.'}</p>
   <ul className="project-search-results">{result.hits.map(hit=><li key={JSON.stringify([hit.path,hit.line])}>
    <button type="button" onClick={event=>onOpen({path:hit.path,line:hit.line},event.currentTarget)}>
     <strong>{hit.path}:{hit.line}</strong>
     <span>{hit.excerpt}</span>
    </button>
   </li>)}</ul>
  </>}
 </section>;
}
