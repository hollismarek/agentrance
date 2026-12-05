import React from 'react';
import {providerInitials,resolveProviderIcon} from '../providerIcons';
import type {Provider} from '../types';

export function ProviderMark({provider,name}:{provider?:Pick<Provider,'icon'|'id'|'name'|'executable'>;name:string}){
  const icon=resolveProviderIcon(provider??{id:'',name,executable:''});
  return <span className="provider-mark" data-icon={icon} aria-hidden="true">
    {icon==='copilot'&&<svg viewBox="0 0 16 16"><path d="M6.5 3.5H5a3 3 0 0 0 0 6h1.5v-6Zm3 0H11a3 3 0 0 1 0 6H9.5v-6ZM6.5 9.5H5a2.5 2.5 0 0 0 0 5h1.5v-5Zm3 0H11a2.5 2.5 0 0 1 0 5H9.5v-5Z"/></svg>}
    {icon==='codex'&&<svg viewBox="0 0 16 16"><path d="m5.5 3.5-3 4.5 3 4.5m5-9 3 4.5-3 4.5M9.5 2.5l-3 11"/></svg>}
    {icon==='gemini'&&<svg viewBox="0 0 16 16"><path d="M8 1.5c.8 3.1 2.4 4.7 6.5 6.5-4.1 1.8-5.7 3.4-6.5 6.5C7.2 11.4 5.6 9.8 1.5 8 5.6 6.2 7.2 4.6 8 1.5Z"/></svg>}
    {icon==='kiro'&&<span>K</span>}
    {icon==='opencode'&&<svg viewBox="0 0 16 16"><path d="m6 3.5-4 4.5 4 4.5m4-9 4 4.5-4 4.5"/></svg>}
    {icon==='terminal'&&<span className="provider-mark-terminal">&gt;_</span>}
    {icon==='generic'&&<span>{providerInitials(name)}</span>}
  </span>;
}
