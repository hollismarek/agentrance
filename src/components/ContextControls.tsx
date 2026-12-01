import React,{useMemo} from 'react';
import type {Session} from '../types';
import {formatContext,formatContextFraction,sessionContext} from '../contextUsage';
import {sessionApprovals} from '../approvalState';
import {comparisonUnavailable} from '../compareTargets';
import {sessionSlashCommands} from '../slashCommands';

export type CompactRoute='command'|'kiro';

function compactionRoute(session:Session):CompactRoute|undefined{
 if(!session.live)return;
 for(let i=session.items.length-1;i>=0;i--){
  const {kind,data}=session.items[i];
  if(kind!=='identity'&&kind!=='connection_started')continue;
  const methods=data?.agentCapabilities?._meta?.kiro?.extensionMethods;
  if(Array.isArray(methods)&&methods.includes('_kiro/session/compact'))return 'kiro';
  break;
 }
 if(sessionSlashCommands(session.items).some(command=>command.name==='compact'))return 'command';
}

export function ContextMeter({session}:{session:Session}){
 const {counts,fraction,current,beforeCompaction}=useMemo(()=>sessionContext(session),
  [session.items,session.live,session.resuming]);
 const filled=counts&&counts.size>0?counts.used/counts.size:fraction;
 const percent=filled===undefined?'':formatContextFraction(filled);
 const label=!counts&&fraction===undefined?'Context unavailable':!current?'Last context':beforeCompaction?'Before compaction':'Context';
 return <span className="context-reading muted" title={counts?formatContext(counts):fraction!==undefined?'Provider-reported context usage':'The provider has not reported context usage'}>
  {filled!==undefined&&<meter min={0} max={1} value={Math.min(filled,1)} aria-label={label}/>}
  <span>{label}{percent&&` ${percent}`}</span>
 </span>;
}

export function CompactContextButton({session,onCompact}:{session:Session;onCompact:(route:CompactRoute)=>void}){
 const route=useMemo(()=>compactionRoute(session),[session.live,session.items]);
 if(!route||comparisonUnavailable(session))return null;
 return <button type="button" className="compact-context-button"
  disabled={sessionApprovals(session).length>0}
  onClick={()=>onCompact(route)} title="Ask the provider to compact this conversation">Compact now</button>;
}
