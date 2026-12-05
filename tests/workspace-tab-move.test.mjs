import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import React,{act} from 'react';
import {JSDOM} from 'jsdom';

const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost/',pretendToBeVisual:true});
const keys=['window','document','IS_REACT_ACT_ENVIRONMENT','requestAnimationFrame','__workspaceTabMoveSetState'];
const previous=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
Object.assign(globalThis,{
 window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true,
 requestAnimationFrame:dom.window.requestAnimationFrame.bind(dom.window)
});
const {createRoot}=await import('react-dom/client');
const output=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React,{useState} from 'react';
 import {WorkspaceLayout} from './src/components/WorkspaceLayout';
 import {initialWorkspace} from './src/workspace';
 export function Harness({actions,workspaceId='first'}){
  const [workspace,setWorkspace]=useState({...initialWorkspace,mode:'grid',groups:[['a'],['b'],[],[]]});
  globalThis.__workspaceTabMoveSetState=setWorkspace;
  const [drafts,setDrafts]=useState({});
  const sessions=['a','b'].map(id=>({id,provider:'Example CLI',cwd:'/project',title:id,items:[]}));
  return <WorkspaceLayout workspaceId={workspaceId} workspace={workspace} dispatch={action=>actions.push(action)} desk={{sessions,close:async()=>{}}}
   providers={[]} drafts={drafts} setDrafts={setDrafts} onHelp={()=>{}}/>;
 }`},bundle:true,platform:'node',format:'cjs',external:['react'],write:false,logLevel:'silent'});
const module={exports:{}};
new Function('require','module','exports',output.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);

test.after(()=>{
 dom.window.close();
 keys.forEach((key,index)=>{if(previous[index])Object.defineProperty(globalThis,key,previous[index]);else delete globalThis[key]});
});

async function mount(workspaceId='first'){
 const root=createRoot(document.getElementById('root')),actions=[];
 await act(async()=>root.render(React.createElement(module.exports.Harness,{actions,workspaceId})));
 return {root,actions};
}

test('dragging a tab to another pane dispatches a move and highlights the drop target',async()=>{
 const {root,actions}=await mount();
 try{
  const transfer={values:{},effectAllowed:'',dropEffect:'',setData(type,value){this.values[type]=value},getData(type){return this.values[type]??''}};
  const tab=document.querySelector('[data-session-tab="a"]');
  const bars=document.querySelectorAll('.pane-tabbar');
  const dragStart=new window.Event('dragstart',{bubbles:true,cancelable:true});
  Object.defineProperty(dragStart,'dataTransfer',{value:transfer});
  await act(async()=>tab.dispatchEvent(dragStart));
  const dragOver=new window.Event('dragover',{bubbles:true,cancelable:true});
  Object.defineProperty(dragOver,'dataTransfer',{value:transfer});
  await act(async()=>bars[1].dispatchEvent(dragOver));
  assert.ok(bars[1].classList.contains('drop-target'));
  const drop=new window.Event('drop',{bubbles:true,cancelable:true});
  Object.defineProperty(drop,'dataTransfer',{value:transfer});
  await act(async()=>bars[1].dispatchEvent(drop));
  assert.deepEqual(actions.filter(action=>action.type==='move'),[{type:'move',id:'a',pane:1}]);
  assert.ok(!bars[1].classList.contains('drop-target'));
 }finally{await act(async()=>root.unmount())}
});

test('tab context menu supports Shift+F10, pane selection and Escape focus return',async()=>{
 const {root,actions}=await mount();
 try{
  const tab=document.querySelector('[data-session-tab="a"]');
  const shortcut=new window.KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true});
  await act(async()=>tab.focus());
  await act(async()=>tab.dispatchEvent(shortcut));
  const menu=document.querySelector('[role="menu"]');
  assert.ok(menu);
  assert.equal(document.activeElement.getAttribute('role'),'menuitem');
  const options=menu.querySelectorAll('[role="menuitem"]');
  assert.equal(options.length,3);
  assert.equal(options[0].textContent,'Move to pane 2');
  const down=new window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true});
  await act(async()=>document.activeElement.dispatchEvent(down));
  assert.equal(document.activeElement,options[1]);
  const escape=new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
  await act(async()=>document.dispatchEvent(escape));
  assert.equal(document.activeElement,tab);
  await act(async()=>tab.dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})));
  const item=document.querySelector('[role="menuitem"]');
  await act(async()=>item.click());
  assert.deepEqual(actions.filter(action=>action.type==='move'),[{type:'move',id:'a',pane:1}]);
  assert.equal(document.querySelector('[role="menu"]'),null);
  await act(async()=>new Promise(resolve=>requestAnimationFrame(resolve)));
  const movedTab=document.querySelector('[data-session-tab="a"]');
  await act(async()=>movedTab.focus());
  await act(async()=>movedTab.dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})));
  const tabKey=new window.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});
  await act(async()=>document.activeElement.dispatchEvent(tabKey));
  assert.equal(document.querySelector('[role="menu"]'),null);
  assert.equal(document.activeElement,movedTab.parentElement.querySelector('.session-tab-close'));
 }finally{await act(async()=>root.unmount())}
});

test('focus control toggles accessible labels for focusing and restoring panes',async()=>{
 const {root}=await mount();
 try{
  let control=document.querySelector('.focus-pane-button');
  assert.equal(control.getAttribute('aria-label'),'Focus pane');
  await act(async()=>control.click());
  control=document.querySelector('.focus-pane-button');
  assert.equal(control.getAttribute('aria-label'),'Show all panes');
  assert.equal(control.getAttribute('aria-pressed'),'true');
  await act(async()=>control.click());
  assert.equal(document.querySelector('.focus-pane-button').getAttribute('aria-label'),'Focus pane');
 }finally{await act(async()=>root.unmount())}
});

test('move menu closes when its workspace changes or its source tab is removed',async()=>{
 const {root,actions}=await mount();
 const openMenu=async()=>{
  const tab=document.querySelector('[data-session-tab="a"]');
  await act(async()=>tab.dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true,cancelable:true})));
  assert.ok(document.querySelector('[role="menu"]'));
 };
 try{
  await openMenu();
  await act(async()=>root.render(React.createElement(module.exports.Harness,{actions,workspaceId:'second'})));
  assert.equal(document.querySelector('[role="menu"]'),null);
  await openMenu();
  await act(async()=>globalThis.__workspaceTabMoveSetState(current=>({...current,groups:[[],['b'],[],[]]})));
  assert.equal(document.querySelector('[role="menu"]'),null);
 }finally{await act(async()=>root.unmount())}
});
