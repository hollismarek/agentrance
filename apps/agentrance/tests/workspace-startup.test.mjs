import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import React,{act} from 'react';
import {JSDOM} from 'jsdom';

// React DOM detects native input-event support when it first loads.
const inputDom=new JSDOM();
const globals=['window','document'];
const previousGlobals=globals.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
Object.assign(globalThis,{window:inputDom.window,document:inputDom.window.document});
const {createRoot}=await import('react-dom/client');
inputDom.window.close();
globals.forEach((key,index)=>{
 if(previousGlobals[index])Object.defineProperty(globalThis,key,previousGlobals[index]);
 else delete globalThis[key];
});

const output=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React,{useReducer,useRef,useState} from 'react';
 import {useSessions} from './src/useSessions';
 import {useWorkspaceRecovery} from './src/useWorkspaceRecovery';
 import {initialWorkspaces,workspacesReducer} from './src/namedWorkspaces';
 import {WorkspaceLayout} from './src/components/WorkspaceLayout';
 import {WorkspaceSwitcher} from './src/components/WorkspaceSwitcher';
 export function Harness(){
  const [workspaces,dispatchWorkspaces]=useReducer(workspacesReducer,initialWorkspaces);
  const workspace=workspaces.entries.find(entry=>entry.id===workspaces.active).layout;
  const dispatch=action=>dispatchWorkspaces({type:'layout',id:workspaces.active,action});
  const [drafts,setDrafts]=useState({});
  const desk=useSessions(globalThis.__recoveryTest.error);
  const projectViews=useRef(new Map());
  const recovery=useWorkspaceRecovery(workspaces,drafts,dispatchWorkspaces,setDrafts,desk.restore,globalThis.__recoveryTest.error,projectViews,0);
  globalThis.__recoveryTest.state={workspace,projectViews,dispatch,dispatchWorkspaces,drafts,sessions:desk.sessions,desk,...recovery,setDrafts};
  if(globalThis.__recoveryTest.renderSwitcher)return <>
   <WorkspaceSwitcher workspaces={workspaces} sessions={desk.sessions} disabled={!recovery.ready}
    onSwitch={id=>dispatchWorkspaces({type:'switch',id})} onCreate={()=>{}} onEdit={()=>{}}/>
   <WorkspaceLayout workspaceId={workspaces.active} workspace={workspace} dispatch={dispatch} desk={desk} providers={[]} drafts={drafts} setDrafts={setDrafts} onHelp={()=>{}}/>
  </>;
  if(globalThis.__recoveryTest.renderDesk)return <WorkspaceLayout workspace={workspace} dispatch={dispatch} desk={desk} providers={[]} drafts={drafts} setDrafts={setDrafts} onHelp={()=>{}}/>;
  return <div>{recovery.ready?'Ready':'Restoring'}</div>;
 }`},bundle:true,platform:'node',format:'cjs',external:['react'],write:false,plugins:[{
 name:'fake-tauri',setup(build){
  build.onResolve({filter:/^@tauri-apps\/api\//},args=>({path:args.path,namespace:'fake-tauri'}));
  build.onLoad({filter:/.*/,namespace:'fake-tauri'},()=>({contents:`export const invoke=(...args)=>globalThis.__recoveryTest.invoke(...args);export const listen=async(...args)=>globalThis.__recoveryTest.listen?.(...args)??(()=>{});`}));
 }
}]});
const module={exports:{}};
new Function('require','module','exports',output.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);

test('startup restores history and drafts without launching providers or saving empty initial state',async()=>{
 const dom=new JSDOM('<div id="root"></div>');
 const keys=['window','document','IS_REACT_ACT_ENVIRONMENT','__recoveryTest'];
 const old=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
 Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true});
 const calls=[],errors=[];let load;
 const fileTab='project-files:default';
 const layout={mode:'columns',groups:[['chat','unused'],['deleted',fileTab],[],[]],selected:['chat',fileTab,null,null],focus:1};
 const fileView={project:'/project',showHidden:false,request:{project:'/project',directory:'src',showHidden:false},
  file:{path:'src/README.md',line:12},fileScroll:{top:150,left:5,preview:true}};
 const snapshot={version:2,workspaces:{active:'default',entries:[{id:'default',name:'Workspace 1',project:'/project',layout}]},
  projectViews:{[fileTab]:fileView},drafts:{chat:{text:'unsent text',missingAttachments:['image.png']},unused:{text:'',missingAttachments:[]}},recentProjects:['/project']};
 const fixture={error:message=>errors.push(message),invoke:async(command,args)=>{
  calls.push([command,args]);
  if(command==='load_workspace')return new Promise(resolve=>{load=resolve});
  if(command==='history')return [
   {id:'chat',provider:'Kiro',cwd:'/project',canResume:true,keepInHistory:false},
   {id:'unused',provider:'Kiro',cwd:'/project',canResume:true,keepInHistory:false},
  ];
  if(command==='messages')return [{kind:'connection_started',data:null},{kind:'permission',data:{request:1}}];
  if(command==='save_workspace'||command==='enable_workspace_recovery_guard')return;
  throw Error('Unexpected command: '+command);
 }};
 globalThis.__recoveryTest=fixture;
 const root=createRoot(document.getElementById('root'));
 try{
  await act(async()=>root.render(React.createElement(module.exports.Harness)));
  assert.equal(fixture.state.ready,false);
  assert.equal(calls.some(([command])=>command==='save_workspace'),false);
  await act(async()=>load(JSON.stringify(snapshot)));
  assert.equal(fixture.state.ready,true);
  assert.deepEqual(fixture.state.workspace.groups,[['chat'],[fileTab],[],[]]);
  assert.equal(fixture.state.workspace.selected[1],fileTab);
  assert.deepEqual(fixture.state.projectViews.current.get(fileTab),fileView);
  assert.equal(fixture.state.workspace.mode,'columns');
  assert.equal(fixture.state.drafts.chat.text,'unsent text');
  assert.deepEqual(fixture.state.drafts.chat.missingAttachments,['image.png']);
  assert.equal(fixture.state.sessions[0].live,false);
  assert.equal(fixture.state.sessions[0].busy,false);
  const saved=JSON.parse(calls.filter(([command])=>command==='save_workspace').at(-1)[1].raw);
  assert.equal(saved.drafts.chat.text,'unsent text');
  assert.equal(saved.drafts.deleted,undefined);
  assert.equal(saved.drafts[fileTab],undefined);
  assert.deepEqual(saved.projectViews[fileTab],fileView);
  assert.deepEqual(calls.filter(([command])=>command==='messages').map(([,args])=>args.id),['chat']);
  await act(async()=>{
   fixture.state.projectViews.current.get(fileTab).fileScroll.top=265;
   await fixture.state.flushWorkspace();
  });
  const flushed=JSON.parse(calls.filter(([command])=>command==='save_workspace').at(-1)[1].raw);
  assert.equal(flushed.projectViews[fileTab].fileScroll.top,265);
  assert.deepEqual(errors,[]);
  assert.ok(calls.every(([command])=>['load_workspace','save_workspace','history','messages','enable_workspace_recovery_guard'].includes(command)));
 }finally{
  await act(async()=>root.unmount());dom.window.close();
  keys.forEach((key,i)=>{if(old[i])Object.defineProperty(globalThis,key,old[i]);else delete globalThis[key]});
 }
});

async function withClosingFixture(save,run){
 const dom=new JSDOM('<div id="root"></div>');
 const keys=['window','document','IS_REACT_ACT_ENVIRONMENT','__recoveryTest','ResizeObserver'];
 const old=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
 Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true,ResizeObserver:class{observe(){}disconnect(){}}});
 const calls=[],handlers=new Map(),errors=[];
 const saved={version:1,workspace:{mode:'single',groups:[['chat'],[],[],[]],selected:['chat',null,null,null],focus:0},drafts:{chat:{text:'old draft',missingAttachments:[]}},recentProjects:[]};
 const fixture={calls,handlers,errors,error:message=>errors.push(message),listen:(name,handler)=>{handlers.set(name,handler);return()=>handlers.delete(name)},invoke:async(command,args)=>{
  calls.push([command,args]);
  if(command==='load_workspace')return JSON.stringify(saved);
  if(command==='history')return [{id:'chat',provider:'Kiro',cwd:'/project'}];
  if(command==='messages')return [];
  if(command==='save_workspace')return save(args.raw);
  if(command==='enable_workspace_recovery_guard'||command==='finish_app_exit')return;
  throw Error('Unexpected command: '+command);
 }};
 globalThis.__recoveryTest=fixture;
 const root=createRoot(document.getElementById('root'));
 try{
  await act(async()=>root.render(React.createElement(module.exports.Harness)));
  await run(fixture);
 }finally{
  await act(async()=>root.unmount());dom.window.close();
  keys.forEach((key,i)=>{if(old[i])Object.defineProperty(globalThis,key,old[i]);else delete globalThis[key]});
 }
}
test('normal close waits for a blocked write and flushes the final edit before exiting',async()=>{
 let finish;const pending=new Promise(resolve=>{finish=resolve});const saved=[];
 await withClosingFixture(async raw=>{saved.push(JSON.parse(raw));if(saved.length===1)await pending},async fixture=>{
  await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{...all.chat,text:'final edit before closing'}})));
  const origin=document.createElement('button');document.body.append(origin);origin.focus();
  let closing;
  await act(async()=>{closing=fixture.handlers.get('workspace-close-requested')();await Promise.resolve()});
  assert.equal(fixture.state.closing,true);
  assert.equal(fixture.state.closeFocus.current,origin);
  assert.equal(fixture.calls.some(([command])=>command==='finish_app_exit'),false);
  await act(async()=>fixture.handlers.get('workspace-close-requested')());
  await act(async()=>{finish();await closing});
  assert.equal(saved.at(-1).drafts.chat.text,'final edit before closing');
  assert.equal(fixture.calls.filter(([command])=>command==='finish_app_exit').length,1);
 });
});
test('save failure keeps the window open and a subsequent close retries successfully',async()=>{
 let fail=true;
 await withClosingFixture(async()=>{if(fail)throw Error('disk full')},async fixture=>{
  await act(async()=>fixture.handlers.get('workspace-close-requested')());
  assert.match(fixture.state.closeError,/disk full.*kept open/);
  assert.equal(fixture.state.closing,false);
  assert.equal(fixture.calls.some(([command])=>command==='finish_app_exit'),false);
  fail=false;
  await act(async()=>fixture.handlers.get('workspace-close-requested')());
  assert.equal(fixture.calls.filter(([command])=>command==='finish_app_exit').length,1);
 });
});
async function pendingSend(fixture){
 const original=fixture.invoke;let resolve,reject,args;
 const pending=new Promise((yes,no)=>{resolve=yes;reject=no});
 fixture.invoke=(command,input)=>{
  if(command==='resume_session')return Promise.resolve();
  if(command==='prompt'){args=input;return pending}
  return original(command,input);
 };
 await act(async()=>fixture.state.desk.resume(fixture.state.sessions[0],{id:'kiro',name:'Kiro',cwd:'/project'}));
 fixture.renderDesk=true;
 await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{...all.chat,attachments:[{id:'image',name:'diagram.png',mimeType:'image/png',data:'aGk=',size:2}],revision:1}})));
 await act(async()=>document.querySelector('button.primary').click());
 assert.ok(args?.submissionId,'send has a correlation ID for the recorded-prompt acknowledgment');
 return {args,resolve,reject};
}
test('quit preserves a pending draft when send is rejected before it is recorded',async()=>{
 const saved=[];
 await withClosingFixture(async raw=>saved.push(JSON.parse(raw)),async fixture=>{
  const send=await pendingSend(fixture);
  assert.equal(document.querySelector('textarea').value,'old draft','send must not optimistically erase the draft');
  await act(async()=>fixture.handlers.get('workspace-close-requested')());
  assert.equal(saved.at(-1).drafts.chat.text,'old draft');
  assert.deepEqual(saved.at(-1).drafts.chat.missingAttachments,['diagram.png']);
  assert.equal(fixture.calls.filter(([command])=>command==='finish_app_exit').length,1);
  await act(async()=>send.reject(Error('Unsupported attachment')));
  assert.equal(fixture.state.drafts.chat.text,'old draft');
  assert.equal(fixture.state.drafts.chat.attachments[0].name,'diagram.png');
 });
});
test('only the matching recorded-prompt acknowledgment clears the submitted draft',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  const send=await pendingSend(fixture),accepted=fixture.handlers.get('prompt-accepted');
  await act(async()=>accepted({payload:{id:'chat',submissionId:'unrelated'}}));
  assert.equal(fixture.state.drafts.chat.text,'old draft');
  await act(async()=>accepted({payload:{id:'another-chat',submissionId:send.args.submissionId}}));
  assert.equal(fixture.state.drafts.chat.text,'old draft');
  await act(async()=>accepted({payload:{id:'chat',submissionId:send.args.submissionId}}));
  assert.equal(fixture.state.drafts.chat.text,'');
  assert.deepEqual(fixture.state.drafts.chat.attachments,[]);
  await act(async()=>send.resolve());
 });
});
test('recorded-prompt acknowledgments cannot clear newer typing',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  const send=await pendingSend(fixture);
  await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{...all.chat,text:'next question',revision:all.chat.revision+1}})));
  await act(async()=>fixture.handlers.get('prompt-accepted')({payload:{id:'chat',submissionId:send.args.submissionId}}));
  assert.equal(fixture.state.drafts.chat.text,'next question');
  await act(async()=>send.resolve());
  assert.equal(fixture.state.drafts.chat.text,'next question');
 });
});

test('a correction uses explicit interruption and stays in the draft if stopping fails',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  const first=await pendingSend(fixture);
  await act(async()=>fixture.handlers.get('prompt-accepted')({payload:{id:'chat',submissionId:first.args.submissionId}}));
  await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{text:'Use the other file',revision:all.chat.revision+1}})));
  const original=fixture.invoke;
  let correction,rejectCorrection;
  fixture.invoke=(command,args)=>{
   if(command!=='prompt')return original(command,args);
   correction=args;
   return new Promise((_,reject)=>{rejectCorrection=reject});
  };
  const button=()=>document.querySelector('button.primary');
  assert.equal(button().textContent,'Stop and send correction');
  const composer=document.querySelector('textarea');
  // React's input fallback was selected before jsdom installed a document.
  composer.attachEvent=()=>{};
  composer.detachEvent=()=>{};
  const enter=new window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
  await act(async()=>{composer.focus();composer.dispatchEvent(enter)});
  assert.equal(enter.defaultPrevented,false);
  assert.equal(correction,undefined);
  await act(async()=>button().click());
  assert.equal(correction.interrupt,true);
  assert.equal(correction.text,'Use the other file');
  assert.equal(button().textContent,'Stopping…');
  assert.equal(button().disabled,true);
  await act(async()=>rejectCorrection(Error('The provider did not stop in time')));
  assert.equal(composer.value,'Use the other file');
  assert.equal(button().textContent,'Stop and send correction');
  await act(async()=>first.resolve());
 });
});

test('slash suggestions follow the current provider snapshot and insert without sending',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  const original=fixture.invoke;
  fixture.invoke=(command,args)=>command==='resume_session'?Promise.resolve():original(command,args);
  await act(async()=>fixture.state.desk.resume(fixture.state.sessions[0],{id:'test',name:'Test',cwd:'/project'}));
  fixture.renderDesk=true;
  const publish=(kind,data)=>fixture.handlers.get('agent-event')({payload:{kind,data,session:'chat'}});
  await act(async()=>{
   publish('connection_started',{agentranceConnectionId:'live'});
   publish('slash_commands',{agentranceConnectionId:'old',commands:[{name:'stale',description:'Old connection'}]});
   publish('slash_commands',{agentranceConnectionId:'live',commands:[
    {name:'status',description:'Show status'},{name:'search',description:'Search project',hint:'query'},
   ]});
   fixture.state.setDrafts(all=>({...all,chat:{text:'/',revision:1}}));
  });
  const editor=document.querySelector('textarea');
  editor.attachEvent=()=>{};
  editor.detachEvent=()=>{};
  await act(async()=>editor.focus());
  const options=()=>Array.from(document.querySelectorAll('[role="option"]'));
  assert.equal(options().length,2);
  assert.match(options()[1].textContent,/Search project/);
  await act(async()=>editor.dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true})));
  assert.equal(options()[1].getAttribute('aria-selected'),'true');
  await act(async()=>editor.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));
  assert.equal(editor.value,'/search ');
  assert.equal(options().length,0);
  assert.ok(!fixture.calls.some(([command])=>command==='prompt'));
  await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{text:'/st',revision:3}})));
  assert.equal(options().length,1);
  await act(async()=>{
   publish('slash_commands',{agentranceConnectionId:'live',commands:[
    {name:'status-detail',description:'Show details'},{name:'status',description:'Show status'},
   ]});
   fixture.state.setDrafts(all=>({...all,chat:{text:'/status',revision:4}}));
  });
  assert.equal(options()[0].textContent,'/statusShow status');
  assert.equal(options()[0].getAttribute('aria-selected'),'true');
  await act(async()=>editor.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));
  assert.equal(editor.value,'/status');
  assert.ok(!fixture.calls.some(([command])=>command==='prompt'));
  await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{text:'/st',revision:6}})));
  assert.equal(options().length,2);
  await act(async()=>publish('slash_commands',{agentranceConnectionId:'live',commands:[]}));
  assert.equal(options().length,0);
 });
});

test('Compact now sends only the advertised command and shows new context when the provider reports it',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  const initial=fixture.invoke;
  const connection='next';
  const items=[
   {kind:'connection_started',seq:1,data:{agentranceConnectionId:connection}},
   {kind:'slash_commands',seq:2,data:{agentranceConnectionId:connection,commands:[{name:'compact',description:'Reduce context'}]}},
   {kind:'session_usage',seq:3,data:{agentranceConnectionId:connection,used:90,size:100}},
  ];
  const prompts=[],kiroRequests=[];
  fixture.invoke=async(command,args)=>{
   if(command==='messages')return items;
   if(command==='resume_session')return;
   if(command==='prompt'){prompts.push(args);return}
   if(command==='compact_kiro'){kiroRequests.push(args);return}
   return initial(command,args);
  };
  fixture.renderDesk=true;
  await act(async()=>fixture.state.desk.resume(fixture.state.sessions[0],{id:'kiro',name:'Kiro',cwd:'/project'}));
  const context=()=>document.querySelector('.context-reading')?.textContent;
  const compact=()=>[...document.querySelectorAll('button')].find(button=>button.textContent==='Compact now');
  assert.equal(context(),'Context 90%');
  assert.ok(compact().closest('.composer-actions'));
  await act(async()=>compact().click());
  assert.equal(prompts.length,1);
  assert.equal(prompts[0].text,'/compact');
  assert.equal(compact(),undefined,'hide the command while the provider is busy');
  assert.deepEqual(prompts[0].attachments,[]);
  assert.equal(document.querySelector('textarea').value,'old draft');
  const publish=(kind,data,seq)=>fixture.handlers.get('agent-event')({payload:{session:'chat',kind,data,seq}});
  await act(async()=>publish('compaction',{compactionId:'c',status:'completed',summary:'Previous decisions'},4));
  assert.equal(context(),'Before compaction 90%');
  assert.match(document.querySelector('.compaction-entry').textContent,/Context compacted.*Retained summary.*Previous decisions/);
  await act(async()=>{
   publish('session_usage',{agentranceConnectionId:connection,used:25,size:100},5);
   publish('done',{},6);
  });
  assert.equal(context(),'Context 25%');
  assert.match(document.querySelector('.compaction-entry').textContent,/90 \/ 100 tokens → 25 \/ 100 tokens/);
  await act(async()=>publish('slash_commands',{agentranceConnectionId:connection,commands:[]},7));
  assert.equal(compact(),undefined);
  await act(async()=>publish('session_usage',{agentranceConnectionId:connection,percentage:7.5},8));
  assert.equal(context(),'Context 7.5%');
  await act(async()=>publish('connection_started',{agentranceConnectionId:'kiro',agentCapabilities:{
   _meta:{kiro:{extensionMethods:['_kiro/session/compact']}},
  }},9));
  await act(async()=>compact().click());
  assert.deepEqual(kiroRequests,[{id:'chat'}]);
  assert.equal(prompts.length,1);
  assert.equal(document.querySelector('textarea').value,'old draft');
 });
});

test('stacked divider disables at the pane minimums and resizes after the workspace grows',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  let height=650,measure;
  globalThis.ResizeObserver=class{
   constructor(callback){this.callback=callback}
   observe(node){
    if(!node.classList.contains('workspace'))return;
    Object.defineProperty(node,'clientHeight',{configurable:true,get:()=>height});
    measure=this.callback;
    measure();
   }
   disconnect(){}
  };
  fixture.renderDesk=true;
  await act(async()=>fixture.state.dispatch({type:'mode',mode:'rows'}));
  const divider=document.querySelector('[role="separator"]');
  const pane=document.querySelector('.workspace-pane');
  const grow=()=>act(async()=>divider.dispatchEvent(new window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true})));
  assert.equal(pane.style.minHeight,'360px');
  assert.equal(divider.getAttribute('aria-disabled'),'true');
  assert.equal(divider.hasAttribute('tabindex'),false);
  await grow();
  assert.equal(pane.style.flexGrow,'50');
  height=807;
  await act(async()=>measure());
  assert.equal(divider.hasAttribute('aria-disabled'),false);
  assert.equal(divider.getAttribute('aria-valuemax'),'55');
  await grow();
  assert.equal(divider.getAttribute('aria-valuenow'),'55');
  assert.equal(pane.style.flexGrow,'55');
 });
});

test('switching workspaces preserves drafts, pane placement and background approvals',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  fixture.renderSwitcher=true;
  const initial=fixture.invoke;
  const permission={kind:'permission',data:{request:1,params:{toolCall:{toolCallId:'read',title:'Read repository'},options:[]}}};
  fixture.invoke=async(command,args)=>{
   if(command==='resume_session')return;
   if(command==='messages')return args.id==='chat'?[permission]:[];
   return initial(command,args);
  };
  const saved={id:'second',provider:'Kiro',cwd:'/second',title:'Second project chat'};
  await act(async()=>fixture.state.dispatch({type:'mode',mode:'columns'}));
  await act(async()=>fixture.state.dispatch({type:'move',id:'chat',pane:1}));
  await act(async()=>fixture.state.desk.resume(fixture.state.sessions[0],{id:'kiro',name:'Kiro',cwd:'/project'}));
  await act(async()=>fixture.state.desk.open(saved,()=>{}));
  const select=document.querySelector('select[aria-label="Workspace"]');
  assert.equal(select.value,'default');
  assert.match(select.selectedOptions[0].textContent,/Workspace 1/);
  assert.match(select.closest('label').textContent,/Active workspace/);
  const visibleName=()=>document.querySelector('.workspace-picker-value').textContent;
  assert.equal(visibleName(),'Workspace 1');
  const dispatch=fixture.state.dispatchWorkspaces;
  await act(async()=>{
   dispatch({type:'create',id:'second-project',name:'Second project',project:'/second'});
   dispatch({type:'open',id:'second-project',ids:['second']});
  });
  assert.match(document.querySelector('[role=tab]').textContent,/Second project chat/);
  assert.equal(visibleName(),'Second project');
  assert.equal(document.querySelectorAll('.workspace-pane').length,1);
  assert.equal(document.querySelector('[aria-label="1 pending approval in other workspaces"]').textContent,'! 1');
  const switcher=document.querySelector('select[aria-label="Workspace"]');
  await act(async()=>{
   switcher.value='default';switcher.dispatchEvent(new window.Event('change',{bubbles:true}));
  });
  assert.equal(visibleName(),'Workspace 1');
  assert.equal(document.querySelectorAll('.workspace-pane').length,2);
  assert.equal(document.querySelector('[aria-label="Conversation pane 2"] textarea').value,'old draft');
  assert.equal(document.querySelector('[aria-label="1 pending approval in other workspaces"]'),null);
  assert.equal(fixture.state.sessions.find(session=>session.id==='chat').live,true);
  assert.equal(fixture.calls.some(([command])=>command==='close_session'),false);
 });
});

test('Session usage stays workspace-local while the approval badge tracks all workspaces',async()=>{
 const output=await build({
  entryPoints:['src/main.tsx'],bundle:true,platform:'node',format:'cjs',write:false,
  loader:{'.css':'empty'},external:['react','react-dom','react-dom/client'],
  plugins:[{name:'fake-native',setup(build){
   build.onResolve({filter:/^@tauri-apps\//},args=>({path:args.path,namespace:'fake-native'}));
   build.onLoad({filter:/.*/,namespace:'fake-native'},()=>({contents:`
    export const invoke=(...args)=>globalThis.__recoveryTest.invoke(...args);
    export const listen=async(...args)=>globalThis.__recoveryTest.listen(...args);
    export const open=async()=>null;
    export const save=async()=>null;
   `}));
  }}],
 });
 const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost/'});
 const viewportResizes=new Map();
 const keys=['window','document','localStorage','IS_REACT_ACT_ENVIRONMENT','ResizeObserver','__recoveryTest'];
 const old=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
 dom.window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
 Object.assign(globalThis,{window:dom.window,document:dom.window.document,localStorage:dom.window.localStorage,
  IS_REACT_ACT_ENVIRONMENT:true,ResizeObserver:class{
   constructor(callback){this.callback=callback}
   observe(element){this.element=element;viewportResizes.set(element,this.callback)}
   disconnect(){viewportResizes.delete(this.element)}
  }});
 localStorage.setItem('agentrance.promptTimeoutMinutes.Development','75');
 const chats=[
  {id:'one',providerId:'test',canResume:true,title:'First project review',provider:'Test ACP',cwd:'/first'},
  {id:'two',title:'Second project review',provider:'Test ACP',cwd:'/second'},
 ];
 const entries=chats.map(({id,title,cwd})=>({id,name:title,project:cwd,layout:{
  mode:'single',groups:[[id],[],[],[]],selected:[id,null,null,null],focus:0,
 }}));
 const snapshot=JSON.stringify({version:2,workspaces:{active:'one',entries},drafts:{one:{text:'Find up to five titles.',missingAttachments:[]}},recentProjects:[]});
 const providers=JSON.stringify([{id:'test',name:'Test ACP',executable:'test-acp',cwd:'/first',args:[],env:{}}]);
 const responses={history:chats,messages:[],load_workspace:snapshot,load_provider_settings:providers,discover_providers:[],
  app_channel:'Development',startup_directory:'/first',backup_profile_status:{pending:false,hasPrevious:false},
  save_workspace:null,enable_workspace_recovery_guard:null};
 const handlers=new Map(),badgeCounts=[];
 const toolPrompts=[],closedStarts=[],workspaceSaves=[];
 let startedSessions=0,finishFileRead;
 let mcpReport=[{name:'notion-ide',status:'connecting',toolCount:null}];
 const publish=(kind,data,seq)=>handlers.get('agent-event')({payload:{session:'one',kind,data,seq}});
 globalThis.__recoveryTest={
  listen:(name,handler)=>{handlers.set(name,handler);return()=>handlers.delete(name)},
  invoke:async(command,args)=>{
   if(command==='set_pending_approval_badge'){badgeCounts.push(args.count);return}
   if(command==='save_workspace'){workspaceSaves.push(JSON.parse(args.raw));return}
   if(command==='validate_project')return args.path;
   if(command==='new_session'){startedSessions++;return 'partial'}
   if(command==='collect_project_brief'){
    assert.deepEqual(args,{path:'/first',includeDiff:true});
    return {cwd:'/first',baseline:'abc',status:' M sample.txt',diff:{staged:'',unstaged:'+sample edit'}};
   }
   if(command==='messages'&&args.id==='partial')throw Error('Temporary history read failure');
   if(command==='close_session'){closedStarts.push(args.id);return}
   if(command==='prompt'){toolPrompts.push(args);return}
   if(command==='mcp_servers'){assert.equal(args.id,'one');return mcpReport}
   if(command==='list_project_directory'){assert.deepEqual(args,{project:'/first',directory:'src',showHidden:false});return {project:'/first',entries:[{name:'main.ts',directory:false}],partial:false}}
   if(command==='read_project_file'){assert.deepEqual(args,{project:'/first',file:'src/main.ts'});return finishFileRead===undefined
    ? new Promise(resolve=>{finishFileRead=()=>resolve({kind:'text',text:'first\nsecond\nthird'})})
    : {kind:'text',text:'first\nsecond\nthird'}}
   if(command==='resume_session'){
    publish('permission',{request:1,agentranceConnectionId:'next',params:{toolCall:{toolCallId:'read'},options:[]}},1);
    publish('connection_started',{agentranceConnectionId:'next'},2);
    return;
   }
   assert.ok(Object.hasOwn(responses,command),command);
   return responses[command];
  },
 };
 const root=createRoot(document.getElementById('root'));
 const require=createRequire(import.meta.url);
 const appModule={exports:{}};
 const click=label=>act(async()=>{
  const button=[...document.querySelectorAll('button')].find(node=>node.textContent===label||node.title===label||node.getAttribute('aria-label')===label);
  assert.ok(button,label);
  button.click();
 });
 const options=()=>Array.from(document.querySelectorAll('#help-usage-session option'),option=>option.value);
 try{
  await act(async()=>new Function('require','module','exports',output.outputFiles[0].text)(
   name=>name==='react-dom/client'?{createRoot:()=>root}:require(name),appModule,appModule.exports,
  ));
  await act(async()=>document.querySelector('button[aria-label="New session"]').click());
  await click('Start session');
  assert.ok([...document.querySelectorAll('button')].some(button=>button.textContent==='Retry connection'));
  await click('Cancel');
  assert.deepEqual(closedStarts,['partial']);
  await click('Session usage…');
  assert.deepEqual(options(),['one']);
  await click('Close');
  const details=document.querySelector('.session-details');
  await act(async()=>{details.open=true});
  await click('MCP servers');
  assert.match(document.querySelector('.mcp-server-status').textContent,/Continue the conversation/);
  await click('Continue conversation');
  assert.deepEqual(badgeCounts,[0,1]);
  assert.match(document.querySelector('.mcp-server-status').textContent,/notion-ide · Connecting/);
  mcpReport=[{name:'notion-ide',status:'connected',toolCount:77,toolNames:['notion-search']},{name:'notion-test',status:'authorization_required',toolCount:null}];
  await act(async()=>handlers.get('mcp-status-changed')({payload:'one'}));
  assert.match(document.querySelector('.mcp-server-status').textContent,/notion-ide · Connected · 77 tools/);
  assert.match(document.querySelector('.mcp-server-status').textContent,/notion-test · Authorization required/);
  const toolPicker=document.querySelector('select[aria-label="Load tool from notion-ide"]');
  assert.ok(toolPicker);
  assert.equal(document.querySelector('select[aria-label="Load tool from notion-test"]'),null);
  const composer=document.querySelector('textarea');
  assert.equal(composer.value,'Find up to five titles.');
  await act(async()=>{
   toolPicker.value='notion-search';
   toolPicker.dispatchEvent(new window.Event('change',{bubbles:true}));
  });
  assert.equal(toolPrompts.length,1);
  assert.equal(toolPrompts[0].id,'one');
  assert.equal(toolPrompts[0].timeoutMinutes,75);
  assert.equal(toolPrompts[0].text,'Load tool::notion-ide::notion-search.');
  assert.deepEqual(toolPrompts[0].attachments,[]);
  assert.equal(composer.value,'Find up to five titles.');
  assert.equal(toolPicker.disabled,true);
  await click('MCP servers');
  await act(async()=>{details.open=false});
  await act(async()=>publish('delta','See `src/main.ts:2–3` and [the file](/first/src/main.ts#L2C1-L3C4).',3));
  await act(async()=>new Promise(resolve=>setTimeout(resolve,25)));
  const refs=document.querySelectorAll('.code-reference');
  assert.equal(refs.length,2);
  const clickedLink=refs[0];
  await act(async()=>{
   clickedLink.dispatchEvent(new window.Event('pointerdown',{bubbles:true}));
   clickedLink.focus();
  });
  assert.ok(clickedLink.isConnected,'pane focus must not replace the link before click');
  await act(async()=>clickedLink.click());
  const filesTab=document.querySelector('[role="tab"][aria-selected="true"][data-session-tab^="project-files:"]');
  assert.equal(filesTab.textContent,'Project files');
  assert.ok(document.querySelector('.workspace-project-panel:not([hidden])'));
  await act(async()=>document.querySelector('[role="tab"][data-session-tab="one"]').click());
  await act(async()=>finishFileRead());
  const code=document.querySelector('.project-file-text');
  const citedLine=code.querySelector('[data-selected]');
  assert.equal(citedLine.dataset.line,'2');
  assert.equal(code.scrollTop,0);
  Object.defineProperty(code,'clientHeight',{get:()=>code.closest('[hidden]')?0:100});
  code.getBoundingClientRect=()=>({top:20});
  citedLine.getBoundingClientRect=()=>({top:200,height:20});
  await act(async()=>filesTab.click());
  viewportResizes.get(code)?.();
  assert.equal(code.scrollTop,140);
  assert.equal(viewportResizes.has(code),false);
  const beforeScroll=workspaceSaves.length;
  await act(async()=>{
   for(const top of [25,30,32]){
    code.scrollTop=top;
    code.dispatchEvent(new window.Event('scroll'));
   }
  });
  assert.equal(workspaceSaves.length,beforeScroll);
  await act(async()=>new Promise(resolve=>setTimeout(resolve,300)));
  assert.equal(workspaceSaves.length,beforeScroll+1);
  assert.equal(workspaceSaves.at(-1).projectViews['project-files:one'].fileScroll.top,32);
  await act(async()=>document.querySelector('[role="tab"][data-session-tab="one"]').click());
  assert.ok(document.querySelector('.workspace-project-panel[hidden]'));
  assert.equal(document.querySelector('.project-file-text'),code);
  assert.deepEqual(badgeCounts,[0,1]);
  const workspace=document.querySelector('select[aria-label="Workspace"]');
  await act(async()=>{workspace.value='two';workspace.dispatchEvent(new window.Event('change',{bubbles:true}))});
  await click('Session usage…');
  assert.deepEqual(options(),['two']);
  assert.ok(document.querySelector('[aria-label="1 pending approval in other workspaces"]'));
  assert.deepEqual(badgeCounts,[0,1]);
  await act(async()=>publish('permission_resolved',{request:1,agentranceConnectionId:'next',option:'once'},4));
  assert.deepEqual(badgeCounts,[0,1,0]);
  await click('Close');
  await act(async()=>{workspace.value='one';workspace.dispatchEvent(new window.Event('change',{bubbles:true}))});
  assert.equal(document.querySelectorAll('[data-session-tab^="project-files:"]').length,1);
  await act(async()=>document.querySelector('summary[aria-label="Menu"]').click());
  await click('Project files…');
  const restoredCode=document.querySelector('.project-file-text');
  Object.defineProperty(restoredCode,'clientHeight',{value:100});
  viewportResizes.get(restoredCode)?.();
  assert.equal(restoredCode.scrollTop,32);
  assert.equal(document.querySelector('.project-file-line[data-selected="true"]').dataset.line,'2');
  assert.equal(document.querySelectorAll('[data-session-tab^="project-files:"]').length,1);
  await click('Back to folder');
  const folder=document.querySelector('.project-folder-view');
  assert.equal(folder.hidden,false);
  assert.equal(folder.querySelector('[aria-current="location"]').textContent,'src');
  const fileButton=folder.querySelector('button[title="main.ts"]');
  const originalScrollIntoView=window.HTMLElement.prototype.scrollIntoView;
  window.HTMLElement.prototype.scrollIntoView=function(){
   assert.ok(!this.matches('.project-file-line'),'file navigation must not scroll ancestor panes');
  };
  try{
   await act(async()=>fileButton.click());
   assert.equal(folder.hidden,true);
   assert.equal(document.activeElement.getAttribute('aria-label'),'Back to folder');
   const source=document.querySelector('.project-file-text');
   assert.match(source.textContent,/first/);
   Object.defineProperty(source,'clientHeight',{value:100});
   source.getBoundingClientRect=()=>({top:20});
   source.querySelector('[data-selected]').getBoundingClientRect=()=>({top:200,height:20});
   await click('Go');
   assert.equal(source.scrollTop,140);
   await act(async()=>source.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
   assert.equal(folder.hidden,false);
   assert.equal(document.activeElement,fileButton);
  }finally{
   window.HTMLElement.prototype.scrollIntoView=originalScrollIntoView;
  }
  await act(async()=>document.querySelector('[aria-label="Close Project files"]').click());
  assert.equal(document.querySelector('.workspace-project-panel'),null);
  await act(async()=>publish('done',null,5));
  await click('Compare…');
  const recipients=document.querySelector('.compare-mode select');
  await act(async()=>{recipients.value='existing';recipients.dispatchEvent(new window.Event('change',{bubbles:true}))});
  await act(async()=>document.querySelector('.compare-targets input').click());
  const brief=document.querySelector('.compare-brief input');
  await act(async()=>brief.click());
  await act(async()=>document.querySelectorAll('.compare-brief input')[1].click());
  await click('Preview brief');
  const question=document.querySelector('[aria-label="Comparison prompt"]');
  await act(async()=>{
   Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set.call(question,'Review this diff.');
   question.dispatchEvent(new window.Event('input',{bubbles:true}));
  });
  const preview=document.querySelector('.compare-brief-preview').value;
  assert.ok(preview.startsWith('Review this diff.'));
  await act(async()=>question.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));
  assert.equal(startedSessions,1,'Compare did not create a new session');
  assert.equal(toolPrompts.length,2);
  assert.equal(toolPrompts[1].id,'one');
  assert.equal(toolPrompts[1].text,preview);
  assert.match(toolPrompts[1].text,/\+sample edit/);
  await act(async()=>{
   workspace.value='two';workspace.dispatchEvent(new window.Event('change',{bubbles:true}));
   publish('user','Review this diff.',6);
   publish('delta','Finished review.',7);
   publish('done',{stopReason:'end_turn',promptSeq:6},8);
  });
  await click('Overview');
  const overview=document.querySelector('.workspace-overview');
  assert.match(overview.textContent,/First project review.*Reply ready/);
  const disconnected=overview.querySelector('details');
  assert.equal(disconnected.open,false);
  assert.match(disconnected.textContent,/Second project review.*Saved history/);
  assert.equal(disconnected.querySelector('li').dataset.disconnected,'true');
  await act(async()=>overview.querySelector('li button').click());
  assert.equal(workspace.value,'one');
  assert.equal(document.querySelector('.workspace-overview'),null);
  assert.match(document.querySelector('.messages').textContent,/Finished review/);
  await click('Overview');
  assert.doesNotMatch(document.querySelector('.workspace-overview').textContent,/Reply ready/);
  await click('Close');
  const transcript=document.querySelector('.messages');
  Object.defineProperties(transcript,{scrollHeight:{value:1000},clientHeight:{value:200}});
  await act(async()=>{
   window.dispatchEvent(new window.Event('focus'));
   transcript.scrollTop=100;transcript.dispatchEvent(new window.Event('scroll',{bubbles:true}));
   publish('user','One more question',9);
   publish('done',{stopReason:'end_turn',promptSeq:9},10);
  });
  await click('Overview');
  assert.match(document.querySelector('.workspace-overview').textContent,/Reply ready/);
  await click('Close');
  await act(async()=>{
   transcript.scrollTop=800;transcript.dispatchEvent(new window.Event('scroll',{bubbles:true}));
  });
  await click('Overview');
  assert.doesNotMatch(document.querySelector('.workspace-overview').textContent,/Reply ready/);
  await click('Close');



 }finally{
  await act(async()=>root.unmount());dom.window.close();
  keys.forEach((key,i)=>{if(old[i])Object.defineProperty(globalThis,key,old[i]);else delete globalThis[key]});
 }
});

test('retrying a partial startup loads the existing session instead of creating another',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  const original=fixture.invoke;
  let creations=0,loads=0;
  fixture.invoke=async(command,args)=>{
   if(command==='new_session'){creations++;return 'created'}
   if(command==='messages'&&args.id==='created'){
    if(++loads===1)throw Error('Temporary history read failure');
    return [{kind:'identity',data:{},seq:1}];
   }
   return original(command,args);
  };
  const provider={id:'kiro',name:'Kiro',cwd:'/project'};
  const attempt={};
  const opened=[];
  await act(async()=>assert.rejects(fixture.state.desk.start(provider,ids=>opened.push(...ids),attempt),/history read failure/));
  await act(async()=>fixture.state.desk.start(provider,ids=>opened.push(...ids),attempt));
  assert.equal(creations,1);
  assert.equal(loads,2);
  assert.deepEqual(opened,['created']);
 });
});

test('retrying a prompt requires matching files or an explicit skip',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  fixture.renderDesk=true;
  const file={id:'image',name:'diagram.png',mimeType:'image/png',data:'aGk=',size:2};
  const original=fixture.invoke;
  fixture.invoke=async(command,args)=>command==='resume_session'?undefined:original(command,args);
  await act(async()=>{
   fixture.state.setDrafts(all=>({...all,chat:{text:'',revision:1}}));
   const publish=(kind,data,seq)=>fixture.handlers.get('agent-event')({payload:{session:'chat',kind,data,seq}});
   publish('connection_started',{},1);
   publish('user',{text:'Review the image',attachmentNames:[file.name]},2);
   publish('error',{message:'Provider failed',promptSeq:2},3);
  });
  await act(async()=>fixture.state.desk.resume(fixture.state.sessions[0],{id:'kiro',name:'Kiro',cwd:'/project'}));
  const button=label=>[...document.querySelectorAll('button')].find(node=>node.textContent.trim()===label);
  await act(async()=>button('Resend prompt').click());
  assert.equal(document.querySelector('textarea').value,'Review the image');
  const send=()=>document.querySelector('button.primary');
  assert.equal(send().disabled,true);
  await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{...all.chat,attachments:[file]}})));
  assert.equal(send().disabled,false);
  await act(async()=>fixture.state.setDrafts(all=>({...all,chat:{...all.chat,attachments:[]}})));
  assert.equal(send().disabled,true);
  await act(async()=>button('Continue without missing files').click());
  assert.equal(send().disabled,false);
 });
});

test('new-session Compare releases startup controls even if a closed session has a pending reply',async()=>{
 await withClosingFixture(async()=>{},async fixture=>{
  const original=fixture.invoke;
  let finish,dispatched=false;
  const pending=new Promise(resolve=>{finish=resolve});
  fixture.invoke=async(command,args)=>{
   if(command==='new_session')return 'comparison';
   if(command==='messages'&&args.id==='comparison')return [{kind:'identity',seq:1,data:{}}];
   if(command==='prompt'){dispatched=true;return pending}
   if(command==='close_session')return;
   return original(command,args);
  };
  let comparison;
  await act(async()=>{
   comparison=fixture.state.desk.compare([{id:'kiro',name:'Kiro',cwd:'/project'}],'Compare this',[],()=>{});
  });
  try{
   assert.equal(dispatched,true);
   assert.equal(fixture.state.desk.starting,false);
   await act(async()=>fixture.state.desk.close('comparison'));
   assert.ok(!fixture.state.sessions.some(session=>session.id==='comparison'));
   assert.equal(fixture.state.desk.starting,false);
  }finally{
   await act(async()=>{finish();await comparison});
  }
 });
});
