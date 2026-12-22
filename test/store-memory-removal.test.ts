import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {HttpError} from '../src/http.js';
import {engineErrors} from '../src/memory/engine.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {removeReplacedWrites} from '../src/stores/memory-writes.js';

test('removing one learned message takes only that message out of long-term memory (ADR-0461)',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const adminDb=new pg.Pool(config);try{assert.equal((await adminDb.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await adminDb.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-memory-removal-')),key='removal:'+Date.now(),group='-'+Date.now(),owner:Reader={admin:true,scope:null};
  const calls:{path:string;body:any;method?:string}[]=[],remote=new Map<string,any[]>();let sequence=0,learning=false,failing=false,meanwhile:(()=>Promise<void>)|null=null;
  const services=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async(path,body:any,method)=>{
      calls.push({path,body,...(method?{method}:{})});
      if(method==='DELETE')return {deleted:true};
      if(path.endsWith('/nocheh/message-forget')){const run=meanwhile;meanwhile=null;await run?.();return learning?{state:'waiting'}:{state:'done',removed:body.message_ids.length,relearned:0};}
      if(path.endsWith('/nocheh/session-state'))return {state:'gone'};
      if(path.endsWith('/messages/list')&&failing)throw new HttpError(503,engineErrors.rejected);
      if(path.endsWith('/messages/list'))return {items:(remote.get(path.replace('/list',''))??[]).filter(item=>item.metadata.nocheh_receipt===body.filters.metadata.nocheh_receipt)};
      if(path.endsWith('/messages')){const message={...body.messages[0],id:String(++sequence).padStart(21,'r')};remote.set(path,[...remote.get(path)??[],message]);return [message];}
      if(path.includes('/queue/status'))return {pending_work_units:0,in_progress_work_units:0};
      if(path.endsWith('/nocheh/queue-health'))return {failed_items:false};
      if(path.endsWith('/conclusions/list'))return {items:[],total:0,page:1,size:1,pages:0};
      if(path.includes('/context?'))return {summary:{content:'What this chat talked about'},peer_representation:''};
      return {};
    })});
  const capture=async(id:number,text:string,edit?:string)=>{
    const event:Envelope={version:1,key:key+':'+id+(edit?'-edit':''),origin:'live',kind:'telegram_update',bot_id:key,scope:group,source_id:key+':'+id,revision:edit?'2':'1',
      occurred_at:String(1792000000+id*60),text:edit??text,payload:{[edit?'edited_message':'message']:{message_id:id,date:1792000000+id*60,...(edit?{edit_date:1792000000+id*60+9}:{}),
        chat:{id:Number(group),type:'supergroup',is_forum:false},from:{id:200+id%2},text:edit??text}}};
    const source=(await services.capture.capture(event)).source.reference;
    await services.guards.prepare(source,'fixture',services.detect);return source;
  };
  const authority={owner:'inngest' as const,epoch:0};
  const learn=async(source:Awaited<ReturnType<typeof capture>>)=>{
    for(const queued of await services.memory.queueSource(source))for(const receipt of queued.receipts)assert.equal(await services.memory.syncReceipt(receipt,authority),true);
  };
  const live=async()=>(await stores.control.query(`SELECT r.id,r.session_id,r.remote_id,r.source_reference->>'id' AS source FROM memory_ingestion_receipts r
    JOIN memory_generations g ON g.id=r.generation WHERE r.audience=$1 AND r.retired_at IS NULL AND g.state<>'retired' ORDER BY r.created_at,r.id`,[group])).rows as {id:string;session_id:string;remote_id:string;source:string}[];
  const sweep=async()=>{
    let after='',rebuilt=0;
    for(;;){const page=await services.memory.sweep(after,await services.guards.state());rebuilt+=page.rebuilt;after=page.after;if(page.done)break;}
    const {generation,epoch}=await services.guards.state();
    await stores.control.query(`INSERT INTO learning_refresh_sweeps(installation_generation,guard_epoch,family,source_after_sequence,learned_after,stage)
      VALUES($1,$2,'honcho',0,'','done') ON CONFLICT DO NOTHING`,[generation,epoch]);
    return rebuilt;
  };
  const jobs=async(like:string)=>(await stores.control.query("SELECT DISTINCT job_id FROM workflow_registry WHERE family='honcho' AND job_id LIKE $1 ORDER BY job_id",[like])).rows.map(row=>row.job_id as string);
  const paused=async(source:{id:string})=>{
    const binding=await services.guards.state();
    return (await services.memory.context({admin:false,scope:group,space:group,turnEvent:source.id,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch} as Reader) as any).limited_memory===true;
  };
  const forgets=()=>calls.filter(call=>call.path.endsWith('/message-forget')).map(call=>call.body);
  const written=()=>calls.filter(call=>call.path.endsWith('/messages')).length;
  const hide=async(id:string,retired=true,revision=0)=>services.retirements.set(owner,id,{retired,expected_revision:revision,operation_id:`${key}:${id}:${revision}`});
  try {
    await services.guards.reconcile();await services.guards.setMode('off');await services.guards.setMode('on');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,include_history=true,attached_at=now() WHERE singleton');
    authority.epoch=(await stores.control.query("SELECT epoch FROM workflow_owners WHERE family='honcho'")).rows[0].epoch;
    const said:Awaited<ReturnType<typeof capture>>[]=[];for(let id=1;id<=8;id++)said.push(await capture(id,`Garden note number ${id}.`));
    for(const source of said)await learn(source);
    await sweep();
    await services.memory.observe((await stores.control.query("SELECT id FROM memory_generations WHERE state<>'retired'")).rows[0].id);
    const before=await live(),session=before[0]!.session_id;
    assert.equal(before.length,8);assert.equal(new Set(before.map(row=>row.session_id)).size,1);assert.equal(await paused(said[0]!),false);

    // One message is hidden: its write alone leaves, and nothing is learned again.
    const sent=written(),gone=before.find(row=>row.source===said[3]!.id)!;
    await hide(said[3]!.id);
    assert.equal(await paused(said[0]!),true,'an owner change holds memory until the sweep');
    const page=await services.memory.sweep('',await services.guards.state());assert.deepEqual([page.done,page.rebuilt],[true,0]);
    assert.equal(await services.memory.forgetWrite(gone.id,authority),false);
    assert.equal(forgets().length,0,'the sweep may still find another removed message, which must not be learned again for this one');
    assert.equal(await sweep(),0,'no chat is rebuilt');
    assert.deepEqual(await live(),before.filter(row=>row.id!==gone.id),'every other write stays where it is');
    assert.deepEqual(await jobs('delete:%'),[],'its session is not deleted');assert.deepEqual(await jobs('unwrite:%'),['unwrite:'+gone.id]);
    assert.equal(written(),sent,'no other message is sent to Honcho again');
    // Until Honcho has forgotten it, memory is not read, as with a session it deletes.
    learning=true;assert.equal(await services.memory.forgetWrite(gone.id,authority),false);assert.equal(await paused(said[0]!),true,'reads wait while Honcho still holds the message');
    learning=false;assert.equal(await services.memory.forgetWrite(gone.id,authority),true);
    assert.deepEqual(forgets().at(-1),{message_ids:[gone.remote_id],session_id:session,removed:true});
    assert.equal(await paused(said[0]!),false,'and go on once it is gone');
    assert.equal((await services.memory.queueSource(said[3]!).then(()=>null,error=>error.code)),'learning_consent_required','a hidden message is not learned again');

    // Undone, it is learned again by itself, in the same session.
    await hide(said[3]!.id,false,1);assert.equal(await sweep(),0);await learn(said[3]!);
    const back=(await live()).find(row=>row.source===said[3]!.id)!;
    assert.equal(back.session_id,session);assert.notEqual(back.id,gone.id);assert.equal(written(),sent+1);

    // Several removed at once go in one step, so a summary is made again once. An earlier text of an edited one goes too:
    // it left as an edit's, which a summary may still repeat.
    const edited=await capture(5,'',"Garden note number 5, with the gate code.");await learn(edited);
    const first=before.find(row=>row.source===said[4]!.id)!,now=(await live()).find(row=>row.source===edited.id)!;
    assert.equal(await services.memory.forgetWrite(first.id,authority),true);
    assert.deepEqual(forgets().at(-1),{message_ids:[first.remote_id],session_id:session,removed:false},'an edit replaces its earlier text and pauses nothing');
    assert.equal(await paused(said[0]!),false);
    await hide(edited.id);await hide(said[6]!.id);assert.equal(await sweep(),0);
    const other=before.find(row=>row.source===said[6]!.id)!,asked=forgets().length;
    assert.equal(await services.memory.forgetWrite(now.id,authority),true);
    assert.deepEqual([...forgets().at(-1).message_ids].sort(),[first.remote_id,now.remote_id,other.remote_id].sort());assert.equal(forgets().at(-1).removed,true);
    assert.equal(await services.memory.forgetWrite(first.id,authority),true);assert.equal(await services.memory.forgetWrite(other.id,authority),true);
    assert.equal(forgets().length,asked+1,'the others are done with it');assert.equal(await paused(said[0]!),false);
    const asks=async(id:string)=>(await stores.control.query("SELECT count(*)::int AS count FROM workflow_registry WHERE family='honcho' AND job_id=$1",['unwrite:'+id])).rows[0].count;
    assert.equal(await asks(first.id),2,'the earlier text is asked for again, though its edit was done');

    // An edit not learned yet when its message is removed: the earlier text, which another change took out before, goes again.
    const sixth=before.find(row=>row.source===said[5]!.id)!,unlearned=await capture(6,'',"Garden note number 6, with the alarm code.");
    assert.equal(await sweep(),0);assert.equal(await services.memory.forgetWrite(sixth.id,authority),true);assert.equal(forgets().at(-1).removed,false);
    assert.equal((await live()).some(row=>[said[5]!.id,unlearned.id].includes(row.source)),false);
    // This may be the first job an installation ever asks for a second time.
    const anew=new pg.Client({...config,database:'nocheh_control'});await anew.connect();
    try{await anew.query("SELECT setval('memory_ingest_requests',1,false)");}finally{await anew.end();}
    await hide(unlearned.id);assert.equal(await sweep(),0);assert.equal(await asks(sixth.id),2);
    assert.equal(await paused(said[0]!),true);assert.equal(await services.memory.forgetWrite(sixth.id,authority),true);
    assert.deepEqual(forgets().at(-1),{message_ids:[sixth.remote_id],session_id:session,removed:true});assert.equal(await paused(said[0]!),false);
    const settled=forgets().length;assert.equal(await sweep(),0);assert.equal(await services.memory.forgetWrite(sixth.id,authority),true);assert.equal(forgets().length,settled,'once');

    // The answer to a write was lost, and it was found again only as an edit took it out: a removal still names it. An error
    // of Honcho's in between never means that the write is gone, and a removal asked for while Honcho answers the edit's
    // request is not taken as done with it.
    const eighth=before.find(row=>row.source===said[7]!.id)!;await capture(8,'',"Garden note number 8, with a door number.");
    await stores.control.query("UPDATE memory_ingestion_receipts SET state='uncertain',remote_id=NULL,uncertain_at=now() WHERE id=$1",[eighth.id]);
    assert.equal(await sweep(),0);
    meanwhile=async()=>{const db=await stores.control.connect();try{await removeReplacedWrites(db,[eighth.id]);}finally{db.release();}};
    failing=true;const held=forgets().length;
    await assert.rejects(services.memory.forgetWrite(eighth.id,authority),{code:engineErrors.rejected});
    await assert.rejects(services.memory.reconcileReceipt(eighth.id),{code:engineErrors.rejected});failing=false;assert.equal(forgets().length,held);
    assert.equal(await services.memory.forgetWrite(eighth.id,authority),false);assert.equal(forgets().at(-1).removed,false);
    assert.equal(await services.memory.reconcileReceipt(eighth.id),true,'its receipt has nothing left to look for');
    assert.equal(await services.memory.forgetWrite(eighth.id,authority),true);
    assert.deepEqual(forgets().at(-1),{message_ids:[eighth.remote_id],session_id:session,removed:true});

    // Withdrawn from every message, nothing is left that may stay: the session goes whole, and none of it is written again.
    const last=await live(),beforeAll=written();assert.equal(last.length,4);
    for(const row of last)await hide(row.source,true,row.source===said[3]!.id?2:0);
    assert.equal(await sweep(),1);assert.deepEqual(await live(),[]);assert.deepEqual(await jobs('delete:%'),['delete:'+session]);
    assert.equal(written(),beforeAll);
  } finally {await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false WHERE singleton');await services.guards.setMode('off');await services.guards.setMode('on');await stores.close();await rm(root,{recursive:true,force:true});}
});
