import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type {AssistantPolicy} from '../src/assistant-policy.js';
import {canonical,digest,type Envelope} from '../src/archive.js';
import {initializeStoreDatabases,connectStores} from '../src/stores/connections.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {DerivedRepository} from '../src/stores/derived.js';
import {GuardRepository} from '../src/stores/guards.js';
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

// ADR-0358: a message that says again what memory already holds adds no new Fact or People claim.
test('a repeated message adds no new fact or people claim, and a change still lands',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),derived=new DerivedRepository(stores.derived,archive),guards=new GuardRepository(stores,archive);
  const key='repeats:'+Date.now(),group=String(-Date.now()),space=group+'/topic/17';
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[group]},access=new SourceAccessRepository(stores,archive,guards,()=>policy);
  t.after(installChatsForTest(seededDirectory(()=>policy)));
  const learned=new LearnedMemoryRepository(stores,archive,derived,guards),projects=new ProjectRepository(stores.control),selections=new SelectionRepository(stores,guards);
  const entities=new EntityRepository(stores,access,projects),contexts=new LearningContextRepository(access,guards,learned,selections,projects,entities);
  const detect=async()=>[];
  const authority={owner:'inngest' as const,epoch:1};let calls=0,response:unknown,asked='';
  const call=async(path:string,body:any)=>{
    const scope=/\/scopes\/([^/]+)\/(sessions|status)$/.exec(path);
    if(path.endsWith('/scopes')||scope?.[2]==='sessions')return {};
    if(scope?.[2]==='status')return {backfill_status:{}};
    calls++;asked=body.query;return {content:JSON.stringify(response)};
  };
  const learning=new ContextualLearningRepository(contexts,derived,guards,learned,new MemoryProvenanceRepository(stores,archive,guards,honchoEngine(call)),honchoEngine(call));
  let update=100;
  const say=async(text:string,topic=17)=>{
    const id=++update,payload={update_id:id,message:{message_id:id,chat:{id:group,type:'supergroup'},message_thread_id:topic,is_topic_message:true,from:{id:7},text}};
    const envelope:Envelope={version:1,key:key+':'+id,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(id),revision:String(id),occurred_at:null,text,payload};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  const rule='Please post every review in the review thread.';
  const fact=(source:{id:string},subject:string,text:string,conflicts:string[]=[])=>({kind:'convention',subject,text,scope:{kind:'conversation',id:space},
    uncertainty:'explicit',quote:{source_id:source.id,text:'post every review in the review thread'},conflicts,evidence_ids:[source.id]});
  const facts=async()=>Number((await stores.derived.query("SELECT count(*) FROM learned_entries WHERE scope_id=$1 AND active_revision IS NOT NULL",[space])).rows[0].count);
  const claims=async(subject:string)=>(await stores.derived.query(`SELECT e.id,e.predicate,e.active_revision,v.content FROM entity_claims e
    JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision WHERE e.subject_entity_id=$1 AND e.predicate NOT IN ('participates','contextual') ORDER BY e.created_at,e.id`,[subject])).rows;
  try {
    await guards.setMode('on');
    const binding=await guards.state(),workspace=digest(key+':workspace');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true');
    await stores.control.query('INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience) VALUES($1,$2,$3,$4)',[workspace,binding.generation,binding.epoch,space]);
    const session=digest(key+':session');
    await stores.control.query(`INSERT INTO memory_sessions(workspace,key,audience,kind,session_id) VALUES($1,$2,$3,'conversation',$4)`,[workspace,session,space,session]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,audience,source_reference,guard_source_id,prepared_id,content_hash,state,session_id)
      VALUES($1,$2,$3,'{}','fixture','fixture',$4,'done',$5)`,[digest(key+':receipt'),workspace,space,digest('fixture'),session]);

    // The same sentence posted twice, both learned before either was finished: neither context lists the other's fact.
    const first=await say(rule),second=await say(rule);
    const speaker=(await contexts.prepare(first,binding)).entities.speaker!.id;
    const firstJob=(await learning.request(first,workspace,space))!,secondJob=(await learning.request(second,workspace,space))!;
    response={interpretations:[fact(first,'Review posts','Reviews go in the review thread.')],
      entity_claims:[{subject_id:speaker,predicate:'wants_reviews_in_thread',content:'Wants every review posted in the review thread.',attribution:'direct',uncertainty:'explicit',evidence_ids:[first.id]}]};
    const kept=(await learning.run(firstJob,detect,authority))[0]!;
    assert.equal(await facts(),1);assert.equal((await claims(speaker)).length,1);
    // The repeat restates it in other words under the same subject, and the claim word for word under another label.
    response={interpretations:[fact(second,'review posts','All reviews belong in the review thread.')],
      entity_claims:[{subject_id:speaker,predicate:'asks_for_thread_reviews',content:'wants every review posted in the review thread',attribution:'direct',uncertainty:'explicit',evidence_ids:[second.id]}]};
    assert.deepEqual(await learning.run(secondJob,detect,authority),[kept],'the repeat points at the fact it repeats');
    assert.equal(await facts(),1,'a repeat under the same subject adds no fact');
    assert.deepEqual((await claims(speaker)).map(row=>row.predicate),['wants_reviews_in_thread'],'a word-for-word claim under another label is not saved again');
    assert.deepEqual(await guards.state(),binding,'skipping a repeat starts no memory refresh');

    // A third post sees the fact among its rules and the claim among the saved claims, which never make it learn again.
    const third=await say(rule),context=await contexts.prepare(third,binding);
    assert.deepEqual(context.rule_ids,[kept]);
    assert.deepEqual(context.entities.claims,[{subject_id:speaker,predicate:'wants_reviews_in_thread',content:'Wants every review posted in the review thread.'}]);
    const firstAgain=await learning.request(first,workspace,space);
    assert.equal(firstAgain,firstJob,'a finished message does not learn again because a claim was saved since');
    // The model is told what is saved; when it changes one it reuses that claim's predicate, which revises it in place.
    response={interpretations:[],entity_claims:[{subject_id:speaker,predicate:'wants_reviews_in_thread',content:'Now wants reviews posted in the main chat.',
      attribution:'direct',uncertainty:'explicit',evidence_ids:[third.id]}]};
    await learning.run((await learning.request(third,workspace,space))!,detect,authority);
    assert.ok(asked.includes('"claims":[{"content":"Wants every review posted in the review thread."'),'the query lists the saved claim');
    assert.ok(asked.includes('leave out an interpretation that a rule below already says'));
    assert.deepEqual((await claims(speaker)).map(row=>[row.predicate,row.active_revision,row.content]),[['wants_reviews_in_thread',2,'Now wants reviews posted in the main chat.']]);

    // A change the model marks as conflicting with the rule is still saved, beside it.
    const changed=await say('From today please post every review in the review thread and tag the owner.');
    const changedContext=await contexts.prepare(changed,await guards.state());assert.deepEqual(changedContext.rule_ids,[kept]);
    response={interpretations:[{...fact(changed,'Review posts','Reviews go in the review thread and tag the owner.',[kept])}]};
    const added=(await learning.run((await learning.request(changed,workspace,space))!,detect,authority))[0];
    assert.notEqual(added,kept);assert.equal(await facts(),2,'a change cited as a conflict is saved');
    assert.equal(calls,4);

    // What this chat can no longer read never swallows a new fact or claim (another topic, once topics keep their own memory).
    policy.topic_memory='topic';
    const elsewhere=await say('Somewhere else: post every review in the review thread.',18);
    await entities.publishClaim({subject_id:speaker,predicate:'other_topic_rule',content:'Asks for a weekly summary.',attribution:'direct',uncertainty:'explicit',evidence:[elsewhere]},
      await guards.state(),key+':other-topic');
    const local=await say(rule);
    const localContext=await contexts.prepare(local,await guards.state());
    assert.ok(!localContext.entities.claims!.some(claim=>claim.predicate==='other_topic_rule'),'a claim this chat cannot read is not shown');
    response={interpretations:[],entity_claims:[{subject_id:speaker,predicate:'weekly_summary',content:'Asks for a weekly summary.',attribution:'direct',uncertainty:'explicit',evidence_ids:[local.id]}]};
    await learning.run((await learning.request(local,workspace,space))!,detect,authority);
    assert.deepEqual((await claims(speaker)).map(row=>row.predicate).sort(),['other_topic_rule','wants_reviews_in_thread','weekly_summary'],
      'a claim matching only one this chat cannot read is saved');
    delete policy.topic_memory;
    assert.equal(canonical(await facts()),'2');
  } finally {
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false');await stores.close();
  }
});
