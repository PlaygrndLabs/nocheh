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

// ADR-0372: Facts learning reads a message with the few people's messages before it in its own chat or topic, as context only.
test('learning reads the earlier messages of its own conversation, briefly, and learns only from the new one',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async t=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),derived=new DerivedRepository(stores.derived,archive),guards=new GuardRepository(stores,archive);
  const key='earlier:'+Date.now(),group=String(-Date.now()),space=group+'/topic/17';
  const policy:AssistantPolicy={enabled:true,owner_id:'42',group_ids:[group]},access=new SourceAccessRepository(stores,archive,guards,()=>policy);
  t.after(installChatsForTest(seededDirectory(()=>policy)));
  const learned=new LearnedMemoryRepository(stores,archive,derived,guards),projects=new ProjectRepository(stores.control),selections=new SelectionRepository(stores,guards);
  const entities=new EntityRepository(stores,access,projects),contexts=new LearningContextRepository(access,guards,learned,selections,projects,entities);
  const detect=async()=>[];
  const authority={owner:'inngest' as const,epoch:1};let response:unknown={interpretations:[]},asked='',notesAsked='';
  const call=async(path:string,body:any)=>{
    const scope=/\/scopes\/([^/]+)\/(sessions|status)$/.exec(path);
    if(path.endsWith('/scopes')||scope?.[2]==='sessions')return {};
    if(scope?.[2]==='status')return {backfill_status:{}};
    if(path.endsWith('/representation')){notesAsked=body.search_query;return {representation:'- an earlier note'};}
    asked=body.query;return {content:JSON.stringify(response)};
  };
  const learning=new ContextualLearningRepository(contexts,derived,guards,learned,new MemoryProvenanceRepository(stores,archive,guards,honchoEngine(call)),honchoEngine(call));
  let update=100;const start=1_800_000_000;
  // Telegram's own time is `at` minutes after start; `id` names the message, so an edit is a new update of the same one.
  const say=async(text:string|null,at:number|null,{topic=17,from=7,id=++update,edit=false,extra={}}:{topic?:number;from?:number;id?:number;edit?:boolean;extra?:object}={})=>{
    const u=++update,message={message_id:id,date:start,chat:{id:group,type:'supergroup',title:'Fixture group'},message_thread_id:topic,is_topic_message:true,
      from:{id:from,is_bot:false,first_name:'Person '+from},...text===null?{}:{text},...extra};
    const payload={update_id:u,[edit?'edited_message':'message']:message};
    const envelope:Envelope={version:1,key:key+':'+u,origin:'live',bot_id:key,kind:'telegram_update',scope:group,source_id:String(id),revision:String(u),
      occurred_at:at===null?null:String(start+at*60),text,payload};
    const reference=(await archive.capture(envelope)).source.reference;await guards.prepare(reference,'fixture',detect);return reference;
  };
  try {
    await guards.setMode('on');
    const binding=await guards.state(),workspace=digest(key+':workspace');
    await stores.control.query('UPDATE memory_engine_connection SET attached=true,verified=true');
    await stores.control.query('INSERT INTO memory_generations(id,installation_generation,guard_epoch,audience) VALUES($1,$2,$3,$4)',[workspace,binding.generation,binding.epoch,space]);
    const session=digest(key+':session');
    await stores.control.query(`INSERT INTO memory_sessions(workspace,key,audience,kind,session_id) VALUES($1,$2,$3,'conversation',$4)`,[workspace,session,space,session]);
    await stores.control.query(`INSERT INTO memory_ingestion_receipts(id,generation,audience,source_reference,guard_source_id,prepared_id,content_hash,state,session_id)
      VALUES($1,$2,$3,'{}','fixture','fixture',$4,'done',$5)`,[digest(key+':receipt'),workspace,space,digest('fixture'),session]);

    const tooOld=await say('from two hours ago',0);
    const asked1=await say('Are you sure this was pushed right?',100,{from:8});
    const otherTopic=await say('in another topic',101,{topic:18});
    const firstWords=await say('These changes are not in it',102,{id:900});
    const edited=await say('These changes are not in it at all',103,{id:900,edit:true});
    const hidden=await say('a message the owner kept out of memory',104);
    await stores.control.query("INSERT INTO learning_consent(event_id,enabled,reason,revision) VALUES($1,false,'owner',1)",[hidden.id]);
    const long=await say('word '.repeat(200),105,{from:9});
    const trigger=await say('Seems it was fine, the page only showed it broken',110);
    const later=await say('a message after it',111);

    const context=await contexts.prepare(trigger,binding,{earlier:true});
    const earlier=context.earlier??[];
    assert.deepEqual(earlier,[asked1.id,edited.id,long.id],'oldest first: same topic, the last hour, one version each, nothing kept out');
    for(const left of [tooOld,otherTopic,firstWords,hidden,later])assert.ok(!context.observations.some(item=>item.source.id===left.id),'not shown: '+left.id);
    const shown=(id:string)=>context.observations.find(item=>item.source.id===id)!.value as any;
    assert.deepEqual(shown(edited.id),{text:'These changes are not in it at all',payload:{edited_message:{from:{id:7,first_name:'Person 7'},text:'These changes are not in it at all'}}},
      'an earlier message keeps only who sent it and its words');
    assert.equal(Array.from(shown(long.id).payload.message.text as string).length,300,'its words are cut short');
    assert.ok(shown(trigger.id).payload.message.chat,'the new message itself is read whole');
    assert.equal((await contexts.prepare(trigger,binding)).earlier,undefined,'only Facts learning asks for them');

    // More than six in the hour: the six just before it.
    const busy:string[]=[];
    for(let i=0;i<8;i++)busy.push((await say('busy '+i,200+i,{topic:19})).id);
    const busyTrigger=await say('and so it goes',209,{topic:19});
    assert.deepEqual((await contexts.prepare(busyTrigger,binding,{earlier:true})).earlier,busy.slice(2));
    // A message without Telegram's own time is read alone.
    assert.equal((await contexts.prepare(await say('no time',null),binding,{earlier:true})).earlier,undefined);
    // A reply names the message it answers, though its payload loses the link; a topic's first message, which every message
    // in a forum topic replies to, is not one.
    const inTopic=(id:number,text:string,from:number)=>({reply_to_message:{message_id:id,date:start,chat:{id:group,type:'supergroup',title:'Fixture group'},
      message_thread_id:17,is_topic_message:true,from:{id:from,is_bot:false,first_name:'Person '+from},text}});
    const root=await say('Planning',298,{id:17});
    const question=await say('Shall we meet Thursday or Friday?',299,{from:8,id:1500,extra:inTopic(17,'Planning',7)});
    const between=await say('lunch was good',300,{from:9,extra:inTopic(17,'Planning',7)});
    const answer=await say('Friday',301,{extra:inTopic(1500,'Shall we meet Thursday or Friday?',8)});
    const replyContext=await contexts.prepare(answer,binding,{earlier:true});
    assert.deepEqual(replyContext.replied_to,[question.id]);
    assert.ok(replyContext.observations.some(item=>item.source.id===question.id));
    assert.ok(!(replyContext.observations.find(item=>item.source.id===answer.id)!.value as any).payload.message.reply_to_message,'the payload still has no reply');
    assert.equal((await contexts.prepare(answer,binding)).replied_to,undefined,'only Facts learning asks for it');
    const plain=await contexts.prepare(between,binding,{earlier:true});
    assert.ok(plain.observations.some(item=>item.source.id===root.id));
    assert.equal(plain.replied_to,undefined,'the topic\'s first message is not a reply target');

    // The question names them, and a Fact resting only on an earlier message is not saved.
    const job=(await learning.request(trigger,workspace,space))!;
    response={interpretations:[{kind:'state',subject:'Pushed branch',text:'The changes were not in the branch.',scope:{kind:'conversation',id:space},
      uncertainty:'supported',conflicts:[],evidence_ids:[edited.id]}]};
    await learning.run(job,detect,authority);
    assert.ok(asked.includes('"earlier":['+[asked1.id,edited.id,long.id].map(id=>JSON.stringify(id)).join(',')+']'),'the question lists the earlier messages');
    assert.ok(asked.includes('Learn nothing from an earlier observation on its own'));
    assert.equal(Number((await stores.derived.query('SELECT count(*) FROM learned_entries WHERE scope_id=$1 AND active_revision IS NOT NULL',[space])).rows[0].count),0,
      'nothing is learned from an earlier message alone');

    // ADR-0380: one model call with the fixed instruction cached; the message's own part names the trigger and citable ids.
    // ADR-0418: the second look is the same reasoner with its own fixed instruction; it is told apart by that.
    const sent:{system:string;user:string}[]=[],checks:{system:string;user:string}[]=[];let model:string|null=JSON.stringify(response),verdicts:unknown=null;
    const single=new ContextualLearningRepository(contexts,derived,guards,learned,new MemoryProvenanceRepository(stores,archive,guards,honchoEngine(call)),
      honchoEngine(call,'',async input=>{
        if(input.system.startsWith('You check what a memory learner')){checks.push(input);return JSON.stringify(verdicts);}
        sent.push(input);return model;
      }));
    asked='';
    const next=await say('The fix is on the staging page now',120);
    const nextJob=(await single.request(next,workspace,space))!;await single.run(nextJob,detect,authority);
    assert.equal(asked,'','Honcho\'s chat is not asked');
    assert.equal(notesAsked,'The fix is on the staging page now','notes are picked by the message\'s own text');
    assert.ok(sent[0]!.system.includes('must cite the triggering observation ID given as trigger_id with the evidence'));
    assert.ok(!sent[0]!.system.includes(next.id),'the fixed part names no message');
    assert.ok(sent[0]!.user.includes('"trigger_id":'+JSON.stringify(next.id)));
    assert.match(sent[0]!.user,/"citable_ids":\[/);assert.match(sent[0]!.user,/"earlier":\[/);
    assert.ok(sent[0]!.user.endsWith('- an earlier note'));
    const saved=async(job:string)=>(await stores.derived.query("SELECT provenance FROM derived_artifacts WHERE operation_id=$1",['learning-result:'+job])).rows[0].provenance.configuration;
    assert.equal((await saved(nextJob)).method,'single_call');
    assert.equal(checks.length,1,'the answer is checked');
    assert.deepEqual((await saved(nextJob)).check,{error:'check_invalid'},'a second look with no verdicts leaves every item in');
    // The second look drops what the message itself is not about; what it dropped stays with the result.
    const after=await say('Second message on the same topic',121);
    const fact=(subject:string,text:string)=>({kind:'state',subject,text,scope:{kind:'conversation',id:space},uncertainty:'supported',conflicts:[],evidence_ids:[after.id]});
    model=JSON.stringify({interpretations:[fact('Staging page','The fix is on the staging page.'),fact('Release day','The fix shipped right after the review.')]});
    verdicts={verdicts:[{item:'interpretations[0]',keep:true,why:'said'},{item:'interpretations[1]',keep:false,why:'order not shown'}]};
    const afterJob=(await single.request(after,workspace,space))!;await single.run(afterJob,detect,authority);
    assert.equal(sent[1]!.system,sent[0]!.system,'every message shares the cached part');
    assert.equal(checks[1]!.system,checks[0]!.system,'and so does the second look');
    assert.ok(checks[1]!.user.startsWith('EVIDENCE\n{"citable_ids":['),'it reads the same evidence');
    assert.ok(!checks[1]!.user.includes('an earlier note'),'but not the memory notes');
    assert.match(checks[1]!.user,/\nITEMS\ninterpretations\[0\]: \{.*\ninterpretations\[1\]: \{/);
    const afterCheck=(await saved(afterJob)).check;
    assert.equal(afterCheck.items,2);assert.deepEqual(afterCheck.dropped.map((d:any)=>[d.item,d.why,d.value.subject]),[['interpretations[1]','order not shown','Release day']]);
    const subjects=(await stores.derived.query(`SELECT e.subject FROM learned_entries e WHERE e.scope_id=$1 AND e.active_revision IS NOT NULL`,[space])).rows.map(r=>r.subject);
    assert.ok(subjects.includes('Staging page')&&!subjects.includes('Release day'),'only the kept item is learned');
    model=JSON.stringify(response);verdicts=null;
    await single.run((await single.request(answer,workspace,space))!,detect,authority);
    assert.ok(sent[2]!.user.includes('"replied_to":['+JSON.stringify(question.id)+']'),'the question names the message replied to');
    assert.ok(sent[2]!.system.includes('replied_to, when present'));
    // A memory model that cannot be asked so: Honcho's chat learns, as before.
    model=null;
    const third=await say('Third message, another provider',122);
    const thirdJob=(await single.request(third,workspace,space))!;await single.run(thirdJob,detect,authority);
    assert.ok(asked.includes('must cite the triggering observation ID '+third.id));
    assert.equal((await saved(thirdJob)).reasoning_level,'low');
  } finally {
    await stores.control.query('UPDATE memory_engine_connection SET attached=false,verified=false');await stores.close();
  }
});
