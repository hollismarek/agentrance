import React,{useId,useState} from 'react';
import {open} from '@tauri-apps/plugin-dialog';
import {FileActionIcon} from './FileActionIcon';
export function ProjectField({value,onChange,onBrowseSelection,choices}:{value:string;onChange:(value:string)=>void;onBrowseSelection?:(value:string)=>void;choices:string[]}){
 const id=useId();
 const [picking,setPicking]=useState(false),[error,setError]=useState('');
 async function browse(){
  if(picking)return;setPicking(true);setError('');
  try{const path=await open({directory:true,multiple:false,title:'Choose project folder'});if(typeof path==='string')(onBrowseSelection??onChange)(path)}
  catch(e){setError(`Could not open folder picker: ${e}`)}finally{setPicking(false)}
 }
 return <div className="project-field"><label htmlFor={id+'-path'}>Project folder</label>
  <div className="project-path"><input id={id+'-path'} aria-label="Project folder" list={id} value={value} placeholder="Choose a folder or enter its full path" onChange={e=>onChange(e.target.value)}/>
  <button className="file-icon-button" type="button" aria-label={picking?'Choosing project folder':'Browse for project folder'} title={picking?'Choosing…':'Browse…'} onClick={()=>void browse()} disabled={picking}><FileActionIcon name="folder"/></button></div>
  <datalist id={id}>{choices.map(path=><option key={path} value={path}/>)}</datalist>
  <small>Use an existing absolute folder path. Provider defaults stay unchanged.</small>
  {error&&<small role="alert">{error}</small>}
 </div>;
}
