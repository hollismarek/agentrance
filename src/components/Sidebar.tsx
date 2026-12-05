import React, {useState} from 'react';
import type {Provider,SavedSession,TabColor} from '../types';
import {chatTitle, historyDate} from '../history';
import {resumeProvider} from '../providers';
import {tabColorOptions} from '../tabColors';
import {ProviderMark} from './ProviderMark';
export function Sidebar({collapsed=false, onToggle, hasProviders, past, panes, workspaceTabs=[], starting, busyIds, providers=[], onStart, onOpen, onRename, onDelete, onSetTabColor}: {
  collapsed?: boolean; onToggle?: () => void; hasProviders: boolean; past: SavedSession[]; panes: string[]; workspaceTabs?:string[]; starting: boolean; busyIds:string[];
  providers?:Provider[];
  onStart: () => void; onOpen: (session: SavedSession) => void;
  onRename: (id:string,title:string) => Promise<void>; onDelete: (id:string) => Promise<void>;
  onSetTabColor?:(id:string,color:TabColor|null)=>Promise<void>|void;
}) {
  const [menu,setMenu]=useState<string|null>(null);
  const [colorMenu,setColorMenu]=useState<string|null>(null);
  const [dialog,setDialog]=useState<{kind:'rename'|'delete';chat:SavedSession}|null>(null);
  const [title,setTitle]=useState('');
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  function action(kind:'rename'|'delete',chat:SavedSession){setMenu(null);setColorMenu(null);setError('');setTitle(chatTitle(chat));setDialog({kind,chat})}
  function setColor(chat:SavedSession,color:TabColor|null){
    setMenu(null);setColorMenu(null);void onSetTabColor?.(chat.id,color);
  }
  async function confirm(){
    if(!dialog || working)return;
    setWorking(true);setError('');
    try {
      if(dialog.kind==='rename')await onRename(dialog.chat.id,title.trim());
      else await onDelete(dialog.chat.id);
      setDialog(null);
    }catch(e){setError(String(e))}finally{setWorking(false)}
  }
  const workspaceTabIds=new Set(workspaceTabs);
  const workspaceHistory=past.filter(session=>workspaceTabIds.has(session.id));
  const otherHistory=past.filter(session=>!workspaceTabIds.has(session.id));
  function renderEntry(s:SavedSession){
    const provider=resumeProvider(providers,s);
    return <div className={'history-entry '+(panes.includes(s.id)?'selected':'')} data-tab-color={s.tabColor??undefined} key={s.id}>
      <div className="history-row">
        <button className="history-open" aria-label={`${chatTitle(s)} · ${s.provider}`} title={`${chatTitle(s)} · ${s.provider} · ${s.cwd}`} onClick={() => {setMenu(null);setColorMenu(null);onOpen(s)}}>
          {collapsed?<span className="history-provider-mark"><ProviderMark provider={provider} name={s.provider}/></span>:<><span className="history-title-line"><ProviderMark provider={provider} name={s.provider}/><span className="history-title">{chatTitle(s)}</span></span>
          <small>{s.provider} · {s.cwd.split(/[\\/]/).pop()}</small>
          <small>{[historyDate(s.updatedAt),!s.canResume?'Saved only':''].filter(Boolean).join(' · ')}</small></>}
        </button>
        {!collapsed&&<button className="history-more" aria-label={`Options for ${chatTitle(s)}`} aria-expanded={menu===s.id} onClick={() => {setMenu(menu===s.id?null:s.id);setColorMenu(null)}}>⋯</button>}
      </div>
      {!collapsed && menu===s.id && <div className="history-options">
        <button onClick={() => action('rename',s)}>Rename</button>
        {onSetTabColor&&<button aria-expanded={colorMenu===s.id} onClick={()=>setColorMenu(colorMenu===s.id?null:s.id)}>Tab color</button>}
        <button className="danger-text" disabled={busyIds.includes(s.id)} title={busyIds.includes(s.id)?'Stop the response or wait for reconnection before deleting.':undefined} onClick={() => action('delete',s)}>Delete chat…</button>
      </div>}
      {!collapsed&&menu===s.id&&colorMenu===s.id&&onSetTabColor&&<div className="tab-color-picker" role="group" aria-label={`Tab color for ${chatTitle(s)}`}>
        <button type="button" className="tab-color-clear" aria-label="No tab color" aria-pressed={!s.tabColor} title="No color" onClick={()=>setColor(s,null)}>×</button>
        {tabColorOptions.map(option=><button type="button" key={option.value} className="tab-color-choice" data-tab-color={option.value} aria-label={`${option.label} tab color`} aria-pressed={s.tabColor===option.value} title={option.label} onClick={()=>setColor(s,option.value)}><span aria-hidden="true"/></button>)}
      </div>}
    </div>;
  }
  return <><aside id="workspace-sidebar" className={collapsed?'collapsed':undefined} aria-label="Workspace sidebar">
    <div className="sidebar-heading">
      {!collapsed&&<h1>Agentrance<span>LOCAL WORKSPACE</span></h1>}
      <button className="sidebar-toggle" aria-label={collapsed?'Expand sidebar':'Collapse sidebar'} title={collapsed?'Expand sidebar':'Collapse sidebar'} aria-expanded={!collapsed} aria-controls="workspace-sidebar" onClick={()=>{setMenu(null);setColorMenu(null);onToggle?.()}}><span className="sidebar-toggle-icon" aria-hidden="true"/></button>
    </div>
    <button className="new-session" aria-label="New session" title="New session" disabled={starting || !hasProviders} onClick={onStart}><span aria-hidden="true">＋</span>{!collapsed&&' New session'}</button>
    <h3 className={collapsed?'sr-only':undefined}>History</h3>
    <nav aria-label="Conversation history">{!past.length && <small>No conversations yet.</small>}
      {!!workspaceHistory.length&&<div className="history-group" role="group" aria-label="Open in this workspace">{workspaceHistory.map(renderEntry)}</div>}
      {!!otherHistory.length&&<div className={`history-group${workspaceHistory.length?' other-history-group':''}`} role="group" aria-label={workspaceHistory.length?'Other conversations':'Conversation history'}>{otherHistory.map(renderEntry)}</div>}
    </nav>
  </aside>{dialog && <div className="overlay" onKeyDown={e => {if(e.key==='Escape'&&!working)setDialog(null)}}>
    <form className="history-dialog" role="dialog" aria-modal="true" aria-labelledby="history-dialog-title" onSubmit={e => {e.preventDefault();void confirm()}}>
      <h2 id="history-dialog-title">{dialog.kind==='rename'?'Rename conversation':'Delete conversation?'}</h2>
      {dialog.kind==='rename'?<><label htmlFor="chat-title">One-line title</label><input id="chat-title" autoFocus value={title} maxLength={120} onChange={e => setTitle(e.target.value)}/></>:
        <><p><strong>{chatTitle(dialog.chat)}</strong></p><p>This removes the conversation and activity history from Agentrance and closes its connection. This cannot be undone. The provider’s own saved session stays with the provider.</p></>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" autoFocus={dialog.kind==='delete'} disabled={working} onClick={() => setDialog(null)}>Cancel</button>
        <button className={dialog.kind==='delete'?'danger':'primary'} disabled={working||(dialog.kind==='rename'&&!title.trim())} type="submit">{working?'Saving…':dialog.kind==='rename'?'Save title':'Delete conversation'}</button>
      </div>
    </form>
  </div>}</>;
}
