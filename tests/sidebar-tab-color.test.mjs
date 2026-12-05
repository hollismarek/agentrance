import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import React,{act} from 'react';
import {JSDOM} from 'jsdom';

const dom=new JSDOM('<div id="root"></div>');
const keys=['window','document','IS_REACT_ACT_ENVIRONMENT'];
const previous=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true});
const {createRoot}=await import('react-dom/client');
const output=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`export {Sidebar} from './src/components/Sidebar';`},bundle:true,platform:'node',format:'cjs',external:['react'],write:false});
const module={exports:{}};
new Function('require','module','exports',output.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);

test.after(()=>{dom.window.close();keys.forEach((key,index)=>{if(previous[index])Object.defineProperty(globalThis,key,previous[index]);else delete globalThis[key]})});
test('sidebar conversation menu assigns a persistent named tab color',async()=>{
 const root=createRoot(document.getElementById('root')),changes=[];
 const session={id:'chat',provider:'Copilot CLI',providerId:'copilot',cwd:'/repo',title:'Review',tabColor:'blue'};
 const provider={id:'copilot',name:'Copilot CLI',executable:'copilot',args:[],env:{},cwd:'/repo',icon:'copilot'};
 try{
  await act(async()=>root.render(React.createElement(module.exports.Sidebar,{
   hasProviders:true,past:[session],panes:['chat'],starting:false,busyIds:[],providers:[provider],
   onStart(){},onOpen(){},onRename:async()=>{},onDelete:async()=>{},
   onSetTabColor:async(id,color)=>changes.push([id,color])
  })));
  assert.equal(document.querySelector('.history-entry').dataset.tabColor,'blue');
  await act(async()=>document.querySelector('[aria-label="Options for Review"]').click());
  await act(async()=>document.querySelector('.history-options button[aria-expanded]').click());
  assert.equal(document.querySelector('[aria-label="Blue tab color"]').getAttribute('aria-pressed'),'true');
  await act(async()=>document.querySelector('[aria-label="Purple tab color"]').click());
  assert.deepEqual(changes,[['chat','purple']]);
 }finally{await act(async()=>root.unmount())}
});

test('open conversations from the active workspace are grouped before the rest of history',async()=>{
 const root=createRoot(document.getElementById('root'));
 const sessions=[
  {id:'recent',provider:'Copilot CLI',cwd:'/repo',title:'Recent'},
  {id:'open-two',provider:'Copilot CLI',cwd:'/repo',title:'Open two'},
  {id:'open-one',provider:'Copilot CLI',cwd:'/repo',title:'Open one'},
  {id:'older',provider:'Copilot CLI',cwd:'/repo',title:'Older'}
 ];
 try{
  await act(async()=>root.render(React.createElement(module.exports.Sidebar,{
   hasProviders:true,past:sessions,panes:['open-one'],workspaceTabs:['open-two','open-one'],starting:false,busyIds:[],
   onStart(){},onOpen(){},onRename:async()=>{},onDelete:async()=>{}
  })));
  assert.deepEqual(Array.from(document.querySelectorAll('.history-open'),button=>button.getAttribute('aria-label')),[
   'Open two · Copilot CLI','Open one · Copilot CLI','Recent · Copilot CLI','Older · Copilot CLI'
  ]);
  assert.deepEqual(Array.from(document.querySelectorAll('.history-group'),group=>group.getAttribute('aria-label')),[
   'Open in this workspace','Other conversations'
  ]);
  assert.equal(document.querySelectorAll('.history-entry.selected').length,1);
  assert.equal(document.querySelector('.history-entry.selected .history-open').getAttribute('aria-label'),'Open one · Copilot CLI');
 }finally{await act(async()=>root.unmount())}
});

test('closing sidebar options clears the expanded tab-color picker',async()=>{
 const root=createRoot(document.getElementById('root'));
 const session={id:'chat',provider:'Copilot CLI',cwd:'/repo',title:'Review'};
 try{
  await act(async()=>root.render(React.createElement(module.exports.Sidebar,{
   hasProviders:true,past:[session],panes:[],starting:false,busyIds:[],
   onStart(){},onOpen(){},onRename:async()=>{},onDelete:async()=>{},onSetTabColor(){},onToggle(){}
  })));
  const openOptions=async()=>{
   await act(async()=>document.querySelector('[aria-label="Options for Review"]').click());
   await act(async()=>document.querySelector('.history-options button[aria-expanded]').click());
   assert.ok(document.querySelector('.tab-color-picker'));
  };
  await openOptions();
  await act(async()=>document.querySelector('.history-open').click());
  assert.equal(document.querySelector('.tab-color-picker'),null);
  await openOptions();
  await act(async()=>document.querySelector('.sidebar-toggle').click());
  assert.equal(document.querySelector('.tab-color-picker'),null);
 }finally{await act(async()=>root.unmount())}
});
