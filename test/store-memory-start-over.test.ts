import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {canonical,digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import type {Interpretation} from '../src/interpretations.js';
import type {PreparedDependency} from '../src/stores/learned.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {honchoEngine} from '../src/memory/honcho.js';

// ADR-0386: a start-over takes back every Fact and People claim memory learned by itself, never the owner's, so learning may
// write them again, and starts memory fresh from the archive with learning that is never reused from before it.
test('a start-over takes back what memory learned by itself and learns every saved message again',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const adminDb=new pg.Pool(config);try{assert.equal((await adminDb.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await adminDb.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-start-over-')),key='start-over:'+Date.now();
  const group='-1'+Date.now(),owner:Reader={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>({}))});
  const capture=async(id:number,text:string)=>{
    const event:Envelope={version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:key,scope:group,source_id:String(id),revision:'1',occurred_at:null,text,
      payload:{message:{message_id:id,date:1792000000+id,chat:{id:Number(group),type:'supergroup'},from:{id:7,first_name:'Sam'},text}}};
    const source=(await s.capture.capture(event)).source.reference;
    await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  try {
    await s.guards.reconcile();await s.guards.setMode('off');await s.guards.setMode('on');
    const message=await capture(1,'The garden key is under the blue pot.'),other=await capture(2,'Practice moved to Thursday.');
    const fact=async(label:string,source:typeof message,text:string,expected:number|null=null)=>{
      const binding=await s.guards.state(),copy=await s.guards.read('events:'+source.id,binding);
      const dependencies:PreparedDependency[]=[{source_id:'events:'+source.id,revision:copy.revision,value_hash:digest(canonical(copy.value))}];
      const value:Interpretation={kind:'state',subject:label,text,scope:{kind:'conversation',id:group},uncertainty:'supported',evidence:[source],conflicts:[]};
      const id=digest(key+':'+label);await s.learned.publishAutomatic(id,value,expected,key+':'+label+':'+expected,dependencies,binding,'fixture',s.detect);return id;
    };
    const automatic=await fact('key',message,'The garden key is under the blue pot.'),corrected=await fact('practice',other,'Practice is on Thursday.');
    // The owner's own wording stays: a corrected Fact is the owner's.
    await s.learned.correct(owner,corrected,{expected_revision:1,operation_id:key+':correct',text:'Practice is on Thursdays at six.',retired:false},s.detect);
    const person=(await s.entities.ensureParticipant(message))!;
    const claim=await s.entities.publishClaim({subject_id:person.id,predicate:'keeps_key',content:'Sam keeps the garden key.',attribution:'direct',
      speaker_entity_id:person.id,uncertainty:'supported',evidence:[message]},await s.guards.state(),key+':claim');

    const plan=await s.memory.startOverPlan(owner);
    assert.deepEqual({facts:plan.facts,claims:plan.claims},{facts:1,claims:1},'only what memory learned by itself');
    assert.ok(plan.saved_messages>=2);
    await assert.rejects(s.memory.startOverPlan({admin:false,scope:group,space:group} as Reader),{status:403});

    // A plain replacement from the archive reuses finished learning and keeps chats' notes, as before.
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true,relearn_from=NULL WHERE singleton');
    let status=await s.memory.status();
    await assert.rejects(s.memory.freshStart(owner,{expected_revision:status.connection.revision,operation_id:key+':bad',relearn_facts:true}),
      {code:'invalid_memory_fresh_start'},'learning Facts again needs the archive');
    await assert.rejects(s.memory.freshStart(owner,{expected_revision:status.connection.revision,operation_id:key+':bad-notes',keep_notes:'no'}),{code:'invalid_memory_fresh_start'});
    status=await s.memory.freshStart(owner,{expected_revision:status.connection.revision,operation_id:key+':replace',from_archive:true});
    const epoch=async()=>(await s.guards.state()).epoch,kept=async(at:number)=>(await stores.control.query('SELECT keeps FROM guard_notes_epochs WHERE epoch=$1',[at])).rows;
    assert.equal((await stores.control.query('SELECT relearn_from FROM memory_engine_connection')).rows[0].relearn_from,null);
    assert.deepEqual(await kept(await epoch()),[{keeps:'all'}]);

    await assert.rejects(s.memory.startOver(owner,{expected_revision:status.connection.revision,operation_id:key+':x',keep_notes:'no'}),{code:'invalid_memory_start_over'});
    const request={expected_revision:status.connection.revision,operation_id:key+':over',keep_notes:false};
    const over=await s.memory.startOver(owner,request);
    assert.deepEqual({facts:over.facts,claims:over.claims},{facts:1,claims:1});
    const active=async(id:string)=>(await stores.derived.query(`SELECT v.revision,v.author,v.retired FROM learned_entries e
      JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision WHERE e.id=$1`,[id])).rows[0];
    const activeClaim=async()=>(await stores.derived.query(`SELECT v.revision,v.author,v.retired FROM entity_claims c
      JOIN entity_claim_versions v ON v.claim_id=c.id AND v.revision=c.active_revision WHERE c.id=$1`,[claim.id])).rows[0];
    // Taken back as memory's own, not as an owner correction; the owner's wording stays.
    assert.deepEqual(await active(automatic),{revision:2,author:'honcho',retired:true});
    assert.deepEqual(await active(corrected),{revision:2,author:'owner',retired:false});
    assert.deepEqual(await activeClaim(),{revision:claim.revision+1,author:'honcho',retired:true});
    await assert.rejects(s.learned.read(owner,automatic,await s.guards.state(),async()=>true),{code:'learned_memory_not_found'});
    assert.equal((await s.entities.inspect(owner,person.id)).entity.state,'active','People stay');
    // Memory starts fresh from the archive, learns Facts again, and every chat's notes start empty.
    assert.equal(over.status.connection.include_history,true);
    const from=(await stores.control.query('SELECT relearn_from FROM memory_engine_connection')).rows[0].relearn_from;
    assert.ok(from instanceof Date&&Math.abs(from.getTime()-Date.now())<60000);
    assert.deepEqual(await kept(await epoch()),[],'every chat\'s notes start empty');
    // Running it again after a cut-off changes nothing twice.
    const again=await s.memory.startOver(owner,request);
    assert.deepEqual({facts:again.facts,claims:again.claims},{facts:1,claims:1});
    assert.deepEqual(await active(automatic),{revision:2,author:'honcho',retired:true});
    assert.deepEqual(await s.memory.startOverPlan(owner).then(p=>[p.facts,p.claims]),[0,0]);

    // What was taken back can be learned again.
    await fact('key',message,'The garden key is under the blue pot.',2);
    assert.deepEqual(await active(automatic),{revision:3,author:'honcho',retired:false});
    await s.entities.publishClaim({subject_id:person.id,predicate:'keeps_key',content:'Sam keeps the garden key.',attribution:'direct',
      speaker_entity_id:person.id,uncertainty:'supported',evidence:[message]},await s.guards.state(),key+':claim-again');
    assert.deepEqual(await activeClaim(),{revision:claim.revision+2,author:'honcho',retired:false});
  } finally {
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false,relearn_from=NULL WHERE singleton');
    await s.guards.setMode('off');await s.guards.setMode('on');await stores.close();await rm(root,{recursive:true,force:true});
  }
});
