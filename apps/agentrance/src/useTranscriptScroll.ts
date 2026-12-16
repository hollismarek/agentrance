import {useLayoutEffect,useRef} from 'react';
export type TranscriptPosition={top:number;follow:boolean};
export type TranscriptPositions=Map<string,TranscriptPosition>;

export function useTranscriptScroll(id:string,positions:TranscriptPositions){
 const lastBookmark=useRef<{key:string;top:number}|undefined>(undefined);
 const body=useRef<HTMLDivElement>(null),content=useRef<HTMLDivElement>(null);
 function restore(fresh=false){
  const element=body.current;if(!element)return;
  const saved=positions.get(id)??{top:0,follow:true};
  if(!fresh&&!saved.follow)return;
  element.scrollTop=saved.follow?element.scrollHeight:saved.top;
  positions.set(id,{...saved,top:element.scrollTop});
 }
 // Restore before painting after a tab switch or streamed content update.
 useLayoutEffect(()=>restore());
 useLayoutEffect(()=>{
  const element=body.current;if(!element)return;
  restore(true);
  const observer=new ResizeObserver(()=>restore());
  observer.observe(element);if(content.current)observer.observe(content.current);
  return ()=>{
   const saved=positions.get(id);
   if(saved)positions.set(id,{...saved,top:element.scrollTop});
   observer.disconnect();
  };
 },[id,positions]);
 function atLatest(){
  const element=body.current;
  return !!element&&element.scrollHeight-element.clientHeight-element.scrollTop<=8;
 }
 function onScroll(){
  const element=body.current;
  if(!element)return;
  const atBookmark=lastBookmark.current?.top===element.scrollTop;
  if(!atBookmark)lastBookmark.current=undefined;
  positions.set(id,{top:element.scrollTop,follow:!atBookmark&&atLatest()});
 }
 function jumpToQuestion(direction:'previous'|'next'){
  const element=body.current;
  if(!element||!content.current)return;
  const current=element.scrollTop;
  const viewportTop=element.getBoundingClientRect().top+element.clientTop;
  const maximum=Math.max(0,element.scrollHeight-element.clientHeight);
  let target:number|undefined;
  for(const question of Array.from(content.current.querySelectorAll('[data-transcript-question]'))){
   const top=Math.min(maximum,Math.max(0,current+question.getBoundingClientRect().top-viewportTop));
   if(direction==='next'&&top>current+2){target=top;break}
   if(direction==='previous'&&top<current-2)target=top;
  }
  if(target===undefined)return;
  element.scrollTop=target;
  onScroll();
 }
 function jumpToBookmark(direction:'previous'|'next'){
  const element=body.current;
  if(!element||!content.current)return;
  const bookmarks=Array.from(content.current.querySelectorAll<HTMLElement>('[data-transcript-bookmark]'));
  if(!bookmarks.length)return;
  const current=element.scrollTop;
  const viewportTop=element.getBoundingClientRect().top+element.clientTop;
  const offsets=bookmarks.map(turn=>current+turn.getBoundingClientRect().top-viewportTop);
  const previous=lastBookmark.current;
  const anchor=previous&&Math.abs(previous.top-current)<=2
   ?bookmarks.findIndex(turn=>turn.dataset.transcriptBookmark===previous.key):-1;
  const step=direction==='next'?1:-1;
  const nearby=direction==='next'?offsets.findIndex(top=>top>current+2):
   offsets.reduce((last,top,index)=>top<current-2?index:last,-1);
  const index=anchor>=0?(anchor+step+bookmarks.length)%bookmarks.length:
   nearby>=0?nearby:direction==='next'?0:bookmarks.length-1;
  element.scrollTop=offsets[index];
  positions.set(id,{top:element.scrollTop,follow:false});
  lastBookmark.current={key:bookmarks[index].dataset.transcriptBookmark!,top:element.scrollTop};
 }
 function jumpToLatest(){
  const element=body.current;
  if(!element)return;
  lastBookmark.current=undefined;
  element.scrollTop=element.scrollHeight;
  onScroll();
 }
 return {body,content,onScroll,atLatest,jumpToQuestion,jumpToBookmark,jumpToLatest};
}
