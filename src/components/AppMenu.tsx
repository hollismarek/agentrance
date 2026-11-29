import React,{useEffect,useRef} from 'react';
export function AppMenu({onSettings,onHelp,onBackup,onProviderSession,onGitDiff,onProjectFiles,onSearchConversations,settingsReady=true}:{settingsReady?:boolean;onSettings:()=>void;onHelp:()=>void;onBackup?:()=>void;onProviderSession?:()=>void;onGitDiff?:()=>void;onProjectFiles?:()=>void;onSearchConversations?:()=>void}){
  const menu=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    function outside(e:PointerEvent){if(!menu.current?.contains(e.target as Node)&&menu.current)menu.current.open=false}
    function escape(e:KeyboardEvent){if(e.key==='Escape'&&menu.current?.open){menu.current.open=false;menu.current.querySelector('summary')?.focus()}}
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)};
  },[]);
  function choose(action:()=>void){if(menu.current){menu.current.open=false;menu.current.querySelector('summary')?.focus()}action()}
  return <details className="app-menu" ref={menu}><summary>Menu</summary><div className="app-menu-items">
    <button disabled={!settingsReady} onClick={()=>choose(onSettings)}>{settingsReady?'Settings':'Settings (loading…)'}</button>
    {onSearchConversations&&<button onClick={()=>choose(onSearchConversations)}>Search conversations…</button>}
    {onProviderSession&&<button onClick={()=>choose(onProviderSession)}>Open provider session…</button>}
    {onProjectFiles&&<button onClick={()=>choose(onProjectFiles)}>Project files…</button>}
    {onGitDiff&&<button onClick={()=>choose(onGitDiff)}>Git diff…</button>}
    {onBackup&&<button onClick={()=>choose(onBackup)}>Backup &amp; Restore</button>}
    <button onClick={()=>choose(onHelp)}>Help &amp; About</button>
  </div></details>;
}
