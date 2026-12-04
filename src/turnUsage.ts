import type {ActivityEvent} from './activity';

export type TurnUsage={inputTokens?:number;outputTokens?:number;totalTokens?:number};
const numbers=new Intl.NumberFormat();
const credits=new Intl.NumberFormat(undefined,{maximumSignificantDigits:6});

export function turnUsage(value:unknown):TurnUsage|undefined {
 if(!value||typeof value!=='object')return;
 const report=value as Record<string,unknown>;
 const counts:TurnUsage={};
 for(const key of ['inputTokens','outputTokens','totalTokens'] as const){
  const count=report[key];
  if(typeof count==='number'&&Number.isSafeInteger(count)&&count>=0)counts[key]=count;
 }
 if(Object.keys(counts).length)return counts;
}

export function kiroCredits(value:unknown):number|undefined {
 if(typeof value==='number'&&Number.isFinite(value)&&value>=0)return value;
}

export function lastPromptUsage(events:ActivityEvent[]){
 for(let i=events.length-1;i>=0;i--){
  const event=events[i];
  if(event.kind==='done')return {tokens:turnUsage(event.data?.usage),credits:kiroCredits(event.data?.kiroCredits)};
 }
}

export function formatCredits(count:number):string {
 return credits.format(count);
}

export function formatTokens(count:number|undefined):string {
 return count===undefined?'Unavailable':numbers.format(count);
}
