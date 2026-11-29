import React from 'react';

function rpcMessage(line:string):string|null {
 const start=line.indexOf('{');
 if(start<0)return null;
 try{
  const error=JSON.parse(line.slice(start));
  if(typeof error?.code==='number'&&typeof error.message==='string'&&error.message.trim()){
   return line.slice(0,start)+error.message;
  }
 }catch{/* Ordinary errors can contain braces. Keep them intact. */}
 return null;
}

export function ProviderError({text}:{text:string}){
 let structured=false;
 const summary=text.split('\n').map(line=>{
  const decoded=rpcMessage(line);
  if(decoded===null)return line;
  structured=true;
  return decoded;
 }).join('\n');
 return <div className="provider-error">
  <div className="provider-error-summary">{summary}</div>
  {structured&&<details className="provider-error-details">
   <summary>Technical details</summary>
   <pre>{text}</pre>
  </details>}
 </div>;
}
