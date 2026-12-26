import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage} from 'node:http';
import pg from 'pg';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {digest,type Envelope} from '../src/archive.js';
import {reader,turnToken,type Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {DerivedRepository} from '../src/stores/derived.js';
import {GuardRepository} from '../src/stores/guards.js';
import {SelectionRepository} from '../src/stores/selections.js';
import {AttachmentRepository} from '../src/stores/attachments.js';
import {SourceAccessRepository} from '../src/stores/access.js';
import {SourceRepository} from '../src/stores/retrieval.js';
import {ProjectRepository} from '../src/stores/projects.js';
import {observedSource} from '../src/observed-source.js';
import type {AssistantPolicy} from '../src/assistant-policy.js';
import {chatDirectory,installChatsForTest} from '../src/chats.js';
import {GP_GROUP_IDS,NG1,NG1_TG,NG1_TOPIC,NG2,NG2_OLD_TG,NG2_TG,NG_GROUP_IDS,OWNER,fixtureChats,legacyDirectory} from './fixture-groups.js';

test('source-only retrieval keeps derivative links, independent relationship lookup and generation-bound privacy',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),derived=new DerivedRepository(stores.derived,archive);
  const guards=new GuardRepository(stores,archive),selections=new SelectionRepository(stores,guards),root=await mkdtemp(join(tmpdir(),'nocheh-retrieval-'));
  const policy:AssistantPolicy={enabled:true,owner_id:'123',group_ids:['-321','-654'],topic_memory:'topic'};
  const access=new SourceAccessRepository(stores,archive,guards,()=>policy);
  // The chats this test reads, as the seeder makes their rows (ADR-0252).
  const restore=installChatsForTest(legacyDirectory(['-321/topic/77','-321/topic/78','-654'],{owner:'123',served:['-321','-654']}));
  const sources=new SourceRepository(access,new AttachmentRepository(stores,archive,root),selections),owner:Reader={scope:null,admin:true},key='retrieval:'+Date.now();
  const sequence=Date.now();
  const event=(suffix:string,scope:string,message:Record<string,unknown>):Envelope=>({version:1,key:key+suffix,origin:'live',bot_id:'fixture',
    kind:'telegram_update',scope,source_id:String(message.message_id),revision:'1',occurred_at:null,text:String(message.text??''),payload:{message}});
  const principal=async(scope:string,space=scope):Promise<Reader>=>{const binding=await guards.state();return {scope,space,admin:false,generation:binding.generation,guard_epoch:binding.epoch};};
  try {
    await guards.reconcile();await selections.reconcile();await guards.setMode('on');
    const target=(await archive.capture(event(':target','-321',{message_id:sequence+1,chat:{id:-321,type:'group'},text:'Original quillmarsh'}))).source.reference;
    const foreign=(await archive.capture(event(':foreign','-654',{message_id:sequence+2,chat:{id:-654,type:'group'},text:'Foreign hazelwharf'}))).source.reference;
    const reply=(await archive.capture(event(':reply','-321',{message_id:sequence+3,chat:{id:-321,type:'group',title:'Quillmarsh team'},text:'A reply quillmarsh',from:{id:44,username:'alex_quill'},
      reply_to_message:{message_id:sequence+1,chat:{id:-321,type:'group'},text:'embeddedsecret'},external_reply:{message_id:sequence+2,chat:{id:-654},text:'foreignsecret'}}))).source.reference;
    const unknown=(await archive.capture(event(':unknown','-321',{message_id:sequence+4,chat:{id:-321,type:'supergroup',is_forum:true},is_topic_message:true,text:'Unknown membership'}))).source.reference;
    const topic=(await archive.capture(event(':topic','-321',{message_id:sequence+5,chat:{id:-321,type:'supergroup',is_forum:true},message_thread_id:77,text:'Topic quillmarsh'}))).source.reference;
    const generalValue=event(':general','-321',{message_id:sequence+7,chat:{id:-321,type:'supergroup'},text:'General quillmarsh'});
    const legacyGeneral=observedSource(generalValue);legacyGeneral.adapter_version='2';legacyGeneral.metadata={...legacyGeneral.metadata,audience:{chat_id:'-321',topic_state:'unknown'}};
    const general=(await archive.capture({...generalValue,source:legacyGeneral})).source.reference;
    await assert.rejects(sources.read(await principal('-321'),target.id),{code:'guard_preparation_pending'});
    assert.equal((await sources.read(owner,target.id)).event.text,'Original quillmarsh');
    for(const reference of [target,foreign,reply,unknown,topic,general])await guards.prepare(reference,'fixture',async()=>[]);
    const transcript=await derived.record({operation_id:key+':transcript',source:target,kind:'transcript',content:Buffer.from('Derivative silverrush'),producer:'fixture',producer_version:'1',configuration:{}});
    const context=await derived.record({operation_id:key+':context',source:target,kind:'runtime_context',content:Buffer.from('runtime_context silverrush'),producer:'fixture',producer_version:'1',configuration:{}});
    await guards.prepare(transcript,'fixture',async()=>[]);await guards.prepare(context,'fixture',async()=>[]);
    await selections.activate(transcript,null,digest(key+':activate'),'automatic');
    const away=await derived.record({operation_id:key+':away',source:foreign,kind:'transcript',content:Buffer.from('Foreign silverrush'),producer:'fixture',producer_version:'1',configuration:{}});
    await guards.prepare(away,'fixture',async()=>[]);await selections.activate(away,null,digest(key+':activate-away'),'automatic');
    const document=(await archive.capture(event(':document','-321',{message_id:sequence+8,chat:{id:-321,type:'group'},from:{id:45,first_name:'Mira'},caption:'numbers',
      document:{file_id:key+':file',file_unique_id:key+':unique',file_name:'tidewater_q3.budget.xlsx'}}))).source.reference;
    await guards.prepare(document,'fixture',async()=>[]);
    // A message is found by its file too (ADR-0425): the text read from it, never a runtime context, and its file's name.
    assert.deepEqual((await sources.search(owner,'silverrush')).map(row=>row.id).sort(),[target.id,foreign.id].sort());
    const inFile=await sources.search(await principal('-321'),'silverrush');
    assert.deepEqual(inFile.map(row=>row.id),[target.id],'another group\'s file stays apart');
    assert.deepEqual(inFile[0]!.file,{text:'Derivative silverrush',characters:21});
    assert.ok(!('file' in (await sources.search(await principal('-321'),'quillmarsh')).find(row=>row.id===target.id)!),'a hit found by its own text has no file');
    for(const words of ['budget','tidewater xlsx','tidewater_q3.budget.xlsx','Mira budget']) {
      const [hit,...rest]=await sources.search(await principal('-321'),words);
      assert.equal(hit?.id,document.id,words);assert.deepEqual(rest,[]);assert.deepEqual(hit.file,{name:'tidewater_q3.budget.xlsx'});
    }
    assert.deepEqual(await sources.search(await principal('-321'),'runtime_context'),[]);
    assert.equal((await sources.search(owner,'quillmarsh')).find(row=>row.id===target.id)?.transcript_preview,'Derivative silverrush');
    const scoped=await principal('-321'),hits=await sources.search(scoped,'quillmarsh');
    assert.ok(hits.some(row=>row.id===target.id));assert.ok(!hits.some(row=>row.id===topic.id));
    assert.ok(!('transcript_preview' in hits.find(row=>row.id===target.id)!),'scoped search does not expose an unguarded transcript');
    for(const word of ['foreignsecret','embeddedsecret','hazelwharf'])assert.deepEqual(await sources.search(scoped,word),[]);
    const read=await sources.read(scoped,reply.id);
    assert.ok(!JSON.stringify(read).includes('foreignsecret'));assert.ok(!JSON.stringify(read).includes('embeddedsecret'));
    assert.ok(read.relationships.targets.every(r=>r.references.every(ref=>ref.id!==foreign.id)));
    assert.equal(Buffer.from((await sources.read(scoped,target.id)).derived[0]!.content_base64,'base64').toString(),'Derivative silverrush');
    assert.equal((await sources.read(owner,target.id)).derivative_versions,'/v1/sources/'+target.id+'/derivatives');
    await assert.rejects(sources.read(scoped,unknown.id),{code:'source_not_found'});
    await assert.rejects(sources.read(scoped,topic.id),{code:'source_not_found'});
    assert.equal((await sources.read(await principal('-321','-321/topic/77'),topic.id)).event.text,'Topic quillmarsh');
    assert.equal((await sources.read(scoped,general.id)).event.text,'General quillmarsh');
    await assert.rejects(sources.read(await principal('-321','-321/topic/77'),general.id),{code:'source_not_found'});
    assert.ok(!(await sources.search(await principal('-321','-321/topic/77'),'quillmarsh')).some(row=>row.id===general.id));
    // By default every topic of a group shares one memory: General and each topic read one another,
    // while unknown topic membership and other groups stay unavailable.
    policy.topic_memory='group';
    const topical=await principal('-321','-321/topic/78');
    assert.equal((await sources.read(topical,topic.id)).event.text,'Topic quillmarsh');
    assert.equal((await sources.read(topical,general.id)).event.text,'General quillmarsh');
    assert.equal((await sources.read(scoped,topic.id)).event.text,'Topic quillmarsh');
    const shared=(await sources.search(topical,'quillmarsh')).map(row=>row.id);
    for(const [name,id] of Object.entries({target:target.id,topic:topic.id,general:general.id}))assert.ok(shared.includes(id),name);
    await assert.rejects(sources.read(topical,unknown.id),{code:'source_not_found'});
    await assert.rejects(sources.read(topical,foreign.id),{code:'source_not_found'});
    assert.deepEqual(await sources.search(topical,'hazelwharf'),[]);
    policy.topic_memory='topic';
    assert.equal(await access.space(general),'-321');assert.equal(await access.canLearn(general,await guards.state()),true);
    const graph=await sources.graph(owner,'*','',1,reply.id);
    assert.ok(graph.nodes.some(n=>n.id==='collection:*'&&n.kind==='collection'&&n.label==='All private knowledge'));
    assert.ok(graph.edges.some(e=>e.from==='collection:*'&&e.to==='group:-321'&&e.kind==='contains'));
    assert.ok(graph.nodes.some(n=>n.id==='message:'+target.id),'old target resolves outside the graph page');
    assert.ok(graph.edges.some(e=>e.from==='message:'+reply.id&&e.to==='message:'+target.id&&e.kind==='reply_to_source'));
    assert.ok(graph.nodes.some(n=>n.kind==='user'));
    assert.ok(graph.nodes.some(n=>n.kind==='group'&&n.label==='Quillmarsh team'));
    assert.ok(graph.nodes.some(n=>n.kind==='group'&&n.chat_type==='group'));
    assert.ok(graph.nodes.some(n=>n.kind==='user'&&n.label==='@alex_quill'));
    assert.deepEqual([...new Set(graph.nodes.map(n=>n.kind))].sort(),['collection','group','message','user']);
    assert.ok(!graph.nodes.some(n=>n.label==='runtime_context'));
    await assert.rejects(sources.graph(scoped,'-321'),{code:'owner_required'});

    const projects=new ProjectRepository(stores.control),project=await projects.save(owner,{name:key,state:'active',share_chats:false,expected_revision:0,operation_id:key+':project'});
    for(const space of ['-321','-654'])await projects.assign(owner,{space_id:space,mode:'assigned',project_id:project.id,
      expected_revision:(await stores.control.query('SELECT revision FROM project_assignments WHERE space_id=$1',[space])).rows[0]?.revision??0,operation_id:key+space});
    const projectGraph=await sources.graph(owner,'-321','',1,reply.id);
    assert.ok(projectGraph.nodes.some(n=>n.id==='project:'+project.id&&n.kind==='project'));
    assert.ok(projectGraph.edges.some(e=>e.from==='project:'+project.id&&e.to==='group:-321'&&e.kind==='project_context'));
    await assert.rejects(sources.read(await principal('-321'),foreign.id),{code:'source_not_found'},'project membership creates no raw read grant');
    await assert.rejects(sources.read(scoped,target.id),{code:'audience_context_changed'});
    const current=await principal('-321');
    await assert.rejects(sources.read({...current,generation:'00000000-0000-0000-0000-000000000000'},target.id),{code:'audience_context_changed'});
    const token=await sources.audience.turn('synthetic-secret',current,target.id,Date.now()+60000,{kind:'turn',subject:target.id,attempt:1,person:'owner'});
    const parsed=reader({headers:{authorization:'Bearer '+token}} as IncomingMessage,'synthetic-secret');
    assert.equal(parsed.generation,current.generation);assert.equal((await sources.read(parsed,target.id)).id,target.id);
    // A pass that is no one-time key (no person, id or kind) is no pass at all (ADR-0305).
    assert.throws(()=>reader({headers:{authorization:'Bearer '+turnToken('synthetic-secret','-321',Date.now()+60000,target.id,{space:'-321',revision:1})}} as IncomingMessage,'synthetic-secret'),
      {code:'invalid_scope_token'});
    await guards.setMode('off');
    await assert.rejects(sources.read(parsed,target.id),{code:'audience_context_changed'});
    const unprepared=(await archive.capture(event(':off','-321',{message_id:sequence+6,chat:{id:-321,type:'group'},text:'Guard off original'}))).source.reference;
    assert.equal((await sources.read(await principal('-321'),unprepared.id)).event.text,'Guard off original');
    await assert.rejects(sources.read({...await principal('-321'),generation:'00000000-0000-0000-0000-000000000000'},unprepared.id),{code:'audience_context_changed'});
    // One topic of a busy group: the 200 best matches of the whole group hold none of its own, and it is still found.
    for(let index=0;index<205;index++)await archive.capture(event(':busy'+index,'-321',{message_id:sequence+100+index,chat:{id:-321,type:'supergroup',is_forum:true},text:'quillmarsh quillmarsh quillmarsh'}));
    assert.ok(!(await sources.search(owner,'quillmarsh',50)).some(row=>row.id===topic.id));
    assert.deepEqual((await sources.search(owner,'quillmarsh',50,{kind:'',scope:'-321',topic:'77',reply:''})).map(row=>row.id),[topic.id]);
  } finally {restore();await guards.setMode('on');await stores.close();await rm(root,{recursive:true,force:true});}
});

test('a chat first seen after step 2b is read under every Telegram id it has had, and a topic only by its row (ADR-0252)',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive);
  const guards=new GuardRepository(stores,archive),selections=new SelectionRepository(stores,guards),root=await mkdtemp(join(tmpdir(),'nocheh-retrieval-ng-'));
  const policy:AssistantPolicy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:[...GP_GROUP_IDS,...NG_GROUP_IDS],topic_memory:'topic'};
  const access=new SourceAccessRepository(stores,archive,guards,()=>policy);
  const sources=new SourceRepository(access,new AttachmentRepository(stores,archive,root),selections),owner:Reader={scope:null,admin:true},key='retrieval-ng:'+Date.now();
  const restore=installChatsForTest(chatDirectory(fixtureChats(policy.group_ids)));
  const sequence=Date.now();let n=0;
  const capture=async(scope:string,message:Record<string,unknown>)=>{
    const id=sequence+(++n),value:Envelope={version:1,key:key+':'+n,origin:'live',bot_id:'fixture',kind:'telegram_update',scope,source_id:String(id),revision:'1',occurred_at:null,
      text:String(message.text??''),payload:{message:{message_id:id,chat:{id:Number(scope),type:'supergroup'},...message}}};
    const reference=(await archive.capture(value)).source.reference;await guards.prepare(reference,'fixture',async()=>[]);return reference;
  };
  const principal=async(scope:string,space=scope):Promise<Reader>=>{const binding=await guards.state();return {scope,space,admin:false,generation:binding.generation,guard_epoch:binding.epoch};};
  try {
    await guards.reconcile();await selections.reconcile();await guards.setMode('on');
    // NG2 before and after Telegram upgraded it: one chat, two Telegram ids.
    const before=await capture(NG2_OLD_TG,{text:'Before the upgrade amberfjord'}),after=await capture(NG2_TG,{text:'After the upgrade amberfjord'});
    // NG1, a forum: its General chat and its topic 7, which has a row, and topic 8, which has none.
    const general=await capture(NG1_TG,{chat:{id:Number(NG1_TG),type:'supergroup',is_forum:true},text:'General cobaltmere'});
    const topic=await capture(NG1_TG,{chat:{id:Number(NG1_TG),type:'supergroup',is_forum:true},message_thread_id:7,is_topic_message:true,text:'Topic cobaltmere'});
    const unrowed=await capture(NG1_TG,{chat:{id:Number(NG1_TG),type:'supergroup',is_forum:true},message_thread_id:8,is_topic_message:true,text:'Unrowed cobaltmere'});
    // The owner pages NG2 by its Nocheh id and gets both, the message from before the upgrade included.
    const page=await sources.page(owner,{chat:NG2,from:'',to:'',after:'',count:50});
    assert.deepEqual(page.items.map((item:any)=>item.source).sort(),['nocheh:event:'+before.id,'nocheh:event:'+after.id].sort());
    assert.equal((await sources.size(owner,{chat:NG2,from:'',to:''})).records,2);
    // A turn in NG2 reads both originals; their Telegram ids are not chats a turn can name.
    const ng2=await principal(NG2);
    for(const reference of [before,after])assert.equal((await sources.read(ng2,reference.id)).id,reference.id);
    assert.deepEqual((await sources.search(ng2,'amberfjord')).map(row=>row.id).sort(),[before.id,after.id].sort());
    assert.deepEqual(await sources.search(ng2,'cobaltmere'),[],'another group stays apart');
    await assert.rejects(sources.page(ng2,{chat:NG1,from:'',to:'',after:'',count:50}),{code:'conversation_not_permitted'});
    // Persian spellings of one word find each other: the hamza mark of "جلسهٔ", Arabic ي and ك, and Persian digits.
    const meeting=await capture(NG2_TG,{text:'اصلاح زمان: جلسهٔ پروژهٔ «سپهر» ساعت ۱۸ است.'}),book=await capture(NG2_TG,{text:'كتاب علي رسید'});
    for(const reader of [owner,ng2]) {
      for(const words of ['سپهر جلسه','جلسهٔ سپهر','سپهر 18','سپهر ۱۸'])assert.deepEqual((await sources.search(reader,words)).map(row=>row.id),[meeting.id],words);
      assert.deepEqual((await sources.search(reader,'کتاب علی')).map(row=>row.id),[book.id]);
      assert.deepEqual(await sources.search(reader,'سپهر جلسات'),[],'every word must still match');
    }
    // A sender's name counts as words of their own message in an agent's search, and the turn's own question is left out.
    const asked=await capture(NG2_TG,{from:{id:4401,first_name:'Sara',username:'sara_lumen'},text:'remind me in 3 minutes to check the logo.'});
    const question=await capture(OWNER,{chat:{id:Number(OWNER),type:'private'},from:{id:Number(OWNER),first_name:'Owner'},text:'What did Sara ask you to remind her about?'});
    const ownerTurn:Reader={...await principal(OWNER),scope:null,turnEvent:question.id};
    for(const words of ['Sara remind','sara_lumen logo','remind logo'])assert.deepEqual((await sources.search(ownerTurn,words)).map(row=>row.id),[asked.id],words);
    assert.deepEqual((await sources.search(ng2,'Sara logo')).map(row=>row.id),[asked.id]);
    assert.deepEqual(await sources.search(ownerTurn,'Sara banana'),[],'every word must still match');
    assert.deepEqual(await sources.search(ownerTurn,'Owner remind'),[],'the turn\'s own question is no hit');
    const {turnEvent:_,...anyReader}=ownerTurn;
    assert.deepEqual((await sources.search(anyReader,'Sara remind')).map(row=>row.id).sort(),[asked.id,question.id].sort());
    // Topics keep their own memory here: topic 7 by its row; topic 8 has no row, so nothing reads it.
    assert.equal((await sources.read(await principal(NG1,NG1_TOPIC),topic.id)).event.text,'Topic cobaltmere');
    await assert.rejects(sources.read(await principal(NG1,NG1_TOPIC),general.id),{code:'source_not_found'});
    assert.equal((await sources.read(await principal(NG1),general.id)).event.text,'General cobaltmere');
    for(const space of [NG1,NG1_TOPIC])await assert.rejects(sources.read(await principal(NG1,space),unrowed.id),{code:'source_not_found'},space);
    assert.equal(await access.space(unrowed),null,'a topic with no row is no space');
    assert.equal(await access.space(topic),NG1_TOPIC);assert.equal(await access.space(before),NG2);
    // A Telegram id with no chats row at all: no seeded fixture fills it in, so this is the real miss. It is no chat,
    // and a turn that names it, by its Telegram id or as itself, reads nothing of it (fails closed).
    const stray='-1003000000001',lost=await capture(stray,{text:'Stray driftmoor'});
    assert.equal(await access.space(lost),null,'an id with no row is no space');
    const strayReader=await principal(stray);
    await assert.rejects(sources.read(strayReader,lost.id),{code:'source_not_found'});
    assert.deepEqual(await sources.search(strayReader,'driftmoor'),[]);
    assert.deepEqual((await sources.page(strayReader,{chat:stray,from:'',to:'',after:'',count:50})).items,[]);
    assert.equal((await sources.size(strayReader,{chat:stray,from:'',to:''})).records,0);
    assert.deepEqual(await sources.search(ng2,'driftmoor'),[],'nor does any chat that has a row');
  } finally {restore();await guards.setMode('on');await stores.close();await rm(root,{recursive:true,force:true});}
});
