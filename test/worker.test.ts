import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {startLoops} from '../src/worker-loops.js';

test('slow inference does not block capture, attachments or approved actions; shutdown waits without overlapping a stage',async()=>{
  let release!:()=>void;
  const slow=new Promise<void>(resolve=>{release=resolve;});
  const counts={capture:0,attachments:0,assistant:0,actions:0};
  let captureActive=0,maxCapture=0;
  const stop=startLoops({
    capture:async()=>{counts.capture++;captureActive++;maxCapture=Math.max(maxCapture,captureActive);await delay(12);captureActive--;},
    attachments:async()=>{counts.attachments++;},
    assistant:async()=>{counts.assistant++;await slow;},
    actions:async()=>{counts.actions++;},
  },2);
  try {
    for(let i=0;i<100 && counts.capture<3;i++)await delay(5);
    assert.ok(counts.capture>=3);assert.ok(counts.attachments>=3);assert.ok(counts.actions>=3);
    assert.equal(counts.assistant,1);assert.equal(maxCapture,1);
    let finished=false;const closing=stop().then(()=>{finished=true;});
    await delay(10);assert.equal(finished,false);
    const before={...counts};release();await closing;await delay(10);
    assert.deepEqual(counts,before);
  } finally {release();await stop();}
});

test('failed stage retries while other stages continue; diagnostics expose only the stage',async()=>{
  let attempts=0,archived=0;const failures:string[]=[];
  const stop=startLoops({capture:async()=>{archived++;},assistant:async()=>{attempts++;throw Error('sensitive content');}},2,stage=>failures.push(stage));
  try {
    for(let i=0;i<100 && attempts<3;i++)await delay(5);
    assert.ok(archived>=3);assert.ok(attempts>=3);
    assert.deepEqual(new Set(failures),new Set(['assistant']));
  } finally {await stop();}
});

test('a stage wakes another at once, once more after a run already under way, and never after shutdown',async()=>{
  const runs:string[]=[];let release!:()=>void,held=new Promise<void>(resolve=>{release=resolve;}),news=0;
  // The slow interval never comes round in this test: only the look has its own, and every other run is a wake.
  const stop=startLoops({
    look:async wake=>{if(news){news--;wake('capture');}},
    capture:async wake=>{runs.push('capture');if(runs.length>2)wake('outbox');},
    outbox:async()=>{runs.push('outbox');await held;},
  },600000,undefined,{look:2});
  const until=async(count:number)=>{for(let i=0;i<200&&runs.length<count;i++)await delay(5);};
  try {
    await until(2);assert.deepEqual(runs,['capture','outbox'],'each stage runs at the start');
    news=1;await until(3);news=1;await until(4);await delay(20);
    assert.deepEqual(runs,['capture','outbox','capture','capture'],'the outbox is still in its first run, and is not run beside it');
    release();await until(5);await delay(20);
    assert.deepEqual(runs.slice(4),['outbox'],'however many woke it meanwhile, it runs once more');
    held=new Promise<void>(resolve=>{release=resolve;});news=1;await until(7);news=1;await until(8);
    const closing=stop();release();await closing;await delay(10);assert.deepEqual(runs.slice(5),['capture','outbox','capture']);
  }finally{release();await stop();}
});
