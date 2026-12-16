import type {Session} from './types';

export type ContextCounts={used:number;size:number};
export type ContextMeasurement=ContextCounts|{fraction:number};
const numbers=new Intl.NumberFormat();
const percents=new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1});
export const formatContextFraction=(fraction:number)=>percents.format(fraction);

export function contextCounts(report:unknown):ContextCounts|undefined {
 const counts=report as Partial<ContextCounts>|null|undefined;
 const used=counts?.used,size=counts?.size;
 if(typeof used==='number'&&Number.isSafeInteger(used)&&used>=0&&
    typeof size==='number'&&Number.isSafeInteger(size)&&size>=0)return {used,size};
}

function contextFraction(report:Record<string,unknown>|undefined){
 const percentage=report?.percentage;
 return typeof percentage==='number'&&Number.isFinite(percentage)&&percentage>=0&&percentage<=100?percentage/100:undefined;
}

export function contextMeasurement(report:Record<string,unknown>|undefined):ContextMeasurement|undefined {
 const counts=contextCounts(report);
 if(counts)return counts;
 const fraction=contextFraction(report);
 if(fraction!==undefined)return {fraction};
}

export function formatContext(counts:ContextMeasurement){
 if('fraction' in counts)return formatContextFraction(counts.fraction);
 return `${numbers.format(counts.used)} / ${numbers.format(counts.size)} tokens`;
}

export function sessionContext(session:Session){
 let report:Record<string,unknown>|undefined,connectionId:unknown,foundHandshake=false;
 let reportIndex=-1,latestCompaction=-1;
 for(let index=session.items.length-1;index>=0;index--){
  const {kind,data}=session.items[index];
  if(kind==='session_usage'&&!report&&data&&typeof data==='object'){
   report=data;reportIndex=index;
  }
  if(latestCompaction===-1&&kind==='compaction'&&data?.status==='completed'&&!foundHandshake)latestCompaction=index;
  if(!foundHandshake&&(kind==='identity'||kind==='connection_started')){
   connectionId=data?.agentranceConnectionId;
   foundHandshake=true;
  }
  if(report&&foundHandshake)break;
 }
 const current=!!report&&session.live&&!session.resuming&&typeof connectionId==='string'&&
  report.agentranceConnectionId===connectionId;
 return {report,counts:contextCounts(report),fraction:contextFraction(report),current,
  beforeCompaction:current&&latestCompaction>reportIndex};
}
