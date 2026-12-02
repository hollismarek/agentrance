import React,{useState} from 'react';
import {invoke} from '@tauri-apps/api/core';

export function ExternalLink({href,children}:{href:string;children:React.ReactNode}){
 const [error,setError]=useState('');
 async function open(){
  setError('');
  try{await invoke('open_web_link',{url:href})}
  catch(reason){setError(String(reason))}
 }
 return <>
  <button type="button" role="link" className="external-web-link" title={href} onClick={()=>void open()}>{children}</button>
  {error&&<span className="error" role="alert"> {error}</span>}
 </>;
}
