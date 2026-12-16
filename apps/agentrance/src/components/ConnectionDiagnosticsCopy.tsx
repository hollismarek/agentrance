import React from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {Provider} from '../types';
import {CopyButton} from './CopyButton';
import {needsKiroSignIn} from './KiroSignIn';

export function ConnectionDiagnosticsCopy({text}:{text:()=>Promise<string>}){
 return <>
  <CopyButton text={text} label="Copy connection diagnostics"/>
  <p className="muted">The report may include local paths and MCP server names. Review it before sharing.</p>
 </>;
}

function failureReason(error:string,projectValidationFailed:boolean):string {
 const summary=error.split(/\nProvider diagnostics \(stderr, last \d+ bytes\):\n/,1)[0];
 if(projectValidationFailed||/original project directory .* is unavailable|selected folder is missing or invalid|^Could not validate the project/i.test(summary))
  return 'Project folder unavailable or invalid';
 if(/^Cannot find provider executable|^Provider executable (?:must be|.* is missing or not executable)|^Windows \.cmd\/\.bat wrappers/i.test(summary))
  return 'Provider executable could not be resolved';
 if(/^Cannot start /i.test(summary))return 'Provider process could not start';
 if(/Provider response timed out/i.test(summary))return 'Provider connection timed out';
 if(needsKiroSignIn(error))return 'Provider sign-in required or expired';
 if(/did not negotiate ACP v1/i.test(summary))return 'Expected ACP protocol version was not negotiated';
 if(/does not support continuing saved ACP conversations/i.test(summary))return 'Provider did not advertise session continuation';
 if(/Provider process exited|Provider disconnected/i.test(summary))return 'Provider disconnected during setup';
 return 'Provider connection failed';
}

export function FailedConnectionDiagnostics({provider,directory,error,projectValidationFailed=false}:{
 provider:Provider;directory:string;error:string;projectValidationFailed?:boolean;
}){
 return <ConnectionDiagnosticsCopy text={async()=>{
  const report=await invoke<Record<string,unknown>>('failed_connection_diagnostics',{provider:{...provider,cwd:directory}});
  const reason=failureReason(error,projectValidationFailed);
  const connection=reason==='Project folder unavailable or invalid'?'Project validation failed':'Provider connection failed';
  return JSON.stringify({...report,connection,failureReason:reason},null,2);
 }}/>;
}
