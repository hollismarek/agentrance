import {invoke} from '@tauri-apps/api/core';
import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {FindBar,useFind} from './FindBar';
import {KiroSignIn,needsKiroSignIn} from './KiroSignIn';
import {FailedConnectionDiagnostics} from './ConnectionDiagnosticsCopy';
import {ProviderError} from './ProviderError';
import {useTranscriptScroll,type TranscriptPositions} from '../useTranscriptScroll';
import {McpServers} from './McpServers';
import {PendingApprovals} from './PendingApprovals';
import {sessionApprovals} from '../approvalState';
import {ActivityPanel} from '../ActivityPanel';
import {conversationTurns,questionAndAnswer,type RetryPrompt} from '../conversation';
import {CopyButton} from './CopyButton';
import {bookmarkKeyPrefix,readBookmarks} from '../conversationBookmarks';
import {BookmarkIcon,TurnBookmark} from './TurnBookmark';
import {AnswerMarkdown} from './AnswerMarkdown';
import type {ProjectFileLocation} from './ProjectFileView';
import {CompactionEntry} from './CompactionEntry';
import type {Provider,Session} from '../types';
import {agentSelection,agentName,modelSelection} from '../agents';
import {AgentSelector} from './AgentSelector';
import {chatTitle} from '../history';
import {ErrorBoundary} from './ErrorBoundary';
export type ConversationFindRequest={sessionId:string;query:string;turn:number};

export function SessionPane({session:s, onPermission, onCancel, onResume, resumeAvailable, onReconnect, signInProvider, onAgent, onModel, onHelp, onConnectionDetails, onUsage, onOpenFile, onLoadTool, onRetryPrompt, retryBlocked, findRequest, onFindHandled, onLatestSeen, jumpToLatest, onJumpHandled, children,scrollPositions}: {
  onLatestSeen?:()=>void;
  jumpToLatest?:boolean;onJumpHandled?:()=>void;
  signInProvider?:Provider;onReconnect?:()=>void;
  onRetryPrompt?:(prompt:RetryPrompt)=>void;retryBlocked?:boolean;
  onLoadTool?:(identifier:string)=>void;
  onOpenFile?:(location:ProjectFileLocation,project:string)=>void;
  scrollPositions?:TranscriptPositions;
  findRequest?:ConversationFindRequest; onFindHandled?:()=>void;
  children?:React.ReactNode; onHelp:()=>void; onConnectionDetails?:()=>void; onUsage?:()=>void; onModel:(id:string)=>void; onAgent:(id:string)=>void; session: Session; onResume: () => void; resumeAvailable: boolean; onPermission: (request: unknown, option: string | null) => Promise<void>; onCancel: () => void;
}) {
  const {selection,model}=useMemo(()=>({selection:agentSelection(s.items),model:modelSelection(s.items)}),[s.items]);
  const activeAgent=agentName(selection),activeModel=agentName(model);
  const turns=useMemo(()=>conversationTurns(s.items,s.busy),[s.items,s.busy]);
  const bookmarkStorageKey=bookmarkKeyPrefix+s.id;
  const [bookmarks,setBookmarks]=useState<Map<string,string>>(new Map());
  const [bookmarkError,setBookmarkError]=useState('');
  const [bookmarksReady,setBookmarksReady]=useState(false);
  const savingBookmarks=useRef(false);
  useEffect(()=>{
    let active=true;
    const legacy=readBookmarks(bookmarkStorageKey);
    setBookmarksReady(false);setBookmarkError('');
    void invoke<Record<string,string>>('load_conversation_bookmarks',{id:s.id,legacy:Object.fromEntries(legacy)}).then(saved=>{
      if(legacy.size)try{window.localStorage.removeItem(bookmarkStorageKey)}catch{/* Saved in conversation history. */}
      if(active){setBookmarks(new Map(Object.entries(saved??{})));setBookmarksReady(true)}
    }).catch(()=>{if(active){setBookmarks(legacy);setBookmarkError('Bookmarks could not be loaded. Reopen the conversation to retry.')}});
    return()=>{active=false};
  },[s.id,bookmarkStorageKey]);
  const hasBookmarks=turns.some(turn=>bookmarks.has(turn.key));
  async function changeBookmark(key:string,note:string|undefined){
    if(!bookmarksReady||savingBookmarks.current)return;
    const next=new Map(bookmarks);
    if(note===undefined)next.delete(key);
    else next.set(key,note);
    savingBookmarks.current=true;
    setBookmarkError('');
    try{
      await invoke('save_conversation_bookmarks',{id:s.id,bookmarks:Object.fromEntries(next)});
      setBookmarks(next);
    }catch{setBookmarkError('Bookmark changes could not be saved.')}
    finally{savingBookmarks.current=false}
  }
  const currentAuthError=useMemo(()=>{
    for(let index=s.items.length-1;index>=0;index--){
      const event=s.items[index];
      if(event.kind==='connection_started'||event.kind==='identity')break;
      if(event.kind==='error'&&needsKiroSignIn(typeof event.data==='string'?event.data:event.data?.message??''))return true;
    }
    return false;
  },[s.items]);
  const [mcpOpen,setMcpOpen]=useState(false);
  const [finding,setFinding]=useState(false);
  const findInput=useRef<HTMLInputElement>(null);
  const findButton=useRef<HTMLButtonElement>(null);
  const foundTurn=useRef<HTMLElement>(null);
  const searchText=useMemo(()=>finding?turns.map(turn=>[turn.question,turn.answer,...turn.errors].join('\n')):[],[turns,finding]);
  const find=useFind(searchText);
  useEffect(()=>{
    if(!findRequest)return;
    const target=turns.findIndex(turn=>turn.key===String(findRequest.turn));
    find.change(findRequest.query,target>=0?target:undefined);
    setFinding(true);
    findInput.current?.focus();
    onFindHandled?.();
  },[findRequest]);
  useEffect(()=>{
    if(finding)foundTurn.current?.scrollIntoView?.({block:'center'});
  },[finding,find.active,find.query]);
  const localPositions=useRef<TranscriptPositions>(new Map());
  const scroll=useTranscriptScroll(s.id,scrollPositions??localPositions.current);
  function markLatestSeen(){
    if(s.replyReady&&onLatestSeen&&scroll.atLatest())onLatestSeen();
  }
  useLayoutEffect(markLatestSeen);
  useLayoutEffect(()=>{
    if(jumpToLatest){scroll.jumpToLatest();onJumpHandled?.()}
  },[jumpToLatest]);
  return <article onKeyDown={event=>{
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){
      event.preventDefault();setFinding(true);findInput.current?.focus();
    }
  }}>
    <div className="pane-title">
      <div className="session-summary">
        <strong title={chatTitle(s)}>{chatTitle(s)}</strong>
        <small className="session-provider" title={s.provider}>{s.provider}</small>
        <small className="session-connection">{s.resuming ? 'Reconnecting…' : s.live ? 'Connected' : 'Saved history'}</small>
      </div>
      {turns.some(turn=>turn.question!==null)&&<div className="question-nav" role="group" aria-label="Jump between questions">
        <button type="button" aria-label="Previous question" title="Previous question" onClick={()=>scroll.jumpToQuestion('previous')}>↑</button>
        <button type="button" aria-label="Next question" title="Next question" onClick={()=>scroll.jumpToQuestion('next')}>↓</button>
      </div>}
      {hasBookmarks&&<div className="question-nav bookmark-nav" role="group" aria-label="Cycle through bookmarks">
        {(['previous','next'] as const).map(direction=>{
          const label=direction==='previous'?'Previous bookmark':'Next bookmark';
          return <button key={direction} type="button" aria-label={label} title={label} onClick={()=>scroll.jumpToBookmark(direction)}>
            <BookmarkIcon direction={direction}/>
          </button>;
        })}
      </div>}
      <button ref={findButton} className="session-find" type="button" aria-label="Find in conversation" title="Find in conversation" aria-expanded={finding} onClick={()=>setFinding(value=>!value)}>
        <svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m12.5 12.5 5 5"/></svg>
      </button>
      <details className="session-details">
        <summary title="Show project, agent and model details" aria-label="Conversation details">Details</summary>
        <div className="session-details-body">
          <div className="session-details-actions">
            <button type="button" className="connection-details-button" aria-expanded={mcpOpen}
              onClick={()=>setMcpOpen(value=>!value)}>MCP servers</button>
            {onConnectionDetails&&<button className="connection-details-button" type="button" onClick={onConnectionDetails}>Connection details…</button>}
            {onUsage&&<button className="connection-details-button" type="button" onClick={onUsage}>Session usage…</button>}
          </div>
          {mcpOpen&&(s.live&&!s.resuming?<McpServers key={s.id} id={s.id} onLoadTool={onLoadTool}/>:
            <p className="muted mcp-server-status">{s.resuming?'Reconnecting to the provider…':'Continue the conversation to see live MCP status.'}</p>)}
          <div className="session-project">Project: {s.cwd}</div>
          {(activeAgent||activeModel)&&<div className="session-agent-model">
            {activeAgent&&<div><strong>Agent</strong><span>{activeAgent}</span></div>}
            {activeModel&&<div><strong>Model</strong><span>{activeModel}</span></div>}
          </div>}
        </div>
      </details>
    </div>
    {bookmarkError&&<p className="error">{bookmarkError}</p>}
    {finding&&<FindBar label="Find in conversation" find={find} inputRef={findInput} onClose={()=>{setFinding(false);findButton.current?.focus()}}/>}
    <div className="messages" ref={scroll.body} onScroll={()=>{scroll.onScroll();markLatestSeen()}}><div ref={scroll.content}>{turns.map((turn,index)=>{
      if(turn.modelChange)return <p className="muted" key={turn.key}>Model changed from {turn.modelChange.from} to {turn.modelChange.to}.</p>;
      const bookmark=bookmarksReady&&<TurnBookmark note={bookmarks.get(turn.key)} onChange={note=>void changeBookmark(turn.key,note)}/>;
      const answerHeading=<div className="message-heading"><label>{s.provider}</label><div className="message-actions">
        {turn.question===null&&bookmark}
        <CopyButton text={turn.answer} label="Copy answer" disabled={!turn.complete}/>
        {turn.question!==null&&<CopyButton text={questionAndAnswer(turn,s.provider)} label="Copy Q&A" disabled={!turn.complete}/>}
      </div></div>;
      const entries=turn.compactions??[];
      let offset=0;
      const ordered=entries.map(entry=>{
        const from=offset;
        offset=entry.offset;
        return <React.Fragment key={entry.id}>
          {offset>from&&<div className="message delta">{from===0&&answerHeading}<AnswerMarkdown text={turn.answer.slice(from,offset)} project={s.cwd} onOpenFile={onOpenFile}/></div>}
          <CompactionEntry entry={entry}/>
        </React.Fragment>;
      });
      return <section className="chat-turn" key={turn.key} data-transcript-bookmark={bookmarks.has(turn.key)?turn.key:undefined} data-find-active={finding&&find.active===index||undefined} ref={finding&&find.active===index?foundTurn:undefined}>
        {turn.question!==null&&<div className="message user" data-transcript-question><div className="message-heading"><label>You</label><div className="message-actions">{bookmark}<CopyButton text={turn.question} label="Copy question"/></div></div><div>{turn.question}</div></div>}
        {turn.question===null&&!turn.answer&&<div className="message-actions">{bookmark}</div>}
        {ordered}
        {turn.answer.length>offset&&<div className="message delta">{offset===0&&answerHeading}<AnswerMarkdown text={turn.answer.slice(offset)} project={s.cwd} onOpenFile={onOpenFile}/></div>}
        {turn.stopReason==='cancelled'&&<p className="muted">Stopped</p>}
        {turn.errors.map((error,i)=><div className="message error" key={i}><label>Error</label><ProviderError text={error}/></div>)}
        {!s.resumeError&&currentAuthError&&index===turns.length-1&&turn.errors.some(needsKiroSignIn)&&
          <KiroSignIn provider={signInProvider} onReconnect={s.live&&s.canResume?onReconnect:undefined} reconnecting={s.resuming||s.busy||s.correcting||s.compacting}/>}
        {!!turn.errors.length&&turn.retryPrompt&&onRetryPrompt&&<button type="button"
          disabled={retryBlocked} title={retryBlocked?'Send or clear your current draft first':'Restore this prompt to the composer'}
          onClick={()=>onRetryPrompt(turn.retryPrompt!)}>Resend prompt</button>}
      </section>;
    })}{(s.busy||s.correcting||s.compacting)&&<p className="muted">{s.correcting?'Stopping before sending correction…':s.compacting?'Compacting context…':'Responding…'}</p>}</div></div>
    <ErrorBoundary key={s.id} label="Activity inspector">
      <ActivityPanel turns={turns} events={s.items} live={s.live} provider={s.provider} onPermission={onPermission}
        agentControl={<><AgentSelector selection={selection} live={s.live} busy={s.busy||!!s.correcting||!!s.compacting||!!s.resuming||!!s.changingModel} changing={!!s.changingAgent} onChange={onAgent}/>
          <AgentSelector label="Model" selection={model} live={s.live} busy={s.busy||!!s.correcting||!!s.compacting||!!s.resuming||!!s.changingAgent} changing={!!s.changingModel} onChange={onModel}/><button className="session-help" title="Agent and model details in Help" aria-label="Help for this conversation" onClick={onHelp}>?</button></>}/>
    </ErrorBoundary>
    {s.busy && <button disabled={!!s.correcting||!s.canCorrect} onClick={onCancel}>Stop response</button>}
    {(!s.live||s.resumeError) && <div className="resume-conversation" role="status">
      {s.resumeError&&<><ProviderError text={s.resumeError}/>{signInProvider&&<FailedConnectionDiagnostics provider={signInProvider} directory={s.cwd} error={s.resumeError}/>}
       {(needsKiroSignIn(s.resumeError)||s.resumeError.includes("does not support continuing saved ACP conversations"))&&<KiroSignIn provider={signInProvider}/>}</>}
      {s.canResume ? <><button disabled={s.resuming || !resumeAvailable} onClick={s.live?onReconnect:onResume}>{s.resuming ? 'Reconnecting…' : s.resumeError ? 'Retry connection' : 'Continue conversation'}</button>
        <small>{!resumeAvailable?'Original provider unavailable. Open Menu → Settings.':''}</small></> :
        <small>Saved chat only — no provider session ID was recorded.</small>}
    </div>}
    <PendingApprovals pending={sessionApprovals(s)} provider={s.provider} onPermission={onPermission}/>
    {children}
  </article>;
}
