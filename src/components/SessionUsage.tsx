import React from 'react';
import {agentName,modelSelection} from '../agents';
import {formatContext,formatContextFraction,sessionContext} from '../contextUsage';
import type {Session} from '../types';

const formatCost=new Intl.NumberFormat(undefined,{maximumSignificantDigits:12});

export function SessionUsage({session}:{session:Session}){
 const {report,counts,fraction,current,beforeCompaction}=sessionContext(session);
 const cost=report?.cost as {amount:number;currency:string}|null|undefined;
 const costAvailable=!!cost&&Number.isFinite(cost.amount)&&cost.amount>=0&&typeof cost.currency==='string'&&!!cost.currency.trim();
 return <section>
  <p>{beforeCompaction?'Latest report predates compaction. Waiting for updated context usage.':current?'Latest ACP report for this connection.':report?'Last recorded ACP usage report.':'No ACP usage update has been received for this conversation.'}</p>
  <dl className="connection-fields">
   <dt>{session.live?'Selected model':'Last selected model'}</dt><dd>{agentName(modelSelection(session.items))??'Unavailable'}</dd>
   <dt>Context used</dt><dd>{counts?formatContext(counts):fraction!==undefined?formatContextFraction(fraction):'Unavailable'}</dd>
   <dt>Session cost</dt><dd>{costAvailable?`${formatCost.format(cost.amount)} ${cost.currency}`:'Unavailable'}</dd>
  </dl>
  <p className="muted">Context counts describe the conversation’s context window. Session cost is the cumulative amount reported by the provider. Account balances are outside ACP session reporting.</p>
 </section>;
}
