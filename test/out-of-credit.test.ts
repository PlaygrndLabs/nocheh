import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {HttpError} from '../src/http.js';
import {outOfCredit,refusedForCredit} from '../src/security/out-of-credit.js';
import {executionFailure} from '../src/workflows/pipeline.js';

type Case={credit:boolean;status:number;body:unknown};
const words=(body:unknown)=>typeof body==='string'?body:JSON.stringify(body);

test('a refusal says whether the account is out of credit, in the same words as the agent and memory services read (ADR-0485)',async()=>{
  const cases=JSON.parse(await readFile('test/fixtures/out-of-credit.json','utf8')) as Case[];
  assert.ok(cases.some(item=>item.credit)&&cases.some(item=>!item.credit));
  for(const {credit,status,body} of cases)
    assert.equal(outOfCredit(status,words(body)),credit,`HTTP ${status} ${words(body)}`);
});

test('a refusal is read only as far as its first part, and one that breaks off says nothing',async()=>{
  assert.equal(await refusedForCredit(Response.json({error:{message:'Your credit balance is too low'}},{status:400})),true);
  assert.equal(await refusedForCredit(new Response(null,{status:402})),true);
  // An answer too long to be a plain refusal may repeat the request, so its status alone says it.
  const long='Your credit balance is too low. '+'x'.repeat(16*1024);
  assert.equal(await refusedForCredit(new Response(long,{status:400})),false);
  assert.equal(await refusedForCredit(new Response(long,{status:402})),true);
  let sent=0,cancelled=false;
  const endless=new ReadableStream<Uint8Array>({pull(controller){sent++;controller.enqueue(new Uint8Array(4096).fill(32));},cancel(){cancelled=true;}});
  assert.equal(await refusedForCredit(new Response(endless,{status:400})),false);
  assert.ok(sent<10&&cancelled,'the rest is never read');
  const broken=new ReadableStream<Uint8Array>({pull(controller){controller.error(Error('synthetic_connection_lost'));}});
  assert.equal(await refusedForCredit(new Response(broken,{status:400})),false);
});

test('work the empty account stopped runs again by itself and says why it waits',()=>{
  const seen=executionFailure(new HttpError(503,'provider_out_of_credit'),3);
  assert.deepEqual([seen.state,seen.attempts,seen.waiting_reason],['retryable_failed',4,'provider_out_of_credit']);
  assert.ok(seen.next_attempt>Date.now());
  assert.equal(executionFailure(new HttpError(503,'subscription_unavailable'),3).waiting_reason,'workflow_execution_failed');
});
