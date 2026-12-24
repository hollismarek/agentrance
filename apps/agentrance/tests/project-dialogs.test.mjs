import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import React,{act} from 'react';
import {JSDOM} from 'jsdom';

const dom=new JSDOM('<div id="root"></div>',{url:'https://agentrance.test'});
const keys=['window','document','IS_REACT_ACT_ENVIRONMENT','ResizeObserver','__projectTest'];
const old=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true,ResizeObserver:class{observe(){}disconnect(){}}});
const {createRoot}=await import('react-dom/client');
test.after(()=>{dom.window.close();keys.forEach((key,i)=>{if(old[i])Object.defineProperty(globalThis,key,old[i]);else delete globalThis[key]})});
const out=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`export {ConnectionDetails} from './src/components/ConnectionDetails';export {ProviderSessionsDialog} from './src/components/ProviderSessionsDialog';export {BackupDialog} from './src/components/BackupDialog';export {NewSessionDialog} from './src/components/NewSessionDialog';export {CompareDialog} from './src/components/CompareDialog';export {WorkspaceDialog} from './src/components/WorkspaceDialog';export {highlightSource} from './src/sourceHighlight';export {default as ConversationSearchDialog} from './src/components/ConversationSearchDialog';export {SessionPane} from './src/components/SessionPane';export {default as ReferencedFileDialog} from './src/components/ReferencedFileDialog';export {EditorPreference} from './src/useEditorPreference';export {default as ProjectBrowserDialog} from './src/components/ProjectBrowserDialog';export {default as GitDiffDialog} from './src/components/GitDiffDialog';`},bundle:true,platform:'node',format:'cjs',external:['react'],write:false,plugins:[{name:'fake-tauri',setup(build){
 build.onResolve({filter:/^@tauri-apps\//},args=>({path:args.path,namespace:'fake-tauri'}));
 build.onLoad({filter:/.*/,namespace:'fake-tauri'},()=>({contents:`export const invoke=(...args)=>globalThis.__projectTest.invoke(...args);export const listen=async()=>()=>{};export const open=(...args)=>globalThis.__projectTest.open(...args);export const save=(...args)=>globalThis.__projectTest.save(...args);`}));
}}]});
const module={exports:{}};
new Function('require','module','exports',out.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
const provider={id:'one',name:'First provider',cwd:'/default'};
test.beforeEach(()=>{globalThis.__projectTest={invoke:async(command,{path})=>{assert.equal(command,'validate_project');return path},open:async()=>null}});
async function type(element,text){
 await act(async()=>{
  const prototype=element.tagName==='TEXTAREA'?dom.window.HTMLTextAreaElement.prototype:dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype,'value').set.call(element,text);
  element.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
 });
}
test('new session selects a provider and validates the project before starting',async()=>{
 const root=createRoot(document.getElementById('root'));const started=[];
 const other={...provider,id:'two',name:'Second provider',cwd:'/other'};
 try{
  await act(async()=>root.render(React.createElement(module.exports.NewSessionDialog,{providers:[provider,other],selected:provider.id,workspaceProject:'/recent',projects:['/recent','/another'],onClose(){},onStart:(...args)=>started.push(args)})));
  assert.equal(document.querySelector('[aria-label="Project folder"]').value,'/recent');
  assert.equal(document.querySelectorAll('datalist option').length,2);
  await type(document.querySelector('input'),'relative');
  assert.equal(document.querySelector('button.primary').disabled,true);
  await type(document.querySelector('input'),'/chosen project');
  const select=document.querySelector('select');
  assert.equal(select.value,provider.id);
  await act(async()=>{select.value=other.id;select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
  assert.equal(document.querySelector('input').value,'/chosen project');
  await act(async()=>document.querySelector('button.primary').click());
  assert.deepEqual(started,[[other,'/chosen project']]);assert.equal(provider.cwd,'/default');
 }finally{await act(async()=>root.unmount())}
});
test('a failed Kiro connection offers sign-in and keeps the connection retry available',async()=>{
 const root=createRoot(document.getElementById('root'));
 const kiro={...provider,executable:'/tools/kiro-cli'};
 const signIns=[];let copied;
 let startError='Sign in required. Private error detail';
 const invoke=globalThis.__projectTest.invoke;
 globalThis.__projectTest.invoke=async(command,args)=>{
  if(command==='sign_in_to_kiro'){signIns.push(args.provider);return;}
  if(command==='failed_connection_diagnostics'){
   assert.deepEqual(args,{provider:{...kiro,cwd:'/default'}});
   return {app:{version:'0.1.0',channel:'Development'},launcher:{executableResolved:false}};
  }
  if(command==='copy_text'){copied=args.text;return}
  return invoke(command,args);
 };
 try{
  await act(async()=>root.render(React.createElement(module.exports.NewSessionDialog,{
   providers:[kiro],selected:kiro.id,projects:[],onClose(){},
   onStart:async()=>{throw Error(startError)},
  })));
  await act(async()=>document.querySelector('button.primary').click());
  assert.equal(document.querySelector('button.primary').textContent,'Retry connection');
  await act(async()=>document.querySelector('[aria-label="Copy connection diagnostics"]').click());
  assert.equal(JSON.parse(copied).launcher.executableResolved,false);
  assert.equal(JSON.parse(copied).failureReason,'Provider sign-in required or expired');
  assert.doesNotMatch(copied,/Private error detail/);
  globalThis.__projectTest.invoke=async(command,args)=>{
   if(command==='validate_project')throw Error('Private validation detail');
   if(command==='copy_text'){copied=args.text;return}
   assert.equal(command,'failed_connection_diagnostics');
   return {launcherSnapshot:'Launch settings checked at copy time'};
  };
  await act(async()=>document.querySelector('button.primary').click());
  await act(async()=>document.querySelector('[aria-label="Copy connection diagnostics"]').click());
  assert.equal(JSON.parse(copied).connection,'Project validation failed');
  assert.doesNotMatch(copied,/Private validation detail/);
  // Restore the original failure to verify the sign-in action below.
  globalThis.__projectTest.invoke=async(command,args)=>{
   if(command==='sign_in_to_kiro'){signIns.push(args.provider);return}
   return invoke(command,args);
  };
  await act(async()=>document.querySelector('button.primary').click());
  const signIn=[...document.querySelectorAll('button')].find(button=>button.textContent==='Sign in to Kiro');
  assert.ok(signIn);
  await act(async()=>signIn.click());
  assert.deepEqual(signIns,[kiro]);
  assert.match(document.querySelector('.provider-sign-in [role="status"]').textContent,/then retry the connection/);
  startError='Provider response timed out; connection closed.\nProvider diagnostics (stderr, last 8192 bytes):\nLogin required. The selected folder is missing or invalid. Private stderr.';
  const signInInvoke=globalThis.__projectTest.invoke;
  globalThis.__projectTest.invoke=async(command,args)=>{
   if(command==='failed_connection_diagnostics')return {launcher:{}};
   if(command==='copy_text'){copied=args.text;return}
   return signInInvoke(command,args);
  };
  await act(async()=>document.querySelector('button.primary').click());
  await act(async()=>document.querySelector('[aria-label="Copy connection diagnostics"]').click());
  assert.equal(JSON.parse(copied).failureReason,'Provider connection timed out');
  assert.doesNotMatch(copied,/Private stderr/);

 }finally{await act(async()=>root.unmount())}
});
test('a live Kiro sign-in error offers reconnection and a later handshake hides the action',async()=>{
 const root=createRoot(document.getElementById('root'));
 const kiro={...provider,executable:'/tools/kiro-cli'};
 const items=[
  {kind:'connection_started',seq:1,data:{}},
  {kind:'user',seq:2,data:'Review this'},
  {kind:'error',seq:3,data:{message:'Authentication required',promptSeq:2}},
 ];
 let reconnects=0;
 globalThis.__projectTest.invoke=async command=>assert.equal(command,'sign_in_to_kiro');
 const render=(events,extra={})=>act(async()=>root.render(React.createElement(module.exports.SessionPane,{
  session:{id:'chat',provider:'Kiro',cwd:'/project',live:true,busy:false,canResume:true,items:events,...extra},
  signInProvider:kiro,resumeAvailable:true,onHelp(){},onAgent(){},onModel(){},onPermission(){},onCancel(){},onResume(){},
  onReconnect(){reconnects++},
 })));
 const button=label=>[...document.querySelectorAll('button')].find(node=>node.textContent===label);
 try{
  await render(items);
  await act(async()=>button('Sign in to Kiro').click());
  await act(async()=>button('Retry connection').click());
  assert.equal(reconnects,1);
  await render([...items,{kind:'connection_started',seq:4,data:{}}]);
  assert.equal(button('Sign in to Kiro'),undefined);
  await render(items,{live:false,resumeError:'Could not connect to the network'});
  assert.equal(button('Sign in to Kiro'),undefined);
  await render(items,{live:false,resumeError:'This provider does not support continuing saved ACP conversations.'});
  assert.ok(button('Sign in to Kiro'));
 }finally{await act(async()=>root.unmount())}
});
test('native Browse selects a folder and cancellation preserves the current selection',async()=>{
 const root=createRoot(document.getElementById('root'));const options=[];
 let choice='/picked folder';
 globalThis.__projectTest.open=async opts=>{options.push(opts);return choice};
 try{
  await act(async()=>root.render(React.createElement(module.exports.NewSessionDialog,{providers:[provider],selected:provider.id,projects:[],onClose(){},onStart(){}})));
  const browse=()=>[...document.querySelectorAll('button')].find(button=>button.title==='Browse…');
  await act(async()=>browse().click());
  assert.equal(document.querySelector('input').value,'/picked folder');
  assert.deepEqual(options[0],{directory:true,multiple:false,title:'Choose project folder'});
  choice=null;await act(async()=>browse().click());
  assert.equal(document.querySelector('input').value,'/picked folder');
 }finally{await act(async()=>root.unmount())}
});
async function chooseCompareRecipients(value){
 const select=document.querySelector('.compare-mode select');
 await act(async()=>{select.value=value;select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
}

test('bookmark notes are optional and stay available on the bookmark after reopening',async()=>{
 let saved;
 window.localStorage.setItem('agentrance.conversationBookmarks.bookmark-note-test',JSON.stringify({'3':'Legacy note'}));
 globalThis.__projectTest.invoke=async(command,args)=>{
  if(command==='load_conversation_bookmarks')return saved??=args.legacy;
  assert.equal(command,'save_conversation_bookmarks');
  saved=args.bookmarks;
 };
 const root=createRoot(document.getElementById('root'));
 const fixture=React.createElement(module.exports.SessionPane,{
  session:{id:'bookmark-note-test',provider:'Test',cwd:'/project',live:false,busy:false,items:[{kind:'user',seq:3,data:'A question'}]},
  onHelp(){},onModel(){},onAgent(){},onPermission:async()=>{},onCancel(){},onResume(){},resumeAvailable:false,
 });
 const click=element=>act(async()=>element.click());
 try{
  await act(async()=>root.render(fixture));
  assert.equal(window.localStorage.getItem('agentrance.conversationBookmarks.bookmark-note-test'),null);
  assert.equal(saved['3'],'Legacy note');
  await click(document.querySelector('[aria-label="Edit note"]'));
  await type(document.querySelector('.bookmark-note-editor input'),'Review this decision');
  await click(document.querySelector('.bookmark-note-editor button[type=submit]'));
  await act(async()=>root.render(null));
  await act(async()=>root.render(fixture));
  const bookmark=document.querySelector('[aria-label="Remove bookmark"]');
  assert.equal(document.getElementById(bookmark.getAttribute('aria-describedby')).textContent,'Review this decision');
  const edit=document.querySelector('[aria-label="Edit note"]');
  assert.ok(edit.classList.contains('bookmark-note-present'));
  await click(edit);
  await type(document.querySelector('.bookmark-note-editor input'),'Discard this edit');
  await click(document.querySelector('[aria-label="Cancel note editing"]'));
  assert.equal(document.getElementById(bookmark.getAttribute('aria-describedby')).textContent,'Review this decision');
  await click(edit);
  await click(document.querySelector('[aria-label="Delete note"]'));
  assert.equal(bookmark.getAttribute('aria-pressed'),'true');
  assert.equal(bookmark.hasAttribute('aria-describedby'),false);
  assert.ok(document.querySelector('[aria-label="Add note"]'));
 }finally{window.localStorage.removeItem('agentrance.conversationBookmarks.bookmark-note-test');await act(async()=>root.unmount())}
});

test('a missing project keeps Compare open with its prompt and attachments for correction',async()=>{
 const root=createRoot(document.getElementById('root'));const sent=[];
 globalThis.__projectTest.invoke=async()=>{throw Error('Project folder no longer exists')};
 try{
  await act(async()=>root.render(React.createElement(module.exports.CompareDialog,{providers:[provider],initialProject:'/missing',onClose(){},onCompare:(...args)=>sent.push(args)})));
  assert.equal(document.querySelector('.compare-mode select').value,'existing');
  await chooseCompareRecipients('all');
  await type(document.querySelector('textarea'),'Keep this review prompt');
  const input=document.querySelector('input[type="file"]');
  Object.defineProperty(input,'files',{value:[{name:'notes.txt',size:2,type:'text/plain',arrayBuffer:async()=>new TextEncoder().encode('hi').buffer}]});
  await act(async()=>input.dispatchEvent(new dom.window.Event('change',{bubbles:true})));
  await act(async()=>document.querySelector('button.primary').click());
  assert.deepEqual(sent,[]);
  assert.equal(document.querySelector('textarea').value,'Keep this review prompt');
  assert.ok(document.querySelector('[aria-label="Remove notes.txt"]'));
  assert.match(document.querySelector('[role="alert"]').textContent,/no longer exists/);
  globalThis.__projectTest.invoke=async(command,{path})=>path;
  await type(document.querySelector('[aria-label="Project folder"]'),'/valid');
  await act(async()=>document.querySelector('button.primary').click());
  assert.equal(sent.length,1);assert.equal(sent[0][0],'Keep this review prompt');
  assert.equal(sent[0][1][0].name,'notes.txt');assert.equal(sent[0][2],'/valid');
 }finally{await act(async()=>root.unmount())}
});
test('Compare sends one explicitly chosen project with the prompt for every provider',async()=>{
 const root=createRoot(document.getElementById('root'));const sent=[];
 try{
  await act(async()=>root.render(React.createElement(module.exports.CompareDialog,{providers:[provider,{...provider,id:'two',cwd:'/different'}],onClose(){},onCompare:(...args)=>sent.push(args)})));
  assert.equal(document.querySelector('.compare-mode select').value,'existing');
  await chooseCompareRecipients('all');
  await type(document.querySelector('textarea'),'Review this repository');
  assert.equal(document.querySelector('button.primary').disabled,true);
  await type(document.querySelector('[aria-label="Project folder"]'),'/shared project');
  assert.equal(document.querySelector('button.primary').disabled,false);
  await act(async()=>document.querySelector('button.primary').click());
  assert.deepEqual(sent,[['Review this repository',[],'/shared project',[provider,{...provider,id:'two',cwd:'/different'}]]]);
  assert.match(document.body.textContent,/Every provider will use this same project folder/);
 }finally{await act(async()=>root.unmount())}
});

test('Compare presets reopen with the prompt and brief settings and match fresh session IDs',async()=>{
 const root=createRoot(document.getElementById('root'));
 const second={...provider,id:'second',name:'Second reviewer'};
 const session=(id,p)=>({id,providerId:p.id,provider:p.name,title:id,cwd:'/project',live:true,busy:false});
 const sent=[];
 const render=sessions=>act(async()=>root.render(sessions?React.createElement(module.exports.CompareDialog,{
  providers:[provider,second],sessions,initialProject:'/project',presetScope:'test-presets',
  onClose(){},onCompare(){},onExisting:(...args)=>sent.push(args),
 }):null));
 const click=button=>act(async()=>button.click());
 const named=text=>[...document.querySelectorAll('button')].find(button=>button.textContent===text);
 globalThis.__projectTest.invoke=async(command,args)=>{
  assert.equal(command,'collect_project_brief');
  assert.deepEqual(args,{path:'/project',includeDiff:true});
  return {cwd:'/project',baseline:'abc',status:' M item',diff:{staged:'',unstaged:'+change'}};
 };
 try{
  await render([session('old-one',provider),session('old-two',second)]);
  await click(document.querySelector('.compare-targets input'));
  await type(document.querySelector('[aria-label="Comparison prompt"]'),'Review the changes.');
  await click(document.querySelector('.compare-brief input'));
  await type(document.querySelector('.compare-brief textarea'),'Report findings only.');
  await click(document.querySelectorAll('.compare-brief input')[1]);
  await click(named('Save as preset'));
  await type(document.querySelector('.compare-preset input'),'Review changes');
  await click(named('Save preset'));
  await render(null);
  await render([session('new-one',provider),session('new-two',second)]);
  const firstPicker=document.querySelector('.compare-preset select');
  await act(async()=>{firstPicker.value='Review changes';firstPicker.dispatchEvent(new window.Event('change',{bubbles:true}))});
  assert.match(document.querySelector('[aria-label="Comparison preview"]').textContent,/new-one.*new-two/);
  await render(null);
  await render([session('new-one',provider),session('other-one',provider)]);
  const picker=document.querySelector('.compare-preset select');
  await act(async()=>{picker.value='Review changes';picker.dispatchEvent(new window.Event('change',{bubbles:true}))});
  assert.equal(document.querySelector('[aria-label="Comparison prompt"]').value,'Review the changes.');
  assert.match(document.querySelector('[role=status]').textContent,/Second reviewer/);
  assert.equal(document.querySelector('button.primary').disabled,true);
  assert.deepEqual(sent,[]);
  await click(document.querySelectorAll('.compare-targets input')[1]);
  await click(named('Preview brief'));
  assert.match(document.querySelector('.compare-brief-preview').value,/Report findings only/);
  assert.match(document.querySelector('[aria-label="Comparison preview"]').textContent,/new-one/);
  await click(document.querySelector('button.primary'));
  assert.deepEqual(sent[0][2],['new-one']);
  assert.match(sent[0][0],/Review the changes/);
  assert.match(sent[0][0],/\+change/);
 }finally{window.localStorage.removeItem('agentrance.comparePresets.test-presets');await act(async()=>root.unmount())}
});

test('Compare routes prompts to only the chosen providers or available existing sessions',async()=>{
 const root=createRoot(document.getElementById('root'));
 const sent=[],existing=[],validated=[];
 const sessions=[
  {id:'one',title:'First review',provider:'Kiro',cwd:'/one',live:true,busy:false},
  {id:'two',title:'Second review',provider:'Codex',cwd:'/two',live:true,busy:false},
  {id:'busy',title:'Busy review',provider:'Codex',cwd:'/two',live:true,busy:true},
  {id:'offline',title:'Saved review',provider:'Kiro',cwd:'/one',live:false,busy:false},
 ];
 globalThis.__projectTest.invoke=async(command,{path})=>{validated.push(command);return path};
 async function mode(value){
  const select=document.querySelector('.compare-mode select');
  await act(async()=>{select.value=value;select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
 }
 const groups=()=>[...document.querySelectorAll('.compare-targets input')];
 const send=()=>document.querySelector('button.primary');
 try{
  await act(async()=>root.render(React.createElement(module.exports.CompareDialog,{
   providers:[provider,{...provider,id:'another',name:'Another provider'}],sessions,initialProject:'/new',
   onClose(){},onCompare:(...args)=>sent.push(args),onExisting:(...args)=>existing.push(args),
  })));
  await type(document.querySelector('textarea'),'Review the changes');
  await mode('selected');
  assert.equal(send().disabled,true);
  await act(async()=>groups()[1].click());
  await act(async()=>send().click());
  assert.deepEqual(sent.map(args=>args[3].map(p=>p.id)),[['another']]);
  await mode('existing');
  assert.equal(document.querySelector('[aria-label="Project folder"]'),null);
  assert.equal(send().disabled,true);
  assert.deepEqual(groups().map(input=>input.disabled),[false,false,false,true,true]);
  await act(async()=>groups()[2].click());
  await act(async()=>send().click());
  await act(async()=>groups()[0].click());
  await act(async()=>send().click());
  assert.deepEqual(existing,[['Review the changes',[],['two']],['Review the changes',[],['one','two']]]);
  await act(async()=>root.render(React.createElement(module.exports.CompareDialog,{
   providers:[provider],sessions:sessions.map(session=>session.id==='two'?{...session,live:false}:session),
   onClose(){},onCompare(){},onExisting:(...args)=>existing.push(args),
  })));
  assert.equal(groups()[2].checked,true);
  assert.equal(groups()[2].disabled,false);
  assert.equal(send().disabled,true);
  await act(async()=>document.querySelector('textarea').dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})));
  assert.equal(existing.length,2);
  await act(async()=>groups()[2].click());
  await act(async()=>send().click());
  assert.deepEqual(existing.at(-1),['Review the changes',[],['one']]);
  assert.deepEqual(validated,['validate_project']);
 }finally{await act(async()=>root.unmount())}
});

test('backup flushes workspace before export and restore requires explicit confirmation',async()=>{
 const root=createRoot(document.getElementById('root'));
 const calls=[];
 let destination=null,exportError=false;
 Object.assign(globalThis.__projectTest,{
  invoke:async(command,args)=>{
   calls.push([command,args]);
   if(command==='create_backup'&&exportError)throw Error('Could not save backup');
  },
  save:async()=>destination,
  open:async()=>'/backup-existing.zip',
 });
 async function click(label){
  const button=[...document.querySelectorAll('button')].find(node=>node.textContent===label);
  assert.ok(button,label);
  assert.equal(button.disabled,false);
  await act(async()=>button.click());
 }
 try{
  const show=()=>act(async()=>root.render(React.createElement(module.exports.BackupDialog,{
   onClose(){root.render(null)},profile:{pending:false,hasPrevious:false},onStaged(){},flushWorkspace:async()=>{calls.push(['flush'])},
  })));
  await show();
  await click('Create backup…');
  assert.deepEqual(calls,[]);
  assert.ok(document.querySelector('.backup-dialog'));
  destination='/backup-new.zip';
  exportError=true;
  await click('Create backup…');
  assert.match(document.querySelector('[role="alert"]').textContent,/Could not save backup/);
  exportError=false;
  calls.length=0;
  await click('Create backup…');
  assert.deepEqual(calls,[['flush'],['create_backup',{destination:'/backup-new.zip'}]]);
  assert.equal(document.querySelector('.backup-dialog'),null);
  await show();
  await click('Restore backup…');
  assert.match(document.body.textContent,/backup-existing\.zip/);
  assert.equal(calls.length,2);
  await click('Cancel');
  assert.equal(calls.length,2);
  await click('Restore backup…');
  await click('Restore on next launch');
  assert.deepEqual(calls.at(-1),['stage_backup_restore',{archive:'/backup-existing.zip'}]);
  await act(async()=>root.render(React.createElement(module.exports.BackupDialog,{
   onClose(){},profile:{pending:true,hasPrevious:false},onStaged(){},flushWorkspace:async()=>{},
  })));
  assert.match(document.body.textContent,/Quit and reopen Agentrance/);
 }finally{await act(async()=>root.unmount())}
});

test('provider session picker pages through the project and opens only the selected chat',async()=>{
 const root=createRoot(document.getElementById('root'));
 const calls=[],opened=[];
 globalThis.__projectTest.invoke=async(command,args)=>{
  calls.push([command,args]);
  return args.cursor?
   {sessions:[{sessionId:'second',title:'Second chat'}],nextCursor:null}:
   {sessions:[{sessionId:'first',title:'First chat'}],nextCursor:'more'};
 };
 const click=label=>act(async()=>{
  const button=[...document.querySelectorAll('button')].find(node=>node.textContent===label);
  assert.ok(button,label);
  button.click();
 });
 try{
  await act(async()=>root.render(React.createElement(module.exports.ProviderSessionsDialog,{
   providers:[provider,{...provider,id:'other',cwd:'/different-default'}],selected:provider.id,workspaceProject:'/workspace',projects:[],onClose(){},
   onOpen:async(...args)=>{opened.push(args)},
  })));
  const folder=document.querySelector('[aria-label="Project folder"]');
  assert.equal(folder.value,'/workspace');
  const select=document.querySelector('select');
  await act(async()=>{select.value='other';select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
  assert.equal(folder.value,'/workspace');
  await act(async()=>{select.value=provider.id;select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
  await type(folder,'/original');
  await click('Find sessions');
  await click('Load more sessions');
  assert.deepEqual(calls,[
   ['list_provider_sessions',{provider:{...provider,cwd:'/original'},cursor:undefined}],
   ['list_provider_sessions',{provider:{...provider,cwd:'/original'},cursor:'more'}],
  ]);
  assert.equal(opened.length,0);
  await click('Second chat');
  assert.deepEqual(opened,[[{...provider,cwd:'/original'},'second','Second chat']]);
  globalThis.__projectTest.invoke=async()=>{throw JSON.stringify({code:-32000,message:'Sign in before listing sessions',data:{requestId:'list-test'}})};
  await click('Find sessions');
  const alert=document.querySelector('[role="alert"]');
  assert.equal(alert.querySelector('.provider-error-summary').textContent,'Sign in before listing sessions');
  assert.match(alert.querySelector('details').textContent,/list-test/);
 }finally{await act(async()=>root.unmount())}
});

test('Compare sends the previewed evidence only to selected sessions in the same project',async()=>{
 const root=createRoot(document.getElementById('root'));
 const sent=[],calls=[];
 const sessions=[
  {id:'one',provider:'Kiro',cwd:'/project',live:true,busy:false},
  {id:'two',provider:'Kiro',cwd:'/project',live:true,busy:false},
  {id:'other',provider:'Kiro',cwd:'/other',live:true,busy:false},
 ];
 globalThis.__projectTest.invoke=async(command,args)=>{
  calls.push([command,args]);
  const diff=args.includeDiff?{staged:'+staged edit',unstaged:'+restored line'}:null;
  return {cwd:'/project',baseline:'abc123',status:' M file.txt\n',diff};
 };
 const click=element=>act(async()=>element.click());
 try{
  await act(async()=>root.render(React.createElement(module.exports.CompareDialog,{
   providers:[provider],sessions,onClose(){},onCompare(){assert.fail('Existing-session comparison must not start new sessions')},onExisting:(...args)=>sent.push(args),
  })));
  const mode=document.querySelector('.compare-mode select');
  await act(async()=>{mode.value='existing';mode.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
  const targets=document.querySelectorAll('.compare-targets input');
  await click(targets[0]);
  await type(document.querySelector('textarea'),'Review this change independently');
  await click(document.querySelector('.compare-brief input'));
  const preview=()=>[...document.querySelectorAll('button')].find(button=>button.textContent==='Preview brief');
  const send=document.querySelector('button.primary');
  assert.equal(preview().disabled,true);
  assert.equal(send.disabled,true);
  await click(targets[3]);
  await type(document.querySelector('.compare-brief textarea'),'Preserve the existing settings');
  await click(preview());
  assert.deepEqual(calls,[['collect_project_brief',{path:'/project',includeDiff:false}]]);
  const evidence=document.querySelector('.compare-brief-preview').value;
  assert.match(evidence,/Preserve the existing settings/);
  assert.match(evidence,/Git baseline: abc123/);
  assert.match(evidence,/ M file.txt/);
  await click(document.querySelectorAll('.compare-brief input')[1]);
  assert.equal(send.disabled,true);
  await click(preview());
  const patchEvidence=document.querySelector('.compare-brief-preview').value;
  assert.match(patchEvidence,/Staged diff against baseline:\n\+staged edit/);
  assert.match(patchEvidence,/Unstaged diff against index:\n\+restored line/);
  assert.equal(send.textContent,'Send to existing sessions');
  const question=document.querySelector('[aria-label="Comparison prompt"]');
  const enter=()=>question.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  await act(async()=>{enter();enter()});
  assert.deepEqual(sent.map(args=>args[2]),[['one','two']]);
  assert.ok(sent[0][0].startsWith('Review this change independently'));
  assert.equal(sent[0][0],patchEvidence);
 }finally{await act(async()=>root.unmount())}
});

test('creating and editing workspaces rejects duplicate names without blocking a workspace’s own name',async()=>{
 const root=createRoot(document.getElementById('root'));
 const saved=[];
 const entries=[{id:'one',name:'Agentrance',project:'/project'},{id:'two',name:'Review',project:'/other'}];
 const render=entry=>act(async()=>root.render(React.createElement(module.exports.WorkspaceDialog,{
  key:entry?.id??'new',entry,entries,projects:[],onClose(){},onSave:(...args)=>saved.push(args),
 })));
 const name=()=>document.querySelector('input');
 const save=()=>document.querySelector('button.primary');
 try{
  await render(undefined);
  assert.match(document.body.textContent,/creates an empty workspace/);
  await type(name(),' agentrance ');
  assert.equal(name().getAttribute('aria-invalid'),'true');
  assert.equal(save().disabled,true);
  assert.match(document.querySelector('[role="status"]').textContent,/already uses/);
  await render(entries[1]);
  assert.equal(save().disabled,false);
  await type(name(),'AGENTRANCE');
  assert.equal(save().disabled,true);
  await type(name(),' Review ');
  await act(async()=>save().click());
  assert.deepEqual(saved,[['Review','/other']]);
 }finally{await act(async()=>root.unmount())}
});

test('workspace deletion confirms where open chats and drafts will go',async()=>{
 const root=createRoot(document.getElementById('root'));
 let deleted=0;
 const entry={id:'one',name:'Agentrance',project:'/project',layout:{groups:[['chat'],[],[],[]]}};
 const other={id:'two',name:'Review',project:'/review',layout:{groups:[[],[],[],[]]}};
 const render=entries=>act(async()=>root.render(React.createElement(module.exports.WorkspaceDialog,{
  entry,entries,projects:[],onSave(){},onClose(){},onDelete:()=>deleted++,
 })));
 const button=label=>[...document.querySelectorAll('button')].find(node=>node.textContent===label);
 const click=label=>act(async()=>button(label).click());
 try{
  await render([entry]);
  assert.equal(button('Delete workspace…'),undefined);
  await render([entry,other]);
  await click('Delete workspace…');
  assert.match(document.body.textContent,/open chats and drafts will move to Review/);
  assert.equal(deleted,0);
  await click('Keep workspace');
  assert.equal(deleted,0);
  await click('Delete workspace…');
  await click('Delete workspace');
  assert.equal(deleted,1);
 }finally{await act(async()=>root.unmount())}
});

test('Git diff switches sources and keeps file navigation pinned to the resolved commit',async()=>{
 const root=createRoot(document.getElementById('root'));
 const calls=[];
 let workingFileAvailable=true;
 const commit='1234567890abcdef1234567890abcdef12345678';
 globalThis.__projectTest.invoke=async(command,args)=>{
  calls.push([command,args]);
  if(command==='git_diff_files')return {cwd:'/project',commit:args.source==='commit'?commit:null,files:[
   {status:args.source==='commit'?'D':'M',path:'one.txt'},{status:'A',path:'two.txt'},
  ]};
  if(command==='working_file_available')return workingFileAvailable;
  if(command==='read_project_file')return {kind:'text',text:'header\r\nsecond line\r\nthird line'};
  assert.equal(command,'git_diff_file');
  return '@@ -4,0 +2 @@\n+'+args.file+'  \n';
 };
 try{
  await act(async()=>root.render(React.createElement(module.exports.GitDiffDialog,{
   initialProject:'/project',projects:[],onClose(){},
  })));
  assert.deepEqual(calls[0],['git_diff_files',{path:'/project',source:'unstaged'}]);
  for(const label of ['Refresh diff','Close Git diff']){
   const button=document.querySelector(`button[aria-label="${label}"]`);
   assert.equal(button.title,label);
   assert.ok(button.querySelector('svg[aria-hidden="true"]'));
  }
  assert.equal(document.querySelector('[data-kind="added"]').textContent,'+one.txt  \n');
  await act(async()=>document.querySelector('.patch-open-line').click());
  assert.deepEqual(calls.at(-1),['read_project_file',{project:'/project',file:'one.txt'}]);
  assert.match(document.querySelector('.project-file-line[data-selected]').textContent,/second line/);
  const fullScreen=[...document.querySelectorAll('.project-file-actions button')].find(button=>button.title==='Full screen');
  await act(async()=>fullScreen.click());
  assert.equal(fullScreen.title,'Exit full screen');
  assert.ok(document.querySelector('.project-file-view[data-expanded]'));
  await act(async()=>fullScreen.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));
  assert.equal(document.querySelector('.project-file-view[data-expanded]'),null);
  assert.ok(document.querySelector('.project-file-text'));
  await act(async()=>document.querySelector('.project-file-text').dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})));
  assert.equal(document.querySelector('.project-file-text'),null);
  assert.equal(document.querySelector('.git-diff-files button[aria-current]').title,'one.txt');
  const select=document.querySelector('select');
  await act(async()=>{select.value='staged';select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
  assert.equal(calls.at(-1)[1].source,'staged');
  const switchSource=value=>act(async()=>{select.value=value;select.dispatchEvent(new dom.window.Event('change',{bubbles:true}))});
  const load=()=>act(async()=>document.querySelector('.git-diff-controls button').click());
  const count=calls.length;
  await switchSource('commit');
  assert.equal(calls.length,count);
  await load();
  assert.equal(calls.filter(([command])=>command==='git_diff_files').at(-1)[1].revision,'HEAD');
  assert.match(document.querySelector('.git-diff-files button').textContent,/Deleted/);
  assert.ok(document.querySelector('.git-working-file'));
  await act(async()=>document.querySelectorAll('.git-diff-files button')[1].click());
  assert.deepEqual(calls.at(-1),['git_diff_file',{path:'/project',source:'commit',commit,file:'two.txt'}]);
  assert.equal(document.querySelector('[data-kind="added"]').textContent,'+two.txt  \n');
  assert.match(document.querySelectorAll('.git-diff-files button')[1].textContent,/Added/);
  await type(document.querySelector('input[placeholder="HEAD"]'),'another-ref');
  assert.equal(document.querySelector('.git-patch'),null);
  await switchSource('staged');
  const afterStaged=calls.length;
  await switchSource('commit');
  assert.equal(calls.length,afterStaged);
  assert.equal(document.querySelector('input[placeholder="HEAD"]').value,'another-ref');
  workingFileAvailable=false;
  const invoke=globalThis.__projectTest.invoke;
  globalThis.__projectTest.invoke=(command,args)=>command==='git_diff_file'?Promise.resolve(''):invoke(command,args);
  await load();
  assert.match(document.body.textContent,/No patch available for this file in the selected commit/);
  assert.match(document.body.textContent,/Working file unavailable/);
  assert.equal(document.querySelector('.git-working-file'),null);
  globalThis.__projectTest.invoke=invoke;
  await switchSource('unstaged');
  assert.equal(document.querySelector('.patch-open-line'),null);
 }finally{await act(async()=>root.unmount())}
});

test('a review baseline survives reopening and refresh keeps the exact commit and selected file',async()=>{
 const root=createRoot(document.getElementById('root'));
 const commit='a'.repeat(40),head='b'.repeat(40),requests=[],pins=[];
 const baseline={repository:'/repo',commit,subject:'Start review'};
 let untrackedError;
 globalThis.__projectTest.invoke=async(command,args)=>{
  if(command==='resolve_git_review_baseline'){
   assert.equal(args.path,'/repo/subfolder');
   pins.push(args.revision);
   return baseline;
  }
  if(command==='git_recent_review_commits'){
   assert.deepEqual(args,{path:'/repo'});
   return [{commit:head,subject:'Current work',date:'2026-12-07'},{commit,subject:'Start review',date:'2026-12-06'}];
  }
  if(command==='git_diff_files'){
   requests.push(args);
   return {cwd:'/repo',repository:'/repo',commit:args.source==='baseline'?commit:null,
    files:[{status:'M',path:'one.txt'},{status:'M',path:'two.txt'}],untracked:untrackedError?[]:['new.txt'],untrackedError};
  }
  if(command==='working_file_available')return true;
  assert.equal(command,'git_diff_file');
  return '+change';
 };
 const render=scope=>act(async()=>root.render(scope?React.createElement(module.exports.GitDiffDialog,{
  initialProject:'/repo/subfolder',projects:[],onClose(){},baselineScope:scope,key:scope,
 }):null));
 const click=button=>act(async()=>button.click());
 const selectBaseline=async()=>{
  const select=document.querySelector('.git-diff-controls select');
  assert.equal(select.querySelector('[value=baseline]').disabled,false);
  await act(async()=>{select.value='baseline';select.dispatchEvent(new window.Event('change',{bubbles:true}))});
 };
 try{
  await render('review-test');
  const form=document.querySelector('[aria-label="Review baseline"]');
  const picker=form.querySelector('select');
  const choose=value=>act(async()=>{picker.value=value;picker.dispatchEvent(new window.Event('change',{bubbles:true}))});
  assert.equal(picker.value,'');
  assert.match(picker.querySelector('[value=HEAD]').textContent,/Current commit/);
  assert.match(picker.querySelector(`[value="${commit}"]`).textContent,/Start review · aaaaaaaa · 2026-12-06/);
  await choose(commit);
  assert.deepEqual(pins,[commit]);
  assert.equal(picker.value,commit);
  assert.equal(form.querySelector('button[type=submit]'),null);
  assert.deepEqual(requests.at(-1),{path:'/repo/subfolder',source:'baseline',revision:commit});
  await choose('custom');
  assert.equal(picker.value,commit);
  await type(form.querySelector('input'),'HEAD~2');
  await click(form.querySelector('button[type=submit]'));
  assert.deepEqual(pins,[commit,'HEAD~2']);
  assert.equal(picker.value,commit);
  assert.match(document.querySelector('.git-diff-commit').textContent,/Start review/);
  assert.match(document.querySelector('.git-diff-untracked').textContent,/new.txt/);
  await click(document.querySelector('.git-diff-files [title="two.txt"]'));
  untrackedError='Could not list untracked files. Git output exceeds the size limit.';
  await click(document.querySelector('.git-diff-content form button[type=submit]'));
  assert.match(document.querySelector('[role="status"]').textContent,/untracked files.*size limit/);
  assert.match(document.querySelector('.git-patch').textContent,/change/);
  assert.equal(requests.at(-1).revision,commit);
  assert.equal(document.querySelector('.git-diff-files [aria-current]').title,'two.txt');
  await render(null);
  await render('another-workspace');
  assert.equal(document.querySelector('option[value=baseline]').disabled,true);
  await render('review-test');
  assert.equal(document.querySelector('[aria-label="Review baseline"] select').value,commit);
  await selectBaseline();
  assert.equal(requests.at(-1).revision,commit);
  await click([...document.querySelectorAll('button')].find(button=>button.textContent==='Clear baseline'));
  assert.equal(document.querySelector('option[value=baseline]').disabled,true);
 }finally{window.localStorage.clear();await act(async()=>root.unmount())}
});

test('source highlighting preserves lines, indentation and markup-like text',()=>{
 const cases={
  'example.rs':'fn check() {\r\n    let x = 42;\r\n}\r\n',
  'example.py':'def check():\n    return """<script>\n    & text"""\n',
  'example.cs':'public class Example {}',
  'example.java':'public class Example {}',
  'example.jsx':'const view = <div>Hello</div>;',
  'example.tsx':'const view: React.ReactNode = <div>Hello</div>;',
  'example.csproj':'<Project><PropertyGroup /></Project>',
  'example.json':'{"example":true}',
 };
 for(const [path,source] of Object.entries(cases)){
  const lines=module.exports.highlightSource(path,source);
  assert.equal(lines.map(line=>line.map(token=>token.text).join('')).join('\n'),source.replace(/\r\n/g,'\n'),path);
  assert.ok(lines.flat().some(token=>token.className.startsWith('hljs-')),path);
 }
 assert.equal(module.exports.highlightSource('notes.txt','fn check() {}'),null);
});

test('large and token-dense source stays in plain text',()=>{
 const {highlightSource}=module.exports;
 assert.equal(highlightSource('large.js','const a = 1; '.repeat(4000)),null);
 assert.equal(highlightSource('dense.py','0=0;'.repeat(7000)),null);
});

test('project files browse one directory and open a file in the shared viewer',async()=>{
 const root=createRoot(document.getElementById('root'));
 const calls=[];
 let markdownTitle='Notes';
 globalThis.__projectTest.invoke=async(command,args)=>{
  calls.push([command,args]);
  if(command==='read_project_file'){
   if(args.file.endsWith('.icns'))return {kind:'image',src:'data:image/png;base64,cHJldmlldw=='};
   return {kind:'text',text:args.file.endsWith('.md')?`# ${markdownTitle}\n\n**hello** *brave* \`world\`\n\n![diagram](https://example.invalid/diagram.png)\n\n<script>bad()</script>`:'fn example() {}'};
  }
  if(command==='open_project_terminal')return;
  assert.equal(command,'list_project_directory');
  return {project:'/project',partial:!!args.directory,entries:args.directory?
   [{name:'main.rs',directory:false},{name:'readme.md',directory:false},{name:'icon.icns',directory:false}]:[{name:'src',directory:true}]};
 };
 const click=label=>act(async()=>{
  const button=[...document.querySelectorAll('button')].find(node=>node.textContent===label||node.title===label||node.getAttribute('aria-label')===label);
  assert.ok(button,label);
  button.click();
 });
 try{
  await act(async()=>root.render(React.createElement(module.exports.ProjectBrowserDialog,{
   initialProject:'/project',projects:[],onClose(){},
  })));
  assert.deepEqual(calls[0],['list_project_directory',{project:'/project',directory:'',showHidden:false}]);
  for(const label of ['Refresh folder','Show in file manager']){
   const button=document.querySelector(`button[aria-label="${label}"]`);
   assert.ok(button,label);assert.ok(button.title,label);assert.ok(button.querySelector('svg'),label);
  }
  await click('src /');
  assert.deepEqual(calls.at(-1),['list_project_directory',{project:'/project',directory:'src',showHidden:false}]);
  await click('Open terminal here');
  assert.deepEqual(calls.at(-1),['open_project_terminal',{project:'/project',directory:'src'}]);
  assert.match(document.body.textContent,/Showing a partial listing/);
  await click('main.rs');
  assert.deepEqual(calls.at(-1),['read_project_file',{project:'/project',file:'src/main.rs'}]);
  for(const label of ['Open file in editor','Find in file','Full screen']){
   const button=document.querySelector(`button[aria-label="${label}"]`);
   assert.ok(button,label);assert.ok(button.title,label);assert.ok(button.querySelector('svg'),label);
  }
  assert.match(document.querySelector('.project-file-text').textContent,/fn example/);
  await click('Find in file');
  await type(document.querySelector('input[type=search]'),'EXAMPLE');
  assert.match(document.querySelector('.project-file-line[data-find-active]').textContent,/fn example/);
  assert.equal(document.querySelector('.project-file-line mark').textContent,'example');
  const code=document.querySelector('.project-file-text');
  code.focus();
  await act(async()=>code.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'f',ctrlKey:true,bubbles:true,cancelable:true})));
  assert.equal(document.activeElement,document.querySelector('input[type=search]'));
  await type(document.querySelector('input[type=search]'),'n ex');
  assert.equal(Array.from(document.querySelectorAll('.project-file-line mark'),mark=>mark.textContent).join(''),'n ex');
  await click('Close file');
  assert.equal(document.querySelector('.project-file-text'),null);
  await click('readme.md');
  assert.match(document.querySelector('.project-file-text').textContent,/# Notes/);
  await click('Preview Markdown');
  const preview=document.querySelector('.project-markdown-preview');
  assert.equal(preview.querySelector('h1').textContent,'Notes');
  assert.equal(preview.querySelector('img,script'),null);
  await click('Find in file');
  await type(document.querySelector('input[type=search]'),'notes');
  assert.equal(preview.querySelector('[data-find-active]').textContent,'Notes');
  await type(document.querySelector('input[type=search]'),'hello brave world');
  assert.equal(preview.querySelector('[data-find-active]').textContent,'hello brave world');
  await click('Close find');
  assert.equal(document.querySelector('.project-file-text'),null);
  markdownTitle='Updated notes';
  await click('Refresh file');
  assert.deepEqual(calls.at(-1),['read_project_file',{project:'/project',file:'src/readme.md'}]);
  assert.equal(preview.querySelector('h1').textContent,'Updated notes');
  await click('Full screen');
  assert.ok(document.querySelector('.project-file-view[data-expanded] .project-markdown-preview'));
  const first=document.querySelector('.project-file-actions button');
  const last=document.querySelector('.project-markdown-preview');
  const tab=(from,shiftKey)=>act(async()=>{
   from.focus();
   from.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Tab',shiftKey,bubbles:true,cancelable:true}));
  });
  await tab(last,false);
  assert.equal(document.activeElement,first);
  await tab(first,true);
  assert.equal(document.activeElement,last);
  await click('Show source');
  assert.match(document.querySelector('.project-file-view[data-expanded] .project-file-text').textContent,/# Updated notes/);
  await click('Exit full screen');
  await click('Close file');
  assert.equal(document.querySelector('.project-browser button[aria-label="Open project"]'),null);
  await click('icon.icns');
  assert.match(document.querySelector('.project-file-image img').src,/^data:image\/png/);
  assert.equal(document.querySelector('.project-file-image img').alt,'src/icon.icns');
  await click('Full screen');
  assert.ok(document.querySelector('.project-file-view[data-expanded] img'));
  await click('Close file');
  await click('Back to project root');
  assert.equal(document.querySelector('.project-breadcrumbs [aria-current]').textContent,'Project root');
  const toggle=document.querySelector('input[type="checkbox"]');
  await act(async()=>toggle.click());
  assert.deepEqual(calls.at(-1),['list_project_directory',{project:'/project',directory:'',showHidden:true}]);
 }finally{await act(async()=>root.unmount())}
});

test('the Project files viewer keeps Markdown preview when remounted',async()=>{
 const root=createRoot(document.getElementById('root'));
 const project='/project';
 let state={project,showHidden:false,request:{project,directory:'',showHidden:false},
  file:{path:'README.md',line:1},fileScroll:{}};
 globalThis.__projectTest.invoke=async command=>{
  if(command==='read_project_file')return {kind:'text',text:'# Notes'};
  assert.equal(command,'list_project_directory');
  return {project,partial:false,entries:[]};
 };
 const render=()=>root.render(React.createElement(module.exports.ProjectBrowserDialog,{
  initialProject:project,projects:[],embedded:true,onClose(){},
  view:{state,onChange(value){state=value}},
 }));
 try{
  await act(async()=>render());
  await act(async()=>document.querySelector('[aria-label="Preview Markdown"]').click());
  assert.equal(state.fileScroll.preview,true);
  await act(async()=>root.render(null));
  await act(async()=>render());
  assert.equal(document.querySelector('.project-markdown-preview h1').textContent,'Notes');
 }finally{await act(async()=>root.unmount())}
});

test('project browser opens folders from Browse and allows a typed path to submit',async()=>{
 const root=createRoot(document.getElementById('root')),calls=[];
 globalThis.__projectTest.open=async()=>'/picked/project';
 globalThis.__projectTest.invoke=async(command,args)=>{
  calls.push([command,args]);
  return {project:args.project,entries:[],partial:false};
 };
 try{
  await act(async()=>root.render(React.createElement(module.exports.ProjectBrowserDialog,{
   initialProject:'',projects:[],onClose(){},
  })));
  assert.equal(document.querySelector('[aria-label="Open project"]'),null);
  await act(async()=>document.querySelector('[aria-label="Browse for project folder"]').click());
  assert.deepEqual(calls.at(-1),['list_project_directory',{project:'/picked/project',directory:'',showHidden:false}]);
  const input=document.querySelector('[aria-label="Project folder"]');
  await type(input,'/typed/project');
  const submit=document.querySelector('.project-browser button[type="submit"]');
  assert.equal(submit.textContent,'Open project');
  await act(async()=>submit.click());
  assert.deepEqual(calls.at(-1),['list_project_directory',{project:'/typed/project',directory:'',showHidden:false}]);
 }finally{await act(async()=>root.unmount())}
});

test('project search opens a match on a later file page and keeps results when returning',async()=>{
 const root=createRoot(document.getElementById('root'));
 globalThis.__projectTest.invoke=async(command,args)=>{
  if(command==='list_project_directory')return {project:'/project',entries:[],partial:false};
  if(command==='search_project_files'){
   assert.deepEqual(args,{project:'/project',query:'needle',showHidden:false});
   return {hits:[{path:'src/long.cs',line:6101,excerpt:'first needle'}],limited:false};
  }
  assert.equal(command,'read_project_file');
  assert.deepEqual(args,{project:'/project',file:'src/long.cs'});
  const lines=Array.from({length:7100},()=> 'public static void Example() {}');
  lines[6100]='first needle';
  lines[7050]='second needle';
  return {kind:'text',text:lines.join('\n')};
 };
 const click=button=>act(async()=>button.click());
 try{
  await act(async()=>root.render(React.createElement(module.exports.ProjectBrowserDialog,{
   initialProject:'/project',projects:[],onClose(){},embedded:true,
  })));
  await click(document.querySelector('button[aria-label="Search project files"]'));
  await type(document.querySelector('input[aria-label="Search project files"]'),'needle');
  await click(document.querySelector('.project-search button[type="submit"]'));
  const result=document.querySelector('.project-search-results button');
  assert.match(result.textContent,/src\/long.cs:6101/);
  await click(result);
  assert.equal(document.querySelector('.project-file-line[data-selected]').dataset.line,'6101');
  assert.equal(document.querySelectorAll('.project-file-line').length,1000);
  assert.match(document.querySelector('.project-file-line').textContent,/public static void Example/);
  assert.equal(document.querySelector('.project-file-text [class^="hljs-"]'),null);
  await click(document.querySelector('[aria-label="Find in file"]'));
  await type(document.querySelector('input[aria-label="Find in file"]'),'needle');
  await click([...document.querySelectorAll('.find-bar button')].find(button=>button.textContent==='Next'));
  assert.equal(document.querySelector('.project-file-line[data-find-active]').dataset.line,'7051');
  await click(document.querySelector('[aria-label="Back to search results"]'));
  assert.equal(document.activeElement,result);
 }finally{await act(async()=>root.unmount())}
});

test('saved conversation search submits the query and opens the selected result',async()=>{
 const root=createRoot(document.getElementById('root'));
 const session={id:'archived-chat',title:'Old review',cwd:'/other/project',provider:'Kiro'};
 const opened=[];
 globalThis.__projectTest.invoke=async(command,args)=>{
  assert.equal(command,'search_conversations');
  assert.deepEqual(args,{query:'build issue'});
  return {hits:[{session,snippet:'I found the build issue.',turn:42}],limited:false};
 };
 try{
  await act(async()=>root.render(React.createElement(module.exports.ConversationSearchDialog,{onClose(){},onOpen:(...args)=>opened.push(args)})));
  await type(document.querySelector('input[type=search]'),'build issue');
  await act(async()=>document.querySelector('button[type=submit]').click());
  const result=document.querySelector('.conversation-search-results button');
  assert.match(result.textContent,/I found the build issue/);
  await act(async()=>result.click());
  assert.deepEqual(opened,[[session,'build issue',42]]);
 }finally{await act(async()=>root.unmount())}
});

test('finding within a conversation navigates matching turns case-insensitively',async()=>{
 const root=createRoot(document.getElementById('root'));
 const session={id:'chat',title:'Review',cwd:'/project',provider:'Kiro',live:true,busy:false,items:[
  {kind:'user',data:'Issue one'},
  {kind:'delta',data:'Response'},
  {kind:'user',seq:42,data:'Another question'},
  {kind:'delta',data:'Second issue'},
 ]};
 try{
  await act(async()=>root.render(React.createElement(module.exports.SessionPane,{
   session,resumeAvailable:true,onHelp(){},onModel(){},onAgent(){},onResume(){},onPermission(){},onCancel(){},
  })));
  await act(async()=>document.querySelector('.session-find').click());
  await type(document.querySelector('input[type=search]'),'ISSUE');
  assert.match(document.querySelector('[data-find-active]').textContent,/Issue one/);
  assert.equal(document.querySelector('.find-bar [role=status]').textContent,'1 of 2');
  const next=[...document.querySelectorAll('.find-bar button')].find(button=>button.textContent==='Next');
  await act(async()=>next.click());
  assert.match(document.querySelector('[data-find-active]').textContent,/Second issue/);
  assert.equal(document.querySelector('.find-bar [role=status]').textContent,'2 of 2');
  await act(async()=>next.click());
  await act(async()=>root.render(React.createElement(module.exports.SessionPane,{
   session,findRequest:{sessionId:'chat',query:'issue',turn:42},resumeAvailable:true,onHelp(){},onModel(){},onAgent(){},onResume(){},onPermission(){},onCancel(){},
  })));
  assert.match(document.querySelector('[data-find-active]').textContent,/Second issue/);
  const button=document.querySelector('.session-find');
  button.focus();
  await act(async()=>button.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'f',metaKey:true,bubbles:true,cancelable:true})));
  assert.equal(document.activeElement,document.querySelector('input[type=search]'));
 }finally{await act(async()=>root.unmount())}
});


test('reply references open a line in the read-only viewer and fenced code copies literally',async()=>{
 const root=createRoot(document.getElementById('root'));
 const calls=[];
 globalThis.__projectTest.invoke=async(command,args)=>{
  if(command==='load_conversation_bookmarks')return {};
  calls.push([command,args]);
  if(command==='read_project_file')return {kind:'text',text:'one\ntwo\nthree'};
 };
 const {SessionPane,ReferencedFileDialog,EditorPreference}=module.exports;
 const project='/home/dev/My Project';
 const snippet="const reference = 'src/main.ts:2';";
 const answer=[
  '[`src/main.ts:2`](</home/dev/My Project/src/main.ts:2>)',
  '`src/main.ts:3:1` and src/main.ts#L1.',
  'See /home/dev/My Project/src/main.ts:2 and README.md:10-12.',
  'Ignore /home/dev/Other Project/src/main.ts:42, then see [range](README.md:12-15).',
  'Run /compact then inspect src/main.ts:2.',
  'The /tmp folder is unrelated. See src/main.ts:3.',
  'From /home/dev inspect src/main.ts:2.',
  'See /My Project/src/main.ts:42.',
  '[Outside](</different/src/main.ts:2>), [Web](https://example.com/a.ts#L1), and [Unsafe](javascript:alert%281%29).',
  '```ts\n'+snippet+'\n```',
 ].join('\n\n');
 function Harness(){
  const [location,setLocation]=React.useState(null);
  return React.createElement(EditorPreference.Provider,{value:'/apps/editor'},
   React.createElement(SessionPane,{
    session:{id:'chat',provider:'Test',cwd:project,busy:false,live:true,items:[{kind:'delta',data:answer}]},
    onOpenFile:setLocation,onHelp(){},onAgent(){},onModel(){},onPermission:async()=>{},onCancel(){},onResume(){},resumeAvailable:false,
   }),
   location&&React.createElement(ReferencedFileDialog,{project,location,onClose:()=>setLocation(null)}),
  );
 }
 const clickButton=label=>act(async()=>[...document.querySelectorAll('button')].find(button=>button.textContent===label||button.title===label||button.getAttribute('aria-label')===label).click());
 try{
  await act(async()=>root.render(React.createElement(Harness)));
  const links=[...document.querySelectorAll('a.code-reference')];
  assert.equal(links.length,9);
  assert.equal(links[0].title,'Open src/main.ts at line 2');
  assert.equal(links[1].title,'Open src/main.ts at line 3');
  assert.equal(links[2].title,'Open src/main.ts at line 1');
  assert.equal(links[3].textContent,`${project}/src/main.ts:2`);
  assert.equal(links[4].title,'Open README.md at line 10');
  assert.equal(links[5].title,'Open README.md at line 12');
  assert.equal(links[6].title,'Open src/main.ts at line 2');
  assert.equal(links[7].title,'Open src/main.ts at line 3');
  assert.equal(links[8].title,'Open src/main.ts at line 2');
  assert.equal(document.querySelector('a a'),null);
  assert.deepEqual([...document.querySelectorAll('button[role="link"]')].map(button=>button.textContent),['Web']);
  assert.equal(calls.length,0);
  await clickButton('Web');
  await clickButton('Copy code');
  await act(async()=>document.querySelector('.session-find').click());
  const find=document.querySelector('input[type=search]');
  find.focus();
  await act(async()=>links[0].click());
  assert.equal(document.activeElement.getAttribute('aria-label'),'Close');
  assert.equal(document.querySelector('[data-selected=true][data-line]').dataset.line,'2');
  await clickButton('Open file in editor');
  await clickButton('Open project in editor');
  await clickButton('Close');
  assert.equal(document.activeElement,find);
  assert.deepEqual(calls,[
   ['open_web_link',{url:'https://example.com/a.ts#L1'}],
   ['copy_text',{text:snippet}],
   ['read_project_file',{project,file:'src/main.ts'}],
   ['open_project_in_editor',{project,file:'src/main.ts',editor:'/apps/editor'}],
   ['open_project_in_editor',{project,file:null,editor:'/apps/editor'}],
  ]);
 }finally{await act(async()=>root.unmount())}
});

test('prompt usage is kept in Activity instead of the transcript',async()=>{
 const root=createRoot(document.getElementById('root'));
 const session={id:'chat',provider:'Kiro',cwd:'/project',live:false,busy:false,items:[
  {kind:'user',seq:1,data:'Question'},
  {kind:'delta',seq:2,data:'Answer'},
  {kind:'done',seq:3,data:{promptSeq:1,usage:{inputTokens:42},kiroCredits:0.5}},
 ]};
 try{
  await act(async()=>root.render(React.createElement(module.exports.SessionPane,{
   session,resumeAvailable:false,onHelp(){},onModel(){},onAgent(){},onResume(){},onPermission(){},onCancel(){},
  })));
  assert.doesNotMatch(document.querySelector('.chat-turn').textContent,/credits|tokens/);
  assert.equal(document.querySelector('.activity-body'),null);
  await act(async()=>document.querySelector('.activity-toggle').click());
  const activity=document.querySelector('.activity-body');
  assert.match(activity.textContent,/Reported prompt usage/);
  assert.match(activity.textContent,/Prompt 1 · 0.5 Kiro credits · 42 input tokens/);
 }finally{await act(async()=>root.unmount())}
});

test('copy connection diagnostics includes the live snapshot and omits raw capability metadata',async()=>{
 const root=createRoot(document.getElementById('root'));
 const session={id:'chat',provider:'Antigravity',cwd:'/project',live:true,busy:false,items:[{
  kind:'identity',data:{protocolVersion:1,agentranceConnectionId:'connection',
   agentCapabilities:{mcpCapabilities:{http:true},_meta:{privateValue:'secret metadata'}}},
 }]};
 let copied;
 globalThis.__projectTest.invoke=async(command,args)=>{
  if(command==='copy_text'){copied=args.text;return}
  assert.equal(command,'connection_diagnostics');
  assert.deepEqual(args,{id:'chat',connectionId:'connection'});
  return {app:{version:'0.1.0',channel:'Development'},launch:{executable:'/tools/agy',arguments:['acp'],directory:'/project'},
   providerMemory:{pssKiB:2048,swapPssKiB:512,sampledProcesses:2,observedProcesses:2},
   mcp:[{name:'example',status:'connected',toolCount:2}]};
 };
 try{
  await act(async()=>root.render(React.createElement(module.exports.ConnectionDetails,{session})));
  await act(async()=>document.querySelector('[aria-label="Copy connection diagnostics"]').click());
  const report=JSON.parse(copied);
  assert.equal(report.app.channel,'Development');
  assert.equal(report.launcher.executable,'/tools/agy');
  assert.equal(report.capabilities['MCP over HTTP'],true);
  assert.equal(report.providerReportedMcp[0].status,'connected');
  assert.equal(report.providerMemory.pssKiB,2048);
  assert.equal(report.providerMemory.swapPssKiB,512);
  assert.doesNotMatch(copied,/secret metadata/);
 }finally{await act(async()=>root.unmount())}
});
