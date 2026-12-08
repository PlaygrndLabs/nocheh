import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HttpError} from '../src/http.js';
import {storageWorkflowOperations} from '../src/stores/workflow-operations.js';
import type {StorageServices} from '../src/stores/services.js';

// The correction sweep and the deletion of a replaced session end a memory pause after an owner change. A step that meets
// a moved epoch runs again: closing the job would leave memory paused with nothing left to end it (ADR-0339).
test('the correction sweep and a session deletion run again when the epoch moves during a step',async()=>{
  const changed=()=>new HttpError(409,'guard_context_changed');
  let sweep:()=>Promise<unknown>=async()=>{throw changed();},deletion:()=>Promise<boolean>=async()=>{throw changed();};
  const db={query:async(sql:string)=>({rows:sql.includes('pg_try_advisory_lock_shared')?[{locked:true}]:
    sql.includes('SELECT owner,epoch,admission')?[{owner:'inngest',epoch:1,admission:true}]:[],rowCount:1}),release:()=>{}};
  const control={connect:async()=>db,query:async(sql:string)=>({rowCount:sql.includes('UPDATE learning_refresh_sweeps')?1:0,
    rows:sql.includes('memory_engine_connection')?[{attached:true}]:sql.includes('SELECT * FROM learning_refresh_sweeps')?[{stage:'sources',learned_after:''}]:[]})};
  const binding={generation:'g',epoch:7,mode:'on'};
  const service={stores:{control},guards:{state:async()=>binding,assertCurrent:async()=>{}},
    memory:{sweep:()=>sweep(),deleteSession:()=>deletion()}} as unknown as StorageServices;
  const run=storageWorkflowOperations(service,async()=>({})).honcho!,authority={owner:'inngest' as const,epoch:1},session='delete:'+'a'.repeat(64);
  for(const job of ['refresh',session]) {
    const result=await run(job,authority);
    assert.equal(result.state,'waiting',job+' waits to run again rather than closing');
    assert.ok(result.next_attempt<=Date.now()+1000,job+' runs again within a second');
  }
  sweep=async()=>({after:'',done:true,rebuilt:0});deletion=async()=>true;
  assert.equal((await run('refresh',authority)).state,'completed','a sweep ends with the written sources: no learned note is written (ADR-0348)');
  assert.equal((await run(session,authority)).state,'completed');
  // Any other refusal keeps its earlier handling.
  deletion=async()=>{throw new HttpError(409,'memory_context_retired');};
  assert.equal((await run(session,authority)).state,'skipped','a retired workspace takes its deletions with it');
});

// Learned notes are never written to Honcho, so a sweep queues none, and one left mid-way by an earlier version checks the
// written sources again from the start; a job queued before only takes an earlier write away (ADR-0348).
test('the correction sweep queues no learned note, and a learned-note job left from before only removes its write',async()=>{
  const requested:string[]=[],swept:string[]=[],retracted:string[]=[];
  const db={query:async(sql:string,values:unknown[]=[])=>{
    if(sql.includes('INSERT INTO workflow_registry'))requested.push(String(values[2]));
    return {rows:sql.includes('pg_try_advisory_lock_shared')?[{locked:true}]:sql.includes('SELECT owner,epoch,admission')?[{owner:'inngest',epoch:1,admission:true}]:[],rowCount:1};
  },release:()=>{}};
  const control={connect:async()=>db,query:async(sql:string)=>({rowCount:sql.includes('UPDATE learning_refresh_sweeps')?1:0,
    rows:sql.includes('memory_engine_connection')?[{attached:true}]:sql.includes('SELECT * FROM learning_refresh_sweeps')?[{stage:'learned',learned_after:'b'.repeat(64)}]:[]})};
  const binding={generation:'g',epoch:7,mode:'on'};
  const service={stores:{control},guards:{state:async()=>binding,assertCurrent:async()=>{}},
    memory:{sweep:async(after:string)=>{swept.push(after);return {after:'',done:true,rebuilt:0};},retractProjection:async(id:string)=>{retracted.push(id);}}} as unknown as StorageServices;
  const run=storageWorkflowOperations(service,async()=>({})).honcho!,authority={owner:'inngest' as const,epoch:1};
  assert.equal((await run('refresh',authority)).state,'completed');
  assert.deepEqual(swept,[''],'a sweep an earlier version left in its learned stage checks the written sources from the start');
  assert.deepEqual(requested.filter(job=>job.startsWith('projection:')),[],'no learned-note job is queued');
  assert.equal((await run('projection:'+'c'.repeat(64),authority)).state,'completed');
  assert.deepEqual(retracted,['c'.repeat(64)]);
});
