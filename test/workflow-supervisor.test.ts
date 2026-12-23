import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {ConnectionState} from 'inngest/connect';
import {superviseConnection} from '../src/workflows/supervisor.js';
import {agentStart} from '../src/stores/workflow-service.js';

test('connection startup failures recover without blocking application work or duplicating reconnects',async()=>{
  let calls=0,reports=0,finish!:()=>void;
  const connection={state:ConnectionState.RECONNECTING,closed:new Promise<void>(r=>{finish=r;}),close:async()=>{finish();}};
  const service=superviseConnection(async()=>{if(++calls===1)throw Error('private failure');return connection;},async()=>{reports++;},5);
  assert.equal(service.state(),'reconnecting');
  await delay(30);assert.equal(calls,2);assert.equal(reports,0);
  connection.state=ConnectionState.ACTIVE;
  await delay(15);assert.equal(service.state(),'connected');assert.ok(reports>0);assert.equal(calls,2);
  await service.close();const previous=reports;await delay(15);assert.equal(reports,previous);assert.equal(service.state(),'stopped');
});

test('shutdown during unavailable initial connection closes a late connection without reporting readiness',async()=>{
  let resolve!: (value:any)=>void,closed=0,reports=0;
  const service=superviseConnection(()=>new Promise(r=>{resolve=r;}),async()=>{reports++;},5);
  await service.close();
  resolve({state:ConnectionState.ACTIVE,closed:new Promise(()=>{}),close:async()=>{closed++;}});
  await delay(10);assert.equal(closed,1);assert.equal(reports,0);
});

test('at a start jobs ask again in a moment, without failing, until the agent answers once',async()=>{
  let up=false,asked=0;const events:string[]=[];
  const wait=agentStart(async()=>{asked++;if(!up)throw new TypeError('fetch failed');},{every:5,retry:3000,log:line=>events.push(JSON.parse(line).event)});
  const before=Date.now(),held=wait();
  assert.ok(held&&held.next_attempt>=before+3000&&held.next_attempt<=Date.now()+3000);
  assert.deepEqual({...held,next_attempt:0},{state:'waiting',stage:'admission',attempts:0,next_attempt:0,waiting_reason:'runtime_unavailable'});
  await delay(30);assert.ok(asked>1);assert.ok(wait(),'still held while the agent refuses');assert.deepEqual(events,[]);
  up=true;await delay(30);assert.equal(wait(),null);
  assert.deepEqual(events,['agent_ready']);
  // Once it has answered it is never asked again: an agent that stops later is each job's own failure to handle.
  up=false;const last=asked;await delay(30);assert.equal(asked,last);assert.equal(wait(),null);
});

test('an agent that was up already holds nothing, and one that stays down holds jobs only up to the limit',async()=>{
  const events:string[]=[],log=(line:string)=>events.push(JSON.parse(line).event),ready=agentStart(async()=>({ok:true}),{log});
  await delay(5);assert.equal(ready(),null);assert.deepEqual(events,[]);
  const down=agentStart(async()=>{throw new TypeError('fetch failed');},{limit:40,every:5,log});
  assert.ok(down());
  await delay(80);assert.equal(down(),null);assert.deepEqual(events,['agent_wait_timeout']);
});
