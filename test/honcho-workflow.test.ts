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
  assert.equal((await run('refresh',authority)).state,'waiting','the next step goes on to the learned stage');
  assert.equal((await run(session,authority)).state,'completed');
  // Any other refusal keeps its earlier handling.
  deletion=async()=>{throw new HttpError(409,'memory_context_retired');};
  assert.equal((await run(session,authority)).state,'skipped','a retired workspace takes its deletions with it');
});

// An entry its space may not learn or read is refused by its projection job until an owner change sweeps again, so the
// sweep queues no job for it: such jobs only filled the background slot ahead of the work that ends a pause (ADR-0342).
test('the correction sweep queues a projection only for a learned entry that can be written now',async()=>{
  const requested:string[]=[],asked:string[]=[];
  const db={query:async(sql:string,values:unknown[]=[])=>{
    if(sql.includes('INSERT INTO workflow_registry'))requested.push(String(values[2]));
    return {rows:sql.includes('pg_try_advisory_lock_shared')?[{locked:true}]:sql.includes('SELECT owner,epoch,admission')?[{owner:'inngest',epoch:1,admission:true}]:[],rowCount:1};
  },release:()=>{}};
  const control={connect:async()=>db,query:async(sql:string)=>({rowCount:sql.includes('UPDATE learning_refresh_sweeps')?1:0,
    rows:sql.includes('memory_engine_connection')?[{attached:true}]:sql.includes('SELECT * FROM learning_refresh_sweeps')?[{stage:'learned',learned_after:''}]:[]})};
  const derived={query:async()=>({rows:[{id:'open',active_revision:1},{id:'refused',active_revision:2},{id:'pending',active_revision:1}]})};
  const binding={generation:'g',epoch:7,mode:'on'};
  const service={stores:{control,derived},guards:{state:async()=>binding,assertCurrent:async()=>{}},
    memory:{projectable:async(id:string,at:unknown)=>{assert.deepEqual(at,binding);asked.push(id);return id!=='refused';}}} as unknown as StorageServices;
  const result=await storageWorkflowOperations(service,async()=>({})).honcho!('refresh',{owner:'inngest',epoch:1});
  assert.equal(result.state,'completed','a learned page shorter than a full one ends the sweep');
  assert.deepEqual(asked,['open','refused','pending']);
  assert.deepEqual(requested,['projection:open','projection:pending'],'the refused entry is not queued');
});
