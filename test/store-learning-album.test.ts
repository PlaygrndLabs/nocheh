import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type {AssistantPolicy} from '../src/assistant-policy.js';
import {digest,type Envelope} from '../src/archive.js';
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

// ADR-0377: a photo album is learned once, by its lead, with every part; the other parts ask for no learning.
test('a photo album is learned once, by its first part, with the other parts read beside it',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),derived=new DerivedRepository(stores.derived,archive),guards=new GuardRepository(stores,archive);
  const key='album:'+Date.now(),group=String(-Date.now()),space=group+'/topic/17';
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[group]},access=new SourceAccessRepository(stores,archive,guards,()=>policy);
  t.after(installChatsForTest(seededDirectory(()=>policy)));
  const learned=new LearnedMemoryRepository(stores,archive,derived,guards),projects=new ProjectRepository(stores.control),selections=new SelectionRepository(stores,guards);
  const entities=new EntityRepository(stores,access,projects),contexts=new LearningContextRepository(access,guards,learned,selections,projects,entities);
  const detect=async()=>[];
  const call=async(path:string,body:any)=>{
    const scope=/\/scopes\/([^/]+)\/(sessions|status)$/.exec(path);
    if(path.endsWith('/scopes')||scope?.[2]==='sessions')return {};
    if(scope?.[2]==='status')return {backfill_status:{}};
    asked=body.query;return {content:JSON.stringify({interpretations:[]})};
  };
  let asked='';
  const learning=new ContextualLearningRepository(contexts,derived,guards,learned,new MemoryProvenanceRepository(stores,archive,guards,honchoEngine(call)),honchoEngine(call));
  let update=100;const start=1_800_000_000;
  const say=async(extra:object,at:number)=>{
    const u=++update,message={message_id:u,date:start,chat:{id:group,type:'supergroup',title:'Fixture group'},message_thread_id:17,is_topic_message:true,
      from:{id:7,is_bot:false,first_name:'Person 7'},...extra};
    const envelope:Envelope={version:1,key:key+':'+u,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(u),revision:String(u),
      occurred_at:String(start+at*60),text:(extra as any).caption??(extra as any).text??null,payload:{update_id:u,message}};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  const photo=(name:string,extra:object={})=>({media_group_id:'album-'+key,photo:[{file_id:name,file_unique_id:name,width:90,height:90}],...extra});
  try {
    await guards.setMode('on');
    const binding=await guards.state(),workspace=digest(key+':workspace');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true');
    await stores.control.query('INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience) VALUES($1,$2,$3,$4)',[workspace,binding.generation,binding.epoch,space]);
    const session=digest(key+':session');
    await stores.control.query(`INSERT INTO memory_sessions(workspace,key,audience,kind,session_id) VALUES($1,$2,$3,'conversation',$4)`,[workspace,session,space,session]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,audience,source_reference,guard_source_id,prepared_id,content_hash,state,session_id)
      VALUES($1,$2,$3,'{}','fixture','fixture',$4,'done',$5)`,[digest(key+':receipt'),workspace,space,digest('fixture'),session]);

    const before=await say({text:'Here is what shipped today'},10);
    const lead=await say(photo('one',{caption:'Release notes: flags page, admin page, faster search'}),11);
    const second=await say(photo('two'),11),third=await say(photo('three'),11);
    const alone=await say({text:'a message of its own'},12);

    assert.deepEqual((await contexts.albumParts(second,binding)).parts.map(part=>part.id),[lead.id,second.id,third.id],'every part, in Telegram order');
    assert.deepEqual((await contexts.albumParts(alone,binding)).parts,[],'a message outside an album has none');
    assert.equal(await learning.albumFollower(lead,binding),false);
    for(const part of [second,third])assert.equal(await learning.albumFollower(part,binding),true);

    const context=await contexts.prepare(lead,binding,{earlier:true,album:true});
    assert.deepEqual(context.album,[second.id,third.id],'the other parts go with the lead');
    assert.deepEqual(context.earlier,[before.id],'an album part is never an earlier message');
    assert.equal((await contexts.prepare(lead,binding,{earlier:true})).album,undefined,'only Facts learning asks for the album');

    // The other parts ask nothing; the lead asks once, naming every part.
    assert.equal(await learning.request(second,workspace,space),null);
    assert.equal(await learning.request(third,workspace,space),null);
    const job=(await learning.request(lead,workspace,space))!;
    await learning.run(job,detect,{owner:'inngest',epoch:1});
    assert.ok(asked.includes('"album":['+[second.id,third.id].map(id=>JSON.stringify(id)).join(',')+']'),'the question names the other parts');
    assert.ok(asked.includes('as one album'),'and says how to read them');
    assert.equal(Number((await stores.control.query("SELECT count(*) FROM interpretation_jobs WHERE source_reference->>'id'=ANY($1::text[])",
      [[lead.id,second.id,third.id]])).rows[0].count),1,'one learning job for the album');

    // A lead kept out of memory hands the album to the next part.
    await stores.control.query("INSERT INTO learning_consent(event_id,enabled,reason,revision) VALUES($1,false,'owner',1)",[lead.id]);
    const now=await guards.state();
    assert.deepEqual((await contexts.albumParts(third,now)).parts.map(part=>part.id),[second.id,third.id]);
    assert.equal(await learning.albumFollower(second,now),false);
    assert.equal(await learning.albumFollower(third,now),true);
  } finally {
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false');await stores.close();
  }
});
