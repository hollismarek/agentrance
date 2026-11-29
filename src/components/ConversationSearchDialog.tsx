import React,{useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {SavedSession} from '../types';
import {chatTitle} from '../history';

type Results={hits:{session:SavedSession;snippet:string;turn:number|null}[];limited:boolean};

export default function ConversationSearchDialog({onClose,onOpen}:{onClose:()=>void;onOpen:(session:SavedSession,query:string,turn:number|null)=>void}){
 const [query,setQuery]=useState('');
 const [results,setResults]=useState<Results|null>(null);
 const [searching,setSearching]=useState(false);
 const [error,setError]=useState('');
 const pending=useRef(0);
 const panel=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const previous=document.activeElement as HTMLElement|null;
  panel.current?.querySelector('input')?.focus();
  return()=>{pending.current++;if(previous?.isConnected)previous.focus()};
 },[]);
 async function search(){
  if(!query.trim()||searching)return;
  const request=++pending.current;
  setSearching(true);setResults(null);setError('');
  try{
   const result=await invoke<Results>('search_conversations',{query:query.trim()});
   if(request===pending.current)setResults(result);
  }catch(reason){if(request===pending.current)setError(String(reason))}
  finally{if(request===pending.current)setSearching(false)}
 }
 return <div className="overlay help-overlay"><div className="history-dialog conversation-search-dialog" ref={panel} role="dialog" aria-modal="true" aria-labelledby="conversation-search-title" onKeyDown={event=>{
  if(event.key==='Escape'){event.preventDefault();onClose()}
  if(event.key==='Tab'){
   const controls=Array.from(panel.current?.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)')??[]);
   if(event.shiftKey&&document.activeElement===controls[0]){event.preventDefault();controls.at(-1)?.focus()}
   else if(!event.shiftKey&&document.activeElement===controls.at(-1)){event.preventDefault();controls[0]?.focus()}
  }
 }}>
  <div className="git-diff-heading"><h2 id="conversation-search-title">Search conversations</h2><button type="button" onClick={onClose}>Close</button></div>
  <form className="find-bar" onSubmit={event=>{event.preventDefault();void search()}}>
   <input type="search" aria-label="Search saved conversations" placeholder="Search titles, projects, prompts and replies" value={query} maxLength={200}
    onChange={event=>{pending.current++;setQuery(event.target.value);setSearching(false);setResults(null);setError('')}}/>
   <button type="submit" disabled={!query.trim()||searching}>Search</button>
  </form>
  {searching&&<p role="status">Searching…</p>}
  {error&&<p className="error" role="alert">{error}</p>}
  {results&&!results.hits.length&&<p role="status">No matching conversations.</p>}
  {results?.limited&&<p role="status">Showing the 50 most recent matching conversations. Refine your search for more specific results.</p>}
  {!!results?.hits.length&&<ul className="conversation-search-results">{results.hits.map(({session,snippet,turn})=><li key={session.id}>
   <button type="button" onClick={()=>onOpen(session,query.trim(),turn)}>
    <strong>{chatTitle(session)}</strong>
    <small>{session.provider} · {session.cwd}</small>
    <span>{snippet}</span>
   </button>
  </li>)}</ul>}
 </div></div>;
}
