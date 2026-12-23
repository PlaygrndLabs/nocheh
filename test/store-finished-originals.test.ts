import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {AssistantPolicy} from '../src/assistant-policy.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {CaptureCoordinator} from '../src/stores/capture.js';
import {ChatRepository} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases,type StorePools} from '../src/stores/connections.js';
import {expireWorkflowRecords} from '../src/workflows/retention.js';
import {OWNER} from './fixture-groups.js';

/**
 * The archive walk (reconcile, once a second) hands off an original only where its hand-off was lost: a finished one
 * costs no statement of its own (ADR-0482).
 */
const fixture={skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000};
async function open():Promise<StorePools> {
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  return connectStores(config,passwords);
}

test('the archive walk skips finished originals and repairs each lost piece of a hand-off',fixture,async()=>{
  const stores=await open(),base=Date.now(),group='-100'+base,ALICE=7001;
  const policy:AssistantPolicy={enabled:true,owner_id:OWNER,group_ids:[]},archive=new ArchiveRepository(stores.archive);
  const start=()=>new CaptureCoordinator(archive,stores.control,undefined,new ChatRepository(stores,()=>policy));
  // Every statement either store gets, on whichever connection.
  let statements=0;const query=pg.Client.prototype.query;
  (pg.Client.prototype as any).query=function(...args:any[]){statements++;return (query as any).apply(this,args);};
  const sweep=async(coordinator:CaptureCoordinator)=>{statements=0;while(await coordinator.reconcile());return statements;};
  const chat={id:Number(group),type:'supergroup',title:'Finished group'},from={id:ALICE,first_name:'Alice'};
  let next=0;
  const envelope=(kind:string,payload:Record<string,unknown>,more:Partial<Envelope>={}):Envelope=>({version:1,key:`finished:${base}:${++next}`,origin:'live',kind,bot_id:'777',
    scope:group,source_id:String(next),revision:String(base*100+next),occurred_at:null,text:null,payload,...more}) as Envelope;
  const update=(payload:Record<string,unknown>,more:Partial<Envelope>={})=>envelope('telegram_update',{update_id:base*100+next,...payload},more);
  const message=(fields:Record<string,unknown>,more?:Partial<Envelope>)=>update({message:{message_id:next+1,date:1,chat,from,...fields}},more);
  try {
    const running=start(),text=(await running.capture(message({text:'hello'},{text:'hello'}))).source;
    const photo=(await running.capture(message({document:{file_id:'file-one',file_unique_id:'one',file_name:'plan.pdf'}}))).source;
    assert.equal(photo.artifact_ids.length,1);
    const reaction=(await running.capture(update({message_reaction:{chat,message_id:1,user:from,date:2,old_reaction:[],new_reaction:[{type:'emoji',emoji:'👍'}]}}))).source;
    const wire=(await running.capture(envelope('telegram_wire',{update_ids:[1,2]}))).source;
    const old=(await running.capture(message({text:'from before'},{text:'from before',origin:'import'}))).source;
    const originals=[text,photo,reaction,wire,old],ids=originals.map(source=>source.reference.id);
    const saved=async()=>({
      registry:(await stores.control.query('SELECT id,family,job_id,state FROM workflow_registry ORDER BY id')).rows,
      records:(await stores.control.query('SELECT event_id FROM chat_recorded_events ORDER BY event_id')).rows,
      handoffs:(await stores.control.query('SELECT event_id,source_revision,payload_hash FROM capture_handoffs ORDER BY event_id')).rows,
      intakes:(await stores.control.query('SELECT event_id,transport,state FROM source_intakes ORDER BY event_id')).rows,
      files:(await stores.control.query('SELECT artifact_id,event_id,state FROM attachment_retrievals ORDER BY artifact_id')).rows});
    const whole=await saved();
    assert.equal(whole.handoffs.length,ids.length);assert.equal(whole.files.length,1);

    // A page is one read of the archive and one check of its hand-offs, beside its cursor and its transaction. A sweep
    // here is that page and the empty one that ends it.
    const walk=start(),all=await sweep(walk),skipped=6+5;
    assert.ok(all>skipped*3,'the rest of the sweep under way at a start hands every original off again, for work an update brought');
    assert.equal(await sweep(walk),all,'and so does the first full one');
    for(let round=0;round<2;round++)assert.equal(await sweep(walk),skipped,'every later one skips them');
    assert.deepEqual(await saved(),whole);

    // Whatever piece of a hand-off is missing, the next sweep writes it, and only for that original.
    const losses:[string,string,string][]=[
      ['the hand-off itself','DELETE FROM capture_handoffs WHERE event_id=$1',text.reference.id],
      ['a poll batch\'s hand-off','DELETE FROM capture_handoffs WHERE event_id=$1',wire.reference.id],
      ['an intake that an import left pending',"UPDATE source_intakes SET state='pending' WHERE event_id=$1",old.reference.id],
      ['the intake','DELETE FROM source_intakes WHERE event_id=$1',reaction.reference.id],
      ['chat records that failed alone','DELETE FROM chat_recorded_events WHERE event_id=$1',photo.reference.id],
      ['a file added later','DELETE FROM attachment_retrievals WHERE event_id=$1',photo.reference.id]];
    for(const [label,sql,id] of losses) {
      assert.equal((await stores.control.query(sql,[id])).rowCount,1,label);
      const cost=await sweep(walk);
      assert.deepEqual(await saved(),whole,label);
      assert.ok(cost>skipped&&cost<all-10,`${label}: one original handed off again, not all (${cost})`);
      assert.equal(await sweep(walk),skipped,label);
    }
    // An original the archive took in while the control store was away.
    const late=(await archive.capture(message({text:'late'},{text:'late'}))).source;
    await sweep(walk);
    assert.equal((await stores.control.query('SELECT 1 FROM capture_handoffs WHERE event_id=$1',[late.reference.id])).rowCount,1);
    assert.equal((await stores.control.query('SELECT 1 FROM workflow_registry WHERE job_id=ANY($1::text[])',[[late.reference.id,'source:'+late.reference.id]])).rowCount,3);
    // A hand-off that names other content than the archive holds is a fault that stays visible, never a finished one.
    await stores.control.query(`UPDATE capture_handoffs SET payload_hash=repeat('0',64) WHERE event_id=$1`,[text.reference.id]);
    await assert.rejects(sweep(walk),{code:'capture_handoff_conflict'});
    await stores.control.query('UPDATE capture_handoffs SET payload_hash=$2 WHERE event_id=$1',[text.reference.id,text.reference.input_hash]);

    // The clean-up removes the publication records of closed work, and handing its originals off again brings none back.
    await stores.control.query("UPDATE workflow_registry SET state='completed',updated_at=now()-interval '20 days'");
    const client=await stores.control.connect();
    try{assert.ok((await expireWorkflowRecords(client,new Date(Date.now()-14*86400000),0)).workflow_outbox>0);}finally{client.release();}
    const again=start();await sweep(again);await sweep(again);await running.handoff(text);
    assert.equal(Number((await stores.control.query('SELECT count(*) FROM workflow_outbox')).rows[0].count),0);
  }finally{pg.Client.prototype.query=query;await stores.close();}
});
