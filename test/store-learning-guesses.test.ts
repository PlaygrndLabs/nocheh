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

// ADR-0366: learning sees the chat's saved guesses, one chat learns one message at a time, and a claim never writes over
// a saved claim its learning was not shown.
test('learning sees saved guesses and never writes over a claim it was not shown',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),derived=new DerivedRepository(stores.derived,archive),guards=new GuardRepository(stores,archive);
  const key='guesses:'+Date.now(),group=String(-Date.now()),space=group+'/topic/17';
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[group]},access=new SourceAccessRepository(stores,archive,guards,()=>policy);
  t.after(installChatsForTest(seededDirectory(()=>policy)));
  const learned=new LearnedMemoryRepository(stores,archive,derived,guards),projects=new ProjectRepository(stores.control),selections=new SelectionRepository(stores,guards);
  const entities=new EntityRepository(stores,access,projects),contexts=new LearningContextRepository(access,guards,learned,selections,projects,entities);
  const detect=async()=>[];
  const authority={owner:'inngest' as const,epoch:1};let response:unknown,asked='';
  const call=async(path:string,body:any)=>{
    const scope=/\/scopes\/([^/]+)\/(sessions|status)$/.exec(path);
    if(path.endsWith('/scopes')||scope?.[2]==='sessions')return {};
    if(scope?.[2]==='status')return {backfill_status:{}};
    asked=body.query;return {content:JSON.stringify(response)};
  };
  const learning=new ContextualLearningRepository(contexts,derived,guards,learned,new MemoryProvenanceRepository(stores,archive,guards,honchoEngine(call)),honchoEngine(call));
  let update=100;
  const say=async(text:string,topic=17)=>{
    const id=++update,payload={update_id:id,message:{message_id:id,chat:{id:group,type:'supergroup'},message_thread_id:topic,is_topic_message:true,from:{id:7},text}};
    const envelope:Envelope={version:1,key:key+':'+id,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(id),revision:String(id),occurred_at:null,text,payload};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  const guess=(source:{id:string},kind:string,subject:string,text:string)=>({kind,subject,text,scope:{kind:'conversation',id:space},
    uncertainty:'supported',conflicts:[],evidence_ids:[source.id]});
  const facts=async()=>(await stores.derived.query(`SELECT e.subject,e.active_revision,convert_from(d.content,'UTF8') AS text FROM learned_entries e
    JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision JOIN derived_artifacts d ON d.id=v.derived_id
    WHERE e.scope_id=$1 AND NOT v.retired ORDER BY e.subject`,[space])).rows.map(row=>[row.subject,row.active_revision,row.text]);
  const claims=async(subject:string)=>(await stores.derived.query(`SELECT e.predicate,v.content FROM entity_claims e
    JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision WHERE e.subject_entity_id=$1 AND e.predicate NOT IN ('participates','contextual')
    ORDER BY v.content`,[subject])).rows.map(row=>[row.predicate,row.content]);
  try {
    await guards.setMode('on');
    const binding=await guards.state(),workspace=digest(key+':workspace');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true');
    await stores.control.query('INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience) VALUES($1,$2,$3,$4)',[workspace,binding.generation,binding.epoch,space]);
    const session=digest(key+':session');
    await stores.control.query(`INSERT INTO memory_sessions(workspace,key,audience,kind,session_id) VALUES($1,$2,$3,'conversation',$4)`,[workspace,session,space,session]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,audience,source_reference,guard_source_id,prepared_id,content_hash,state,session_id)
      VALUES($1,$2,$3,'{}','fixture','fixture',$4,'done',$5)`,[digest(key+':receipt'),workspace,space,digest('fixture'),session]);

    // A guess is never a rule, but the next question in the chat lists it, with its kind and subject.
    const first=await say('Is the change only on the dashboard?');
    response={interpretations:[guess(first,'state','Scope check','Asked whether the change is only on the dashboard.')]};
    await learning.run((await learning.request(first,workspace,space))!,detect,authority);
    const second=await say('Only the dashboard, right?');
    const job=(await learning.request(second,workspace,space))!;
    assert.deepEqual((await contexts.prepare(second,await guards.state())).rule_ids,[],'a guess is not a rule');

    // While another message of the chat is learning, this one waits its turn.
    const holder=await stores.control.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(hashtextextended($1,803356))',['learning-chat:'+workspace+':'+space]);
      await assert.rejects(learning.run(job,detect,authority),(error:any)=>error.code==='learning_job_busy');
    } finally {await holder.query('SELECT pg_advisory_unlock_all()');holder.release();}

    // The model restates it under the same subject in other case: the saved guess is revised, not repeated.
    response={interpretations:[guess(second,'state','scope check','Asked again whether the change is only on the dashboard.')]};
    await learning.run(job,detect,authority);
    assert.ok(asked.includes('"facts":[{"kind":"state","subject":"Scope check","text":"Asked whether the change is only on the dashboard."}]'),'the question lists the saved guess');
    assert.ok(asked.includes('entities.facts, when present'));
    assert.deepEqual(await facts(),[['Scope check',2,'Asked again whether the change is only on the dashboard.']]);

    // A claim another topic holds, which this topic cannot read, is never written over: the new one stands beside it.
    policy.topic_memory='topic';
    const speaker=(await contexts.prepare(second,await guards.state())).entities.speaker!.id;
    const elsewhere=await say('Our app is the build app.',18);
    await entities.publishClaim({subject_id:speaker,predicate:'has_app',content:'Uses the build app.',attribution:'direct',uncertainty:'explicit',evidence:[elsewhere]},
      await guards.state(),key+':other-topic');
    const local=await say('Our app here is the deploy app.');
    response={interpretations:[],entity_claims:[{subject_id:speaker,predicate:'has_app',content:'Uses the deploy app.',attribution:'direct',uncertainty:'explicit',evidence_ids:[local.id]}]};
    await learning.run((await learning.request(local,workspace,space))!,detect,authority);
    assert.deepEqual(await claims(speaker),[['has_app','Uses the build app.'],['has_app','Uses the deploy app.']],'an unseen claim is kept, the new one beside it');
    // A claim this topic was shown is revised in place, as before.
    const changed=await say('Our app here is now the release app.');
    response={interpretations:[],entity_claims:[{subject_id:speaker,predicate:'has_app',content:'Uses the release app.',attribution:'direct',uncertainty:'explicit',evidence_ids:[changed.id]}]};
    await learning.run((await learning.request(changed,workspace,space))!,detect,authority);
    assert.deepEqual(await claims(speaker),[['has_app','Uses the build app.'],['has_app','Uses the release app.']]);
    delete policy.topic_memory;

    // A subject with many claims: those resting on the message learned are listed first, and claims saved after the
    // question was prepared are listed too, as they are when it is asked (ADR-0372).
    const photo=await say('A photo of the release board.');
    await entities.publishClaim({subject_id:speaker,predicate:'shared_board_photo',content:'Shared a photo of the release board.',attribution:'direct',
      uncertainty:'supported',evidence:[photo]},await guards.state(),key+':photo');
    for(let index=0;index<32;index++) {
      const other=await say('Note number '+index);
      await entities.publishClaim({subject_id:speaker,predicate:'note_'+index,content:'Wrote note '+index+'.',attribution:'direct',uncertainty:'supported',evidence:[other]},
        await guards.state(),key+':note:'+index);
    }
    const reply=await say('About that board photo.');
    const prepared=await contexts.prepare(reply,await guards.state());
    assert.ok(!prepared.entities.claims!.some(claim=>claim.predicate==='shared_board_photo'),'the newest 30 claims leave the older one out');
    const listed=await contexts.claimsNow({...prepared,observations:prepared.observations.map(item=>({...item,source:photo}))},await guards.state());
    assert.equal(listed[0]!.predicate,'shared_board_photo','a claim resting on the message learned comes first');
    const replyJob=(await learning.request(reply,workspace,space))!;
    await entities.publishClaim({subject_id:speaker,predicate:'later_note',content:'Saved after the question was prepared.',attribution:'direct',
      uncertainty:'supported',evidence:[await say('A later note.')]},await guards.state(),key+':later');
    response={interpretations:[],entity_claims:[]};
    await learning.run(replyJob,detect,authority);
    assert.ok(asked.includes('Saved after the question was prepared.'),'a claim saved since the question was prepared is listed');

    // A chat with many newer guesses: the guess resting on the message learned again is still listed, first (ADR-0379).
    for(let index=0;index<31;index++) {
      const other=await say('Status update '+index);
      response={interpretations:[guess(other,'state','Status '+index,'Gave status update '+index+'.')]};
      await learning.run((await learning.request(other,workspace,space))!,detect,authority);
    }
    const again=await contexts.prepare(second,await guards.state());
    const newest=await contexts.savedFacts({...again,observations:[]},await guards.state());
    assert.equal(newest.length,30);assert.ok(!newest.some(fact=>fact.subject==='Scope check'),'the newest 30 guesses leave the older one out');
    assert.equal((await contexts.savedFacts(again,await guards.state()))[0]!.subject,'Scope check','a guess resting on the message learned comes first');
  } finally {
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false');await stores.close();
  }
});
