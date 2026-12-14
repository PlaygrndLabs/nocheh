import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {engineErrors} from '../src/memory/engine.js';
import {answerObject,learningOutputTokens,meterReasoner} from '../src/memory/reasoning.js';

// ADR-0380: learning asks the memory model through Honcho's meter, which checks secrets, keeps the thinking limit and
// prices the call with its cache reads.
test('learning asks the meter\'s Messages route with the fixed part cached, and reads its answer',async t=>{
  assert.throws(()=>meterReasoner('http://user:pass@synthetic-meter','token'),/invalid_memory_meter_url/);
  const seen:{url:string;headers:Record<string,unknown>;body:any}[]=[];let reply:{status:number;body:unknown}={status:200,body:{}};
  const server=createServer(async(req,res)=>{
    let text='';for await(const chunk of req)text+=chunk;
    seen.push({url:req.url!,headers:req.headers,body:JSON.parse(text)});
    res.writeHead(reply.status,{'content-type':'application/json'});res.end(JSON.stringify(reply.body));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const reason=meterReasoner('http://127.0.0.1:'+address.port,'synthetic-token'),input={space:'space-1',system:'fixed',user:'message'};
  const warnings=t.mock.method(console,'warn',()=>{});
  try {
    reply={status:200,body:{stop_reason:'end_turn',content:[{type:'thinking',thinking:''},{type:'text',text:'{"interpretations"'},{type:'text',text:':[]}'}]}};
    assert.equal(await reason(input),'{"interpretations":[]}');
    assert.equal(seen[0]!.url,'/v1/messages');
    assert.equal(seen[0]!.headers.authorization,'Bearer synthetic-token');
    assert.equal(seen[0]!.headers['x-nocheh-workspace'],'space-1','the meter prepares it for this memory space');
    assert.equal(seen[0]!.headers['x-nocheh-priority'],'background','learning waits behind replies');
    assert.deepEqual(seen[0]!.body,{max_tokens:learningOutputTokens,system:[{type:'text',text:'fixed',cache_control:{type:'ephemeral'}}],
      messages:[{role:'user',content:'message'}]},'the meter names the model; the fixed part is cached');
    reply={status:403,body:{error:{message:'messages_route_unavailable'}}};
    assert.equal(await reason(input),null,'another provider: learning asks Honcho\'s chat instead');
    reply={status:403,body:{error:{message:'route_denied'}}};
    assert.equal(await reason(input),null,'a meter not yet recreated by an update: Honcho\'s chat too');
    reply={status:403,body:{error:{message:'monthly_thinking_limit_reached'}}};
    await assert.rejects(reason(input),{code:engineErrors.rejected});
    assert.match(String(warnings.mock.calls.at(-1)!.arguments[0]),/monthly_thinking_limit_reached/);
    reply={status:403,body:{error:{message:'Private words here'}}};
    await assert.rejects(reason(input),{code:engineErrors.rejected});
    assert.doesNotMatch(String(warnings.mock.calls.at(-1)!.arguments[0]),/Private/,'only a code is logged');
    reply={status:503,body:{error:{message:'preparation_unavailable'}}};
    await assert.rejects(reason(input),{code:engineErrors.unavailable});
    reply={status:200,body:{stop_reason:'refusal',content:[]}};
    await assert.rejects(reason(input),{code:engineErrors.rejected});
  }finally{server.closeAllConnections();server.close();await once(server,'close');}
  await assert.rejects(reason(input),{code:engineErrors.unavailable});
});

test('the JSON object in an answer is read without a fence around it',()=>{
  assert.equal(answerObject('```json\n{"a":{"b":1}}\n```'),'{"a":{"b":1}}');
  assert.equal(answerObject('{"a":1}'),'{"a":1}');
  assert.equal(answerObject('no object'),'no object');
});
