import React,{useMemo,useState} from 'react';

export function findPattern(query:string,global=false):RegExp|null {
 const needle=query.trim();
 return needle?new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),global?'giu':'iu'):null;
}

export function useFind(text:readonly string[]){
 const [query,setQuery]=useState('');
 const [index,setIndex]=useState(0);
 const [preferred,setPreferred]=useState<number>();
 const matches=useMemo(()=>{
  const pattern=findPattern(query);
  return pattern?text.flatMap((value,index)=>pattern.test(value)?[index]:[]):[];
 },[query,text]);
 const preferredIndex=preferred===undefined?-1:matches.indexOf(preferred);
 const selected=preferredIndex>=0?preferredIndex:Math.min(index,Math.max(0,matches.length-1));
 return {
  query,matches,selected,active:matches[selected],
  change(value:string,anchor?:number){setQuery(value);setIndex(0);setPreferred(anchor)},
  move(direction:number){if(matches.length){setPreferred(undefined);setIndex((selected+direction+matches.length)%matches.length)}},
 };
}

export function FindBar({label,find,onClose,inputRef}:{label:string;find:ReturnType<typeof useFind>;onClose:()=>void;inputRef?:React.Ref<HTMLInputElement>}){
 return <div className="find-bar" role="search" aria-label={label} onKeyDown={event=>{
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();onClose()}
 }}>
  <input ref={inputRef} type="search" aria-label={label} autoFocus value={find.query} maxLength={200}
   onChange={event=>find.change(event.target.value)} onKeyDown={event=>{
    if(event.key==='Enter'&&!event.nativeEvent.isComposing){event.preventDefault();find.move(event.shiftKey?-1:1)}
   }}/>
  <span role="status">{find.query.trim()?(find.matches.length?`${find.selected+1} of ${find.matches.length}`:'No matches'):null}</span>
  <button type="button" disabled={!find.matches.length} onClick={()=>find.move(-1)}>Previous</button>
  <button type="button" disabled={!find.matches.length} onClick={()=>find.move(1)}>Next</button>
  <button type="button" onClick={onClose} aria-label="Close find">×</button>
 </div>;
}
