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
import {SourceRetirementRepository} from '../src/stores/source-retirement.js';

// ADR-0368: the same claim words from another message of the same chat add no revision while its evidence stands.
test('a claim said again in the same chat keeps its revision until its evidence is hidden',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),guards=new GuardRepository(stores,archive);
  const key='claim-revisions:'+Date.now(),group=String(-Date.now());
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[group]};
  const access=new SourceAccessRepository(stores,archive,guards,()=>policy,new SourceRetirementRepository(stores,archive));
  t.after(installChatsForTest(seededDirectory(()=>policy)));
  const learned=new LearnedMemoryRepository(stores,archive,new DerivedRepository(stores.derived,archive),guards),projects=new ProjectRepository(stores.control);
  const entities=new EntityRepository(stores,access,projects),contexts=new LearningContextRepository(access,guards,learned,new SelectionRepository(stores,guards),projects,entities);
  const detect=async()=>[];let update=100;
  const say=async(text:string,topic=17)=>{
    const id=++update,payload={update_id:id,message:{message_id:id,chat:{id:group,type:'supergroup'},message_thread_id:topic,is_topic_message:true,from:{id:7},text}};
    const envelope:Envelope={version:1,key:key+':'+id,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(id),revision:String(id),occurred_at:null,text,payload};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  try {
    await guards.setMode('on');
    const first=await say('I joined the project.'),binding=await guards.state();
    const speaker=(await contexts.prepare(first,binding)).entities.speaker!.id;
    const claim=(evidence:{id:string})=>({subject_id:speaker,predicate:'participates_note',content:'Takes part in the project.',attribution:'inferred' as const,
      uncertainty:'supported' as const,evidence:[evidence as any]});
    const saved=await entities.publishClaim(claim(first),binding,key+':1');
    assert.equal(saved.revision,1);
    const second=await say('Still here on the project.');
    assert.equal((await entities.publishClaim(claim(second),binding,key+':2')).revision,1,'the same words from the same chat add no revision');
    // Another topic of the group reads it while topics share memory (ADR-0379).
    assert.equal((await entities.publishClaim(claim(await say('From the other topic.',18)),binding,key+':2b')).revision,1,'a topic sharing memory reads it already');
    // Another topic is another chat while topics keep their own memory: the claim then rests on where it was said last.
    policy.topic_memory='topic';
    const elsewhere=await say('Also here, in another topic.',18);
    assert.equal((await entities.publishClaim(claim(elsewhere),binding,key+':3')).revision,2,'evidence from another chat is a new revision');
    delete policy.topic_memory;
    // Once what it rests on is hidden, the same words from another message are a new revision again.
    const object=(await stores.archive.query(`SELECT r.object_id FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id WHERE o.event_id=$1`,[elsewhere.id])).rows[0].object_id;
    await stores.control.query(`INSERT INTO source_retirements(object_id,retired,revision,event_id) VALUES($1,true,1,$2)`,[object,elsewhere.id]);
    const third=await say('Back again.');
    assert.equal((await entities.publishClaim(claim(third),binding,key+':4')).revision,3,'hidden evidence is replaced');
  } finally {await stores.close();}
});

// ADR-0379: the same claim words from another group of a project whose groups share memory add no revision, since that
// group already reads the claim; from a group that does not read it, they still do.
test('a claim said again in a group that already reads it keeps its revision',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),guards=new GuardRepository(stores,archive);
  const key='claim-groups:'+Date.now(),first=String(-Date.now()),second=String(-Date.now()-1),third=String(-Date.now()-2);
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[first,second,third]};
  const access=new SourceAccessRepository(stores,archive,guards,()=>policy,new SourceRetirementRepository(stores,archive));
  t.after(installChatsForTest(seededDirectory(()=>policy)));
  const learned=new LearnedMemoryRepository(stores,archive,new DerivedRepository(stores.derived,archive),guards),projects=new ProjectRepository(stores.control);
  const entities=new EntityRepository(stores,access,projects),contexts=new LearningContextRepository(access,guards,learned,new SelectionRepository(stores,guards),projects,entities);
  const detect=async()=>[];let update=100;
  const say=async(group:string,text:string)=>{
    const id=++update,payload={update_id:id,message:{message_id:id,chat:{id:group,type:'supergroup'},from:{id:7},text}};
    const envelope:Envelope={version:1,key:key+':'+id,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(id),revision:String(id),occurred_at:null,text,payload};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  const project=digest(key+':project');
  await stores.control.query("INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'P','','active',1,true)",[project]);
  await stores.control.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) SELECT space,$1,'assigned',1 FROM unnest($2::text[]) space`,[project,[first,second]]);
  try {
    await guards.setMode('on');
    const opening=await say(first,'I joined the project.'),binding=await guards.state();
    const speaker=(await contexts.prepare(opening,binding)).entities.speaker!.id;
    const claim=(evidence:{id:string})=>({subject_id:speaker,predicate:'takes_part',content:'Takes part in the project.',attribution:'inferred' as const,
      uncertainty:'supported' as const,evidence:[evidence as any]});
    assert.equal((await entities.publishClaim(claim(opening),binding,key+':1')).revision,1);
    assert.equal((await entities.publishClaim(claim(await say(second,'Here too.')),binding,key+':2')).revision,1,'a sharing group reads it already');
    assert.equal((await entities.publishClaim(claim(await say(first,'And back.')),binding,key+':3')).revision,1,'back in the first group');
    // A group outside the project does not read it: the claim follows the new evidence, as before.
    assert.equal((await entities.publishClaim(claim(await say(third,'Elsewhere.')),binding,key+':4')).revision,2,'a group that does not read it');
    // Nor does the project's other group once the project stops sharing.
    await stores.control.query('UPDATE projects SET share_chats=false WHERE id=$1',[project]);
    assert.equal((await entities.publishClaim(claim(await say(first,'Again.')),binding,key+':5')).revision,3,'no sharing, another group');
    assert.equal((await entities.publishClaim(claim(await say(second,'Here again.')),binding,key+':6')).revision,4,'no sharing, the other group');
  } finally {await stores.close();}
});
