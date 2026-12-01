import React,{useLayoutEffect,useRef} from 'react';
import {ProjectFileView,type ProjectFileLocation} from './ProjectFileView';

export default function ReferencedFileDialog({project,location,onClose}:{
 project:string;location:ProjectFileLocation;onClose:()=>void;
}){
 const dialog=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const previous=document.activeElement as HTMLElement|null;
  return()=>{if(previous?.isConnected)previous.focus()};
 },[]);
 return <div className="overlay help-overlay"><div ref={dialog} className="history-dialog git-diff-dialog"
  role="dialog" aria-modal="true" aria-labelledby="referenced-file-title" onKeyDown={event=>{
   if(event.key==='Escape'){event.preventDefault();onClose()}
   if(event.key!=='Tab')return;
   const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>(
    'button:not(:disabled),input:not(:disabled),a[href],summary,[tabindex="0"]')??[])
    .filter(element=>element.getClientRects().length>0);
   const first=controls[0],last=controls.at(-1);
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus()}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus()}
  }}>
  <ProjectFileView project={project} location={location} onBack={onClose} headingId="referenced-file-title" backLabel="Close"/>
 </div></div>;
}
