import test from 'node:test';import assert from 'node:assert/strict';
import {startupErrors,reportSendFailure} from '../src/comparisonErrors.ts';
test('Compare retains named startup failures as subsequent attachment failures arrive',()=>{
 const errors=startupErrors([{status:'rejected',reason:'missing executable'},{status:'fulfilled',value:'session'}],[{name:'Kiro'},{name:'Copilot'}]);
 let banner=[...errors];reportSendFailure(errors,'Copilot','image unsupported',message=>banner=message);
 assert.deepEqual(banner,['Kiro: missing executable','Copilot: image unsupported']);
 reportSendFailure(errors,'Gemini','disconnected',message=>banner=message);assert.deepEqual(banner,['Kiro: missing executable','Copilot: image unsupported','Gemini: disconnected']);
});
