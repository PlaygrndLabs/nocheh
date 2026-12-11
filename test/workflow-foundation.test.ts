import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Inngest} from 'inngest';
import {workflowConfig,workflowIdentity} from '../src/workflows/client.js';
import {backgroundConcurrency,coordinatedFunctions,pacedWait} from '../src/workflows/engine.js';
import {observation} from '../src/workflows/pipeline.js';
import {backgroundFamilies} from '../src/stores/workflow-operations.js';
import {families} from '../src/workflows/store.js';

test('workflow config requires dedicated keys and local endpoints without a cloud fallback',()=>{
  const env={INNGEST_EVENT_KEY:'a'.repeat(64),INNGEST_SIGNING_KEY:'b'.repeat(64)};
  assert.equal(workflowConfig(env).baseUrl,'http://inngest-server:8288');
  assert.equal(workflowConfig({...env,INNGEST_BASE_URL:'http://nocheh-app:8780',INNGEST_CONNECT_GATEWAY_URL:'ws://nocheh-app:8780/v0/connect'}).gatewayUrl,'ws://nocheh-app:8780/v0/connect');
  for(const INNGEST_BASE_URL of ['https://inn.gs','http://external.example','http://key@localhost:8288','http://localhost:8288/?key=secret'])
    assert.throws(()=>workflowConfig({...env,INNGEST_BASE_URL}),/local_endpoint/);
  assert.throws(()=>workflowConfig({}),/keys_missing/);
  assert.throws(()=>workflowConfig({...env,INNGEST_CONNECT_GATEWAY_URL:'wss://connect.inngest.com'}),/local_endpoint/);
  assert.throws(()=>workflowIdentity('source text or secret'),/identity_invalid/);
});

test('background memory work waits in one shared engine queue instead of polling the busy slot',()=>{
  const background=backgroundFamilies(families),client=new Inngest({id:'fixture',isDev:false,eventKey:'a'.repeat(64),signingKey:'b'.repeat(64)});
  assert.deepEqual([...background].filter(family=>['memory_review','honcho','organization'].includes(family)).sort(),['honcho','memory_review','organization']);
  for(const family of ['preparation','telegram','browser','schedules','actions','background'] as const)assert.equal(background.has(family),false);
  const registered=Object.fromEntries(coordinatedFunctions(client,['telegram','preparation','honcho','memory_review'],async()=>{throw Error('not executed');},async()=>{},background)
    .map(fn=>[fn.opts.id,fn.opts.concurrency]));
  assert.deepEqual(registered['honcho-v1'],[backgroundConcurrency]);assert.deepEqual(registered['memory_review-v1'],[backgroundConcurrency]);
  assert.equal(registered['telegram-v1'],undefined);assert.equal(registered['preparation-v1'],undefined);
});

test('a background run that only checks on another step waits its share of the shared slot',()=>{
  const now=Date.now(),check=(reason:string,delay=10000)=>observation('waiting','review',0,now+delay,reason);
  // A few waiting runs keep their own times.
  assert.equal(pacedWait(check('prerequisite'),5,now,0).next_attempt,now+10000);
  // 190 waiting runs, as after the 12-11 resume: each asks again after 95 s, so together about twice a second, not 12.
  assert.equal(pacedWait(check('prerequisite'),190,now,0).next_attempt,now+95000);
  assert.equal(pacedWait(check('owner_paused',30000),190,now,0).next_attempt,now+95000);
  assert.equal(pacedWait(check('prerequisite'),190,now,1).next_attempt,now+142500,'runs that woke together are spread');
  assert.equal(pacedWait(check('prerequisite'),5000,now,0).next_attempt,now+300000,'never more than five minutes before the spread');
  assert.equal(pacedWait(check('prerequisite',600000),190,now,0).next_attempt,now+600000,'a later wait keeps its own time');
  // A run with work of its own, or one that ended, is never held back.
  for(const result of [check('receipt_pending',1000),check('guard_pending',2000),observation('running','review',0,now+1000),observation('completed','review')])
    assert.deepEqual(pacedWait(result,190,now,0),result);
});
