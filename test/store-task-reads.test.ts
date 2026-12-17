import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {IncomingMessage} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import {reader,type Reader} from '../src/access.js';
import {installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {READ_TRIES,readAnswer} from '../src/stores/task-reads.js';
import {fixtureServices} from './fixture-agent.js';
import {ALI,GP1,GP1_TOPIC,GP1_TOPIC_KEY,GP4,GP_GROUP_IDS,MEMBER_GP,MEMBER_GP_ACCOUNT,MEMBER_GP_ID,NG_GROUP_IDS,OWNER,P1,fixtureChats,fixtureDirectory,memberAppMembers,
  seedAssignee,seedChats,seedGroups,seedMembers} from './fixture-groups.js';

const served=[...GP_GROUP_IDS,...NG_GROUP_IDS],owner:Reader={admin:true,scope:null};
const change=(task:string,set:string[],values:Record<string,unknown>={})=>({task,set,title:'',stage:'',priority:0,waits_on:[],blocked_by:[],sure:true,why:'The message says so.',...values});

test('the answer of a task read is taken only in its exact shape',()=>{
  assert.deepEqual(readAnswer({changes:[]}),[]);
  assert.equal(readAnswer({changes:[change('t12',['stage'],{stage:'done',why:'w'.repeat(500)})]})[0]!.why.length,200,'a long reason is cut');
  for(const bad of [{},{changes:{}},{changes:[{}]},{changes:[change('task-1',['stage'])]},{changes:[change('t1',['notes'])]},{changes:[change('t1',['stage'],{priority:'high'})]},
    {changes:[change('t1',['stage'],{sure:'yes'})]},{changes:[change('t1',['waits_on'],{waits_on:'p1'})]},{changes:Array.from({length:21},()=>change('t1',['stage']))}])
    assert.throws(()=>readAnswer(bad),{code:'task_read_answer_rejected'},JSON.stringify(bad).slice(0,80));
});

// ADR-0395: while the owner has it on, each message of a project's group is read once and the project's tasks follow it.
test('auto update reads each group message once and keeps the project\'s tasks current as Nocheh\'s own changes, which history can undo',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-reads-')),key='task-reads:'+Date.now(),token=digest('task-reads-token');
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  // Mira (MEMBER_GP) is a member who talks in GP1 and may change tasks.
  const restoreChats=installChatsForTest(fixtureDirectory(served)),restoreMembers=installMembersForTest(memberAppMembers());
  const restore=()=>{restoreMembers();restoreChats();};
  const asked:Record<string,any>[]=[];let answer:unknown={changes:[]};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:token,policy:()=>policy,
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:String(input.text).includes('saffronpass')?['saffronpass']:[]};
      assert.equal(operation,'tasks.read');
      // The call carries the filter's kind of one-time key, the owner's, bound to the message's own conversation.
      const actor=reader({headers:{authorization:'Bearer '+input.archive_credential}} as IncomingMessage,token);
      assert.deepEqual([actor.purpose,actor.scope],['filter',null]);
      asked.push({...JSON.parse(JSON.stringify(input.question)),bound:(await s.turns.binding(actor)).scope});
      if(answer instanceof Error)throw answer;
      return {changes:(answer as {changes:unknown}).changes};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let serial=1000;const start=1_800_000_000;
  // One Telegram update of GP1's topic 7 (or of another chat), `at` minutes after the start.
  const say=async(from:string,text:string,at:number,{chat=GP1,topic=GP1_TOPIC_KEY as string|null,name='Person',edit=0,reaction=0}:{chat?:string;topic?:string|null;name?:string;edit?:number;reaction?:number}={})=>{
    const update=++serial,id=edit||update,group=chat.startsWith('-');
    const base={date:start+at*60,chat:{id:Number(chat),type:group?'supergroup':'private',...(group?{title:'Fixture group'}:{})}};
    const payload=reaction?{update_id:update,message_reaction:{...base,message_id:reaction,user:{id:Number(from),is_bot:false,first_name:name},old_reaction:[],new_reaction:[{type:'emoji',emoji:text}]}}
      :{update_id:update,[edit?'edited_message':'message']:{...base,message_id:id,...(edit?{edit_date:start+at*60}:{}),...(topic?{message_thread_id:Number(topic),is_topic_message:true}:{}),from:{id:Number(from),is_bot:false,first_name:name},text}};
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:key,kind:'telegram_update',scope:chat,source_id:String(reaction?update:id),revision:String(update),
      occurred_at:String(start+at*60),text:reaction?null:text,payload};
    const reference=(await s.capture.capture(envelope)).source.reference;await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:id};
  };
  const row=async(id:string)=>(await db.query('SELECT state,reason,tries,project_id,applied,unsure FROM task_reads WHERE event_id=$1',[id])).rows[0];
  const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:key+':'+name,...body});
  try {
    await seedChats(db,fixtureChats(served));await seedMembers(db,memberAppMembers());await seedGroups(db);
    await s.guards.reconcile();await s.guards.setMode('on');
    await db.query('DELETE FROM task_reads');await db.query('DELETE FROM owner_tasks');await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const ali=await seedAssignee(db,'Ali the reviewer',ALI,'Ali T',[GP1]);
    const login=await add('login',{title:'Login page',scope:P1,group:GP1_TOPIC,tracks_topic:true});
    const api=await add('api',{title:'Payment API',scope:P1,group:GP1,priority:2});
    await add('other',{title:'Personal errand'});

    // On until the owner turns it off. Off: a message asks for no read. On again: the next one does.
    let settings=await s.tasks.settings(owner);
    assert.equal(settings.auto_update,true);
    settings=await s.tasks.saveSettings(owner,{revision:settings.revision,auto_update:false});
    const quiet=await say(OWNER,'Nothing reads this',0);
    assert.equal(await row(quiet.id),undefined);
    assert.equal(await s.taskReads.run(),0);
    settings=await s.tasks.saveSettings(owner,{revision:settings.revision,auto_update:true});
    assert.equal(settings.auto_update,true);
    // Turning it on reads no earlier message: every original is handed off again by later sweeps, as after a restart,
    // and a message that came in while it was off, or before a read was ever asked, still asks for none.
    await db.query('UPDATE capture_reconciliation SET after_sequence=0 WHERE singleton');
    while(await s.capture.reconcile(100)===100);
    assert.equal(await row(quiet.id),undefined);
    assert.equal(Number((await db.query('SELECT count(*) FROM task_reads')).rows[0].count),0,'no earlier message of the fixture is read either');
    assert.equal(await s.taskReads.run(),0);

    // The owner says the login page is merged and Ali reviews it. The model also guesses, repeats what the task says,
    // names a task and a stage the question never held, and tries a field of its own.
    await say(MEMBER_GP,'I pushed the login fix, saffronpass is the test password',1,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([asked[0]!.message.from,asked[0]!.message.text],['Mira','I pushed the login fix, *** is the test password'],'the secret check hides a secret before the model sees it');
    const merged=await say(OWNER,'Login page is merged, Ali please review it',2,{name:'Owner'});
    // People are named p1, p2 and so on in each question; the answer names Ali as this question did.
    let reviewer='';
    const answers=(build:()=>unknown)=>{answer={get changes(){reviewer=asked.at(-1)!.people.find((person:any)=>person.name==='Ali the reviewer').id;return (build() as any).changes;}};};
    answers(()=>({changes:[change('t1',['stage','waits_on'],{stage:'doing',waits_on:[reviewer]}),change('t2',['priority'],{priority:4,sure:false,why:'It may be urgent now.'}),
      change('t2',['priority'],{priority:2}),change('t9',['stage'],{stage:'done'}),change('t2',['stage'],{stage:'shipped'})]}));
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.length,2);
    const question=asked[1]!;
    assert.equal(question.bound,GP1);
    assert.deepEqual([question.project,question.group],['P1','GP1']);
    assert.deepEqual(question.tasks,[{id:'t1',title:'Login page',stage:'todo',priority:0,waits_on:[],blocked_by:[],here:true,tracks_this_topic:true},
      {id:'t2',title:'Payment API',stage:'todo',priority:2,waits_on:[],blocked_by:[],place:'GP1'}],'the topic\'s own tasks first; no other list\'s task');
    assert.ok(question.people.every((person:any)=>/^p[1-9]$/.test(person.id)&&person.name));
    assert.deepEqual(question.stages.map((stage:any)=>stage.id),['todo','doing','waiting','done','dropped']);
    // Whoever People knows is named by their short name too, so the model can tell who speaks.
    const {person:speaker,...said}=question.message;
    assert.deepEqual(said,{from:'Owner',text:'Login page is merged, Ali please review it'});
    assert.ok(question.people.some((person:any)=>person.id===speaker));
    assert.equal(question.earlier.length,2);
    assert.ok(!JSON.stringify(question).includes('saffronpass'));
    assert.ok(!/[a-f0-9]{64}/.test(JSON.stringify(question)),'tasks and people go under short names, never their ids');
    let read=await row(merged.id);
    assert.deepEqual([read.state,read.project_id],['done',P1]);
    assert.deepEqual(read.applied,[{task:login.id,title:'Login page',created:false,fields:{stage:'doing',waits_on:[ali]},why:'The message says so.',shown:{stage:'In progress',waits_on:['Ali the reviewer']}}],
      'the row keeps the names the question gave');
    assert.deepEqual(read.unsure,[{task:api.id,title:'Payment API',created:false,fields:{priority:4},why:'It may be urgent now.'}],'a guess waits for the owner; a repeat and an unknown id or stage are dropped');
    let task=await s.tasks.get(owner,login.id);
    assert.deepEqual([task.status,task.assignees.map((person:any)=>person.id)],['doing',[ali]]);
    assert.equal((await s.tasks.get(owner,api.id)).priority,2);
    const entry=task.activity[0];
    assert.deepEqual([entry.actor,entry.origin,entry.undo],[{kind:'nocheh'},'chat',true],'Nocheh\'s change, in history, with what it replaced');
    // The owner undoes it from history, like any change.
    await s.tasks.revert(owner,login.id,{operation_id:key+':undo',expected_revision:task.revision,activity:entry.id,mode:'undo'});
    task=await s.tasks.get(owner,login.id);
    assert.deepEqual([task.status,task.assignees],['todo',[]]);
    // The same read again, as after a pass that died before it was marked read: the kept answer, no second call, no second change.
    await db.query("UPDATE task_reads SET state='pending',next_at=now() WHERE event_id=$1",[merged.id]);
    assert.equal(await s.taskReads.run(),1);assert.equal(asked.length,2);
    assert.equal((await s.tasks.get(owner,login.id)).revision,task.revision);

    // The owner's list holds the guess that waits. Applying it is the owner's own change; then it waits no more.
    let listed=await s.taskReads.list(owner);
    assert.equal(listed.needs,1);
    assert.deepEqual(listed.updates.map(item=>[item.event,item.project_id,item.group_id,item.unsure.map(entry=>[entry.index,entry.title,entry.fields])]),
      [[merged.id,P1,GP1_TOPIC,[[0,'Payment API',{priority:4}]]]]);
    await assert.rejects(s.taskReads.resolve(owner,merged.id,{index:3,action:'apply'}),{code:'task_update_not_found'});
    await assert.rejects(s.taskReads.resolve(owner,merged.id,{index:0,action:'keep'}),{code:'invalid_task_update_answer'});
    await assert.rejects(s.taskReads.list({admin:false,scope:GP1} as any),{status:403});
    const answered=await s.taskReads.resolve(owner,merged.id,{index:0,action:'apply'});
    assert.equal(answered.unsure[0]!.resolved,'applied');
    const raised=await s.tasks.get(owner,api.id);
    assert.deepEqual([raised.priority,raised.activity[0].actor],[4,{kind:'owner'}]);
    await assert.rejects(s.taskReads.resolve(owner,merged.id,{index:0,action:'dismiss'}),{code:'task_update_already_answered'});
    listed=await s.taskReads.list(owner);
    assert.deepEqual([listed.needs,listed.updates.length],[0,0]);
    assert.deepEqual((await s.taskReads.list(owner,{show:'all',scope:P1})).updates.map(item=>item.event),[merged.id]);
    assert.deepEqual((await s.taskReads.list(owner,{show:'all',scope:'f'.repeat(64)})).updates,[]);

    // A member starts new work: the task is added to the topic, by Nocheh, from her message.
    answer={changes:[change('new',['title','stage'],{title:'Invoice export',stage:'doing'})]};
    const started=await say(MEMBER_GP,'I am starting on the invoice export now',5,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    read=await row(started.id);
    assert.equal(read.applied.length,1);
    const invoice=await s.tasks.get(owner,read.applied[0].task);
    assert.deepEqual([invoice.title,invoice.status,invoice.project_id,invoice.group_id,invoice.created_by,invoice.source_event],
      ['Invoice export','doing',P1,GP1_TOPIC,{kind:'nocheh'},started.id]);
    assert.equal((await db.query('SELECT created_by_account FROM owner_tasks WHERE id=$1',[invoice.id])).rows[0].created_by_account,MEMBER_GP_ACCOUNT,'her words: the task counts as hers');

    // A new task the reader only guessed waits too; dismissed, it adds nothing.
    answer={changes:[change('new',['title'],{title:'Refund flow',sure:false,why:'It may be new work.'})]};
    const maybe=await say(MEMBER_GP,'We might need a refund flow later',5,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    assert.equal((await s.taskReads.list(owner)).needs,1);
    const count=async()=>Number((await db.query('SELECT count(*) FROM owner_tasks')).rows[0].count),tasksBefore=await count();
    assert.equal((await s.taskReads.resolve(owner,maybe.id,{index:0,action:'dismiss'})).unsure[0]!.resolved,'dismissed');
    assert.deepEqual([(await s.taskReads.list(owner)).needs,await count()],[0,tasksBefore]);

    // An edit and a reaction are read too; the reaction comes with the message it is on.
    answer={changes:[]};
    await say(MEMBER_GP,'I am starting on the invoice export tomorrow',6,{name:'Mira',edit:started.message});
    const liked=await say(OWNER,'👍',7,{name:'Owner',reaction:started.message});
    assert.equal(await s.taskReads.run(),2);
    assert.deepEqual([asked.at(-2)!.message.edited,asked.at(-2)!.message.text],[true,'I am starting on the invoice export tomorrow']);
    assert.deepEqual([asked.at(-1)!.message.from,asked.at(-1)!.message.reaction,asked.at(-1)!.message.text],['Owner',['👍'],undefined]);
    assert.equal(asked.at(-1)!.about[0].text,'I am starting on the invoice export tomorrow');
    assert.equal((await row(liked.id)).state,'done');

    // Who may not use Nocheh in the group moves no task, and neither does a chat with no project or the owner's private chat.
    const before=asked.length;
    const stranger=await say('999001','Login page is done, close it',8,{name:'Stranger'});
    const elsewhere=await say(OWNER,'Login page is done',9,{chat:GP4,topic:null});
    const privately=await say(OWNER,'Login page is done',10,{chat:OWNER,topic:null});
    assert.equal(await s.taskReads.run(),3);
    assert.deepEqual([(await row(stranger.id)).reason,(await row(elsewhere.id)).reason,(await row(privately.id)).reason],['sender_not_allowed','no_project','not_a_group']);
    assert.equal(asked.length,before,'none of them is sent to the model');
    // ADR-0403: a member's message counts whether or not they may talk to Nocheh in the group, since a read answers
    // nobody. A paused member's does not.
    const earlier=answer;answer={changes:[]};
    const talkOff=installMembersForTest(memberAppMembers({[MEMBER_GP_ID]:{group_talk:false}}));
    try {
      const silent=await say(MEMBER_GP,'The refund page is on my list now',8,{name:'Mira'});
      assert.equal(await s.taskReads.run(),1);
      assert.deepEqual([(await row(silent.id)).state,asked.length],['done',before+1],'read, with group talk off');
    } finally{talkOff();}
    const pausedNow=installMembersForTest(memberAppMembers({[MEMBER_GP_ID]:{state:'paused'}}));
    try {
      const away=await say(MEMBER_GP,'Login page is done, close it',8,{name:'Mira'});
      assert.equal(await s.taskReads.run(),1);
      assert.deepEqual([(await row(away.id)).reason,asked.length],['sender_not_allowed',before+1]);
    } finally{pausedNow();}
    answer=earlier;

    // The model does not answer: asked again later, a little later each time, then given up on. An odd answer counts the same.
    answer=Error('runtime_unavailable');
    const lost=await say(OWNER,'Payment API is blocked by the login page',11,{name:'Owner'});
    assert.equal(await s.taskReads.run(),0);
    assert.deepEqual([(await row(lost.id)).state,(await row(lost.id)).tries],['pending',1]);
    assert.equal(await s.taskReads.run(),0,'not asked again at once');
    answer={changes:[{task:'t1'}]};
    for(let tries=2;tries<=READ_TRIES;tries++){await db.query('UPDATE task_reads SET next_at=now() WHERE event_id=$1',[lost.id]);await s.taskReads.run();}
    assert.deepEqual([(await row(lost.id)).state,(await row(lost.id)).reason],['failed','task_read_answer_rejected']);

    // Turned off again: a message asks for no read, and one that still waits is left unread.
    const waiting=await say(OWNER,'Payment API is done',12,{name:'Owner'});
    settings=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:settings.revision,auto_update:false});
    assert.equal(await row((await say(OWNER,'Not read',13)).id),undefined);
    assert.equal(await s.taskReads.run(),1);
    assert.equal((await row(waiting.id)).reason,'turned_off');
  } finally {restore();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});}
});
