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
import {SourceRetirementRepository} from '../src/stores/source-retirement.js';

// ADR-0363: an edit replaces the Facts its message's earlier text gave; it never leaves the old Fact beside a new one.
test('an edited message replaces its own earlier facts instead of adding another',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),derived=new DerivedRepository(stores.derived,archive),guards=new GuardRepository(stores,archive);
  const key='edits:'+Date.now(),group=String(-Date.now()),space=group+'/topic/17';
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[group]};
  const access=new SourceAccessRepository(stores,archive,guards,()=>policy,new SourceRetirementRepository(stores,archive));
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
  // A message as first sent, then an edit of it: the same Telegram message, a newer revision.
  const say=async(id:number,text:string,edit=0,extra:Record<string,unknown>={})=>{
    const message={message_id:id,chat:{id:group,type:'supergroup'},message_thread_id:17,is_topic_message:true,from:{id:7},text,...extra,...(edit?{edit_date:edit}:{})};
    const payload={update_id:++update,[edit?'edited_message':'message']:message};
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(id),revision:String(edit||1),
      occurred_at:null,text,payload};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  const fact=(source:{id:string},subject:string,text:string)=>({kind:'convention',subject,text,scope:{kind:'conversation',id:space},
    uncertainty:'explicit',quote:{source_id:source.id,text:'post every review in the'},conflicts:[],evidence_ids:[source.id]});
  const guess=(source:{id:string},kind:string,subject:string,text:string)=>({kind,subject,text,scope:{kind:'conversation',id:space},
    uncertainty:'supported',conflicts:[],evidence_ids:[source.id]});
  const active=async()=>(await stores.derived.query(`SELECT e.subject,convert_from(d.content,'UTF8') AS text FROM learned_entries e
    JOIN learned_versions v ON v.entry_id=e.id AND v.revision=e.active_revision JOIN derived_artifacts d ON d.id=v.derived_id
    WHERE e.scope_id=$1 AND NOT v.retired ORDER BY e.subject`,[space])).rows.map(row=>[row.subject,row.text]);
  try {
    await guards.setMode('on');
    const binding=await guards.state(),workspace=digest(key+':workspace');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true');
    await stores.control.query('INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience) VALUES($1,$2,$3,$4)',[workspace,binding.generation,binding.epoch,space]);
    const session=digest(key+':session');
    await stores.control.query(`INSERT INTO memory_sessions(workspace,key,audience,kind,session_id) VALUES($1,$2,$3,'conversation',$4)`,[workspace,session,space,session]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,audience,source_reference,guard_source_id,prepared_id,content_hash,state,session_id)
      VALUES($1,$2,$3,'{}','fixture','fixture',$4,'done',$5)`,[digest(key+':receipt'),workspace,space,digest('fixture'),session]);

    const other=await say(1,'Standups are at nine.');
    response={interpretations:[guess(other,'meaning','Standup time','Standups are at nine.')]};
    await learning.run((await learning.request(other,workspace,space))!,detect,authority);
    // An edit that changes nothing but its edit time is no revision for memory: nothing to forget or learn again (ADR-0365).
    const retirements=access.retirements!;
    const unchanged=await say(1,'Standups are at nine.',1700000050);
    assert.deepEqual(await retirements.revisions(unchanged.id),[other.id],'an edit with nothing changed is left out');
    // A photo's file_id can change between two updates of the same file: that alone is no change either (ADR-0372).
    const photo=(file:string)=>({photo:[{file_id:file,file_unique_id:'unique-a',width:90,height:90}]});
    const pictured=await say(9,'Board photo',0,photo('first-id'));
    const repeated=await say(9,'Board photo',1700000055,photo('second-id'));
    assert.deepEqual(await retirements.revisions(repeated.id),[pictured.id],'a new file_id for the same file is no edit');
    const replaced=await say(9,'Board photo',1700000056,{photo:[{file_id:'third-id',file_unique_id:'unique-b',width:90,height:90}]});
    assert.deepEqual(await retirements.revisions(replaced.id),[pictured.id,replaced.id],'another file is an edit');
    const moved=await say(1,'Standups are at ten.',1700000060);
    assert.deepEqual(await retirements.revisions(moved.id),[other.id,moved.id],'a real edit after it still counts');
    response={interpretations:[guess(moved,'meaning','Standup time','Standups are at ten.')]};
    await learning.run((await learning.request(moved,workspace,space))!,detect,authority);
    const original=await say(2,'Please post every review in the review thread. Is it only the dashboard?');
    response={interpretations:[fact(original,'Review posts','Reviews go in the review thread.'),
      guess(original,'state','Scope check','Asked whether the work is only the dashboard.'),guess(original,'meaning','Release day','Releases ship on Fridays.')]};
    await learning.run((await learning.request(original,workspace,space))!,detect,authority);
    // Another message revises one of them: from then on it rests on that message, not on the one edited below.
    const later=await say(3,'Releases ship on Thursdays now.');
    response={interpretations:[guess(later,'meaning','Release day','Releases ship on Thursdays.')]};
    await learning.run((await learning.request(later,workspace,space))!,detect,authority);
    assert.deepEqual(await active(),[['Release day','Releases ship on Thursdays.'],['Review posts','Reviews go in the review thread.'],
      ['Scope check','Asked whether the work is only the dashboard.'],['Standup time','Standups are at ten.']]);

    // The same text edited, learned under another kind and subject (as seen on a running install), and a reworded rule:
    // the earlier text's Facts go, the new ones stand, and what other messages hold stays.
    const edited=await say(2,'Please post every review in the main chat. Is it only the dashboard?',1700000100);
    const before=await guards.state();
    response={interpretations:[fact(edited,'Where reviews go','Reviews go in the main chat.'),
      guess(edited,'meaning','Their question about the dashboard','Asked whether the work is limited to the dashboard.')]};
    await learning.run((await learning.request(edited,workspace,space))!,detect,authority);
    assert.deepEqual(await active(),[['Release day','Releases ship on Thursdays.'],['Standup time','Standups are at ten.'],
      ['Their question about the dashboard','Asked whether the work is limited to the dashboard.'],['Where reviews go','Reviews go in the main chat.']],
      'an edit leaves no Fact of its earlier text beside the new one');
    assert.equal((await guards.state()).epoch,before.epoch+1,'the new and retired Facts land in one quiet learning epoch');

    // A second edit under the same subject, case aside, still leaves one Fact for it.
    const again=await say(2,'Please post every review in the main chat, with a link. Is it only the dashboard?',1700000200);
    response={interpretations:[fact(again,'where reviews go','Reviews go in the main chat with a link.'),
      guess(again,'meaning','Their question about the dashboard','Asked whether the work is limited to the dashboard.')]};
    await learning.run((await learning.request(again,workspace,space))!,detect,authority);
    assert.deepEqual(await active(),[['Release day','Releases ship on Thursdays.'],['Standup time','Standups are at ten.'],
      ['Their question about the dashboard','Asked whether the work is limited to the dashboard.'],['where reviews go','Reviews go in the main chat with a link.']]);

    // An owner's correction is the owner's: an edit never retires it. An edit that no longer says anything takes the rest away.
    const corrected=(await stores.derived.query("SELECT id,active_revision FROM learned_entries WHERE scope_id=$1 AND subject='Their question about the dashboard'",[space])).rows[0];
    await learned.correct({admin:true,scope:null} as any,corrected.id,{expected_revision:corrected.active_revision,operation_id:key+':owner',
      text:'Asked whether the work covers only the dashboard.',retired:false},detect);
    const plain=await say(2,'Thanks all.',1700000300);
    response={interpretations:[]};
    await learning.run((await learning.request(plain,workspace,space))!,detect,authority);
    assert.deepEqual(await active(),[['Release day','Releases ship on Thursdays.'],['Standup time','Standups are at ten.'],
      ['Their question about the dashboard','Asked whether the work covers only the dashboard.']]);
  } finally {
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false');await stores.close();
  }
});
