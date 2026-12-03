import React,{useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {Provider} from '../types';
import {ProviderError} from './ProviderError';

export function needsKiroSignIn(error:unknown):boolean {
 return typeof error==='string'&&/auth(?:entication)?(?:[_ -]| is )required|not (?:logged|signed) in|(?:login|sign[ -]?in) required|(?:login|session) (?:has )?expired|kiro-cli (?:acp --)?login/i.test(error);
}

export function KiroSignIn({provider,onReconnect,reconnecting}:{provider?:Provider;onReconnect?:()=>void;reconnecting?:boolean}){
 const [opening,setOpening]=useState(false);
 const [opened,setOpened]=useState(false);
 const [error,setError]=useState('');
 if(!provider||!/(?:^|[\\/])kiro-cli(?:\.exe)?$/i.test(provider.executable))return null;
 const target=provider;
 async function signIn(){
  setOpening(true);setOpened(false);setError('');
  try{
   await invoke('sign_in_to_kiro',{provider:target});
   setOpened(true);
  }catch(error){setError(String(error))}
  finally{setOpening(false)}
 }
 return <div className="provider-sign-in">
  <button type="button" disabled={opening} onClick={()=>void signIn()}>{opening?'Opening sign-in…':'Sign in to Kiro'}</button>
  {opened&&<p role="status">Finish signing in through the terminal or browser, then retry the connection.</p>}
  {opened&&onReconnect&&<button type="button" disabled={reconnecting} onClick={onReconnect}>Retry connection</button>}
  {error&&<div role="alert"><ProviderError text={error}/></div>}
 </div>;
}
