import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result=await build({entryPoints:['src/conversation.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {conversationTurns,questionAndAnswer}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
const e=(kind,data,seq)=>({kind,data,seq});
test('copyable Q&A preserves streamed Markdown/code and excludes tool activity',()=>{
 const answer='Review:\n\n```rust\nfn main() {}\n```\n';
 const events=[e('user','Can you review?\nKeep details.',1),e('delta','Review:\n\n',2),e('tool',{rawOutput:'private tool output'},3),e('permission',{request:1},4),e('delta','```rust\nfn main() {}\n```\n',5),e('done',null,6)];
 const [turn]=conversationTurns(events);assert.equal(turn.question,'Can you review?\nKeep details.');assert.equal(turn.answer,answer);assert.equal(turn.complete,true);
 assert.equal(questionAndAnswer(turn,'Kiro CLI'),`You\nCan you review?\nKeep details.\n\nKiro CLI\n${answer}`);
 assert.doesNotMatch(questionAndAnswer(turn,'Kiro CLI'),/private tool output/);
});
test('multiple turns keep the correct question/answer pairs',()=>{
 const turns=conversationTurns([e('user','First',1),e('delta','Answer one',2),e('done',null,3),e('user','Second',4),e('delta','Answer two',5),e('done',null,6)]);
 assert.equal(turns.length,2);assert.equal(turns[0].question,'First');assert.equal(turns[1].answer,'Answer two');assert.notEqual(turns[0].key,turns[1].key);
});
test('streaming response is not copy-ready but older completed turns are',()=>{
 const turns=conversationTurns([e('user','First',1),e('delta','Done',2),e('done',null,3),e('user','Next',4),e('delta','Partial',5)],true);
 assert.equal(turns[0].complete,true);assert.equal(turns[1].complete,false);
});
test('legacy saved logs without done markers and provider greetings remain readable',()=>{
 const turns=conversationTurns([e('delta','Welcome',1),e('user','Question',2),e('delta','Saved answer',3)]);
 assert.equal(turns[0].question,null);assert.equal(turns[0].answer,'Welcome');assert.equal(turns[1].complete,true);
});
test('disconnect/error closes a partial response without merging it into the next connection',()=>{
 const turns=conversationTurns([e('user','Q',1),e('delta','Partial',2),e('error','Connection failed',3),e('disconnected',null,4),e('connection_started',{},5),e('user','Follow up',6),e('delta','New response',7)],true);
 assert.equal(turns[0].complete,true);assert.deepEqual(turns[0].errors,['Connection failed']);assert.equal(turns[0].answer,'Partial');assert.equal(turns[1].answer,'New response');assert.equal(turns[1].complete,false);
});

test('a saved cancellation marks only the interrupted turn',()=>{
 const [interrupted,completed]=conversationTurns([
  e('user','Original',1),e('delta','Partial answer',2),e('done',{stopReason:'cancelled'},3),
  e('user','Correction',4),e('done',{stopReason:'end_turn'},5),
 ]);
 assert.equal(interrupted.answer,'Partial answer');
 assert.equal(interrupted.complete,true);
 assert.equal(interrupted.stopReason,'cancelled');
 assert.equal(completed.stopReason,'end_turn');
});


test('compaction updates stay at the first event, replace summary chunks and attach fresh usage',()=>{
 const [turn]=conversationTurns([
  e('session_usage',{used:90,size:100},1),e('user','Question',2),e('delta','Before',3),
  e('compaction',{compactionId:'one',status:'in_progress'},4),e('delta','After',5),
  e('compaction_chunk',{compactionId:'one',text:'Draft'},6),
  e('compaction',{compactionId:'one',status:'completed',summary:'Retained'},7),
  e('session_usage',{used:30,size:100},8),e('done',null,9),
 ]);
 assert.equal(turn.answer,'BeforeAfter');
 assert.deepEqual(turn.compactions,[{
  id:'one',offset:6,status:'completed',summary:'Retained',before:{used:90,size:100},after:{used:30,size:100},
 }]);
});

test('usage from a later prompt is not attributed to an earlier compaction',()=>{
 const [turn]=conversationTurns([
  e('session_usage',{percentage:80},1),e('user','Original',2),
  e('compaction',{compactionId:'one',status:'completed'},3),e('done',null,4),
  e('user','Later prompt',5),e('session_usage',{percentage:30},6),
 ]);
 assert.deepEqual(turn.compactions[0].before,{fraction:0.8});
 assert.equal(turn.compactions[0].after,undefined);
});

test('a prompt failure arriving after disconnect keeps the exact text and attachment names',()=>{
 const turns=conversationTurns([
  e('user',{text:'Read this image',attachmentNames:['diagram, final.png']},1),
  e('disconnected',null,2),
  e('error',{message:'Provider response timed out',promptSeq:1},3),
 ]);
 assert.equal(turns.length,1);
 assert.deepEqual(turns[0].errors,['Provider response timed out']);
 assert.deepEqual(turns[0].retryPrompt,{text:'Read this image',attachmentNames:['diagram, final.png']});
 assert.match(turns[0].question,/Attached: diagram, final.png/);
});

test('reported usage belongs to the completed prompt even after disconnect',()=>{
 const [first,second]=conversationTurns([
  e('user','First',1),
  e('disconnected',null,2),
  e('done',{promptSeq:1,usage:{inputTokens:50,outputTokens:0}},3),
  e('connection_started',{},4),
  e('user','Second',5),
  e('done',{promptSeq:5,usage:null},6),
 ]);
 assert.deepEqual(first.usage,{inputTokens:50,outputTokens:0});
 assert.equal(second.usage,undefined);
});
