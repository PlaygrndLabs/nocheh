import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {digest,type Envelope} from '../src/archive.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {boundStorageOperations,storageWorkflowOperations} from '../src/stores/workflow-operations.js';
import {advanceWorkflow} from '../src/workflows/engine.js';
import {safeMetadata} from '../src/workflows/boundary.js';
import {observation} from '../src/workflows/pipeline.js';
import {requestWorkflow,retireSupersededSourceWorkflows,type WorkflowFamily} from '../src/workflows/store.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {captureEvidence} from '../src/stores/generated-capture.js';
import {grantMembers} from './fixture-member-grants.js';

test('storage workflow admission leaves pool capacity for nested publications',async()=>{
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});let calls=0;
  const operations=boundStorageOperations({preparation:async()=>{calls++;await held;return observation('completed','preparation');}});
  const authority={owner:'inngest' as const,epoch:1},first=operations.preparation!('first',authority),second=operations.preparation!('second',authority);
  const third=operations.preparation!('third',authority);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2,'the third waits for a slot');
  release();await Promise.all([first,second]);assert.equal((await third).state,'completed');assert.equal(calls,3);
});

test('a live operation that finds both slots taken by live work waits in place for the first one free',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000000});
  const calls:string[]=[],gates=new Map<string,()=>void>(),settled=()=>new Promise(resolve=>setImmediate(resolve));
  const operation=async(job:string)=>{calls.push(job);await new Promise<void>(resolve=>gates.set(job,resolve));return observation('completed','preparation');};
  const operations=boundStorageOperations({preparation:operation,telegram:operation,honcho:operation}),authority={owner:'inngest' as const,epoch:1};
  const one=operations.preparation!('one',authority),two=operations.telegram!('two',authority);
  const waits=operations.telegram!('three',authority),memory=operations.honcho!('memory',authority);
  const refused=await operations.preparation!('four',authority);
  assert.deepEqual([refused.state,refused.next_attempt],['waiting',Date.now()+2000],'one waits at a time; the next asks the engine again in 2 s, as before');
  await settled();assert.deepEqual(calls,['one','two']);
  gates.get('one')!();await one;await settled();
  assert.deepEqual(calls,['one','two','three'],'the freed slot goes to it at once, before memory work that waits too');
  const late=operations.preparation!('five',authority);await settled();t.mock.timers.tick(30000);
  assert.equal((await late).state,'waiting','after 30 s it asks the engine again');assert.equal((await memory).state,'waiting');
  gates.get('two')!();gates.get('three')!();await Promise.all([two,waits]);await settled();
  assert.deepEqual(calls,['one','two','three'],'one that gave up has no effect and holds no slot');
  const last=operations.preparation!('six',authority),beside=operations.preparation!('seven',authority);await settled();
  assert.deepEqual(calls.slice(3),['six','seven']);
  gates.get('six')!();gates.get('seven')!();await Promise.all([last,beside]);
});

test('an operation that waits for a slot when the app stops is refused, not started',{timeout:10000},async()=>{
  const calls:string[]=[],gates=new Map<string,()=>void>();let closing=false;
  const operation=async(job:string)=>{calls.push(job);await new Promise<void>(resolve=>gates.set(job,resolve));return observation('completed','preparation');};
  const operations=boundStorageOperations({preparation:operation,honcho:operation},2,null,undefined,()=>closing),authority={owner:'inngest' as const,epoch:1};
  const one=operations.preparation!('one',authority),two=operations.preparation!('two',authority);
  const live=operations.preparation!('three',authority),memory=operations.honcho!('memory',authority);
  await new Promise(resolve=>setImmediate(resolve));closing=true;gates.get('one')!();gates.get('two')!();await Promise.all([one,two]);
  assert.deepEqual([(await live).state,(await memory).state],['waiting','waiting']);assert.deepEqual(calls,['one','two']);
});

test('memory work leaves admission capacity for incoming replies',async()=>{
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});
  const calls:string[]=[];
  const operation=(family:string)=>async()=>{calls.push(family);await held;return observation('completed',family);};
  const operations=boundStorageOperations({honcho:operation('honcho'),memory_review:operation('memory_review'),
    preparation:operation('preparation'),telegram:operation('telegram')});
  const authority={owner:'inngest' as const,epoch:1};
  const memory=operations.honcho!('generation:fixture',authority);
  assert.equal((await operations.memory_review!('native:fixture',authority)).state,'waiting');
  const reply=operations.telegram!('fixture',authority);
  assert.deepEqual(calls,['honcho','telegram']);
  const preparation=operations.preparation!('fixture',authority);assert.deepEqual(calls,['honcho','telegram']);
  release();await Promise.all([memory,reply]);
  assert.equal((await preparation).state,'completed');
});

test('imported history takes both slots only while no live work ran, and a live operation takes the first one it frees',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000000});
  const calls:string[]=[],gates=new Map<string,()=>void>(),settled=()=>new Promise(resolve=>setImmediate(resolve));
  const operation=async(job:string)=>{calls.push(job);await new Promise<void>(resolve=>gates.set(job,resolve));return observation('completed','preparation');};
  const operations=boundStorageOperations({preparation:operation,telegram:operation,honcho:operation},2,
    async(family,job)=>family==='preparation'&&job.startsWith('import'),60000);
  const authority={owner:'inngest' as const,epoch:1};
  const first=operations.preparation!('import-1',authority),second=operations.preparation!('import-2',authority);
  await settled();assert.deepEqual(calls,['import-1','import-2'],'with no live work, an import reads two files at once');
  const live=operations.preparation!('live',authority);
  await settled();assert.deepEqual(calls,['import-1','import-2'],'a live message waits for a slot in the process');
  // The import read may be refused at once or after the tick below: its 20-30 s count from when it was asked.
  const asked=Date.now(),later=operations.preparation!('import-3',authority),memory=operations.honcho!('memory',authority);
  gates.get('import-1')!();await first;await settled();
  assert.deepEqual(calls,['import-1','import-2','live'],'the freed slot goes to the live message first');
  t.mock.timers.tick(1000);
  const refused=await later;assert.equal(refused.state,'waiting','an import starts no read while live work runs');
  assert.ok(refused.next_attempt>=asked+20000&&refused.next_attempt<=Date.now()+30000,'a refused import read asks again in 20-30 s');
  assert.equal((await memory).state,'waiting');assert.equal((await memory).next_attempt,Date.now()+10000,'memory work asks again in 10 s, as before');
  gates.get('import-2')!();gates.get('live')!();await Promise.all([second,live]);
  const alone=operations.preparation!('import-4',authority);
  await settled();const fifth=operations.preparation!('import-5',authority);await settled();t.mock.timers.tick(1000);
  assert.equal((await fifth).state,'waiting','after live work an import reads one file at a time');
  const reply=operations.telegram!('reply',authority);
  await settled();assert.ok(calls.includes('reply'),'live work beside an import starts at once');
  gates.get('import-4')!();gates.get('reply')!();await Promise.all([alone,reply]);
  t.mock.timers.tick(60000);
  const quiet=[operations.preparation!('import-6',authority),operations.preparation!('import-7',authority)];
  await settled();assert.deepEqual(calls.slice(-2),['import-6','import-7'],'once all is quiet again, an import reads two files at once');
  const eighth=operations.preparation!('import-8',authority);await settled();
  gates.get('import-6')!();await quiet[0];await settled();
  assert.equal(calls.at(-1),'import-8','a waiting import read takes the slot another frees');
  gates.get('import-7')!();gates.get('import-8')!();await Promise.all([quiet[1],eighth]);
});

test('background callbacks hand off in order without holding reply capacity or abandoned reservations',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;}),calls:string[]=[];
  const operation=async(job:string)=>{calls.push(job);if(job==='held')await held;if(job==='failed')throw Error('synthetic failure');return observation('completed','sync');};
  const operations=boundStorageOperations({honcho:operation,memory_review:operation,telegram:operation});
  const authority={owner:'inngest' as const,epoch:1},first=operations.honcho!('held',authority);
  const oldest=operations.honcho!('oldest',authority);
  assert.equal((await operations.memory_review!('newer',authority)).state,'waiting');
  assert.equal((await operations.telegram!('reply',authority)).state,'completed');
  release();await first;
  assert.equal((await oldest).state,'completed','release starts the waiting callback without another scheduled retry');
  assert.equal((await operations.memory_review!('newer',authority)).state,'completed');
  assert.deepEqual(calls,['held','reply','oldest','newer']);
  await assert.rejects(operations.honcho!('failed',authority),/synthetic failure/);
  assert.equal((await operations.memory_review!('after-failure',authority)).state,'completed');

  let free!:()=>void;const busy=new Promise<void>(resolve=>{free=resolve;});
  const recovered:string[]=[];
  const recovery=boundStorageOperations({honcho:async job=>{recovered.push(job);if(job==='busy')await busy;return observation('completed','sync');}});
  const running=recovery.honcho!('busy',authority);
  const abandoned=recovery.honcho!('abandoned',authority);
  assert.equal((await recovery.honcho!('overflow',authority)).state,'waiting','only one background callback can occupy a spare worker slot');
  t.mock.timers.tick(1000);assert.equal((await abandoned).state,'waiting');
  free();await running;
  assert.equal((await recovery.honcho!('surviving',authority)).state,'completed','an absent retry never reserves an idle background slot');
  assert.deepEqual(recovered,['busy','surviving'],'timed-out and overflow callbacks have no effects');
});

test('idle superseded source workflows retire without touching leases, receipts or current work',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);const stores=connectStores(config,passwords),pool=stores.control;
  const source=(label:string)=>'source:'+digest('supersession:'+Date.now()+':'+label);
  const pair=async(job:string,family:'memory_review'|'honcho'='memory_review')=>{
    const db=await pool.connect();try{await db.query('BEGIN');const old=await requestWorkflow(db,family,job,1),current=await requestWorkflow(db,family,job,2);
      await db.query('COMMIT');return {old,current};}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  };
  try {
    const idle=await pair(source('idle')),leased=await pair(source('leased')),protectedJob=await pair(source('receipt'));
    const honchoIdle=await pair(source('honcho-idle'),'honcho'),honchoLeased=await pair(source('honcho-leased'),'honcho'),
      honchoProtected=await pair(source('honcho-receipt'),'honcho');
    const db=await pool.connect();let current:string;try{current=await requestWorkflow(db,'memory_review',source('current'));}finally{db.release();}
    await pool.query("UPDATE workflow_registry SET state='waiting' WHERE id=ANY($1::text[])",[[idle.old,leased.old,protectedJob.old,honchoIdle.old,honchoLeased.old,honchoProtected.old]]);
    await pool.query('UPDATE workflow_registry SET lease_token=$2 WHERE id=$1',[leased.old,randomUUID()]);
    await pool.query('UPDATE workflow_registry SET lease_token=$2 WHERE id=$1',[honchoLeased.old,randomUUID()]);
    await pool.query("INSERT INTO workflow_receipts(workflow_id,step,attempt,state) VALUES($1,'review',1,'started')",[protectedJob.old]);
    await pool.query("INSERT INTO workflow_receipts(workflow_id,step,attempt,state) VALUES($1,'sync',1,'ambiguous')",[honchoProtected.old]);
    assert.ok(await retireSupersededSourceWorkflows(pool)>=2,'the sweep may also retire older jobs from the shared synthetic fixture');
    const rows=(await pool.query('SELECT id,state,waiting_reason FROM workflow_registry WHERE id=ANY($1::text[])',
      [[idle.old,idle.current,leased.old,protectedJob.old,current,honchoIdle.old,honchoIdle.current,honchoLeased.old,honchoProtected.old]])).rows;
    const byId=new Map(rows.map(row=>[row.id,row]));
    for(const id of [idle.old,honchoIdle.old]){assert.equal(byId.get(id)?.state,'skipped');assert.equal(byId.get(id)?.waiting_reason,'superseded');}
    for(const id of [idle.current,leased.old,protectedJob.old,current,honchoIdle.current,honchoLeased.old,honchoProtected.old])
      assert.notEqual(byId.get(id)?.state,'skipped');
    assert.equal(await retireSupersededSourceWorkflows(pool),0,'reconciliation is idempotent');
    const pre=await pair(source('pre'));let preCalls=0;
    const before=await advanceWorkflow(pool,pre.old,1,'memory_review','supersession-pre',async()=>{
      preCalls++;return observation('waiting','review',0,Date.now()+1000,'prerequisite');
    });
    assert.equal(before.state,'skipped','a queued predecessor closes before its operation');assert.equal(preCalls,0);
    let calls=0;const result=await advanceWorkflow(pool,protectedJob.old,1,'memory_review','supersession-test',async()=>{
      calls++;return observation('waiting','review',0,Date.now()+1000,'prerequisite');
    });
    assert.equal(result.state,'waiting','a protected receipt is never bypassed');assert.equal(calls,1);
    const post=await pair(source('post'));
    await pool.query("UPDATE workflow_registry SET state='running' WHERE id=$1",[post.old]);
    const after=await advanceWorkflow(pool,post.old,1,'memory_review','supersession-post',async()=>observation('waiting','review',0,Date.now()+1000,'prerequisite'));
    assert.equal(after.state,'skipped','a running predecessor closes after its operation returns');
    const honchoPre=await pair(source('honcho-pre'),'honcho');let honchoCalls=0;
    const honchoBefore=await advanceWorkflow(pool,honchoPre.old,1,'honcho','supersession-honcho-pre',async()=>{
      honchoCalls++;return observation('waiting','sync',0,Date.now()+1000,'prerequisite');
    });
    assert.equal(honchoBefore.state,'skipped');assert.equal(honchoCalls,0);
    const waitingHonchoRun=await advanceWorkflow(pool,honchoProtected.old,1,'honcho','supersession-honcho-wait',async()=>
      observation('waiting','reconcile',1,Date.now()+1000,'receipt_pending'));
    assert.equal(waitingHonchoRun.state,'waiting','an ambiguous Honcho receipt stays available for reconciliation');
    const protectedHonchoRun=await advanceWorkflow(pool,honchoProtected.old,1,'honcho','supersession-honcho-receipt',async()=>{
      honchoCalls++;return observation('completed','sync');
    });
    assert.equal(protectedHonchoRun.state,'completed','a protected Honcho effect may finish');assert.equal(honchoCalls,1);
    const honchoPost=await pair(source('honcho-post'),'honcho');
    await pool.query("UPDATE workflow_registry SET state='running' WHERE id=$1",[honchoPost.old]);
    const honchoAfter=await advanceWorkflow(pool,honchoPost.old,1,'honcho','supersession-honcho-post',async()=>
      observation('waiting','sync',0,Date.now()+1000,'prerequisite'));
    assert.equal(honchoAfter.state,'skipped');
    // An observation the boundary refuses closes its workflow as failed instead of leaving it open.
    const refused=await pair(source('refused'));
    const closed=await advanceWorkflow(pool,refused.current,1,'memory_review','refused-observation',async()=>
      ({...observation('cancelled','action'),waiting_reason:'not_a_boundary_reason'}));
    assert.equal(closed.state,'failed');
    assert.equal((await pool.query('SELECT state,lease_token FROM workflow_registry WHERE id=$1',[refused.current])).rows[0].state,'failed');
  } finally {await stores.close();}
});

test('workflow engine prepares originals, learns silently, reconciles effects and refreshes new native work',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-workflow-')),key='workflows:'+Date.now(),group='-'+Date.now(),owner='123';
  // This learns as an install whose owner turned Facts learning on does; a new install starts with it off (ADR-0529).
  await stores.control.query('UPDATE memory_facts_learning SET enabled=true');
  let sends=0,reviews=0,reasoning=0,engines=0,loseReply=true,sequence=0,targetIds:string[]=[],duringObserve:(()=>Promise<void>)|undefined;
  const remote=new Map<string,any[]>(),runtimeCalls:string[]=[];let reviewRunning=false,reviewObservations=0,honchoReading=false;
  const archived=new Set<string>(),removed=new Set<string>(),honchoQueue=()=>{for(const session of archived)removed.add(session);archived.clear();};
  // Person 9 is a member who talks in the group, so what they say also goes into the owner's notes; person 10 is not (ADR-0257).
  const people=grantMembers({[group]:{granted:['9']}},{owner});
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),
    policy:()=>({enabled:true,owner_id:owner,group_ids:[group]}),
    runtime:async(operation,input)=>{
      runtimeCalls.push(operation);
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='memory.review'){
        if(input.observe_only){reviewObservations++;assert.equal(input.archive_credential,undefined);}
        else reviews++;
        return {state:reviewRunning?'running':'done'};
      }
      throw Error('unexpected runtime operation');
    },transcription:{name:'fixture-asr',version:'2',outputKind:'transcript',async run(bytes){engines++;assert.deepEqual(bytes,Buffer.from([79,103,103,0,255]));return 'Improved synthetic reading';}},memoryEngine:honchoEngine(async(path,body:any,method)=>{
      // Honcho's DELETE only archives a session; its queue removes it later (honchoQueue).
      if(method==='DELETE'){const session=/\/sessions\/([^/?]+)$/.exec(path)?.[1];if(session)archived.add(session);return {deleted:true};}
      if(path.endsWith('/nocheh/session-state'))return {state:archived.has(body.session_id)?'archived':removed.has(body.session_id)?'gone':'live'};
      // Group learning goes through the group's memory wall (ADR-0286); a new wall has nothing left to backfill.
      if(/\/scopes\/[^/]+\/status$/.test(path))return {backfill_status:{}};
      if(path.endsWith('/messages/list'))return {items:(remote.get(path.replace('/list',''))??[]).filter(record=>record.metadata.nocheh_receipt===body.filters.metadata.nocheh_receipt)};
      if(path.endsWith('/messages')){sends++;const record={...body.messages[0],id:String(++sequence).padStart(21,'r')};remote.set(path,[...(remote.get(path)??[]),record]);if(loseReply){loseReply=false;throw Error('lost response');}return [record];}
      if(path.includes('/queue/status?'))return {pending_work_units:0,in_progress_work_units:0};
      if(path.endsWith('/queue/status')){const run=duringObserve;duringObserve=undefined;await run?.();return {pending_work_units:0,in_progress_work_units:0};}
      if(path.includes('/nocheh/queue-health'))return {failed_items:false};
      if(path.endsWith('/nocheh/session-descendants'))return {ids:[],truncated:false};
      if(path.endsWith('/nocheh/message-forget'))return honchoReading?{state:'waiting'}:{state:'done',removed:1,relearned:0};
      if(path.includes('/context?'))return {summary:{content:'Synthetic review context'}};
      if(path.endsWith('/representation'))return {representation:'Synthetic review context'};
      if(path.endsWith('/chat')){reasoning++;return {content:JSON.stringify({interpretations:[{kind:'meaning',subject:'blue star',text:'A blue star may indicate review.',scope:{kind:'conversation',id:group},uncertainty:'uncertain',evidence_ids:targetIds,conflicts:[]}]})};}
      return {};
    })});
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no source files in this fixture');});let run=0;
  const advance=async(family:WorkflowFamily,job:string,generation?:number)=>{
    generation??=(family==='memory_review'||family==='honcho')&&job.startsWith('source:')?(await services.guards.state()).epoch:1;
    const db=await stores.control.connect();let id:string;
    try{await db.query('BEGIN');id=await requestWorkflow(db,family,job,generation);await db.query('COMMIT');}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
    const result=await advanceWorkflow(stores.control,id,1,family,'fixture-'+(++run),operations[family]!);safeMetadata(result);return result;
  };
  const event=(label:string,payload:any):Envelope=>({version:1,key:key+':'+label,origin:'live',kind:'telegram_update',bot_id:key,scope:group,
    source_id:String(payload.message?.message_id??payload.message_reaction?.message_id),revision:label,occurred_at:null,text:payload.message?.text??null,payload});
  try {
    await services.guards.reconcile();await services.guards.setMode('off');await services.guards.setMode('on');
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');
    const reaction=(await services.capture.capture(event('reaction',{message_reaction:{chat:{id:Number(group),type:'supergroup'},message_id:1,date:1700000020,user:{id:9},old_reaction:[],new_reaction:[{type:'emoji',emoji:'🌟'}]}}))).source.reference;
    assert.equal((await advance('preparation',reaction.id)).state,'completed');
    assert.equal((await advance('memory_review','source:'+reaction.id)).state,'waiting','an unresolved old reaction waits for independently captured context');
    const parent=(await services.capture.capture(event('parent',{message:{message_id:1,date:1700000000,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:9},text:'Please review this package'}}))).source.reference;
    assert.equal((await advance('preparation',parent.id)).state,'completed');
    assert.equal((await advance('memory_review','source:'+reaction.id)).state,'completed');
    assert.equal((await advance('honcho','source:'+reaction.id)).state,'waiting');assert.equal(sends,0);
    const native=(await stores.control.query("SELECT job_id FROM workflow_registry WHERE family='memory_review' AND job_id LIKE 'native:%' AND job_id IN (SELECT 'native:'||id FROM native_review_jobs WHERE source_reference->>'id'=$1)",[reaction.id])).rows;
    for(const job of native)assert.equal((await advance('memory_review',job.job_id)).state,'completed');
    assert.ok(reviews>0);assert.ok(runtimeCalls.every(operation=>['guard.detect','memory.review'].includes(operation)),'learning never acknowledges or invokes an action');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,include_history=true,attached_at=now() WHERE singleton');
    assert.equal((await advance('honcho','source:'+reaction.id)).state,'waiting');
    const receipts=(await stores.control.query("SELECT id,generation,session_id FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1",[reaction.id])).rows;
    assert.equal(receipts.length,1,'a group reaction is written once, to its own audience');
    const first=receipts[0]!;assert.equal((await advance('honcho','receipt:'+first.id)).state,'waiting');
    assert.equal((await stores.control.query('SELECT state FROM memory_ingestion_receipts WHERE id=$1',[first.id])).rows[0].state,'uncertain');
    await stores.control.query('UPDATE memory_ingestion_receipts SET next_attempt=now() WHERE id=$1',[first.id]);
    assert.equal((await advance('honcho','receipt:'+first.id)).state,'completed');assert.equal(sends,1,'lost delivery response reconciles instead of sending twice');
    const generations=(await stores.control.query("SELECT w.job_id,w.generation FROM workflow_registry w WHERE w.family='honcho' AND w.job_id=$1 ORDER BY w.generation",['generation:'+first.generation])).rows;
    for(const job of generations)assert.equal((await advance('honcho',job.job_id,job.generation)).state,'completed');
    const prefetch=(await stores.control.query("SELECT job_id,generation FROM workflow_registry WHERE family='honcho' AND job_id=$1",['context:'+first.session_id])).rows;
    assert.equal(prefetch.length,1,'Honcho finishing new work requests one prefetch for the changed conversation');
    const context=await advance('honcho',prefetch[0].job_id,prefetch[0].generation);
    assert.equal(context.state,'completed','context is prefetched once when Honcho finishes, with no refresh timer');
    assert.notEqual(context.waiting_reason,'refresh_interval');
    assert.equal((await advance('honcho','source:'+reaction.id)).state,'completed');
    const learning=(await stores.control.query("SELECT id FROM interpretation_jobs WHERE source_reference->>'id'=$1",[reaction.id])).rows;assert.equal(learning.length,1);
    targetIds=[reaction.id,parent.id];assert.equal((await advance('memory_review','interpret:'+learning[0].id)).state,'completed');assert.equal(reasoning,1);
    assert.equal((await advance('memory_review','interpret:'+learning[0].id)).state,'completed');assert.equal(reasoning,1);
    const learned=(await stores.control.query('SELECT result_ids FROM interpretation_jobs WHERE id=$1',[learning[0].id])).rows[0].result_ids;
    assert.equal(learned.length,1);assert.equal((await stores.derived.query('SELECT count(*)::int AS count FROM learned_versions WHERE entry_id=$1',[learned[0]])).rows[0].count,1);
    const next=(await services.capture.capture(event('next',{message:{message_id:2,date:1700000030,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:9},text:'Second package'}}))).source.reference;
    assert.equal((await advance('preparation',next.id)).state,'completed');
    const workspace=(await stores.control.query('SELECT id,work_revision FROM memory_generations WHERE id=$1',[first.generation])).rows[0];
    duringObserve=async()=>{await services.memory.queueSource(next);};
    assert.equal(await services.memory.observe(workspace.id),false,'new ingestion cannot race a stale ready observation');
    const changed=(await stores.control.query('SELECT state,work_revision FROM memory_generations WHERE id=$1',[workspace.id])).rows[0];
    assert.equal(changed.state,'building');assert.ok(changed.work_revision>workspace.work_revision);
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM workflow_registry WHERE family='honcho' AND job_id=$1 AND generation=$2",['generation:'+workspace.id,changed.work_revision])).rows[0].count,1,'new work has a new workflow observation after an earlier generation job completed');
    const nextNative=((await services.reviews.queue(next)).ids)[0]!,beforeReviews=reviews;
    assert.equal((await advance('memory_review','native:'+nextNative)).state,'waiting','new native notes leave the background slot for primary-memory ingestion');
    assert.equal(reviews,beforeReviews);assert.equal((await services.reviews.inspect(nextNative)).attempts,0,'waiting does not start a native effect');
    const nextReceipts=(await stores.control.query("SELECT id FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND state='pending'",[next.id])).rows;
    assert.ok(nextReceipts.length>0);
    for(const receipt of nextReceipts)assert.equal((await advance('honcho','receipt:'+receipt.id)).state,'completed');
    reviewRunning=true;
    assert.equal((await advance('memory_review','native:'+nextNative)).state,'running','native review hands off after the pending writes complete');
    assert.equal(reviews,beforeReviews+1);
    const duringReview=(await services.capture.capture(event('during-review',{message:{message_id:4,date:1700000031,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:9},text:'Captured while native notes are still running'}}))).source.reference;
    assert.equal((await advance('preparation',duringReview.id)).state,'completed');
    assert.equal((await advance('honcho','source:'+duringReview.id)).state,'waiting');
    const duringReceipts=(await stores.control.query("SELECT id FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND state='pending'",[duringReview.id])).rows;
    assert.equal(duringReceipts.length,1);
    for(const receipt of duringReceipts)assert.equal((await advance('honcho','receipt:'+receipt.id)).state,'completed','primary ingestion progresses while native work is still running');
    await stores.control.query('UPDATE native_review_jobs SET next_attempt=now() WHERE id=$1',[nextNative]);
    assert.equal((await advance('memory_review','native:'+nextNative)).state,'running');
    assert.equal(reviewObservations,1);assert.equal(reviews,beforeReviews+1,'observation cannot restart the native mutation');
    reviewRunning=false;
    await stores.control.query('UPDATE native_review_jobs SET next_attempt=now() WHERE id=$1',[nextNative]);
    assert.equal((await advance('memory_review','native:'+nextNative)).state,'completed');
    assert.equal(reviewObservations,2);assert.equal((await services.reviews.inspect(nextNative)).attempts,1);
    const voice=(await services.capture.capture(event('voice',{message:{message_id:3,date:1700000040,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:9},voice:{file_id:key+':voice'}}}))).source;
    const file=await services.attachments.commit(voice.artifact_ids[0]!,Buffer.from([79,103,103,0,255]));
    const reprocess=await services.reprocessing.request(file,'fixture-asr','2',{},key+':reprocess');
    assert.equal((await advance('preparation','reprocess:'+reprocess)).state,'completed');
    assert.equal((await advance('preparation','reprocess:'+reprocess)).state,'completed');assert.equal(engines,1);
    assert.deepEqual(await services.attachments.bytes(file),Buffer.from([79,103,103,0,255]));
    const ingest=async()=>{
      for(const row of (await stores.control.query("SELECT job_id,generation FROM workflow_registry WHERE family='honcho' AND job_id LIKE 'receipt:%' AND state IN ('queued','waiting')")).rows)
        await advance('honcho',row.job_id,row.generation);
    };
    await ingest();
    const nextLive=(await stores.control.query("SELECT id,session_id,session_key FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND retired_at IS NULL",[next.id])).rows;
    assert.equal(nextLive.length,1);
    const binding=await services.guards.state(),before=await services.guards.read('events:'+next.id,binding);
    await services.guards.edit('events:'+next.id,before.revision,{text:'Owner correction',payload:{}},key+':guard-edit');
    const epoch=(await services.guards.state()).epoch;assert.ok(epoch>binding.epoch);
    const sweptPages=[await advance('honcho','refresh',epoch)];
    while(sweptPages.at(-1)!.state==='waiting')sweptPages.push(await advance('honcho','refresh',epoch));
    assert.equal(sweptPages.at(-1)!.state,'completed');
    assert.equal((await stores.control.query('SELECT state FROM memory_generations WHERE id=$1',[workspace.id])).rows[0].state==='retired',false,'a guard epoch never retires the workspace');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM workflow_registry WHERE family='honcho' AND job_id LIKE 'source:%' AND generation=$1",[epoch])).rows[0].count,0,
      'an epoch never re-ingests the archive into Honcho');
    assert.ok((await stores.control.query('SELECT retired_at FROM memory_ingestion_receipts WHERE id=$1',[nextLive[0].id])).rows[0].retired_at,'the edited source leaves its session');
    assert.deepEqual((await stores.control.query('SELECT session_id FROM memory_ingestion_receipts WHERE id=$1 AND retired_at IS NULL',[first.id])).rows,[{session_id:nextLive[0].session_id}],
      'other writes of the conversation stay in its session');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND retired_at IS NULL",[reaction.id])).rows[0].count,1);
    const asked=async(job:string)=>(await stores.control.query("SELECT count(*)::int AS count FROM workflow_registry WHERE family='honcho' AND job_id=$1",[job])).rows[0].count;
    assert.equal(await asked('delete:'+nextLive[0].session_id),0,'the conversation is not rebuilt');
    assert.equal(await asked('ingest:'+next.id),1,'the corrected source is written again');
    assert.equal(await asked('unwrite:'+nextLive[0].id),1);
    honchoReading=true;assert.equal((await advance('honcho','unwrite:'+nextLive[0].id)).state,'waiting','Honcho is learning from the message now');
    honchoReading=false;assert.equal((await advance('honcho','unwrite:'+nextLive[0].id)).state,'completed');
    await services.memory.rebuild(workspace.id,nextLive[0].session_key);
    assert.equal(await asked('delete:'+nextLive[0].session_id),1);
    assert.equal((await advance('honcho','delete:'+nextLive[0].session_id)).state,'waiting','Honcho archived the session and has not removed it yet');
    assert.equal((await stores.control.query('SELECT state FROM memory_session_deletions WHERE session_id=$1',[nextLive[0].session_id])).rows[0].state,'pending');
    honchoQueue();
    assert.equal((await advance('honcho','delete:'+nextLive[0].session_id)).state,'completed');
    assert.equal((await stores.control.query('SELECT state FROM memory_session_deletions WHERE session_id=$1',[nextLive[0].session_id])).rows[0].state,'done');
    assert.equal((await stores.archive.query("SELECT count(*)::int AS count FROM events WHERE source_key LIKE $1",[key+':%'])).rows[0].count,5);
    const imported=(await services.capture.capture({...event('imported',{message:{message_id:5,date:1600000000,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:9},text:'An old imported message'}}),origin:'import'})).source.reference;
    await stores.control.query("INSERT INTO learning_consent(event_id,enabled,reason,revision) VALUES($1,true,'owner',1)",[imported.id]);
    assert.equal((await advance('preparation',imported.id)).state,'completed');
    const reviewsBefore=reviews;
    assert.equal((await advance('memory_review','source:'+imported.id)).state,'completed');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM native_review_jobs WHERE source_reference->>'id'=$1",[imported.id])).rows[0].count,0,
      'imported history writes no memory notes');
    assert.equal(reviews,reviewsBefore);
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM workflow_registry WHERE family='honcho' AND job_id=$1",['source:'+imported.id])).rows[0].count,1,
      'imported history is still learned by long-term memory');
    assert.equal((await advance('honcho','source:'+imported.id)).state,'waiting');
    for(const row of (await stores.control.query("SELECT id FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND state='pending'",[imported.id])).rows)
      assert.equal((await advance('honcho','receipt:'+row.id)).state,'completed');
    assert.equal((await advance('honcho','source:'+imported.id)).state,'completed');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND state='done'",[imported.id])).rows[0].count,1,
      'Honcho reads the imported message');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM interpretation_jobs WHERE source_reference->>'id'=$1",[imported.id])).rows[0].count,0,
      'no learning question is asked about each imported message');
    // Someone not allowed there stays out of the owner's notes, while the group's long-term memory still learns what they said.
    const stranger=(await services.capture.capture(event('stranger',{message:{message_id:6,date:1700000050,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:10},
      text:'A message from someone not allowed here'}}))).source.reference;
    assert.equal((await advance('preparation',stranger.id)).state,'completed');
    const reviewsBeforeStranger=reviews;
    const strangerStep=await advance('memory_review','source:'+stranger.id);
    assert.deepEqual([strangerStep.state,strangerStep.waiting_reason],['completed','sender_not_allowed'],'the source step still completes, and says why it stayed out of the notes');
    const strangerRow=(await stores.control.query("SELECT state,waiting_reason FROM workflow_registry WHERE family='memory_review' AND job_id=$1 AND generation=$2",
      ['source:'+stranger.id,(await services.guards.state()).epoch])).rows[0];
    assert.deepEqual([strangerRow.state,strangerRow.waiting_reason],['completed','sender_not_allowed'],'Background work shows it');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM native_review_jobs WHERE source_reference->>'id'=$1",[stranger.id])).rows[0].count,0);
    assert.equal((await stores.control.query('SELECT reason FROM native_review_skips WHERE event_id=$1',[stranger.id])).rows[0].reason,'sender_not_allowed');
    assert.equal(reviews,reviewsBeforeStranger);
    assert.equal((await advance('honcho','source:'+stranger.id)).state,'waiting');
    for(const row of (await stores.control.query("SELECT id FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND state='pending'",[stranger.id])).rows)
      assert.equal((await advance('honcho','receipt:'+row.id)).state,'completed');
    assert.equal((await advance('honcho','source:'+stranger.id)).state,'completed');
    assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1 AND state='done'",[stranger.id])).rows[0].count,1,
      'group memory learns it');
    // An edit that changed nothing, learned before such edits were passed over (ADR-0365), is the only write of its message.
    // It leaves as an earlier text, and the message as it now stands is learned again rather than lost (ADR-0474).
    const text='Captured while native notes are still running',said={message_id:4,date:1700000031,chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:9},text};
    const repeat=(await services.capture.capture({...event('repeat',{message:said}),payload:{edited_message:{...said,edit_date:1700000032}}})).source.reference;
    assert.equal((await advance('preparation',repeat.id)).state,'completed');
    const retirements=services.access.retirements!,revisionsOf=retirements.revisions.bind(retirements);
    assert.deepEqual(await revisionsOf(repeat.id),[duringReview.id]);
    const holds=async()=>(await stores.control.query("SELECT source_reference->>'id' AS id FROM memory_ingestion_receipts WHERE source_reference->>'id'=ANY($1::text[]) AND retired_at IS NULL",
      [[duringReview.id,repeat.id]])).rows.map(row=>row.id);
    const asOnceLearned=async()=>{
      retirements.revisions=async()=>[duringReview.id,repeat.id];
      try{await services.memory.queueSource(repeat);}finally{retirements.revisions=revisionsOf;}
      await ingest();assert.deepEqual(await holds(),[repeat.id]);
    };
    const learnedAgain=async()=>{
      assert.deepEqual(await holds(),[]);
      const job=(await stores.control.query("SELECT generation FROM workflow_registry WHERE family='honcho' AND job_id=$1 ORDER BY generation DESC LIMIT 1",['ingest:'+repeat.id])).rows[0];
      assert.ok(job,'the message is asked for again');
      assert.equal((await advance('honcho','ingest:'+repeat.id,Number(job.generation))).state,'waiting');await ingest();
      assert.equal((await advance('honcho','ingest:'+repeat.id,Number(job.generation))).state,'completed');
      assert.deepEqual(await holds(),[duringReview.id],'as it now stands, once');
    };
    await asOnceLearned();
    let page=await services.memory.sweep('',await services.guards.state());while(!page.done)page=await services.memory.sweep(page.after,await services.guards.state());
    await learnedAgain();
    await asOnceLearned();await services.memory.rebuild(workspace.id,nextLive[0].session_key);await learnedAgain();
  }finally {people();await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await stores.close();await rm(root,{recursive:true,force:true});}
});

test('Nocheh\'s own card is kept but never learned, and stays context for the owner\'s reply to it',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-send-class-')),key='send-class:'+Date.now(),owner='123',bot=1000+Date.now()%1000;
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:owner,group_ids:[]}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('unexpected runtime operation');},
    memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no source files in this fixture');});let run=0;
  const advance=async(family:WorkflowFamily,job:string)=>{
    const generation=job.startsWith('source:')?(await services.guards.state()).epoch:1,db=await stores.control.connect();let id:string;
    try{await db.query('BEGIN');id=await requestWorkflow(db,family,job,generation);await db.query('COMMIT');}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
    const result=await advanceWorkflow(stores.control,id,1,family,'fixture-'+(++run),operations[family]!);safeMetadata(result);return result;
  };
  const jobs=async(id:string)=>(await stores.control.query("SELECT id FROM native_review_jobs WHERE source_reference->>'id'=$1",[id])).rows.map(row=>String(row.id));
  const cardMessage={message_id:50,date:1700000000,chat:{id:Number(owner),type:'private'},from:{id:bot,is_bot:true,first_name:'Nocheh'},text:'Send this to Family?'};
  // The card as the bot captured it: its delivered original carries the class the approval route stamped.
  const delivered:Envelope={version:1,key:key+':result',origin:'generated',bot_id:key,kind:'outbound_result',scope:owner,source_id:key,revision:'0',occurred_at:null,text:null,
    payload:{intent_key:key+':intent',method:'sendMessage',state:'delivered',status:200,send_class:'card',wire_base64:Buffer.from(JSON.stringify({ok:true,result:cardMessage})).toString('base64')}};
  try {
    await services.guards.reconcile();await services.guards.setMode('on');
    const card=(await services.capture.capture(captureEvidence(delivered).originals[0]!)).source.reference;
    assert.equal((await advance('preparation',card.id)).state,'completed');
    // A notes review queued before send classes, still waiting, is withdrawn instead of run.
    const early=(await services.reviews.queue(card)).ids;assert.ok(early.length>0);
    const closed=await advance('memory_review','source:'+card.id);
    assert.deepEqual([closed.state,closed.waiting_reason],['skipped','nocheh_message']);
    assert.deepEqual(await jobs(card.id),[],'no notes review is left waiting');
    const again=(await services.reviews.queue(card)).ids;
    const native=await advance('memory_review','native:'+again[0]!);
    assert.deepEqual([native.state,native.waiting_reason,await jobs(card.id)],['skipped','nocheh_message',[]],'a review queued for it anyway never runs');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,attached_at=now() WHERE singleton');
    const honcho=await advance('honcho','source:'+card.id);
    assert.deepEqual([honcho.state,honcho.waiting_reason],['skipped','nocheh_message']);
    assert.equal((await stores.control.query("SELECT count(*)::int AS n FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1",[card.id])).rows[0].n,0,'nothing is written to long-term memory');
    assert.equal((await stores.control.query("SELECT count(*)::int AS n FROM interpretation_jobs WHERE source_reference->>'id'=$1",[card.id])).rows[0].n,0);
    // canLearn is untouched, so the owner's reply to the card is reviewed with the card as its context.
    const reply:Envelope={version:1,key:key+':reply',origin:'live',kind:'telegram_update',bot_id:key,scope:owner,source_id:'51',revision:'1',occurred_at:null,text:'Yes, send it',
      payload:{update_id:51,message:{message_id:51,date:1700000010,chat:{id:Number(owner),type:'private'},from:{id:Number(owner),first_name:'Alice'},text:'Yes, send it',reply_to_message:cardMessage}}};
    const answer=(await services.capture.capture(reply)).source.reference;
    assert.equal((await advance('preparation',answer.id)).state,'completed');
    const [review]=(await services.reviews.queue(answer)).ids;assert.ok(review);
    const input=(await services.reviews.inspect(review!)).input_reference;
    const document=JSON.parse((await stores.derived.query('SELECT content FROM derived_artifacts WHERE id=$1',[input.id])).rows[0].content.toString());
    assert.ok(document.evidence.some((item:{id:string})=>item.id===card.id),'the card is evidence for the owner\'s reply');
  }finally {await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await stores.close();await rm(root,{recursive:true,force:true});}
});

test('a bare command such as /start, and Nocheh\'s reply to it, are kept but never learned',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-bare-command-')),key='bare-command:'+Date.now(),owner='123',bot=1000+Date.now()%1000;
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:owner,group_ids:[]}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('unexpected runtime operation');},
    memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no source files in this fixture');});let run=0;
  const advance=async(family:WorkflowFamily,job:string)=>{
    const generation=job.startsWith('source:')?(await services.guards.state()).epoch:1,db=await stores.control.connect();let id:string;
    try{await db.query('BEGIN');id=await requestWorkflow(db,family,job,generation);await db.query('COMMIT');}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
    const result=await advanceWorkflow(stores.control,id,1,family,'fixture-'+(++run),operations[family]!);safeMetadata(result);return result;
  };
  const said=async(id:number,text:string)=>(await services.capture.capture({version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:key,scope:owner,
    source_id:String(id),revision:'1',occurred_at:null,text,payload:{update_id:id,message:{message_id:id,date:1700000000+id,chat:{id:Number(owner),type:'private'},
    from:{id:Number(owner),first_name:'Alice'},text}}} as Envelope)).source.reference;
  // Nocheh's reply as the bot captured it: the reply route stamps its class and the message it answers.
  const replied=async(id:number,answers:string,text:string)=>{
    const message={message_id:id,date:1700000000+id,chat:{id:Number(owner),type:'private'},from:{id:bot,is_bot:true,first_name:'Nocheh'},text};
    const delivered:Envelope={version:1,key:key+':result:'+id,origin:'generated',bot_id:key,kind:'outbound_result',scope:owner,source_id:key+':'+id,revision:'0',occurred_at:null,text:null,
      payload:{intent_key:key+':intent:'+id,method:'sendMessage',state:'delivered',status:200,send_class:'reply',answers,wire_base64:Buffer.from(JSON.stringify({ok:true,result:message})).toString('base64')}};
    return (await services.capture.capture(captureEvidence(delivered).originals[0]!)).source.reference;
  };
  try {
    await services.guards.reconcile();await services.guards.setMode('on');
    const start=await said(60,'/start'),intro=await replied(61,start.id,'Hi! I am your assistant. I can keep notes, set reminders and search your chats.');
    for(const source of [start,intro]) {
      assert.equal((await advance('preparation',source.id)).state,'completed');
      assert.equal(await services.access.notLearned(source),'bot_command');
      const review=await advance('memory_review','source:'+source.id);
      assert.deepEqual([review.state,review.waiting_reason],['skipped','bot_command']);
    }
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,attached_at=now() WHERE singleton');
    for(const source of [start,intro]) {
      const honcho=await advance('honcho','source:'+source.id);
      assert.deepEqual([honcho.state,honcho.waiting_reason],['skipped','bot_command']);
      assert.equal((await stores.control.query("SELECT count(*)::int AS n FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1",[source.id])).rows[0].n,0,'nothing is written to long-term memory');
    }
    // A command with words, and an ordinary message and the reply to it, are learned as before.
    for(const [id,text] of [[71,'/start remember that my sister lives in Lisbon'],[72,'/remind_me call the bank'],[73,'hello']] as const)
      assert.equal(await services.access.notLearned(await said(id,text)),null,text);
    const hello=await said(80,'Hi, can you keep my notes?');
    assert.equal(await services.access.notLearned(await replied(81,hello.id,'Yes, I can keep notes for you.')),null);
    assert.equal(await services.access.notLearned(await said(82,'/help@a_bot')),'bot_command','a command naming the bot is still bare');
  }finally {await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await stores.close();await rm(root,{recursive:true,force:true});}
});

test('Telegram\'s note that Nocheh itself joined or left a group is kept but never learned',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-own-join-')),key='own-join:'+Date.now(),owner='123',group='-'+Date.now();
  const bot=String(7000000+Date.now()%1000),nocheh={id:Number(bot),is_bot:true,first_name:'Helper',username:'helper_fixture_bot'},robin={id:456,first_name:'Robin'};
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:owner,group_ids:[group]}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('unexpected runtime operation');},
    memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const operations=storageWorkflowOperations(services,async()=>{throw Error('no source files in this fixture');});let run=0;
  const advance=async(family:WorkflowFamily,job:string)=>{
    const generation=job.startsWith('source:')?(await services.guards.state()).epoch:1,db=await stores.control.connect();let id:string;
    try{await db.query('BEGIN');id=await requestWorkflow(db,family,job,generation);await db.query('COMMIT');}catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
    const result=await advanceWorkflow(stores.control,id,1,family,'fixture-'+(++run),operations[family]!);safeMetadata(result);return result;
  };
  // A group message as Nocheh's own bot received it: the archive keeps the bot's account as the event's bot_id.
  const note=async(id:number,fields:Record<string,unknown>)=>(await services.capture.capture({version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:bot,scope:group,
    source_id:String(id),revision:'1',occurred_at:null,text:null,payload:{update_id:id,message:{message_id:id,date:1700000000+id,chat:{id:Number(group),type:'supergroup',title:'Synthetic group'},
    from:{id:Number(owner),first_name:'Alex'},...fields}}} as Envelope)).source.reference;
  try {
    await services.guards.reconcile();await services.guards.setMode('on');
    const added=await note(10,{new_chat_members:[nocheh]}),withRobin=await note(11,{new_chat_members:[robin,nocheh]}),made=await note(12,{group_chat_created:true});
    for(const source of [added,withRobin,made]) {
      assert.equal(await services.access.notLearned(source),'nocheh_membership');
      const review=await advance('memory_review','source:'+source.id);
      assert.deepEqual([review.state,review.waiting_reason],['skipped','nocheh_membership']);
    }
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,attached_at=now() WHERE singleton');
    const honcho=await advance('honcho','source:'+added.id);
    assert.deepEqual([honcho.state,honcho.waiting_reason],['skipped','nocheh_membership']);
    assert.equal((await stores.control.query("SELECT count(*)::int AS n FROM memory_ingestion_receipts WHERE source_reference->>'id'=$1",[added.id])).rows[0].n,0,'nothing is written to long-term memory');
    // Someone else joining or leaving, another bot added and an ordinary message are learned as before.
    for(const [id,fields] of [[20,{new_chat_members:[robin]}],[21,{left_chat_member:robin}],[22,{new_chat_members:[{id:9000009,is_bot:true,first_name:'Other'}]}],[23,{text:'Welcome, Robin'}]] as const)
      assert.equal(await services.access.notLearned(await note(id,fields)),null,JSON.stringify(fields));
    const left=await note(30,{left_chat_member:nocheh});
    assert.equal(await services.access.notLearned(left),'nocheh_membership','Nocheh removed');
    // The owner's yes on one note still makes it learnable, as for a card.
    await stores.control.query("INSERT INTO learning_consent(event_id,enabled,reason,revision) VALUES($1,true,'owner',1)",[left.id]);
    assert.equal(await services.access.notLearned(left),null);
  }finally {await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await stores.close();await rm(root,{recursive:true,force:true});}
});
