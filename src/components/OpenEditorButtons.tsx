import React,{useContext,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {EditorPreference} from '../useEditorPreference';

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
  {file&&<button type="button" disabled={opening} onClick={()=>void open(file)}>Open file in editor</button>}
  <button type="button" disabled={opening} onClick={()=>void open()}>{editor?'Open project in editor':'Open project folder'}</button>
  {error&&<span className="error editor-launch-error" role="alert">{error}</span>}
 </>;
}
