import React,{useContext,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {EditorPreference} from '../useEditorPreference';
import {FileActionIcon} from './FileActionIcon';

export function OpenEditorButtons({project,file}:{project:string;file?:string}){
 const editor=useContext(EditorPreference);
 const [opening,setOpening]=useState(false);
 const [error,setError]=useState('');
 async function open(target?:string){
  if(opening)return;
  setOpening(true);setError('');
  try{await invoke('open_project_in_editor',{project,file:target??null,editor})}
  catch(reason){setError(String(reason))}
  finally{setOpening(false)}
 }
 return <>
  {file&&<button className="file-icon-button" type="button" aria-label="Open file in editor" title="Open file in editor" disabled={opening} onClick={()=>void open(file)}><FileActionIcon name="editor-file"/></button>}
  <button className="file-icon-button" type="button" aria-label={editor?'Open project in editor':'Show in file manager'} title={editor?'Open project in editor':'Show in file manager'} disabled={opening} onClick={()=>void open()}><FileActionIcon name="editor-folder"/></button>
  {error&&<span className="error editor-launch-error" role="alert">{error}</span>}
 </>;
}
