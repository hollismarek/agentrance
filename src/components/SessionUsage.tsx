import React from 'react';
import {agentName,modelSelection} from '../agents';
import {formatContext,formatContextFraction,sessionContext} from '../contextUsage';
import {formatCredits,formatTokens,kiroCredits,lastPromptUsage} from '../turnUsage';
import {KiroAccountUsage,kiroAccountUsageConnection} from './KiroAccountUsage';
import type {Session} from '../types';

const formatCost=new Intl.NumberFormat(undefined,{maximumSignificantDigits:12});

export function SessionUsage({session}:{session:Session}){
 const {report,counts,fraction,current,beforeCompaction}=sessionContext(session);
 const accountConnection=kiroAccountUsageConnection(session);
 const latest=lastPromptUsage(session.items);
 const turn=latest?.tokens;
 const cost=report?.cost as {amount:number;currency:string}|null|undefined;
 const costAvailable=!!cost&&Number.isFinite(cost.amount)&&cost.amount>=0&&typeof cost.currency==='string'&&!!cost.currency.trim();
 const model=agentName(modelSelection(session.items));
 const context=counts?formatContext(counts):fraction!==undefined?formatContextFraction(fraction):undefined;
 const credits=latest?.credits;
 const sessionCreditEvent=session.items.slice().reverse().find(event=>event.kind==='kiro_session_credits');
 const sessionCredits=kiroCredits(sessionCreditEvent?.data);
 return <section>
  {report&&<p>{beforeCompaction?'Latest report predates compaction. Waiting for updated context usage.':current?'Latest ACP report for this connection.':'Last recorded ACP usage report.'}</p>}
  {(model||context||costAvailable||sessionCredits!==undefined||credits!==undefined)&&<dl className="connection-fields">
   {model&&<><dt>{session.live?'Selected model':'Last selected model'}</dt><dd>{model}</dd></>}
   {context&&<><dt>Context used</dt><dd>{context}</dd></>}
   {costAvailable&&<><dt>Session cost</dt><dd>{formatCost.format(cost.amount)} {cost.currency}</dd></>}
   {sessionCredits!==undefined&&<><dt>Kiro session credits</dt><dd>{formatCredits(sessionCredits)}</dd></>}
   {credits!==undefined&&<><dt>Kiro credits for last prompt</dt><dd>{formatCredits(credits)}</dd></>}
  </dl>}
  {turn&&<>
   <h3>Provider-reported token usage</h3>
   <dl className="connection-fields">
    {turn.inputTokens!==undefined&&<><dt>Input tokens</dt><dd>{formatTokens(turn.inputTokens)}</dd></>}
    {turn.outputTokens!==undefined&&<><dt>Output tokens</dt><dd>{formatTokens(turn.outputTokens)}</dd></>}
    {turn.totalTokens!==undefined&&<><dt>Reported total</dt><dd>{formatTokens(turn.totalTokens)}</dd></>}
   </dl>
   <p className="muted">These counts come from the last finished prompt’s reply. Depending on the provider, they may cover that prompt or the whole session.</p>
  </>}
  {!report&&credits===undefined&&sessionCredits===undefined&&!turn&&<p>No usage has been reported for this conversation.</p>}
  {accountConnection===null&&<p className="muted">This Kiro connection does not offer an account credit lookup.</p>}
  {accountConnection&&<KiroAccountUsage key={session.id+accountConnection} id={session.id}/>}
 </section>;
}
