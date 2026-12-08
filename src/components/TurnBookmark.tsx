import React,{useId,useRef,useState} from 'react';
import {FileActionIcon} from './FileActionIcon';

export function BookmarkIcon({direction,filled=false}:{direction?:'previous'|'next';filled?:boolean}){
 return <svg className="bookmark-icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
  <path d="M4.5 2.5h11v15l-5.5-3.5-5.5 3.5z" fill={filled?'currentColor':'none'}/>
  {direction==='previous'&&<path d="M10 12V6m-2.5 2.5L10 6l2.5 2.5"/>}
  {direction==='next'&&<path d="M10 6v6m-2.5-2.5L10 12l2.5-2.5"/>}
 </svg>;
}

export function TurnBookmark({note,onChange}:{note:string|undefined;onChange:(note:string|undefined)=>void}){
 const noteId=useId();
 const marked=note!==undefined;
 const [editing,setEditing]=useState(false);
 const [draft,setDraft]=useState('');
 const noteButton=useRef<HTMLButtonElement>(null);
 const noteLabel=note?'Edit note':'Add note';
 const label=marked?'Remove bookmark':'Bookmark turn';
 function closeEditor(){
  setEditing(false);
  noteButton.current?.focus({preventScroll:true});
 }
 return <div className="turn-bookmark">
  <button type="button" aria-label={label} aria-pressed={marked} aria-describedby={note?noteId:undefined} title={note?undefined:label}
   onClick={()=>{setEditing(false);onChange(marked?undefined:'')}}>
   <BookmarkIcon filled={marked}/>{note&&<span id={noteId} className="bookmark-note-tooltip">{note}</span>}
  </button>
  {marked&&<button ref={noteButton} className={note?'bookmark-note-present':undefined} type="button"
   aria-label={noteLabel} title={noteLabel} aria-expanded={editing} onClick={()=>{setDraft(note);setEditing(true)}}>
   <FileActionIcon name="note"/>
  </button>}
  {marked&&editing&&<form className="bookmark-note-editor" onSubmit={event=>{event.preventDefault();onChange(draft.trim());closeEditor()}}
   onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeEditor()}}}>
   <label>Bookmark note <input autoFocus maxLength={300} value={draft} onChange={event=>setDraft(event.target.value)}/></label>
   <button type="submit" aria-label="Save note" title="Save note"><FileActionIcon name="check"/></button>
   <button type="button" aria-label="Cancel note editing" title="Cancel note editing" onClick={closeEditor}><FileActionIcon name="close"/></button>
   {note&&<button type="button" aria-label="Delete note" title="Delete note" onClick={()=>{onChange('');closeEditor()}}>
    <FileActionIcon name="trash"/>
   </button>}
  </form>}
 </div>;
}
