import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {digest} from '../src/archive.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {listWorkflows,workflowHealth} from '../src/workflows/owner.js';
import {healthWithoutSeen,markWorkflowsSeen,withSeen} from '../src/stores/workflow-seen.js';

test('a task the owner marked seen leaves Health until it fails again, and its record stays',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,owner={admin:true,scope:null},key='workflow-seen:'+Date.now();
  const add=async(name:string,state:string)=>{
    const id=digest(key+':'+name);
    await db.query("INSERT INTO workflow_registry(id,family,job_id,version,generation,state) VALUES($1,'telegram',$2,1,1,$3)",[id,digest(key+':job:'+name),state]);
    return id;
  };
  const count=async(state:string)=>(await healthWithoutSeen(db,await workflowHealth(db))).counts
    .filter(row=>row.family==='telegram'&&row.state===state).reduce((n,row)=>n+row.count,0);
  try {
    const first=await add('first','failed'),second=await add('second','failed'),unsure=await add('unsure','ambiguous'),done=await add('done','completed');
    assert.equal(await count('failed'),2);assert.equal(await count('ambiguous'),1);

    // Only the owner marks, only a known task, only a failed or uncertain one.
    await assert.rejects(markWorkflowsSeen(db,{admin:false,scope:'123'},{id:first}),{status:403});
    await assert.rejects(markWorkflowsSeen(db,owner,{id:digest(key+':missing')}),{status:404});
    await assert.rejects(markWorkflowsSeen(db,owner,{id:done}),{code:'workflow_not_failed'});
    await assert.rejects(markWorkflowsSeen(db,owner,{state:'completed'}),{code:'invalid_workflow_seen'});
    await assert.rejects(markWorkflowsSeen(db,owner,{id:first,state:'failed'}),{code:'invalid_workflow_seen'});

    assert.deepEqual(await markWorkflowsSeen(db,owner,{id:first}),{marked:1});
    assert.deepEqual(await markWorkflowsSeen(db,owner,{id:first}),{marked:0},'marking twice keeps the first mark');
    let health=await healthWithoutSeen(db,await workflowHealth(db));
    assert.equal(await count('failed'),1);assert.equal(health.seen.failed,1);assert.equal(health.seen.ambiguous,0);
    const rows=await withSeen(db,(await listWorkflows(db,{family:'telegram',limit:50})).workflows as {id:string;state:string}[]);
    const marked=rows.find(row=>row.id===first)!;
    assert.equal(marked.state,'failed','the task itself is unchanged');assert.equal(marked.seen_by,'owner');assert.ok(marked.seen_at);
    assert.equal(rows.find(row=>row.id===second)!.seen_at,null);

    // A whole group at once: every uncertain task.
    assert.deepEqual(await markWorkflowsSeen(db,owner,{state:'ambiguous'}),{marked:1});
    assert.equal(await count('ambiguous'),0);

    // Retried and failed again: a new failure counts again; the old mark is kept.
    await db.query("UPDATE workflow_registry SET state='queued',revision=revision+1,updated_at=now() WHERE id=$1",[first]);
    await db.query("UPDATE workflow_registry SET state='failed',updated_at=now()+interval '1 second' WHERE id=$1",[first]);
    assert.equal(await count('failed'),2);
    health=await healthWithoutSeen(db,await workflowHealth(db));assert.equal(health.seen.failed,0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM workflow_seen WHERE workflow_id=$1',[first])).rows[0].n,1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM workflow_registry WHERE id=ANY($1)',[[first,second,unsure,done]])).rows[0].n,4,'no task is deleted');
  }finally{await stores.close();}
});
