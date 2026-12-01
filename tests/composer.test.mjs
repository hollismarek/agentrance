import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
const result=await build({entryPoints:['src/components/Composer.tsx'],bundle:true,format:'cjs',platform:'node',external:['react'],write:false});
const module={exports:{}};new Function('require','module','exports',result.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
const {Composer}=module.exports;
function editor(id,events,canSend=true){
 let prompt;
 function Capture(){
  const element=Composer({text:id,onText:text=>events.push(['draft',id,text]),onSend:()=>events.push(['send',id]),canSend});
  prompt=element.props.children[0].props;
  return element;
 }
 renderToStaticMarkup(React.createElement(Capture));
 return prompt;
}
function key(overrides={}){return {key:'Enter',shiftKey:false,repeat:false,nativeEvent:{},preventDefault(){this.prevented=true},...overrides};}
test('typing and Enter affect only the composer owning that conversation',()=>{
 const events=[];const a=editor('a',events),b=editor('b',events);
 a.onChange({target:{value:'draft a'}});b.onChange({target:{value:'draft b'}});b.onKeyDown(key());
 assert.deepEqual(events,[['draft','a','draft a'],['draft','b','draft b'],['send','b']]);
});
test('Shift Enter and IME preserve input; busy composer and repeated Enter do not send',()=>{
 const events=[],a=editor('a',events),busy=editor('busy',events,false);
 for(const e of [key({shiftKey:true}),key({nativeEvent:{isComposing:true}}),key({nativeEvent:{keyCode:229}})]){a.onKeyDown(e);assert.equal(e.prevented,undefined)}
 a.onKeyDown(key({repeat:true}));busy.onKeyDown(key());assert.deepEqual(events,[]);
});

test('the prompt requests native spelling suggestions without autocorrection',()=>{
 const prompt=editor('speling',[]);
 assert.equal(prompt.spellCheck,true);
 assert.equal(prompt.autoCorrect,'off');
 assert.equal(prompt.value,'speling');
});

test('Page Up and Page Down scroll only the prompt, including at its boundaries',()=>{
 const events=[],prompt=editor('draft with multiple lines',events);
 const currentTarget={scrollTop:0,clientHeight:80,scrollHeight:200};
 function page(keyName,expected){
  const event=key({key:keyName,currentTarget});
  prompt.onKeyDown(event);
  assert.equal(event.prevented,true);
  assert.equal(currentTarget.scrollTop,expected);
 }
 page('PageDown',80);
 page('PageDown',120);
 page('PageDown',120);
 page('PageUp',40);
 page('PageUp',0);
 currentTarget.scrollHeight=80;
 page('PageDown',0);
 assert.deepEqual(events,[]);
});
