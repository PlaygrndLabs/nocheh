import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {settings} from './fixture-settings.js';
import {initialize} from '../src/database.js';
import {ingest,type Envelope} from '../src/archive.js';
import {requestWorkflow,publishOutbox,rearmWaiting,pauseFamily,switchFamily,enterFamily,leaveFamily,claimWorkflow,beginEffect,finishEffect,hash,registerWorker,type WorkflowEvent} from '../src/workflows/store.js';
import {safeMetadata,WorkflowBoundary} from '../src/workflows/boundary.js';
import {workflowClient} from '../src/workflows/client.js';

test('workflow boundary rejects content, credentials, step inputs and error causes',async()=>{
  const canary='private-source-secret';
  for(const value of [{text:canary},{prompt:canary},{state:canary},{id:canary},[canary],canary])assert.throws(()=>safeMetadata(value));
  safeMetadata({workflow_id:hash('fixture'),state:'waiting',waiting_reason:'prerequisite',count:1});
  const client=workflowClient('pipeline',{baseUrl:'http://localhost:8288',gatewayUrl:'ws://localhost:8289/v0/connect',eventKey:'a'.repeat(64),signingKey:'b'.repeat(64),version:'1'});
  const middleware=new WorkflowBoundary({client});
  await assert.rejects(middleware.wrapStepHandler({next:async()=>{throw Error(canary);}} as never),error=>!JSON.stringify(error).includes(canary)&&!String((error as Error).stack).includes(canary));
  await assert.rejects(middleware.wrapStepHandler({next:async()=>({text:canary})} as never),/workflow_execution_stopped/);
  assert.throws(()=>middleware.transformStepInput({input:[canary]} as never),/arguments_denied/);
  assert.throws(()=>middleware.transformSendEvent({events:[{name:'nocheh/workflow.requested',id:hash('event'),data:{workflow_id:hash('job')},user:{email:canary}}]} as never),/event_denied/);
});

test('transactional outbox, permanent identity, lost acknowledgments, publisher recovery and ownership fencing', {skip:!process.env.PGHOST},async()=>{
  const connection={host:process.env.PGHOST,user:'nocheh',database:'nocheh',password:settings().databasePassword};
  const admin=new pg.Pool(connection),namespace='workflow_'+Date.now();
  await admin.query(`CREATE SCHEMA ${namespace}`);
  const pool=new pg.Pool({...connection,options:`-c search_path=${namespace}`,max:8});
  const client=await pool.connect();
  try {
    await initialize(pool);
    await client.query('BEGIN');await requestWorkflow(client,'telegram',hash('rolled-back'));await client.query('ROLLBACK');
    assert.equal((await pool.query('SELECT count(*) FROM workflow_outbox')).rows[0].count,'0');
    const value:Envelope={version:1,key:'workflow:fixture',origin:'live',channel:'telegram',bot_id:'fixture',kind:'telegram_update',scope:'123',source_id:'1',revision:'1',occurred_at:null,text:'private-canary',payload:{message:{text:'private-canary'}}};
    await pool.query(`CREATE FUNCTION reject_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic_rollback'; END; $$;
      CREATE TRIGGER reject_outbox BEFORE INSERT ON workflow_outbox FOR EACH ROW EXECUTE FUNCTION reject_outbox()`);
    await assert.rejects(ingest(pool,value),/synthetic_rollback/);
    assert.equal((await pool.query('SELECT count(*) FROM events')).rows[0].count,'0','capture cannot commit without durable handoff');
    await pool.query('DROP TRIGGER reject_outbox ON workflow_outbox; DROP FUNCTION reject_outbox()');
    await ingest(pool,value);await ingest(pool,value);
    assert.equal((await pool.query('SELECT count(*) FROM workflow_outbox')).rows[0].count,'2');
    const id=await requestWorkflow(client,'telegram',hash(value.key));
    const sent:WorkflowEvent[]=[];
    assert.equal(await publishOutbox(pool,async e=>{sent.push(e);}),0,'a family waits for worker registration');
    assert.equal(await enterFamily(client,'telegram','inngest',1),true);
    await pauseFamily(pool,'telegram',1);
    await assert.rejects(switchFamily(pool,'telegram',1,'inngest'),{code:'workflow_family_not_drained'});
    await leaveFamily(client,'telegram');
    assert.equal(await switchFamily(pool,'telegram',1,'inngest'),2);
    assert.equal(await enterFamily(client,'telegram','legacy',1),false);
    assert.equal(await enterFamily(client,'telegram','inngest',1),false);
    assert.equal(await publishOutbox(pool,async e=>{sent.push(e);}),0,'requests wait until a compatible worker has registered');
    await registerWorker(pool,'pipeline',['telegram']);
    await pool.query("UPDATE workflow_worker_registrations SET seen_at=now()-interval '1 minute'");
    assert.equal(await publishOutbox(pool,async e=>{sent.push(e);}),0,'stale connectivity leaves the durable request in the outbox');
    await registerWorker(pool,'pipeline',['telegram']);
    assert.equal(await publishOutbox(pool,async e=>{sent.push(e);throw Error('lost acknowledgement private-canary');}),0);
    await pool.query('UPDATE workflow_outbox SET next_attempt=now()');
    await publishOutbox(pool,async e=>{sent.push(e);});
    assert.equal(sent.length,2);assert.deepEqual(sent[0],sent[1]);
    assert.ok(!JSON.stringify(sent).includes('private-canary'));
    assert.equal((await pool.query('SELECT error_code FROM workflow_outbox WHERE workflow_id=$1',[id])).rows[0].error_code,null);
    // A crashed publisher's expired lease is recovered by another publisher.
    await pool.query("UPDATE workflow_outbox SET published_at=NULL,lease_until=now()-interval '1 second' WHERE workflow_id=$1",[id]);
    await Promise.all([publishOutbox(pool,async e=>{sent.push(e);}),publishOutbox(pool,async e=>{sent.push(e);})]);
    assert.equal(sent.length,3);
    const claim=await claimWorkflow(client,id,1,'fixture-run-one',2);assert.ok(claim);
    assert.equal(await claimWorkflow(client,id,1,'fixture-run-two',2),null,'concurrent delivery cannot claim');
    const racers=await Promise.all([beginEffect(client,id,claim.lease_token,'action',1),beginEffect(client,id,claim.lease_token,'action',2)]);
    assert.equal(racers.filter(r=>r.execute).length,1);
    await finishEffect(client,id,'action',racers.findIndex(r=>r.execute)+1,'done',hash('action-receipt'));
    assert.deepEqual(await beginEffect(client,id,claim.lease_token,'delivery',1),{execute:true,state:'started'});
    // Crash after an external effect but before checkpoint/receipt publication.
    await pool.query("UPDATE workflow_registry SET lease_until=now()-interval '1 second' WHERE id=$1",[id]);
    const resumed=await claimWorkflow(client,id,1,'fixture-run-two',2);assert.ok(resumed);
    assert.equal((await beginEffect(client,id,resumed.lease_token,'delivery',1)).execute,false);
    assert.equal((await beginEffect(client,id,resumed.lease_token,'delivery',2)).execute,false,'a different attempt cannot bypass an uncertain effect');
    await pauseFamily(pool,'telegram',2);
    await assert.rejects(switchFamily(pool,'telegram',2,'legacy'),{code:'legacy_execution_removed'});
    await assert.rejects(switchFamily(pool,'telegram',2,'inngest'),{code:'workflow_receipts_unreconciled'});
    await finishEffect(client,id,'delivery',1,'done',hash('native-receipt'));
    await finishEffect(client,id,'delivery',1,'done',hash('native-receipt'));
    await assert.rejects(finishEffect(client,id,'delivery',1,'done',hash('different-receipt')),{code:'workflow_receipt_conflict'});
    await pool.query("UPDATE workflow_registry SET state='completed',lease_token=NULL,lease_until=NULL,created_at=now()-interval '2 days' WHERE id=$1",[id]);
    assert.equal(await switchFamily(pool,'telegram',2,'inngest'),3);
    await pauseFamily(pool,'telegram',3);await switchFamily(pool,'telegram',3,'inngest');
    assert.equal(await requestWorkflow(client,'telegram',hash(value.key)),id);
    assert.equal(await claimWorkflow(client,id,1,'delayed-duplicate',4),null,'closed identity survives event dedup window and epoch rotation');
    assert.equal((await pool.query('SELECT count(*) FROM workflow_runs')).rows[0].count,'2');
    for(const state of ['failed','cancelled','denied','ambiguous','skipped']) {
      await pool.query('UPDATE workflow_registry SET state=$2 WHERE id=$1',[id,state]);
      assert.equal(await claimWorkflow(client,id,1,'closed-'+state,4),null);
    }
  }finally{client.release();await pool.end();await admin.query(`DROP SCHEMA ${namespace} CASCADE`);await admin.end();}
});


test('acknowledged events retry unchanged until the workflow records receipt', {skip:!process.env.PGHOST}, async()=>{
  const admin=new pg.Pool(),schema='handoff_'+Date.now();await admin.query(`CREATE SCHEMA ${schema}`);
  const pool=new pg.Pool({options:`-c search_path=${schema}`});
  try{
    await initialize(pool);await registerWorker(pool,'pipeline',['telegram']);
    const client=await pool.connect();let id:string;
    try{id=await requestWorkflow(client,'telegram',hash('unreceived-source'));}finally{client.release();}
    const sent:WorkflowEvent[]=[];
    const firsts:boolean[]=[],send=async(event:WorkflowEvent,first:boolean)=>{sent.push(event);firsts.push(first);};
    assert.equal(await publishOutbox(pool,send),1);
    assert.equal(await publishOutbox(pool,async event=>{sent.push(event);}),0,'do not immediately flood an accepted event');
    await pool.query("UPDATE workflow_outbox SET published_at=now()-interval '31 seconds'");
    assert.equal(await publishOutbox(pool,send),1,'recover an accepted event missing from the engine');
    assert.deepEqual(firsts,[true,false],'the sender knows which is a repeat');
    assert.deepEqual(sent[0],sent[1],'permanent identity and engine deduplication survive delivery retries');
    const receiver=await pool.connect();try{assert.ok(await claimWorkflow(receiver,id,1,'received-run',1));}finally{receiver.release();}
    await pool.query("UPDATE workflow_outbox SET published_at=now()-interval '31 seconds'");
    assert.equal(await publishOutbox(pool,async event=>{sent.push(event);}),0,'Inngest owns timing after receipt');
    assert.equal(sent.length,2);
  }finally{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}
});

test('a waiting schedule whose engine run was lost is armed again, once at startup and when overdue', {skip:!process.env.PGHOST}, async()=>{
  const admin=new pg.Pool(),schema='rearm_'+Date.now();await admin.query(`CREATE SCHEMA ${schema}`);
  const pool=new pg.Pool({options:`-c search_path=${schema}`});
  try{
    await initialize(pool);await registerWorker(pool,'pipeline',['schedules','telegram']);
    const client=await pool.connect();let id:string,other:string;
    try{id=await requestWorkflow(client,'schedules','schedule:fixture');other=await requestWorkflow(client,'telegram',hash('other-source'));}finally{client.release();}
    const sent:WorkflowEvent[]=[];await publishOutbox(pool,async event=>{sent.push(event);});
    const receive=async(workflow:string,dispatch:number,run:string)=>{const c=await pool.connect();try{assert.ok(await claimWorkflow(c,workflow,dispatch,run,1));}finally{c.release();}};
    const wait=(workflow:string,next:string,since="now()")=>pool.query(`UPDATE workflow_registry SET state='waiting',lease_token=NULL,lease_until=NULL,
      next_attempt=${next},updated_at=${since} WHERE id=$1`,[workflow]);
    await receive(id,1,'first-run');await receive(other,1,'other-run');
    await wait(id,"now()+interval '1 day'");await wait(other,"now()-interval '1 hour'","now()-interval '1 hour'");
    assert.equal(await rearmWaiting(pool,['schedules'],'2 minutes'),0,'a wait not yet due is left to its run');
    assert.equal(await rearmWaiting(pool,['schedules'],null),1,'at startup every received waiting schedule is armed again');
    assert.equal((await pool.query('SELECT dispatch FROM workflow_registry WHERE id=$1',[id])).rows[0].dispatch,2);
    assert.equal((await pool.query('SELECT dispatch FROM workflow_registry WHERE id=$1',[other])).rows[0].dispatch,1,'other families are untouched');
    sent.length=0;assert.equal(await publishOutbox(pool,async event=>{sent.push(event);}),1);
    assert.deepEqual(sent.map(event=>[event.data.workflow_id,event.data.dispatch]),[[id,2]]);
    const old=await pool.connect();try{assert.equal(await claimWorkflow(old,id,1,'first-run',1),null,'the lost run, if it wakes, cannot claim it');}finally{old.release();}
    assert.equal(await rearmWaiting(pool,['schedules'],null),0,'a new dispatch the engine has not received is the outbox\'s');
    await receive(id,2,'second-run');await wait(id,"now()-interval '10 minutes'","now()-interval '10 minutes'");
    await pool.query("UPDATE workflow_registry SET lease_until=now()+interval '1 minute' WHERE id=$1",[id]);
    assert.equal(await rearmWaiting(pool,['schedules'],'2 minutes'),0,'a leased row is being worked on');
    await pool.query("UPDATE workflow_registry SET lease_until=NULL,updated_at=now()-interval '10 minutes' WHERE id=$1",[id]);
    assert.equal(await rearmWaiting(pool,['schedules'],'2 minutes'),1,'a run overdue with no word from the engine is armed again');
    assert.equal((await pool.query('SELECT dispatch FROM workflow_registry WHERE id=$1',[id])).rows[0].dispatch,3);
  }finally{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}
});

test('publication backoff counts consecutive failures and new requests are not starved by accepted retries', {skip:!process.env.PGHOST},async()=>{
  const admin=new pg.Pool(),schema='publication_'+Date.now();await admin.query(`CREATE SCHEMA ${schema}`);
  const pool=new pg.Pool({options:`-c search_path=${schema}`});
  try{
    await initialize(pool);await registerWorker(pool,'pipeline',['telegram']);
    const client=await pool.connect();let older:string;
    try{older=await requestWorkflow(client,'telegram',hash('older-publication'));}finally{client.release();}
    const sent:WorkflowEvent[]=[];
    for(let i=0;i<10;i++){
      await pool.query("UPDATE workflow_outbox SET published_at=now()-interval '31 seconds',next_attempt=now()");
      assert.equal(await publishOutbox(pool,async event=>{sent.push(event);},1),1);
    }
    assert.ok(sent.every(event=>event.id===sent[0]!.id),'successful receipt probes keep the same transport identity');
    const due=()=>pool.query("UPDATE workflow_outbox SET published_at=now()-interval '31 seconds',next_attempt=now()");
    const fail=()=>publishOutbox(pool,async()=>{throw Error('synthetic transport outage');},1);
    const delay=async()=>Number((await pool.query('SELECT extract(epoch FROM next_attempt-now()) AS seconds FROM workflow_outbox')).rows[0].seconds);
    await due();assert.equal(await fail(),0);const first=await delay();
    assert.ok(first>0&&first<=2,'ten successful probes must not turn the first outage into a half-hour delay');
    await due();await fail();const second=await delay();assert.ok(second>2&&second<=4);
    await due();assert.equal(await publishOutbox(pool,async()=>{},1),1);
    await due();await fail();const reset=await delay();assert.ok(reset>0&&reset<=2,'successful delivery resets failure backoff');
    await due();
    const next=await pool.connect();let newer:string;
    try{newer=await requestWorkflow(next,'telegram',hash('newer-publication'));}finally{next.release();}
    const chosen:WorkflowEvent[]=[];
    assert.equal(await publishOutbox(pool,async event=>{chosen.push(event);},1),1);
    assert.equal(chosen[0]!.data.workflow_id,newer!,'new intake precedes another already-accepted delivery probe');
    assert.notEqual(chosen[0]!.data.workflow_id,older!);
  }finally{await pool.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}
});
