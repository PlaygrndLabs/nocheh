import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type {AssistantPolicy} from '../src/assistant-policy.js';
import {digest,type Envelope} from '../src/archive.js';
import {initializeStoreDatabases,connectStores} from '../src/stores/connections.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {DerivedRepository} from '../src/stores/derived.js';
import {GuardRepository,type GuardBinding} from '../src/stores/guards.js';
import {ProjectRepository} from '../src/stores/projects.js';
import {EntityRepository} from '../src/stores/entities.js';
import {SelectionRepository} from '../src/stores/selections.js';
import {LearnedMemoryRepository} from '../src/stores/learned.js';
import {SourceAccessRepository} from '../src/stores/access.js';
import {LearningContextRepository} from '../src/stores/learning-context.js';
import {installChatsForTest} from '../src/chats.js';
import {seededDirectory} from './fixture-seeded-chats.js';
import {ContextualLearningRepository} from '../src/stores/learning-engine.js';
import {MemoryProvenanceRepository} from '../src/stores/memory-provenance.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {sweepRow} from '../src/stores/memory-sweeps.js';
import {advanceReactionEpoch} from '../src/stores/reaction-state.js';
import {OwnerCommands} from '../src/stores/owner-commands.js';

// ADR-0361: a reworded Fact asks for no correction sweep, a running sweep keeps its place across it, and one result
// holding the same Fact twice no longer fails its batch on every retry.
test('a reworded fact starts no sweep, sweeps keep their place, and a twice-named fact is kept once',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),derived=new DerivedRepository(stores.derived,archive),guards=new GuardRepository(stores,archive);
  // This learns as an install whose owner turned Facts learning on does; a new install starts with it off (ADR-0529).
  await stores.control.query('UPDATE memory_facts_learning SET enabled=true');
  const key='learning-epochs:'+Date.now(),group=String(-Date.now()),space=group;
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[group]},access=new SourceAccessRepository(stores,archive,guards,()=>policy);
  t.after(installChatsForTest(seededDirectory(()=>policy)));
  const learned=new LearnedMemoryRepository(stores,archive,derived,guards),projects=new ProjectRepository(stores.control),selections=new SelectionRepository(stores,guards);
  const entities=new EntityRepository(stores,access,projects),contexts=new LearningContextRepository(access,guards,learned,selections,projects,entities);
  const detect=async()=>[];
  const authority={owner:'inngest' as const,epoch:1};let response:unknown;
  const call=async(path:string)=>{
    const scope=/\/scopes\/([^/]+)\/(sessions|status)$/.exec(path);
    if(path.endsWith('/scopes')||scope?.[2]==='sessions')return {};
    if(scope?.[2]==='status')return {backfill_status:{}};
    return {content:JSON.stringify(response)};
  };
  const learning=new ContextualLearningRepository(contexts,derived,guards,learned,new MemoryProvenanceRepository(stores,archive,guards,honchoEngine(call)),honchoEngine(call));
  let update=100;
  const say=async(text:string)=>{
    const id=++update,payload={update_id:id,message:{message_id:id,chat:{id:group,type:'supergroup'},from:{id:7},text}};
    const envelope:Envelope={version:1,key:key+':'+id,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(id),revision:String(id),occurred_at:null,text,payload};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  const fact=(source:{id:string},subject:string,text:string)=>({kind:'convention',subject,text,scope:{kind:'conversation',id:space},
    uncertainty:'explicit',quote:{source_id:source.id,text:'Reviews'},conflicts:[],evidence_ids:[source.id]});
  const facts=async()=>(await stores.derived.query(`SELECT e.subject,e.active_revision,d.content FROM learned_entries e
    JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision JOIN derived_artifacts d ON d.id=v.derived_id
    WHERE e.scope_id=$1 ORDER BY e.subject`,[space])).rows.map(row=>[row.subject,row.active_revision,row.content.toString()]);
  const refreshes=async(epoch:number)=>Number((await stores.control.query("SELECT count(*) FROM workflow_registry WHERE job_id='refresh' AND generation=$1",[epoch])).rows[0].count);
  const workspaceFor=async(label:string,binding:GuardBinding)=>{
    const workspace=digest(key+':'+label),session=digest(key+':session:'+label);
    await stores.control.query('INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience) VALUES($1,$2,$3,$4)',[workspace,binding.generation,binding.epoch,space]);
    await stores.control.query(`INSERT INTO memory_sessions(workspace,key,audience,kind,session_id) VALUES($1,$2,$3,'conversation',$4)`,[workspace,session,space,session]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,audience,source_reference,guard_source_id,prepared_id,content_hash,state,session_id)
      VALUES($1,$2,$3,'{}','fixture','fixture',$4,'done',$5)`,[digest(key+':receipt:'+label),workspace,space,digest('fixture'),session]);
    return workspace;
  };
  try {
    await guards.setMode('on');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true');
    const start=await guards.state(),first=await workspaceFor('first',start);

    // A job asked now that an epoch will stop mid-run (below).
    const stopped=await say('Reviews close on Fridays.');
    const stoppedJob=(await learning.request(stopped,first,space))!;

    // One result names the same Fact twice: the first is kept, the second left out, and the batch is learned.
    const message=await say('Reviews go in the review thread. Reviews also need a second reader.');
    response={interpretations:[fact(message,'Reviews','Reviews go in the review thread.'),fact(message,'Reviews','Reviews need a second reader.'),
      fact(message,'Review readers','Each review needs a second reader.')]};
    const job=(await learning.request(message,first,space))!;
    await learning.run(job,detect,authority);
    assert.deepEqual(await facts(),[['Review readers',1,'Each review needs a second reader.'],['Reviews',1,'Reviews go in the review thread.']]);
    assert.deepEqual((await stores.control.query('SELECT rejected FROM interpretation_jobs WHERE id=$1',[job])).rows[0].rejected,
      [{section:'interpretations',code:'duplicate_interpretation'}],'the second naming is recorded as left out');
    assert.deepEqual(await guards.state(),start,'new facts move no epoch');

    // Long-term memory is replaced and the message learned again: the model words one Fact differently.
    await stores.control.query('DELETE FROM interpretation_jobs WHERE id=$1',[job]);
    const second=await workspaceFor('second',start);
    response={interpretations:[fact(message,'Reviews','All reviews belong in the review thread.'),fact(message,'Review readers','Each review needs a second reader.')]};
    await learning.run((await learning.request(message,second,space))!,detect,authority);
    const reworded=await guards.state();
    assert.equal(reworded.epoch,start.epoch+1,'a reworded fact still moves the epoch, so no reply reads the old wording');
    assert.deepEqual((await stores.control.query('SELECT reason FROM guard_quiet_epochs WHERE generation=$1 AND epoch=$2',[reworded.generation,reworded.epoch])).rows,[{reason:'learning'}]);
    assert.equal(await refreshes(reworded.epoch),0,'a reworded fact asks for no Honcho sweep and no archive pass');
    assert.deepEqual((await facts())[1],['Reviews',2,'All reviews belong in the review thread.']);

    // A job an epoch stopped mid-run is asked again under the current epoch.
    await stores.control.query("UPDATE interpretation_jobs SET state='failed',attempts=1,error_code='guard_context_changed' WHERE id=$1",[stoppedJob]);
    const renewed=await learning.renewJob(stoppedJob);
    assert.equal(renewed.length,1);assert.notEqual(renewed[0],stoppedJob);
    assert.deepEqual((await stores.control.query('SELECT binding FROM interpretation_jobs WHERE id=$1',[renewed[0]])).rows[0].binding,reworded);
    assert.equal(Number((await stores.control.query("SELECT count(*) FROM workflow_registry WHERE family='memory_review' AND job_id=$1",['interpret:'+renewed[0]])).rows[0].count),1);

    // Sweeps keep their place across epochs that change nothing they check, and start over after any other.
    const epoch=async(reason:string|null)=>{
      const next=Number((await stores.control.query('UPDATE guard_state SET epoch=epoch+1 WHERE singleton RETURNING epoch')).rows[0].epoch);
      if(reason)await stores.control.query('INSERT INTO guard_quiet_epochs(generation,epoch,reason) VALUES($1,$2,$3)',[start.generation,next,reason]);
      return {...start,epoch:next};
    };
    const owner=await epoch(null);
    for(const family of ['honcho','memory_review'] as const) {
      const row=await sweepRow(stores.control,owner,family);
      assert.deepEqual([row.stage,Number(row.source_after_sequence),row.learned_after],['sources',0,''],'an owner change starts each sweep from the first page');
      await stores.control.query(`UPDATE learning_refresh_sweeps SET source_after_sequence=40,learned_after=$4 WHERE installation_generation=$1 AND guard_epoch=$2 AND family=$3`,
        [owner.generation,owner.epoch,family,'c'.repeat(64)]);
    }
    const afterLearning=await epoch('learning');
    for(const family of ['honcho','memory_review'] as const) {
      const row=await sweepRow(stores.control,afterLearning,family);
      assert.deepEqual([row.stage,Number(row.source_after_sequence),row.learned_after],['sources',40,'c'.repeat(64)],`the ${family} sweep keeps its place across a reworded fact`);
    }
    // A reaction asks for no pass, and both sweeps keep their place across it (ADR-0462).
    const react=await stores.control.connect();
    try{await react.query('BEGIN');assert.equal(await advanceReactionEpoch(react),true);await react.query('COMMIT');}finally{react.release();}
    const afterReaction=await guards.state();
    assert.equal(afterReaction.epoch,afterLearning.epoch+1);
    assert.equal(await refreshes(afterReaction.epoch),0,'a reaction asks for no Honcho sweep and no archive pass');
    for(const family of ['honcho','memory_review'] as const) {
      const row=await sweepRow(stores.control,afterReaction,family);
      assert.deepEqual([row.stage,Number(row.source_after_sequence),row.learned_after],['sources',40,'c'.repeat(64)],`the ${family} sweep keeps its place across a reaction`);
    }
    await stores.control.query(`UPDATE learning_refresh_sweeps SET stage='done' WHERE installation_generation=$1 AND guard_epoch=$2 AND family='honcho'`,[afterReaction.generation,afterReaction.epoch]);
    assert.equal((await sweepRow(stores.control,await epoch('learning'),'honcho')).stage,'done','a finished sweep stays finished across a reworded fact');
    assert.equal((await sweepRow(stores.control,await epoch(null),'honcho')).stage,'sources','any other epoch starts a new sweep');
    // A command that asks again only for what it touches, such as a hide, sweeps Honcho in full and leaves a running archive
    // pass its place; one that was asked for and has not begun is not taken for the one before it (ADR-0462).
    const commands=new OwnerCommands(stores.control),touched=digest(key+':touched');
    const hide=async(name:string)=>{await commands.run({admin:true,scope:null},key+':'+name,{name},async()=>null,{refresh:()=>[touched]});return await guards.state();};
    const place=async(binding:GuardBinding,family:'honcho'|'memory_review')=>{const row=await sweepRow(stores.control,binding,family);return [row.stage,Number(row.source_after_sequence)];};
    const running=await guards.state();
    await sweepRow(stores.control,running,'memory_review');
    await stores.control.query(`UPDATE learning_refresh_sweeps SET source_after_sequence=80 WHERE installation_generation=$1 AND guard_epoch=$2 AND family='memory_review'`,[running.generation,running.epoch]);
    const hidden=await hide('hide');
    assert.deepEqual((await stores.control.query('SELECT family,job_id FROM workflow_registry WHERE generation=$1 ORDER BY family',[hidden.epoch])).rows,
      [{family:'honcho',job_id:'refresh'},{family:'memory_review',job_id:'source:'+touched},{family:'preparation',job_id:touched}]);
    await epoch('reaction');
    const again=await hide('hide-again');
    assert.deepEqual(await place(again,'memory_review'),['sources',80],'a hide leaves the archive pass its place');
    assert.deepEqual(await place(again,'honcho'),['sources',0],'and starts the Honcho sweep over');
    await commands.run({admin:true,scope:null},key+':change',{},async()=>null);
    assert.equal(await refreshes((await guards.state()).epoch),2,'any other change asks for both in full');
    assert.deepEqual(await place(await hide('hide-before-it-began'),'memory_review'),['sources',0]);
  } finally {
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false');await stores.close();
  }
});
