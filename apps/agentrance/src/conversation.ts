import type {ActivityEvent} from './activity';
import {kiroCredits,turnUsage,type TurnUsage} from './turnUsage';
import {contextMeasurement,type ContextMeasurement} from './contextUsage';
export type Compaction={id:string;offset:number;status:string;summary:string;error?:string;before?:ContextMeasurement;after?:ContextMeasurement};
export type RetryPrompt={text:string;attachmentNames:string[]};
export type ChatTurn={key:string;question:string|null;retryPrompt?:RetryPrompt;answer:string;errors:string[];complete:boolean;usage?:TurnUsage;kiroCredits?:number;stopReason?:string;compactions?:Compaction[];modelChange?:{from:string;to:string}};
export function conversationTurns(events:ActivityEvent[],busy=false):ChatTurn[]{
  const turns:ChatTurn[]=[];let current:ChatTurn|undefined;
  const compactions=new Map<string,Compaction>();
  let usage:ContextMeasurement|undefined;
  let awaitingUsage:Compaction|undefined;
  const finish=()=>{if(current)current.complete=true};
  const begin=(key:string,question:string|null)=>{current={key,question,answer:'',errors:[],complete:false};turns.push(current);return current};
  for(const [index,e] of events.entries()){
    const key=String(e.seq??`event-${index}`);
    if(e.kind==='session_usage'){
      usage=contextMeasurement(e.data);
      if(usage&&awaitingUsage){
        awaitingUsage.after=usage;
        awaitingUsage=undefined;
      }
    }else if((e.kind==='compaction'||e.kind==='compaction_chunk')&&typeof e.data?.compactionId==='string'){
      const id=e.data.compactionId;
      let compaction=compactions.get(id);
      if(!compaction){
        const standalone=!current||current.complete;
        const turn=standalone?begin(key,null):current!;
        compaction={id,offset:turn.answer.length,status:'in_progress',summary:'',before:usage};
        compactions.set(id,compaction);
        (turn.compactions??=[]).push(compaction);
        awaitingUsage=undefined;
        if(standalone)finish();
      }
      if(e.kind==='compaction_chunk'){
        if(typeof e.data.text==='string')compaction.summary+=(e.data.text).slice(0,Math.max(0,65_536-compaction.summary.length));
      }else{
        if(e.data.status==='completed'&&compaction.status!=='completed')awaitingUsage=compaction;
        if(typeof e.data.status==='string')compaction.status=e.data.status;
        if(e.data.summary===null||typeof e.data.summary==='string')compaction.summary=e.data.summary??'';
        if(e.data.error===null||typeof e.data.error==='string')compaction.error=e.data.error??undefined;
      }
    }else if(e.kind==='model_changed'&&typeof e.data?.from==='string'&&typeof e.data?.to==='string'){
      turns.push({key,question:null,answer:'',errors:[],complete:true,modelChange:{from:e.data.from,to:e.data.to}});
    }else if(e.kind==='user'){
      const text=typeof e.data==='string'?e.data:e.data?.text;
      if(typeof text!=='string')continue;
      const names=e.data?.attachmentNames;
      const attachmentNames:string[]=Array.isArray(names)?names.filter(name=>typeof name==='string'):[];
      awaitingUsage=undefined;
      finish();
      const turn=begin(key,attachmentNames.length?`${text}\n\nAttached: ${attachmentNames.join(', ')}`:text);
      // Older records with attachments only stored a display string.
      if(typeof e.data!=='string'||!text.includes('\n\nAttached: '))turn.retryPrompt={text,attachmentNames};
    }
    else if(e.kind==='delta'&&typeof e.data==='string'){
      if(!current||current.complete)begin(key,null);
      current!.answer+=e.data;
    }else if(e.kind==='error'){
      const target=typeof e.data?.promptSeq==='number'?turns.find(turn=>turn.key===String(e.data.promptSeq)):undefined;
      if(!target&&(!current||current.complete))begin(key,null);
      (target??current!).errors.push(typeof e.data==='string'?e.data:typeof e.data?.message==='string'?e.data.message:JSON.stringify(e.data));
    }else if(e.kind==='done'){
      const target=typeof e.data?.promptSeq==='number'
        ? (current?.key===String(e.data.promptSeq)?current:turns.find(turn=>turn.key===String(e.data.promptSeq)))
        : current;
      if(target){
        const reported=turnUsage(e.data?.usage);
        if(reported)target.usage=reported;
        const credits=kiroCredits(e.data?.kiroCredits);
        if(credits!==undefined)target.kiroCredits=credits;
        if((!target.complete||typeof e.data?.promptSeq==='number')&&typeof e.data?.stopReason==='string')
          target.stopReason=e.data.stopReason;
        target.complete=true;
      }
    }else if(['disconnected','session_closed','connection_started','identity'].includes(e.kind)){
      usage=undefined;
      awaitingUsage=undefined;
      if(e.kind!=='identity')finish();
    }
  }
  if(!busy)finish(); // Legacy saved logs may not contain a turn-end event.
  return turns;
}
export function questionAndAnswer(turn:ChatTurn,provider:string):string {
  return `You\n${turn.question??''}\n\n${provider}\n${turn.answer}`;
}
