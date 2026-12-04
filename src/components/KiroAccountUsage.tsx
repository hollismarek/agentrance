import React,{useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {formatCredits} from '../turnUsage';
import type {Session} from '../types';

type Balance={used:number;limit:number;remaining:number;reset:string|null};

export function kiroAccountUsageConnection(session:Session):string|null|undefined {
 if(!session.live||session.resuming)return;
 for(let i=session.items.length-1;i>=0;i--){
  const {kind,data}=session.items[i];
  if(kind!=='identity'&&kind!=='connection_started')continue;
  const kiro=data?.agentCapabilities?._meta?.kiro;
  const methods=kiro?.extensionMethods;
  if(Array.isArray(methods)&&methods.includes('_kiro/account/getUsage')&&typeof data?.agentranceConnectionId==='string')
   return data.agentranceConnectionId;
  return kiro&&typeof kiro==='object'?null:undefined;
 }
}

export function KiroAccountUsage({id}:{id:string}){
 const [balance,setBalance]=useState<Balance|null|undefined>();
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 async function check(){
  setLoading(true);setBalance(undefined);setError('');
  try{setBalance(await invoke<Balance|null>('kiro_account_usage',{id}))}
  catch(error){setError(String(error))}
  finally{setLoading(false)}
 }
 return <section>
  <h3>Kiro account</h3>
  <button type="button" disabled={loading} onClick={()=>void check()}>{loading?'Checking credits…':'Check account credits'}</button>
  {error&&<p role="alert">{error}</p>}
  {balance===null&&<p role="status">Kiro did not report a monthly credit limit for this account.</p>}
  {balance&&<dl className="connection-fields" aria-live="polite">
   <dt>Monthly credits remaining</dt><dd>{formatCredits(balance.remaining)}</dd>
   <dt>Monthly credits used</dt><dd>{formatCredits(balance.used)} / {formatCredits(balance.limit)}</dd>
   {balance.reset&&<><dt>Billing cycle resets</dt><dd>{balance.reset}</dd></>}
  </dl>}
 </section>;
}
