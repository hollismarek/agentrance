import React,{useEffect,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';

const labels:Record<string,string>={
 connecting:'Connecting…',connected:'Connected',disabled:'Disabled',
 authorization_required:'Authorization required',failed:'Connection failed',unknown:'Status unavailable',
};
type Server={name:string;status:string;toolCount:number|null;toolNames?:string[]};

export function McpServers({id,onLoadTool}:{id:string;onLoadTool?:(identifier:string)=>void}){
 const [servers,setServers]=useState<Server[]|null>(null);
 const [error,setError]=useState(false);
 useEffect(()=>{
  let active=true,revision=0;
  function refresh(){
   if(!active)return;
   const request=++revision;
   void invoke<Server[]|null>('mcp_servers',{id}).then(value=>{
    if(active&&request===revision){setServers(value);setError(false)}
   }).catch(()=>{if(active&&request===revision)setError(true)});
  }
  const subscription=listen<string>('mcp-status-changed',({payload})=>{if(payload===id)refresh()});
  void subscription.then(refresh).catch(()=>{if(active)setError(true)});
  return()=>{active=false;void subscription.then(unlisten=>unlisten()).catch(()=>{})};
 },[id]);
 return <section className="mcp-server-status" aria-label="MCP servers">
  {error?<div role="alert">Could not read MCP status.</div>:servers===null?<div>MCP status unavailable.</div>:
   !servers.length?<div>No MCP servers reported.</div>:
   <ul>{servers.map(server=><li key={server.name}>{server.name} · {labels[server.status]??labels.unknown}
    {server.status==='connected'&&server.toolCount!==null&&` · ${server.toolCount} tools`}
    {server.status==='connected'&&!!server.toolNames?.length&&
     <select className="mcp-load-tool" aria-label={`Load tool from ${server.name}`} value="" disabled={!onLoadTool}
      onChange={event=>{
       const tool=event.currentTarget.value;
       if(tool)onLoadTool?.(`tool::${server.name}::${tool}`);
      }}>
      <option value="" disabled>Load tool…</option>
      {server.toolNames.map(tool=><option key={tool} value={tool}>{tool}</option>)}
     </select>}
    </li>)}</ul>}
 </section>;
}
