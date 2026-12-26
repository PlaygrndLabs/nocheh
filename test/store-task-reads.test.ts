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
import {updateCardId} from '../src/stores/task-update-cards.js';
import {AUTO_TASKS,AUTO_TITLES} from '../src/stores/tasks.js';
import {fixtureServices} from './fixture-agent.js';
import {ALI,GP1,GP1_TOPIC,GP1_TOPIC_KEY,GP4,GP_GROUP_IDS,MEMBER_GP,MEMBER_GP_ACCOUNT,MEMBER_GP_ID,NG_GROUP_IDS,OWNER,P1,fixtureChats,fixtureDirectory,memberAppMembers,
  seedAssignee,seedChats,seedGroups,seedMembers} from './fixture-groups.js';

const served=[...GP_GROUP_IDS,...NG_GROUP_IDS],owner:Reader={admin:true,scope:null};
const change=(task:string,set:string[],values:Record<string,unknown>={})=>({task,set,title:'',stage:'',priority:0,waits_on:[],blocked_by:[],due:'',sure:true,why:'The message says so.',...values});

test('the answer of a task read is taken only in its exact shape',()=>{
  assert.deepEqual(readAnswer({changes:[]}),[]);
  assert.equal(readAnswer({changes:[change('n12',[])]})[0]!.task,'n12','a to-do list item that has no task yet');
  assert.equal(readAnswer({changes:[change('t12',['stage'],{stage:'done',why:'w'.repeat(500)})]})[0]!.why.length,200,'a long reason is cut');
  // ADR-0411: a change may set the day a task is due; an answer kept from before the field existed reads without one.
  assert.equal(readAnswer({changes:[change('t1',['due'],{due:'2031-05-06'})]})[0]!.due,'2031-05-06');
  const {due:_due,...older}=change('t1',['stage'],{stage:'done'});assert.equal(readAnswer({changes:[older]})[0]!.due,'');
  assert.throws(()=>readAnswer({changes:[change('t1',['due'],{due:20310506})]}),{code:'task_read_answer_rejected'});
  // ADR-0530: a change holds the words that tell its work, each with the entry of the question it stands in, and once these were looked up
  // the place where it stands in its message; in a list read it may name the item a listed task stands for. A look gives no words and no
  // title, and an answer kept from before a field existed reads without it.
  const copy={in:'chat.3',says:'Only the PDF'},place={event:'a'.repeat(64),from:4,to:9,hash:'b'.repeat(16)},whole={event:'a'.repeat(64)};
  const told=readAnswer({changes:[change('t1',['words'],{words:[copy,place,whole],item:'n2'})]})[0]!;
  assert.deepEqual([told.words,told.item],[[copy,place,whole],'n2']);
  const {title:_title,...look}=older,looked=readAnswer({changes:[look]})[0]!;assert.deepEqual([looked.title,looked.words,looked.item],['',[],'']);
  // ADR-0465: in a history scan it names the message that shows the change, the last one when it names several; one that
  // names nothing a question held costs the answer nothing.
  assert.deepEqual(['m7','m7, m12','t2','n0',''].map(item=>readAnswer({changes:[change('t1',[],{item})]})[0]!.item),['m7','m12','','','']);
  for(const bad of [{},{changes:{}},{changes:[{}]},{changes:[change('task-1',['stage'])]},{changes:[change('t1',['color'])]},{changes:[change('t1',['stage'],{priority:'high'})]},
    {changes:[change('t1',['notes'])]},{changes:[change('t1',[],{item:7})]},{changes:[change('t1',[],{title:7})]},
    ...['Only the PDF',['Only the PDF'],[{says:'Only the PDF'}],[{...copy,says:' '}],[{...place,to:4}],[{...place,hash:'b'}],[{event:'chat.3'}],Array(21).fill(copy)].map(words=>({changes:[change('t1',['words'],{words})]})),
    {changes:[change('t1',['stage'],{sure:'yes'})]},{changes:[change('t1',['waits_on'],{waits_on:'p1'})]},{changes:Array.from({length:251},()=>change('t1',['stage']))},{changes:[change('n0',[])]},{changes:[change('n100',[])]}])
    assert.throws(()=>readAnswer(bad),{code:'task_read_answer_rejected'},JSON.stringify(bad).slice(0,80));
  // ADR-0476: what a window of a history scan shows holds the changes of several answers, so one out of shape goes alone.
  assert.deepEqual(readAnswer({changes:[change('task-1',['stage']),change('t1',['stage'],{stage:'done'})]},true).map(entry=>entry.task),['t1']);
  assert.throws(()=>readAnswer({changes:{}},true),{code:'task_read_answer_rejected'});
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
  const asked:Record<string,any>[]=[],learned:Record<string,any>[]=[],scanned:Record<string,any>[]=[],looked:Record<string,any>[]=[],notices:Record<string,any>[]=[],pressed:string[]=[],deleted=new Set<string>();let scanAnswer:(question:any)=>unknown[]=()=>[];let answer:unknown={changes:[]},note:unknown='Work moves from build to review; a like on a plan means yes.',changed='';
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:token,policy:()=>policy,
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:String(input.text).includes('saffronpass')?['saffronpass']:[]};
      // An edit finds the message unless the owner deleted it.
      if(operation==='telegram.notice'){notices.push(JSON.parse(JSON.stringify(input)));return input.edit?{state:'done',edited:!deleted.has(String(input.id))}:{state:'done'};}
      if(operation==='telegram.approval'){pressed.push(String(input.text));return {state:'done'};}
      assert.equal(operation,'tasks.read');
      // The call carries the filter's kind of one-time key, the owner's, bound to the message's own conversation.
      const actor=reader({headers:{authorization:'Bearer '+input.archive_credential}} as IncomingMessage,token);
      assert.deepEqual([actor.purpose,actor.scope],['filter',null]);
      if(input.mode==='workflow'){learned.push(JSON.parse(JSON.stringify(input.question)));if(note instanceof Error)throw note;return {note,changed};}
      if(input.mode==='scan'){scanned.push(JSON.parse(JSON.stringify(input.question)));return {changes:scanAnswer(scanned.at(-1)!)};}
      if(input.mode==='look'){looked.push(JSON.parse(JSON.stringify(input.question)));return {changes:[]};}
      asked.push({...JSON.parse(JSON.stringify(input.question)),bound:(await s.turns.binding(actor)).scope});
      if(answer instanceof Error)throw answer;
      return {changes:(answer as {changes:unknown}).changes};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  // Three weeks ahead: what the owner does in this test is older than its messages, and a read still knows the work that was finished.
  let serial=1000;const start=(Math.floor(Date.now()/86400000)+21)*86400+8*3600;
  const when=(minute:number)=>new Date((start+minute*60)*1000).toISOString().slice(0,16).replace('T',' '),day=when(0).slice(0,10);
  // One Telegram update of GP1's topic 7 (or of another chat), `at` minutes after the start. An edit keeps the minute its
  // message was `sent`, as Telegram does. A `rich` one is kept without its words, as each was before ADR-0514.
  const say=async(from:string,text:string,at:number,{chat=GP1,topic=GP1_TOPIC_KEY as string|null,name='Person',edit=0,reaction=0,reply=0,sent=at,checked=true,rich=false}:{chat?:string;topic?:string|null;name?:string;edit?:number;reaction?:number;reply?:number;sent?:number;checked?:boolean;rich?:boolean}={})=>{
    const update=++serial,id=edit||update,group=chat.startsWith('-');
    const base={date:start+sent*60,chat:{id:Number(chat),type:group?'supergroup':'private',...(group?{title:'Fixture group'}:{})}};
    const payload=reaction?{update_id:update,message_reaction:{...base,message_id:reaction,user:{id:Number(from),is_bot:false,first_name:name},old_reaction:[],new_reaction:[{type:'emoji',emoji:text}]}}
      :{update_id:update,[edit?'edited_message':'message']:{...base,message_id:id,...(edit?{edit_date:start+at*60}:{}),...(topic?{message_thread_id:Number(topic),is_topic_message:true}:{}),from:{id:Number(from),is_bot:false,first_name:name},...(rich?{rich_message:{blocks:text.split('\n').map(line=>({type:'paragraph',text:line}))}}:{text}),...(reply?{reply_to_message:{...base,message_id:reply}}:{})}};
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:key,kind:'telegram_update',scope:chat,source_id:String(reaction?update:id),revision:String(update),
      occurred_at:String(start+at*60),text:reaction||rich?null:text,payload};
    const reference=(await s.capture.capture(envelope)).source.reference;if(checked)await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:id};
  };
  const row=async(id:string)=>(await db.query('SELECT state,reason,tries,project_id,applied,unsure FROM task_reads WHERE event_id=$1',[id])).rows[0];
  const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:key+':'+name,...body});
  try {
    await seedChats(db,fixtureChats(served));await seedMembers(db,memberAppMembers());await seedGroups(db);
    await s.guards.reconcile();await s.guards.setMode('on');
    await db.query('DELETE FROM task_reads');await db.query('DELETE FROM owner_tasks');await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const ali=await seedAssignee(db,'Ali the reviewer',ALI,'Ali T',[GP1]);
    const login=await add('login',{title:'Login page',scope:P1,group:GP1_TOPIC,tracks_topic:true});
    const clock=()=>new Date().toISOString().slice(0,16).replace('T',' '),made=[clock()];
    const api=await add('api',{title:'Payment API',scope:P1,group:GP1,priority:2});made.push(clock());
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
    // Turning it on reads no earlier message: after a start every original is handed off again until a full
    // sweep is done (ADR-0482), and a message that came in while it was off, or before a read was ever asked, still asks for none.
    await db.query('UPDATE capture_reconciliation SET after_sequence=0 WHERE singleton');
    for(let round=0;round<2;round++)while(await s.capture.reconcile());
    assert.equal(await row(quiet.id),undefined);
    assert.equal(Number((await db.query('SELECT count(*) FROM task_reads')).rows[0].count),0,'no earlier message of the fixture is read either');
    assert.equal(await s.taskReads.run(),0);
    // A message kept out of memory is still chat a later read is shown, as a group's imported history is (ADR-0441).
    await db.query(`INSERT INTO learning_consent(event_id,enabled,reason,revision) VALUES($1,false,'owner',1)`,[quiet.id]);

    // The owner says the login page is merged and Ali reviews it. The model also guesses, repeats what the task says,
    // names a task and a stage the question never held, and tries a field of its own.
    await say(MEMBER_GP,'I pushed the login fix, saffronpass is the test password',1,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([asked[0]!.message.from,asked[0]!.message.text],['Mira','I pushed the login fix, *** is the test password'],'the secret check hides a secret before the model sees it');
    const merged=await say(OWNER,'Login page is merged, Ali please review it',2,{name:'Owner'});
    // People are named p1, p2 and so on in each question; the answer names Ali as this question did.
    let reviewer='';
    const answers=(build:()=>unknown)=>{answer={get changes(){reviewer=asked.at(-1)!.people.find((person:any)=>person.name==='Ali the reviewer').id;return (build() as any).changes;}};};
    answers(()=>({changes:[change('t1',['stage','waits_on'],{stage:'doing',waits_on:[reviewer]}),change('t2',['priority'],{priority:4,sure:false,why:'It looks as if t2 may be urgent.'}),
      change('t2',['priority'],{priority:2}),change('t9',['stage'],{stage:'done'}),change('t2',['stage'],{stage:'shipped'})]}));
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.length,2);
    const question=asked[1]!;
    assert.equal(question.bound,GP1);
    assert.deepEqual([question.project,question.group],['P1','GP1']);
    const stands=question.tasks.map((entry:any)=>entry.since);
    assert.ok(made.includes(stands[1]),'a task says since when it stands as it does: one a person made, since then (ADR-0468)');
    assert.deepEqual(question.tasks,[{id:'t1',title:'Login page',stage:'todo',priority:0,waits_on:[],blocked_by:[],since:stands[0],here:true,tracks_this_topic:true},
      {id:'t2',title:'Payment API',stage:'todo',priority:2,waits_on:[],blocked_by:[],since:stands[1],place:'GP1'}],'the topic\'s own tasks first; no other list\'s task');
    assert.ok(question.people.every((person:any)=>/^p[1-9]$/.test(person.id)&&person.name));
    assert.deepEqual(question.stages.map((stage:any)=>stage.id),['todo','doing','waiting','done','dropped']);
    // Whoever People knows is named by their short name too, so the model can tell who speaks.
    const {person:speaker,...said}=question.message;
    assert.deepEqual(said,{at:when(2),from:'Owner',text:'Login page is merged, Ali please review it'},'with when it was sent, in the owner\'s time zone');
    assert.ok(question.people.some((person:any)=>person.id===speaker));
    // The chat before the message, oldest first, with who sent each and when, through the secret check (ADR-0438).
    assert.deepEqual(question.chat.map((entry:any)=>[entry.at,entry.from,entry.text]),[[when(0),'Person','Nothing reads this'],
      [when(1),'Mira','I pushed the login fix, *** is the test password']]);
    assert.ok(!JSON.stringify(question).includes('saffronpass'));
    assert.ok(!/[a-f0-9]{64}/.test(JSON.stringify(question)),'tasks and people go under short names, never their ids');
    let read=await row(merged.id);
    assert.deepEqual([read.state,read.project_id],['done',P1]);
    assert.deepEqual(read.applied,[{task:login.id,title:'Login page',created:false,fields:{stage:'doing',waits_on:[ali]},why:'The message says so.',shown:{stage:'In progress',waits_on:['Ali the reviewer']},was:{stage:'To do',waits_on:[]}}],
      'the row keeps the names the question gave, and what the task said before');
    assert.deepEqual(read.unsure,[{task:api.id,title:'Payment API',created:false,fields:{priority:4},why:'It looks as if "Payment API" may be urgent.',was:{priority:2}}],
      'a guess is left out, and calls its task by its title; a repeat and an unknown id or stage are dropped');
    let task=await s.tasks.get(owner,login.id);
    assert.deepEqual([task.status,task.assignees.map((person:any)=>person.id)],['doing',[ali]]);
    assert.equal((await s.tasks.get(owner,api.id)).priority,2);
    const entry=task.activity[0];
    assert.deepEqual([entry.actor,entry.origin,entry.undo],[{kind:'nocheh'},'chat',true],'Nocheh\'s change, in history, with what it replaced');
    // Its history entry names the message it read, who wrote it and where, and the reader's reason (ADR-0433).
    assert.deepEqual([entry.why,entry.message.event,entry.message.by,entry.message.from],['The message says so.',merged.id,'owner',null]);
    assert.equal(typeof entry.message.place,'string');
    // The owner undoes it from history, like any change.
    await s.tasks.revert(owner,login.id,{operation_id:key+':undo',expected_revision:task.revision,activity:entry.id,mode:'undo'});
    task=await s.tasks.get(owner,login.id);
    assert.deepEqual([task.status,task.assignees],['todo',[]]);
    assert.deepEqual([task.activity[0].why,task.activity[0].message],[undefined,undefined],'the owner\'s undo reads no message');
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
    // ADR-0412: a change that waits for a task someone put in the trash is neither shown nor counted; back with the task.
    await db.query('UPDATE owner_tasks SET deleted_at=now() WHERE id=$1',[api.id]);
    assert.deepEqual([(await s.taskReads.list(owner)).needs,(await s.taskReads.list(owner)).updates.length,(await s.taskReads.list(owner,{show:'all'})).updates[0]!.unsure.length],[0,0,0]);
    await db.query('UPDATE owner_tasks SET deleted_at=NULL WHERE id=$1',[api.id]);
    assert.equal((await s.taskReads.list(owner)).needs,1);
    const answered=await s.taskReads.resolve(owner,merged.id,{index:0,action:'apply'});
    assert.equal(answered.unsure[0]!.resolved,'applied');
    const raised=await s.tasks.get(owner,api.id);
    assert.deepEqual([raised.priority,raised.activity[0].actor],[4,{kind:'owner'}]);
    await assert.rejects(s.taskReads.resolve(owner,merged.id,{index:0,action:'dismiss'}),{code:'task_update_already_answered'});
    listed=await s.taskReads.list(owner);
    assert.deepEqual([listed.needs,listed.updates.length],[0,0]);
    assert.deepEqual((await s.taskReads.list(owner,{show:'all',scope:P1})).updates.map(item=>item.event),[merged.id]);
    assert.deepEqual((await s.taskReads.list(owner,{show:'all',scope:'f'.repeat(64)})).updates,[]);

    // A member starts new work: the task is added to the topic, by Nocheh, from her message. A new task has nothing to
    // keep, so a field the reader filled describes it even when "set" leaves it out; one that names nobody is left out.
    answer={changes:[change('new',['title'],{title:'Invoice export',words:[{in:'message',says:'the invoice export'}],stage:'doing',waits_on:['p99']})]};
    const started=await say(MEMBER_GP,'I am starting on the invoice export now',5,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    read=await row(started.id);
    assert.equal(read.applied.length,1);
    const quote=(event:string,from:number,says:string)=>({event,from,to:from+says.length,hash:digest(says).slice(0,16)}),exported=quote(started.id,17,'the invoice export');
    assert.deepEqual(read.applied[0].fields,{title:'Invoice export',stage:'doing',said:[exported]});
    const invoice=await s.tasks.get(owner,read.applied[0].task);
    assert.deepEqual([invoice.title,invoice.status,invoice.project_id,invoice.group_id,invoice.created_by,invoice.source_event],
      ['Invoice export','doing',P1,GP1_TOPIC,{kind:'nocheh'},started.id]);
    assert.equal((await db.query('SELECT created_by_account FROM owner_tasks WHERE id=$1',[invoice.id])).rows[0].created_by_account,MEMBER_GP_ACCOUNT,'her words: the task counts as hers');
    // ADR-0530: a task keeps where the words stand that tell its work, never the words, and a read writes no notes. Each later read is shown
    // them as their message has them now, with who wrote them and when, beside the notes that people write, and may bring a task more.
    const keeps=async(id:string)=>(await db.query('SELECT title,said,notes FROM owner_tasks WHERE id=$1',[id])).rows[0];
    assert.deepEqual(await keeps(invoice.id),{title:'Invoice export',said:[exported],notes:''});
    await s.tasks.update(owner,api.id,{operation_id:key+':api-notes',expected_revision:(await s.tasks.get(owner,api.id)).revision,notes:'Card payments first, wallets later.'});
    answer={get changes(){const shownTasks=asked.at(-1)!.tasks,id=(title:string)=>shownTasks.find((entry:any)=>entry.title===title).id;
      return [change(id('Invoice export'),['title','words'],{title:'Invoice export, only the PDF',words:[{in:'message',says:'Only the PDF for the invoice export'}]}),
        change(id('Payment API'),['words'],{words:[{in:'message',says:'wallets go first for payments'}]})];}};
    const scoped=await say(MEMBER_GP,'Only the PDF for the invoice export, and wallets go first for payments',5,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    const listedWith=Object.fromEntries(asked.at(-1)!.tasks.map((entry:any)=>[entry.title,[entry.said,entry.notes]]));
    assert.deepEqual([listedWith['Invoice export'],listedWith['Payment API'],listedWith['Login page']],
      [[[{at:when(5),from:'Mira',says:'the invoice export'}],undefined],[undefined,'Card payments first, wallets later.'],[undefined,undefined]]);
    // What a read moved says why too, beside since when (ADR-0508), in the form the made-up questions are asked in; what a person moved does not.
    const [moved,byHand]=['Invoice export','Payment API'].map(title=>asked.at(-1)!.tasks.find((entry:any)=>entry.title===title));
    assert.deepEqual(Object.entries(moved).slice(6),[['blocked_by',[]],['since',when(5)],['because','The message says so.'],['here',true]]);
    assert.ok(byHand.since&&!('because' in byHand));
    const [only,first]=[quote(scoped.id,0,'Only the PDF for the invoice export'),quote(scoped.id,41,'wallets go first for payments')];
    assert.deepEqual((await row(scoped.id)).applied.map((entry:any)=>[entry.title,entry.fields]),[['Invoice export',{title:'Invoice export, only the PDF',said:[exported,only]}],['Payment API',{said:[first]}]]);
    assert.deepEqual([await keeps(invoice.id),await keeps(api.id)],[{title:'Invoice export, only the PDF',said:[exported,only],notes:''},{title:'Payment API',said:[first],notes:'Card payments first, wallets later.'}]);
    // The title and the words it was made from are one change, and one Undo takes back both.
    const renamed=await s.tasks.get(owner,invoice.id);
    assert.deepEqual(renamed.activity[0].changes,{title:{from:'Invoice export',to:'Invoice export, only the PDF'},said:true});
    await s.tasks.revert(owner,invoice.id,{operation_id:key+':undo-title',expected_revision:renamed.revision,activity:renamed.activity[0].id,mode:'undo'});
    assert.deepEqual(await keeps(invoice.id),{title:'Invoice export',said:[exported],notes:''});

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
    await say(MEMBER_GP,'I am starting on the invoice export tomorrow',6,{name:'Mira',edit:started.message,sent:5});
    const liked=await say(OWNER,'👍',7,{name:'Owner',reaction:started.message});
    assert.equal(await s.taskReads.run(),2);
    // An edited message says when it was edited, when it was first sent, and what the edit brought (ADR-0506).
    assert.deepEqual([asked.at(-2)!.message.edited,asked.at(-2)!.message.text,asked.at(-2)!.message.at,asked.at(-2)!.message.first_sent],[true,'I am starting on the invoice export {+tomorrow+}',when(6),when(5)]);
    assert.deepEqual([asked.at(-1)!.message.from,asked.at(-1)!.message.reaction,asked.at(-1)!.message.text],['Owner',['👍'],undefined]);
    // That message comes with when it was sent and the task its own read was about, whichever of its versions said so; one
    // the new message answers does too.
    const earlierMessage={at:when(5),from:'Mira',person:asked.at(-1)!.about[0].person,text:'I am starting on the invoice export tomorrow',edited:true,tasks:[asked.at(-1)!.tasks.find((entry:any)=>entry.title==='Invoice export').id]};
    assert.deepEqual(asked.at(-1)!.about,[earlierMessage]);
    assert.equal((await row(liked.id)).state,'done');
    await say(OWNER,'Good, start with the totals',8,{name:'Owner',reply:started.message});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual(asked.at(-1)!.replies_to,[earlierMessage]);
    // ADR-0436: Telegram can send an edit that leaves a message as it was, but for its edit time, its files' ids or the
    // message it quotes. Read again, an old message would pass for a new one: its read changes nothing, asking nobody.
    const asking=asked.length;
    const same=await say(MEMBER_GP,'I am starting on the invoice export tomorrow',8,{name:'Mira',edit:started.message,sent:5});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([(await row(same.id)).state,(await row(same.id)).reason,asked.length],['skipped','edit_unchanged',asking]);
    const reworded=await say(MEMBER_GP,'I am starting on the invoice export on Monday',9,{name:'Mira',edit:started.message,sent:5});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([(await row(reworded.id)).state,asked.at(-1)!.message.text],['done','I am starting on the invoice export {+on Monday+}'],'an edit that changes the words is read');
    // Nocheh cannot say what is new in an edit of a message it never had: that one is read as a new message is.
    const totals=await say(MEMBER_GP,'The totals come first',9,{name:'Mira',edit:900001,sent:3});
    await s.taskReads.run();
    assert.deepEqual([asked.at(-1)!.message.text,asked.at(-1)!.message.edited,asked.at(-1)!.message.at,'first_sent' in asked.at(-1)!.message],['The totals come first',true,when(9),false]);
    // Neither is anything marked when the read of the version before was given up: all of the message is still news.
    await db.query(`UPDATE task_reads SET state='failed' WHERE event_id=$1`,[totals.id]);
    await say(MEMBER_GP,'The totals come first, then the taxes',9,{name:'Mira',edit:900001,sent:3});
    await s.taskReads.run();
    assert.deepEqual([asked.at(-1)!.message.text,'first_sent' in asked.at(-1)!.message],['The totals come first, then the taxes',false]);
    // ADR-0514: a rich message is read by what its blocks say, and so is what an edit of it brought, also in the chat of a later read.
    const headed=await say(MEMBER_GP,'Release plan\nInvoices come first',9,{name:'Mira',rich:true});
    await s.taskReads.run();
    assert.equal(asked.at(-1)!.message.text,'Release plan Invoices come first');
    await say(MEMBER_GP,'Release plan\nInvoices come first\nRefunds after them',9,{name:'Mira',rich:true,edit:headed.message});
    await s.taskReads.run();
    assert.equal(asked.at(-1)!.message.text,'Release plan Invoices come first {+Refunds after them+}');
    await say(OWNER,'A good plan',9,{name:'Owner'});
    await s.taskReads.run();
    assert.ok(asked.at(-1)!.chat.some((entry:any)=>entry.text==='Release plan Invoices come first Refunds after them'));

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

    // ADR-0406: a Telegram to-do list is read as its items. Each item with no task gets one, titled with the item's own
    // words, in English or Persian, however many the list holds; an item that names a task stands for that task.
    const person=(id:string,name:string)=>({id:Number(id),is_bot:false,first_name:name});
    type Item={id:number;text:string;done?:string};
    // The topic's list: posted, edited (`edit` is its message), or the notice that `from` ticked (`done`), unticked
    // (`undone`) or added (`added`) items of the list `of`.
    const list=async(from:string,name:string,at:number,title:string,items:Item[],{edit=0,of=0,done=[] as number[],undone=[] as number[],added=[] as number[]}={})=>{
      const update=++serial,id=edit||update;
      const base={date:start+at*60,chat:{id:Number(GP1),type:'supergroup',title:'Fixture group'},message_thread_id:Number(GP1_TOPIC_KEY),is_topic_message:true};
      const tasks=items.map(item=>({id:item.id,text:item.text,...(item.done?{completed_by_user:person(item.done,'Mira'),completion_date:start}:{completion_date:0})}));
      const checklist={title,tasks,others_can_add_tasks:true,others_can_mark_tasks_as_done:true},held={...base,message_id:of,from:person(MEMBER_GP,'Mira'),checklist};
      const message=of?{...base,message_id:id,from:person(from,name),...(added.length?{checklist_tasks_added:{checklist_message:held,tasks:tasks.filter(task=>added.includes(task.id))}}
          :{checklist_tasks_done:{checklist_message:held,marked_as_done_task_ids:done,marked_as_not_done_task_ids:undone}})}
        :{...base,message_id:id,...(edit?{edit_date:start+at*60}:{}),from:person(from,name),checklist};
      // As the front door takes a list's words (ADR-0354); a notice keeps none.
      const text=of?null:[title,...items.map(item=>(item.done?'☑ ':'☐ ')+item.text)].join('\n');
      const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:key,kind:'telegram_update',scope:GP1,source_id:String(id),revision:String(update),
        occurred_at:String(start+at*60),text,payload:{update_id:update,[edit?'edited_message':'message']:message}};
      const reference=(await s.capture.capture(envelope)).source.reference;await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:id};
    };
    const shown=()=>asked.at(-1)!.message.checklist,item=(text:string)=>shown().items.find((entry:any)=>entry.text===text);
    const sprint:Item[]=[{id:1,text:'Login page'},{id:2,text:'Refund flow'},{id:3,text:'گزارش ماهانه'},{id:4,text:'Search filters'},{id:5,text:'Email templates saffronpass'},
      {id:6,text:'صفحه پرداخت'},{id:7,text:'Old cleanup',done:MEMBER_GP}];
    // The model adds a task for five items, tries one item twice (once more as a "new" with the item's words), an item
    // the list never held and a task of its own.
    answer={changes:[change('n1',[]),change('n2',['priority'],{priority:3}),change('n3',['stage','title'],{stage:'doing',title:'Its own words'}),change('n4',[]),change('n5',[]),
      change('n1',['stage'],{stage:'done'}),change('n9',[]),change('new',['title'],{title:'Refund flow'}),change('new',['title'],{title:'Its own idea'})]};
    const tasksThen=await count(),posted=await list(MEMBER_GP,'Mira',14,'Sprint 12',sprint);
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.at(-1)!.message.text,undefined,'a list goes as its items, not as text');
    assert.deepEqual([asked.at(-1)!.message.from,shown().title,shown().posted],['Mira','Sprint 12',true]);
    const loginItem=item('Login page');
    assert.deepEqual([loginItem.tick,loginItem.new,/^t\d+$/.test(loginItem.task)],[undefined,undefined,true],'an item titled like a task is that task');
    assert.deepEqual(shown().items.slice(1).map((entry:any)=>[entry.text,entry.tick,entry.new,entry.now]),[['Refund flow',undefined,'n1',undefined],['گزارش ماهانه',undefined,'n2',undefined],
      ['Search filters',undefined,'n3',undefined],['Email templates ***',undefined,'n4',undefined],['صفحه پرداخت',undefined,'n5',undefined],['Old cleanup','✅','n6',undefined]],'the secret check reads a list\'s items too');
    assert.equal(item('Old cleanup').ticked_by,'Mira');
    read=await row(posted.id);
    assert.deepEqual(read.applied.map((entry:any)=>[entry.title,entry.created,entry.fields]),[['Refund flow',true,{title:'Refund flow'}],['گزارش ماهانه',true,{title:'گزارش ماهانه',priority:3}],
      ['Search filters',true,{title:'Search filters',stage:'doing'}],['Email templates ***',true,{title:'Email templates ***'}],['صفحه پرداخت',true,{title:'صفحه پرداخت'}]],
      'one task per item, past the limits of an ordinary message, each titled with the item\'s own words');
    assert.deepEqual([read.unsure,await count()],[[],tasksThen+5]);
    const refund=await s.tasks.get(owner,read.applied[0].task),report=read.applied[1].task as string,filters=read.applied[2].task as string;
    assert.deepEqual([refund.group_id,refund.created_by,refund.source_event],[GP1_TOPIC,{kind:'nocheh'},posted.id]);
    const kept=async(message:number)=>(await db.query('SELECT version,items FROM task_checklists WHERE group_id=$1 AND message_id=$2',[GP1_TOPIC,String(message)])).rows[0];
    let state=await kept(posted.message);
    assert.deepEqual([Object.keys(state.items),state.items['1'].task,state.items['2'].task,state.items['7'].task],[['1','2','3','4','5','6','7'],login.id,refund.id,null]);
    assert.ok(!JSON.stringify(state).includes('Refund'),'the kept list holds no words');
    // ADR-0412: the tasks of a group's newest to-do list keep the list's order within one priority, and stay on the
    // current part of the project's list however long nothing happens to them.
    assert.deepEqual([state.items['1'].n,state.items['2'].n,state.items['7'].n],[0,1,6]);
    await db.query(`UPDATE owner_tasks SET updated_at=now()-interval '90 days',priority=0 WHERE project_id=$1`,[P1]);
    const spots=await s.tasks.seenIn(P1,GP1);
    assert.deepEqual([spots.tasks.slice(0,4).map(task=>task.id),spots.backlog>0],[[login.id,refund.id,report,filters],true],'the list\'s items, in its order; the rest of the project waits in the backlog');
    await db.query(`UPDATE owner_tasks SET updated_at=now() WHERE project_id=$1`,[P1]);

    // Mira ticks an item: the notice says who and which. The list's own edit for that tick says nothing new.
    const ticked=sprint.map(entry=>entry.id===2?{...entry,done:MEMBER_GP}:entry);
    answers(()=>({changes:[change(item('Refund flow').task,['stage'],{stage:'done'})]}));
    const tick=await list(MEMBER_GP,'Mira',15,'Sprint 12',ticked,{of:posted.message,done:[2]}),tickEdit=await list(MEMBER_GP,'Mira',15,'Sprint 12',ticked,{edit:posted.message});
    let listAsked=asked.length;
    assert.equal(await s.taskReads.run(),2);
    assert.equal(asked.length,listAsked+1);
    assert.deepEqual([asked.at(-1)!.message.from,shown().posted,item('Refund flow').now,item('Refund flow').tick,item('Search filters').now],['Mira',undefined,'ticked','✅',undefined]);
    assert.deepEqual(asked.at(-1)!.chat.find((entry:any)=>entry.checklist).checklist.items.map((entry:any)=>entry.tick),[...Array(6).fill(undefined),'✅'],'the chat shows the list as it was posted, by the same sign');
    assert.deepEqual([item('Old cleanup').task,item('Old cleanup').new],[undefined,undefined],'an item the notice is not about, with no task, cannot be added by this read');
    assert.deepEqual([(await row(tick.id)).applied.map((entry:any)=>[entry.task,entry.fields]),(await row(tickEdit.id)).reason],[[[refund.id,{stage:'done'}]],'list_unchanged']);
    assert.equal((await s.tasks.get(owner,refund.id)).status,'done');
    // The owner unticks it: open again.
    answers(()=>({changes:[change(item('Refund flow').task,['stage'],{stage:'todo'})]}));
    await list(OWNER,'Owner',16,'Sprint 12',sprint,{of:posted.message,undone:[2]});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([asked.at(-1)!.message.from,item('Refund flow').now,(await s.tasks.get(owner,refund.id)).status],['Owner','unticked','todo']);

    // Mira edits the list: one item reworded, one taken off, one added. The reworded item still stands for its task.
    const edited:Item[]=[...sprint.filter(entry=>entry.id!==4).map(entry=>entry.id===3?{...entry,text:'گزارش ماهانه فروش'}:entry),{id:8,text:'Release notes'}];
    answers(()=>({changes:[change(item('گزارش ماهانه فروش').task,['title'],{title:'گزارش ماهانه فروش'}),change('new',['title','stage'],{title:'release  notes',stage:'doing'}),
      change(shown().removed[0].task,['stage'],{stage:'dropped',sure:false,why:'Its item left the list.'})]}));
    const rewrite=await list(MEMBER_GP,'Mira',17,'Sprint 12',edited,{edit:posted.message});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([asked.at(-1)!.message.edited,shown().posted,item('گزارش ماهانه فروش').now,item('Release notes').now,item('Login page').now,shown().removed.length],[true,undefined,'renamed','added',undefined,1]);
    read=await row(rewrite.id);
    assert.deepEqual(read.applied.map((entry:any)=>[entry.created,entry.fields]),[[false,{title:'گزارش ماهانه فروش'}],[true,{title:'Release notes',stage:'doing'}]],
      'a "new" titled with an item\'s words is that item\'s task, under the item\'s own words');
    assert.deepEqual(read.unsure.map((entry:any)=>[entry.task,entry.fields]),[[filters,{stage:'dropped'}]],'what taking an item off means is the reader\'s guess: it is left out');
    assert.equal((await s.tasks.get(owner,report)).title,'گزارش ماهانه فروش');
    state=await kept(posted.message);
    assert.deepEqual([Object.keys(state.items),state.items['3'].task,state.items['8'].task],[['1','2','3','5','6','7','8'],report,read.applied[1].task]);
    // The notice of the added item, and an update of the list older than the one read, say nothing new.
    listAsked=asked.length;
    const addedNotice=await list(MEMBER_GP,'Mira',17,'Sprint 12',edited,{of:posted.message,added:[8]}),stale=await list(MEMBER_GP,'Mira',15,'Sprint 12',sprint,{edit:posted.message});
    assert.equal(await s.taskReads.run(),2);
    assert.deepEqual([(await row(addedNotice.id)).reason,(await row(stale.id)).reason,asked.length],['list_unchanged','list_read_newer',listAsked]);
    // A tick on a list Nocheh never read: the notice carries the list, so it is read whole, with what was just ticked.
    answer={changes:[change('n1',[])]};
    const old=await list(OWNER,'Owner',18,'کارهای هفته',[{id:1,text:'payment api',done:OWNER},{id:2,text:'Dark mode'}],{of:424242,done:[1]});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([shown().title,shown().posted,item('payment api').now,/^t\d+$/.test(item('payment api').task),item('Dark mode').new],['کارهای هفته',true,'ticked',true,'n1']);
    read=await row(old.id);
    assert.deepEqual([read.applied.map((entry:any)=>entry.title),(await kept(424242)).items['1'].task,(await kept(424242)).items['2'].task],[['Dark mode'],api.id,read.applied[0].task]);

    // ADR-0411: the question says what day it is; a read may set the day a task is due, and never a day that does not exist.
    const named=(title:string):string=>[...asked.at(-1)!.tasks,...(asked.at(-1)!.other_tasks??[])].find((entry:any)=>entry.title===title).id;
    const answerFor=(build:()=>unknown[])=>{answer={get changes(){return build();}};};
    answerFor(()=>[change(named('Payment API'),['due'],{due:'2031-05-06'}),change(named('Login page'),['due'],{due:'2031-02-30'})]);
    const dated=await say(OWNER,'The payment API must be ready by the sixth of May',14,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.match(asked.at(-1)!.today,/^\d{4}-\d{2}-\d{2} \((Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day\)$/);
    assert.equal(asked.at(-1)!.today,`${day} (${new Date(start*1000).toLocaleDateString('en-US',{weekday:'long',timeZone:'UTC'})})`,'the day the message was sent, also when it is read later (ADR-0421)');
    assert.deepEqual((await row(dated.id)).applied.map((entry:any)=>[entry.title,entry.fields]),[['Payment API',{due:'2031-05-06'}]]);
    assert.equal(((await s.tasks.get(owner,api.id)) as any).due_on,'2031-05-06');
    // ADR-0435: an item whose work a listed task covers, in another language, is that task: the read names the task and
    // the item, and the item stands for the task from now on, with no second task.
    answerFor(()=>[change(named('Invoice export'),[],{item:'n1'})]);
    const tasksNow=await count(),persian=await list(MEMBER_GP,'Mira',19,'فهرست',[{id:1,text:'خروجی فاکتور'}]);
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([item('خروجی فاکتور').new,(await kept(persian.message)).items['1'].task,await count()],['n1',invoice.id,tasksNow]);
    // A "new" that names an item with no task yet in "item" is that item's task, titled with the item's own words.
    answerFor(()=>[change('new',['stage'],{stage:'doing',item:'n1'})]);
    const named2=await list(MEMBER_GP,'Mira',19,'Next week',[{id:1,text:'Gift card page'}]);
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual((await row(named2.id)).applied.map((entry:any)=>[entry.title,entry.created,entry.fields]),[['Gift card page',true,{title:'Gift card page',stage:'doing'}]]);
    // A message that is plainly about a task and changes nothing of it marks the task as touched, with no entry in its
    // history, so it stays on the current part of its list (ADR-0410). A guess touches nothing.
    const age=async(id:string)=>Number((await db.query('SELECT extract(epoch FROM now()-updated_at) AS age,revision FROM owner_tasks WHERE id=$1',[id])).rows[0].age);
    await db.query(`UPDATE owner_tasks SET updated_at=now()-interval '40 days' WHERE id=ANY($1)`,[[api.id,login.id]]);
    const revisionBefore=((await s.tasks.get(owner,api.id)) as any).revision;
    answerFor(()=>[change(named('Payment API'),[]),change(named('Login page'),[],{sure:false})]);
    const talk=await say(MEMBER_GP,'Any news on the payment API?',15,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([(await row(talk.id)).applied,(await row(talk.id)).unsure],[[],[]]);
    assert.ok(await age(api.id)<60&&await age(login.id)>86400,'only the task the reader is sure of');
    assert.equal(((await s.tasks.get(owner,api.id)) as any).revision,revisionBefore);
    // A project with more tasks than a read is shown in full gives the rest by title alone, and a read can still change one.
    for(let index=0;index<AUTO_TASKS;index++)await add('more-'+index,{title:'Filler work '+index,scope:P1,group:GP1_TOPIC});
    await db.query(`UPDATE owner_tasks SET updated_at=now()-interval '50 days' WHERE id=$1`,[api.id]);
    answerFor(()=>[change(named('Payment API'),['priority'],{priority:3})]);
    const found=await say(OWNER,'The payment API is important now',16,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.at(-1)!.tasks.length,AUTO_TASKS);
    assert.ok(asked.at(-1)!.other_tasks.some((entry:any)=>entry.title==='Payment API'&&Object.keys(entry).join()==='id,title'),'an older task goes by title alone');
    assert.deepEqual((await row(found.id)).applied.map((entry:any)=>[entry.title,entry.fields]),[['Payment API',{priority:3}]]);
    // One with more tasks than fit gives those touched last, finished work too, so that is not added once more; and always the
    // task that the message it answers was about (ADR-0491), and that one in full (ADR-0492).
    const live=await add('live-page',{title:'Live page',scope:P1,group:GP1});
    await s.tasks.update(owner,live.id,{operation_id:key+':live-page-done',expected_revision:1,status:'done'});
    await db.query(`INSERT INTO owner_tasks SELECT (jsonb_populate_record(t,jsonb_build_object('id',md5('a'||n)||md5('b'||n),'title','Filler work late '||n))).* FROM owner_tasks t,generate_series(1,$1::int) n
      WHERE t.title='Filler work 0'`,[AUTO_TITLES]);
    for(const [title,days] of [['Filler work late %',20],['Live page',10],['Payment API',50]] as const)
      await db.query(`UPDATE owner_tasks SET updated_at=to_timestamp($2)-make_interval(days=>$3),done_at=CASE WHEN state='done' THEN to_timestamp($2)-make_interval(days=>$3) END WHERE title LIKE $1`,[title,start,days]);
    answerFor(()=>[]);
    const held=async(reply:number)=>{await say(OWNER,'Is it on its way?',17,{name:'Owner',reply});assert.equal(await s.taskReads.run(),1);
      const {tasks,other_tasks:others,replies_to:answers}=asked.at(-1)!;return [tasks.length+others.length,...['Live page','Payment API'].map(title=>[...tasks,...others].find((entry:any)=>entry.title===title)),answers?.[0].tasks];};
    const plain=await held(0),answering=await held(found.message);
    assert.deepEqual([plain[0],plain[1]?.closed,plain[2],plain[3]],[AUTO_TASKS+AUTO_TITLES,true,undefined,undefined]);
    assert.deepEqual([answering[0],answering[1]?.closed,!!answering[2]?.stage,answering[3]],[AUTO_TASKS+AUTO_TITLES,true,true,[answering[2]?.id]]);
    await db.query(`DELETE FROM owner_tasks WHERE title LIKE 'Filler work %' OR title='Live page'`);

    // How the group works (ADR-0413): a note learned from its own messages, once it has enough, and read with each message.
    const flow=()=>s.taskReads.workflow(owner,GP1);
    assert.equal(await s.taskReads.learnWorkflows(10),0,'too few messages yet');
    assert.deepEqual([(await flow()).note,learned.length],['',0]);
    assert.equal(await s.taskReads.learnWorkflows(10),0,'looked at again a day later, not at once');
    for(let index=0;index<30;index++)await say(index%2?MEMBER_GP:OWNER,'Step '+index+' goes to review',20+index,{name:index%2?'Mira':'Owner',topic:index%3?GP1_TOPIC_KEY:null,rich:index===4});
    await db.query(`DELETE FROM task_reads WHERE state='pending'`);
    await db.query(`UPDATE task_workflows SET next_at=now() WHERE group_id=$1`,[GP1]);
    assert.equal(await s.taskReads.learnWorkflows(10),1);
    const lesson=learned[0]!;
    assert.deepEqual([lesson.project,lesson.messages.at(-1).text,lesson.messages.at(-1).from],['P1','Step 29 goes to review','Mira'],'newest last');
    assert.ok(lesson.messages.some((entry:any)=>entry.text==='Step 4 goes to review'),'a rich message too (ADR-0514)');
    assert.ok(lesson.messages.length>=30&&lesson.messages.some((entry:any)=>entry.topic)&&lesson.messages.some((entry:any)=>!entry.topic),'the group and its topics');
    assert.ok(!JSON.stringify(lesson).includes('saffronpass')&&!/[a-f0-9]{64}/.test(JSON.stringify(lesson)),'secret-checked, and no ids');
    let noted=await flow();
    assert.deepEqual([noted.note,noted.written_by,noted.messages>=30],[note,'nocheh',true]);
    assert.equal(await s.taskReads.learnWorkflows(10),0,'not again before a week');
    answerFor(()=>[]);
    await say(MEMBER_GP,'Liked the plan',51,{name:'Mira'});
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.at(-1)!.workflow,note,'a topic\'s message is read with its group\'s note');
    // The owner's own note is never replaced; an old revision is refused; Learn again hands it back to Nocheh.
    await assert.rejects(s.taskReads.saveWorkflow(owner,{group:GP1,expected_revision:noted.revision-1,note:'Old'}),(error:any)=>error.status===409);
    noted=await s.taskReads.saveWorkflow(owner,{group:GP1,expected_revision:noted.revision,note:'  Reviews wait on Ali.  ',operation_id:'x'});
    assert.deepEqual([noted.note,noted.written_by],['Reviews wait on Ali.','owner']);
    // The owner's text on the whole project (ADR-0459) is read beside a group's note: before one the owner wrote, apart from one
    // Nocheh learned with that text at hand, and alone while the group has neither. The owner's words say when they wrote
    // them, so a read can tell what the chat said before from what it says since. A save on an old revision is refused.
    const works=()=>s.taskReads.projectWorkflow(owner,P1);
    assert.deepEqual(await works(),{project:P1,note:'',written_at:null,revision:0});
    await s.taskReads.saveProjectWorkflow(owner,{project:P1,expected_revision:0,note:'Merged.'});
    const text=await s.taskReads.saveProjectWorkflow(owner,{project:P1,expected_revision:1,note:'  Merged means done.  ',operation_id:'x'});
    assert.deepEqual([text.note,text.revision],['Merged means done.',2]);
    for(const [refused,input] of [[409,{project:P1,expected_revision:0,note:'Old'}],[409,{project:P1,expected_revision:1,note:'Old'}],[400,{project:P1,expected_revision:2,note:'x'.repeat(2001)}],
      [400,{project:P1,expected_revision:2,learn:true}],[400,{project:GP1,expected_revision:0,note:'x'}],[404,{project:'f'.repeat(64),expected_revision:0,note:'x'}]] as const)
      await assert.rejects(s.taskReads.saveProjectWorkflow(owner,input),(error:any)=>error.status===refused);
    assert.deepEqual(await works(),text);
    const told=async(words:string)=>{await say(MEMBER_GP,words,51,{name:'Mira'});assert.equal(await s.taskReads.run(),1);return asked.at(-1)!.workflow;};
    const wrote=async()=>`in the owner's own words of ${(await works()).written_at!.slice(0,16).replace('T',' ')}`;
    await db.query(`UPDATE task_workflows SET written_at='2026-07-01T08:30:20Z' WHERE group_id=$1`,[GP1]);
    assert.equal(await told('Liked it'),`In every group of this project, ${await wrote()}: Merged means done.\n\nIn this group, in the owner's own words of 2026-07-01 08:30, which go first where the two differ: Reviews wait on Ali.`);
    assert.equal(asked.at(-1)!.group_habits,undefined);
    // They come after the lists, right before the messages they are for, and each moment the owner wrote some of them is
    // marked in its place among those messages: what was said before it is older than them, what was said since is newer.
    const parts=Object.keys(asked.at(-1)!),marks=(messages:any[])=>messages.map((entry,index)=>[index,entry] as const).filter(([,entry])=>entry.workflow_written);
    assert.deepEqual(parts.slice(parts.indexOf('workflow')-1,parts.indexOf('message')+1),['tasks','workflow','chat','message']);
    assert.deepEqual(marks(asked.at(-1)!.chat).map(([index,entry])=>[index,entry.at,/^The owner wrote the words for (.+) in "workflow" at this moment\./.exec(entry.workflow_written)![1]]),
      [[0,'2026-07-01 08:30','this group'],[1,(await works()).written_at!.slice(0,16).replace('T',' '),'every group of this project']]);
    const since=(await works()).written_at;
    await db.query(`UPDATE task_project_workflows SET written_at='${when(30)}:20Z' WHERE project_id=$1`,[P1]);await told('Liked it more');
    const [,[spot,moment]]=marks(asked.at(-1)!.chat) as any,around=asked.at(-1)!.chat;
    assert.deepEqual([moment.at,around[spot-1].at<=moment.at,around[spot+1].at>moment.at,spot>1],[when(30),true,true,true]);
    await db.query(`UPDATE task_project_workflows SET written_at=$2 WHERE project_id=$1`,[P1,since]);
    await db.query(`UPDATE task_workflows SET next_at=now()-interval '1 day',written_at=now()-interval '30 days' WHERE group_id=$1`,[GP1]);
    assert.equal(await s.taskReads.learnWorkflows(10),0);
    note='Reviews go to the reviewer.';changed='Since 2027-01-15 work is done once it is live.';
    noted=await s.taskReads.saveWorkflow(owner,{group:GP1_TOPIC,expected_revision:noted.revision,learn:true});
    assert.deepEqual([noted.group,noted.note,noted.written_by],[GP1,'Reviews wait on Ali.','nocheh'],'a topic shows its group\'s; the note stays until the new one');
    assert.equal(await s.taskReads.learnWorkflows(10),1);
    // The note is learned beside those words, which come last, with their moment among its messages too: what has changed since is news.
    const beside=()=>[learned.at(-1)!.project_text,learned.at(-1)!.earlier_note,learned.at(-1)!.changed_before];
    assert.deepEqual(beside(),[`In every group of this project, ${await wrote()}: Merged means done.`,'Reviews wait on Ali.',undefined]);
    assert.deepEqual(Object.keys(learned.at(-1)!),['project','group','topics','stages','earlier_note','messages','project_text']);
    assert.deepEqual(marks(learned.at(-1)!.messages).map(([,entry])=>[entry.at,entry.workflow_written.includes('every group of this project in "project_text"')]),[[(await works()).written_at!.slice(0,16).replace('T',' '),true]]);
    // What it has seen change since those words stands apart in the note, and comes after them in a read, for it goes first. It is
    // learned again beside what it said so, until the owner writes anew.
    assert.equal((await flow()).note,'Reviews go to the reviewer.\n\nChanged since the project\'s text: Since 2027-01-15 work is done once it is live.');
    assert.equal(await told('Liked this too'),`In every group of this project, ${await wrote()}: Merged means done.\n\nSince then the team changed this, which goes first: Since 2027-01-15 work is done once it is live.`);
    // What the messages showed stands apart from the owner's words, which win over it.
    assert.deepEqual(Object.entries(asked.at(-1)!).slice(parts.indexOf('workflow')-1,parts.indexOf('workflow')+2).map(([part,words],index)=>index===1?[part,words]:part),['tasks',['group_habits','Reviews go to the reviewer.'],'workflow']);
    const relearned=async()=>{await s.taskReads.saveWorkflow(owner,{group:GP1,expected_revision:(await flow()).revision,learn:true});assert.equal(await s.taskReads.learnWorkflows(10),1);return beside().slice(1);},both=(await flow()).note;
    assert.deepEqual(await relearned(),['Reviews go to the reviewer.','Since 2027-01-15 work is done once it is live.']);
    // With no message newer than the owner's words, nothing has changed since, whatever the answer says.
    await db.query(`UPDATE task_project_workflows SET written_at='${when(17*1440)}Z' WHERE project_id=$1`,[P1]);await relearned();
    assert.equal((await flow()).note,'Reviews go to the reviewer.');
    await db.query(`UPDATE task_project_workflows SET written_at=$2 WHERE project_id=$1`,[P1,since]);await relearned();
    assert.equal((await flow()).note,both);
    // A group whose messages add nothing to those words has an empty note, learned like any other, and its reads go by the words alone.
    note='';changed='';await relearned();
    assert.deepEqual([(await flow()).note,(await flow()).written_at!==null,(await flow()).learning,(await flow()).problem],['',true,false,null]);
    assert.equal(await told('Liked this one'),`In every group of this project, ${await wrote()}: Merged means done.`);
    assert.equal(asked.at(-1)!.group_habits,undefined);
    note='Reviews go to the reviewer.';changed='Since 2027-01-15 work is done once it is live.';await relearned();changed='';
    // The owner writes it anew: what Nocheh learned before may say something else, so it is learned again at once, and read
    // only then.
    await s.taskReads.saveProjectWorkflow(owner,{project:P1,expected_revision:2,note:'A tick means done.'});
    assert.equal(await told('Liked it as well'),`In every group of this project, ${await wrote()}: A tick means done.`);
    assert.equal(await s.taskReads.learnWorkflows(10),1);
    assert.deepEqual(beside(),[`In every group of this project, ${await wrote()}: A tick means done.`,'Reviews go to the reviewer.',undefined]);
    assert.equal(await s.taskReads.learnWorkflows(10),0);
    assert.deepEqual([await told('Liked all of it'),asked.at(-1)!.group_habits],[`In every group of this project, ${await wrote()}: A tick means done.`,'Reviews go to the reviewer.']);
    // A failed try is noted with its reason and tried again later; an emptied note is gone.
    note=Error('runtime_unavailable');noted=await s.taskReads.saveWorkflow(owner,{group:GP1,expected_revision:(await flow()).revision,learn:true});
    assert.equal(await s.taskReads.learnWorkflows(10),0);
    assert.deepEqual([(await flow()).problem!==null,(await flow()).note],[true,'Reviews go to the reviewer.']);
    assert.equal(await s.taskReads.learnWorkflows(10),0,'not at once');
    noted=await s.taskReads.saveWorkflow(owner,{group:GP1,expected_revision:(await flow()).revision,note:''});
    assert.deepEqual([noted.note,noted.written_by],['','nocheh']);
    assert.equal(await told('Liked that too'),`In every group of this project, ${await wrote()}: A tick means done.`);
    // Once the owner takes the text away, what had changed since is a part of the note like any other, and a note must say something.
    note='Reviews go to the reviewer.';changed='Since 2027-01-15 work is done once it is live.';
    await db.query(`UPDATE task_project_workflows SET written_at=$2 WHERE project_id=$1`,[P1,since]);await relearned();assert.equal((await flow()).note,both);
    await s.taskReads.saveProjectWorkflow(owner,{project:P1,expected_revision:3,note:''});
    note='';assert.equal(await s.taskReads.learnWorkflows(10),0);
    assert.deepEqual([beside(),(await flow()).problem,(await flow()).note],[[undefined,'Reviews go to the reviewer. Since 2027-01-15 work is done once it is live.',undefined],'task_workflow_answer_rejected',both]);
    noted=await s.taskReads.saveWorkflow(owner,{group:GP1,expected_revision:(await flow()).revision,note:''});
    assert.equal(await told('And that one'),undefined);
    await assert.rejects(s.taskReads.workflow(owner,OWNER),(error:any)=>error.status===400);

    // A later message about a task replaces the change that still waits from an earlier one (ADR-0415): one per task waits.
    answerFor(()=>[change(named('Payment API'),['stage'],{stage:'done',sure:false,why:'Maybe finished.'})]);
    const guessed=await say(OWNER,'Payment API branch is up',52,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    answerFor(()=>[change(named('Payment API'),['stage'],{stage:'waiting',sure:false,why:'Waits for review.'})]);
    const newer=await say(OWNER,'Payment API branch is up, second part',53,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([(await row(guessed.id)).unsure[0].resolved,(await row(newer.id)).unsure[0].resolved],['superseded',undefined]);
    const waitingNow=(await s.taskReads.list(owner,{scope:P1})).updates.flatMap(update=>update.unsure.filter(entry=>!entry.resolved&&entry.task===api.id));
    assert.deepEqual(waitingNow.map(entry=>entry.why),['Waits for review.']);
    await assert.rejects(s.taskReads.resolve(owner,guessed.id,{index:0,action:'apply'}),(error:any)=>error.status===409,'a replaced change is no longer answered');

    // Auto update asks nobody (ADR-0433): a guess is left out and no message is made for it.
    notices.length=0;await s.taskUpdateCards.run();
    assert.deepEqual([notices.length,Number((await db.query('SELECT count(*) FROM task_update_cards')).rows[0].count)],[0,0]);
    answerFor(()=>[change(named('Payment API'),['stage'],{stage:'doing',sure:false,why:'Back in progress.'})]);
    const newest=await say(OWNER,'Payment API needs one more change',54,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.equal((await s.tasks.get(owner,api.id)).status,'todo','nothing changed');
    // A message sent before it still works: the owner's Dismiss answers its change as the Updates tab does, and the message
    // says so; a second press changes nothing. Only the owner's press in their private chat answers it. One never sent
    // is dropped.
    await db.query(`INSERT INTO task_update_cards(id,event_id,n,state) VALUES($1,$2,0,'sent'),($3,$4,0,'waiting')`,[updateCardId(newest.id,0),newest.id,updateCardId(newer.id,0),newer.id]);
    const press=async(from:string,data:string)=>{
      const update=++serial,payload={update_id:update,callback_query:{id:'query-'+update,from:{id:Number(from),is_bot:false,first_name:'Someone'},chat_instance:'1',data,
        message:{message_id:7,date:start,chat:{id:Number(OWNER),type:'private'},reply_markup:{inline_keyboard:[[{text:'Dismiss',callback_data:data}]]}}}};
      const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:key,kind:'telegram_update',scope:OWNER,source_id:String(update),revision:String(update),occurred_at:String(start),text:null,payload};
      const source=(await s.capture.capture(envelope)).source.reference;
      assert.equal(await s.actionCommands.callback(source),true);return pressed.at(-1);
    };
    notices.length=0;
    assert.equal(await press(MEMBER_GP,'nud'+updateCardId(newest.id,0).slice(0,40)),'Only the owner can approve or reject this.');
    assert.equal((await row(newest.id)).unsure[0].resolved,undefined);
    assert.equal(await press(OWNER,'nud'+updateCardId(newest.id,0).slice(0,40)),'❌ Dismissed. The task stays as it is.');
    assert.equal((await row(newest.id)).unsure[0].resolved,'dismissed');
    assert.deepEqual([notices.length,notices[0]!.edit,notices[0]!.id],[1,true,updateCardId(newest.id,0)]);
    assert.match(notices[0]!.text,/^Should I make this change\? From .+, in “P1”\.\nTask: “Payment API”\nStage: To do → .+\n\nWhy: Back in progress\.\n\n❌ Dismissed\. The task stays as it is\.$/);
    assert.equal(await s.taskUpdateCards.press('a',updateCardId(newest.id,0).slice(0,40),'press-2'),'This change was already answered.');
    notices.length=0;await s.taskUpdateCards.run();
    assert.equal(notices.length,0);
    assert.deepEqual((await db.query('SELECT id,state FROM task_update_cards ORDER BY state')).rows,[{id:updateCardId(newest.id,0),state:'settled'},{id:updateCardId(newer.id,0),state:'skipped'}]);
    // The owner removes them for good (ADR-0434): a count first changes nothing; then the cards go and the changes they
    // asked about are cleared, so no later read is shown them. (Here no message was archived: the fake chat sends none.)
    const unsureOf=async()=>(await db.query('SELECT coalesce(sum(jsonb_array_length(unsure)),0)::int AS n FROM task_reads WHERE event_id=ANY($1)',[[newest.id,newer.id]])).rows[0].n;
    await assert.rejects(s.taskUpdateCards.remove(owner,{apply:true}),(error:any)=>error.status===400,'a removal names its operation');
    assert.deepEqual(await s.taskUpdateCards.remove(owner,{apply:false}),{apply:false,cards:2,messages:0,hidden:0,changes:2});
    assert.equal(await unsureOf(),2);
    assert.deepEqual(await s.taskUpdateCards.remove(owner,{apply:true,operation_id:'remove-cards'}),{apply:true,cards:2,messages:0,hidden:0,changes:2});
    assert.deepEqual([await unsureOf(),Number((await db.query('SELECT count(*) FROM task_update_cards')).rows[0].count)],[0,0]);
    // A message the owner names besides must be Nocheh's own that memory never learns (ADR-0442).
    await assert.rejects(s.taskUpdateCards.remove(owner,{apply:false,events:['not an id']}),(error:any)=>error.code==='invalid_task_card_removal');
    await assert.rejects(s.taskUpdateCards.remove(owner,{apply:false,events:[newest.id]}),(error:any)=>error.status===400&&error.code==='not_own_notice');
    while(await s.taskReads.run());
    // Outside a to-do list, a new task the model names like a list item ("n1") is still a new task (ADR-0419).
    answerFor(()=>[change('n1',['title'],{title:'Gift card checkout'})]);
    const named1=await say(OWNER,'Mira, the checkout must take gift cards',55,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual((await row(named1.id)).applied.map((entry:any)=>[entry.title,entry.created]),[['Gift card checkout',true]]);
    // The owner's title language (ADR-0427) goes with each question, and a list item's task may take the item's words in
    // it; a language is named with letters only.
    settings=await s.tasks.settings(owner);
    await assert.rejects(s.tasks.saveSettings(owner,{revision:settings.revision,title_language:'English 2'}),(error:any)=>error.status===400);
    settings=await s.tasks.saveSettings(owner,{revision:settings.revision,title_language:'  English '});
    assert.equal(settings.title_language,'English');
    answerFor(()=>[change('n1',['title'],{title:'Checkout page'})]);
    const translated=await list(MEMBER_GP,'Mira',60,'کارهای فردا',[{id:1,text:'صفحه تسویه'}]);
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.at(-1)!.title_language,'English');
    assert.deepEqual((await row(translated.id)).applied.map((entry:any)=>[entry.title,entry.created]),[['Checkout page',true]]);
    settings=await s.tasks.saveSettings(owner,{revision:settings.revision,title_language:''});
    answerFor(()=>[]);await say(OWNER,'Thanks all',61,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.at(-1)!.title_language,undefined,'none while the owner has not chosen one');
    // A new task an earlier read only suggested goes to each later read (ADR-0428): one about the same work names it, the
    // task is added once, by the suggestion's title, and the suggestion is replaced, so Apply adds no second one.
    answerFor(()=>[change('new',['title'],{title:'Switch the main email',sure:false,why:'Who builds it is unclear.'})]);
    const suggesting=await say(OWNER,'We also need to switch the main email',62,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    answerFor(()=>[change('s1',['stage'],{stage:'doing'})]);
    const taking=await say(OWNER,'Ali, the email switch is yours',63,{name:'Owner'});
    const tasksBeforeTaking=await count();
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual(asked.at(-1)!.suggested,[{id:'s1',title:'Switch the main email'}]);
    assert.deepEqual((await row(taking.id)).applied.map((entry:any)=>[entry.title,entry.created]),[['Switch the main email',true]]);
    assert.equal((await row(suggesting.id)).unsure[0].resolved,'superseded');
    assert.equal(await count(),tasksBeforeTaking+1);
    await assert.rejects(s.taskReads.resolve(owner,suggesting.id,{index:0,action:'apply'}),(error:any)=>error.status===409,'Apply adds no second task');
    assert.equal(await count(),tasksBeforeTaking+1);
    answerFor(()=>[]);await say(OWNER,'Thanks',64,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.equal(asked.at(-1)!.suggested,undefined,'a replaced suggestion is shown no more');
    // A message adds as many tasks as it may make changes (ADR-0503).
    answerFor(()=>[0,1,2,3,4,5].map(n=>change('new',['title'],{title:'Page '+n})));const pages=await say(OWNER,'Mira, please build these pages',65,{name:'Owner'});
    assert.equal(await s.taskReads.run(),1);
    assert.deepEqual([(await row(pages.id)).applied.map((entry:any)=>entry.title),(await row(pages.id)).unsure],[['Page 0','Page 1','Page 2','Page 3','Page 4'],[]]);

    // A history scan the owner approved (ADR-0414) reads the group's messages that auto update did not read, a window at
    // a time, and writes what it is sure of, dated by those messages so it waits in the backlog.
    const scanId=digest(key+':scan');
    await db.query(`INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now()+interval '2 years')`,[scanId,P1,[GP1]]);
    await db.query(`UPDATE owner_tasks SET updated_at=now()+interval '3 years' WHERE id=$1`,[api.id]);
    scanAnswer=question=>{
      const id=(title:string)=>question.tasks.find((task:any)=>task.title===title).id;
      const step=question.messages.find((entry:any)=>entry.text==='Step 1 goes to review').id;
      return [change('new',['title','stage'],{title:'Review every step',stage:'doing',item:step}),change(id('Payment API'),['stage'],{stage:'done'}),
        change('new',['title'],{title:'Maybe a launch party',sure:false})];
    };
    while(await s.taskReads.scanNext());
    assert.equal(scanned.length,1,'one window holds them all');
    const window=scanned[0]!;
    assert.ok([0,4,29].every(step=>window.messages.some((entry:any)=>entry.text==='Step '+step+' goes to review')),'the rich one too (ADR-0514)');
    assert.ok(!window.messages.some((entry:any)=>entry.text==='Liked the plan'),'what auto update read is not read again');
    assert.deepEqual([window.workflow,window.today.slice(0,10),window.history.from<window.history.to],[undefined,day,true],'read on the day of its last message');
    assert.ok(!JSON.stringify(window).includes('saffronpass')&&!/[a-f0-9]{64}/.test(JSON.stringify(window)),'secret-checked, and no ids');
    const done=(await db.query('SELECT state,messages,windows,added,changed,left_out FROM task_scans WHERE id=$1',[scanId])).rows[0];
    assert.deepEqual([done.state,done.windows,done.added,done.changed,done.left_out],['done',1+looked.length,1,0,1],'a task changed after the messages stays as it is; a guess is left out');
    // Then it looks once more at each open task (ADR-0498), checked in the same way.
    assert.ok(looked.some(question=>question.look_at.some((task:any)=>task.title==='Review every step')&&question.messages.some((entry:any)=>entry.text==='Step 1 goes to review'&&entry.topic)));
    assert.ok(!JSON.stringify(looked).includes('saffronpass')&&!/[a-f0-9]{64}/.test(JSON.stringify(looked)));
    assert.ok(done.messages>=30);
    const review=(await db.query(`SELECT id,status_id,group_id,extract(epoch FROM now()-updated_at)/86400 AS age FROM owner_tasks WHERE title='Review every step'`)).rows[0];
    assert.deepEqual([review.status_id,review.group_id],['doing',GP1_TOPIC],'on the list under the topic its message was sent in (ADR-0465)');
    assert.ok(Number(review.age)>30,'what a scan finds waits in the backlog');
    assert.equal((await s.tasks.get(owner,api.id)).status,'todo');
    assert.equal((await s.tasks.get(owner,review.id)).activity[0].actor.kind,'nocheh','in history, with Undo, as Nocheh\'s');
    // The owner sees each scan and can stop one; what it wrote stays.
    const second=digest(key+':scan-2');
    await db.query(`INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())`,[second,P1,[GP1]]);
    assert.deepEqual(await s.taskReads.stopScan(owner,second),{id:second,state:'stopped'});
    assert.equal(await s.taskReads.scanNext(),false);
    const shownScans=(await s.taskReads.scans(owner,P1)).scans;
    assert.deepEqual(shownScans.map(scan=>[scan.state,scan.added]),[['stopped',0],['done',1]]);
    await db.query(`UPDATE owner_tasks SET updated_at=now() WHERE id=$1`,[api.id]);

    // ADR-0438: a trial read asks with as much chat as the owner names, and keeps and applies nothing.
    const apiBefore=(await s.tasks.get(owner,api.id)).status,talkBefore=await row(talk.id),taskCount=await count();
    answerFor(()=>[change(named('Payment API'),['stage'],{stage:'done'})]);
    const tries=async(asking:Record<string,unknown>)=>JSON.parse(JSON.stringify(await s.taskReads.trial(owner,asking))),trial=await tries({event:talk.id,hours:1});
    assert.equal(trial.state,'trial');
    assert.deepEqual(trial.changes.map((entry:any)=>entry.stage),['done']);
    assert.equal(trial.question.message.text,'Any news on the payment API?');
    assert.equal(trial.question.pull_requests,undefined,'the project links no repository yet');
    const chat=trial.question.chat;
    assert.ok(chat.length>=8&&trial.chat===chat.length);
    assert.ok(chat.every((entry:any,index:number)=>index===0||entry.at>=chat[index-1].at),'oldest first');
    assert.ok(!chat.some((entry:any)=>entry.text==='Login page is done'),'another chat\'s messages are not shown');
    const reworded2=chat.filter((entry:any)=>/^I am starting on the invoice export/.test(entry.text));
    assert.deepEqual(reworded2,[{at:when(5),from:'Mira',person:reworded2[0]?.person,text:'I am starting on the invoice export on Monday',edited:true}],
      'an edited message once, at its newest words, when it was sent');
    assert.ok(!JSON.stringify(trial.question).includes('saffronpass'));
    // At most `most`, the newest; a quiet hour still shows the last `least`.
    assert.deepEqual((await tries({event:talk.id,hours:0,least:2})).question.chat,chat.slice(-2));
    assert.deepEqual((await tries({event:talk.id,hours:1,most:3})).question.chat,chat.slice(-3));
    assert.deepEqual((await tries({event:talk.id,hours:0,least:0})).question.chat,[]);
    assert.deepEqual([(await s.tasks.get(owner,api.id)).status,await row(talk.id),await count()],[apiBefore,talkBefore,taskCount],'nothing kept or applied');
    // Each conversation of a group is shown its own chat alone, whatever a read of another one looked at before it.
    const words=async(event:string)=>(await tries({event,hours:1})).question.chat.map((entry:any)=>entry.text) as string[];
    await say(MEMBER_GP,'Lunch is at one today',55,{name:'Mira',topic:null});await say(MEMBER_GP,'The header needs new colours',55,{name:'Mira'});
    const general=await say(MEMBER_GP,'Who is in?',56,{name:'Mira',topic:null}),inTopic=await say(MEMBER_GP,'And the footer too',56,{name:'Mira'});
    for(const [event,own,other] of [[general.id,'Lunch is at one today','The header needs new colours'],[inTopic.id,'The header needs new colours','Lunch is at one today'],
      [general.id,'Lunch is at one today','The header needs new colours']] as const) {
      const shown=await words(event);
      assert.ok(shown.includes(own)&&!shown.includes(other),JSON.stringify([event===general.id?'the group itself':'its topic',shown]));
    }
    // ADR-0450: once a repository is linked to the project, a read sees its pull requests as they stood when its message was sent.
    const repo='example-org/widgets',iso=(minutes:number)=>new Date((start+minutes*60)*1000).toISOString().replace('.000Z','Z');
    const pullRow=(number:number,title:string,opened:number)=>({number,title,author:'octo-example',branch:'payment-retries',base:'main',draft:false,state:'open',
      opened_at:iso(opened),closed_at:null,merged_at:null,updated_at:iso(opened)});
    await db.query(`INSERT INTO github_projects(repo,project_id) VALUES($1,$2)`,[repo,P1]);
    await s.githubPulls.plan(owner);
    await s.githubPulls.save(owner,{repo,pulls:[pullRow(7,'Payment API retries',-60),pullRow(8,'Opened after the message',30)]});
    const pulled=((await s.taskReads.trial(owner,{event:talk.id,hours:1})) as any).question;
    assert.deepEqual(pulled.pull_requests.map((entry:any)=>[entry.repo,entry.number,entry.title,entry.branch,entry.by,entry.state]),
      [['widgets',7,'Payment API retries','payment-retries','octo-example','open']],'as they stood when the message was sent');
    assert.match(pulled.pull_requests[0].opened,/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,'timed as the chat is');
    assert.ok(Object.keys(pulled).indexOf('pull_requests')<Object.keys(pulled).indexOf('chat'),'before the chat, which reads by them');
    await assert.rejects(s.taskReads.trial(owner,{event:talk.id,hours:1,apply:true}),(error:any)=>error.status===400);
    await assert.rejects(s.taskReads.trial(owner,{event:talk.id,hours:24*15}),(error:any)=>error.status===400);
    // The messages auto update read in a project, to try again.
    const tried=(await s.taskReads.trialEvents(owner,{scope:P1,since:'2000-01-01T00:00:00Z',until:'2100-01-01T00:00:00Z',limit:500})).events;
    assert.ok(tried.some(entry=>entry.event===talk.id&&entry.group===GP1_TOPIC));

    // ADR-0437: the owner rebuilds the project's list from its groups' messages. A count comes first and changes nothing.
    const liveTasks=async()=>(await db.query(`SELECT id,title FROM owner_tasks WHERE project_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,[P1])).rows;
    // A task a member added with /track: its read leaves the message alone, since the command did what it asks.
    answer={changes:[]};
    const tracking=await say(MEMBER_GP,'/track Ship the coupon page',58,{name:'Mira'});
    const trackedTask=await s.tasks.track({event:tracking.id,project:P1,group:GP1_TOPIC,actor:{kind:'member',name:'Mira'},account:MEMBER_GP_ACCOUNT},{title:'Ship the coupon page'});
    while(await s.taskReads.run(50));
    assert.deepEqual([(await row(tracking.id)).state,(await row(tracking.id)).reason],['skipped','task_command']);
    const beforeRebuild=await liveTasks();
    await assert.rejects(s.taskReads.rebuild({admin:false,scope:GP1} as any,{project:P1,apply:false}),{status:403});
    for(const bad of [{project:P1},{project:P1,apply:true},{project:'p1',apply:false},{project:P1,apply:false,extra:1},{project:P1,apply:false,keep_hand_made:'yes'},{project:P1,apply:false,days:0},{project:P1,apply:false,days:'3'}])
      await assert.rejects(s.taskReads.rebuild(owner,bad),{code:'invalid_task_rebuild'},JSON.stringify(bad));
    const plan=await s.taskReads.rebuild(owner,{project:P1,apply:false}) as any;
    assert.deepEqual([plan.apply,plan.groups>=1,plan.tasks.total,plan.tasks.topics>=1,plan.tasks.by_hand>=1,plan.reads>0,plan.scan.messages>=30,plan.model_calls],
      [false,true,beforeRebuild.length,true,true,true,true,`${plan.reads+5*plan.scan.windows} to ${3*plan.reads+5*plan.scan.windows}`]);
    assert.equal((await liveTasks()).length,beforeRebuild.length,'a count changes nothing');
    // The rebuild: every task goes to the trash, with Undo, but the one that stands for the topic; what reads kept of
    // the lists is forgotten; the messages no read holds are scanned first while every read waits; then each read is
    // read again, oldest first, and its changes are new ones, never the trashed tasks again.
    scanAnswer=()=>[change('new',['title','stage'],{title:'Review every step',stage:'doing'})];
    answer={get changes(){
      const text=asked.at(-1)!.message?.text;
      if(text==='I am starting on the invoice export now')return [change('new',['title','stage'],{title:'Invoice export',stage:'doing'})];
      return text==='/track Ship the coupon page'?[change('new',['title'],{title:'Ship the coupon page'})]:[];
    }};
    const rebuilt=await s.taskReads.rebuild(owner,{project:P1,apply:true,operation_id:key+':rebuild'}) as any;
    assert.deepEqual([rebuilt.state,rebuilt.trashed>0,(await liveTasks()).map(task=>task.title)],['started',true,['Login page']],'only the task that stands for the topic stays');
    const thrown=await s.tasks.get(owner,invoice.id);
    assert.deepEqual([!!thrown.deleted_at,thrown.activity[0].actor,thrown.activity[0].undo],[true,{kind:'owner'},true],'in the trash, with Undo');
    assert.equal(Number((await db.query(`SELECT count(*) FROM task_checklists WHERE group_id=ANY($1)`,[[GP1,GP1_TOPIC]])).rows[0].count),0);
    const waitsAgain=(await db.query(`SELECT state,round,answer,extract(epoch FROM created_at)::bigint AS at FROM task_reads WHERE event_id=$1`,[started.id])).rows[0];
    assert.deepEqual([waitsAgain.state,waitsAgain.round,waitsAgain.answer,Number(waitsAgain.at)],['pending',1,null,start+5*60],'waits again, dated by its message');
    assert.equal(await s.taskReads.run(),0,'every read waits while the scan runs');
    const again=await s.taskReads.rebuild(owner,{project:P1,apply:true,operation_id:key+':rebuild'}) as any;
    assert.deepEqual([again.scan_id,again.state,again.trashed],[rebuilt.scan_id,'running',undefined],'the same rebuild again does nothing twice');
    const scansBefore=scanned.length;
    while(await s.taskReads.scanNext());
    const freshWindows=scanned.slice(scansBefore),freshText=freshWindows.flatMap(window=>window.messages.map((entry:any)=>entry.text));
    assert.ok(freshText.includes('Step 0 goes to review')&&freshText.includes('Nothing reads this'),'the messages no read holds');
    assert.ok(!freshText.includes('Liked the plan')&&!freshText.includes('I am starting on the invoice export now'),'a message a read holds waits for its read');
    assert.deepEqual(freshWindows.at(-1)!.pull_requests?.map((entry:any)=>entry.number),[8,7],'a window sees the pull requests as they stood at its last message');
    const reviewed=(await db.query(`SELECT id,extract(epoch FROM now()-updated_at)/86400 AS age FROM owner_tasks WHERE title='Review every step' AND deleted_at IS NULL`)).rows;
    assert.deepEqual([reviewed.length,Number(reviewed[0].age)<1],[1,true],'a new task, dated by its messages alone, so recent work stays current');
    while(await s.taskReads.run(50));
    assert.equal(Number((await db.query(`SELECT count(*) FROM task_reads WHERE state='pending'`)).rows[0].count),0);
    const invoices=(await db.query(`SELECT id FROM owner_tasks WHERE title='Invoice export' AND deleted_at IS NULL`)).rows;
    assert.deepEqual([invoices.length,invoices[0].id!==invoice.id],[1,true],'read again, the message adds its task anew');
    const shipped=(await db.query(`SELECT id FROM owner_tasks WHERE title='Ship the coupon page' AND deleted_at IS NULL`)).rows;
    assert.deepEqual([shipped.length,shipped[0].id!==trackedTask.id],[1,true],'a /track whose task went to the trash is read again, and its task comes back');
    assert.equal((await s.taskReads.scans(owner,P1)).scans[0]!.rebuild,true,'the owner sees the rebuild among the scans');

    // No model answers, such as with no credit left at its provider (ADR-0483): one read finds out for all of them, and they
    // wait as long as that lasts, up to a week. An odd answer is asked for again a few times, a little later each time.
    const waits=async(event:string)=>{const {state,tries,due}=(await db.query('SELECT state,tries,round(extract(epoch FROM next_at-now())/30)*30 AS due FROM task_reads WHERE event_id=$1',[event])).rows[0];
      return [state,tries,Number(due)];};
    const later=async(waited:string)=>{await db.query(`UPDATE task_reads SET next_at=now()+(waits_since IS NULL)::int*interval '1 day',waits_since=now()-$1::interval WHERE state='pending'`,[waited]);
      const from=asked.length;await s.taskReads.run();return asked.slice(from).map(question=>question.message.text);};
    answer=Error('runtime_unavailable');
    const lost=await say(OWNER,'Payment API is blocked by the login page',11,{name:'Owner'}),next=await say(OWNER,'The invoice comes next',12,{name:'Owner'}),calls=asked.length;
    assert.equal(await s.taskReads.run(),0);
    assert.deepEqual([asked.length-calls,await waits(lost.id),await waits(next.id)],[1,['pending',0,60],['pending',0,30]]);
    assert.equal(await s.taskReads.run(),0,'not asked again at once');
    assert.deepEqual([await later('10 hours'),await waits(lost.id),await waits(next.id)],[['Payment API is blocked by the login page'],['pending',0,3600],['pending',0,1800]]);
    assert.deepEqual([await later('8 days'),(await row(lost.id)).state,(await row(lost.id)).reason,(await row(next.id)).state],[['Payment API is blocked by the login page','The invoice comes next'],'failed','runtime_unavailable','failed']);
    answer={changes:[{task:'t1'}]};
    const odd=await say(OWNER,'Payment API is blocked again',13,{name:'Owner'});await s.taskReads.run();
    assert.deepEqual(await waits(odd.id),['pending',1,30]);
    for(let tries=2;tries<=READ_TRIES;tries++){await db.query('UPDATE task_reads SET next_at=now() WHERE event_id=$1',[odd.id]);await s.taskReads.run();}
    assert.deepEqual([(await row(odd.id)).state,(await row(odd.id)).reason],['failed','task_read_answer_rejected']);

    // A message whose secret check is still open waits too, looked at less and less often, and is read once it is checked.
    answer={changes:[]};
    const open=await say(OWNER,'The invoice is on its way',14,{name:'Owner',checked:false}),never=await say(OWNER,'Nobody ever checks this',15,{name:'Owner',checked:false});
    await s.taskReads.run();
    assert.deepEqual([(await row(open.id)).state,(await waits(open.id))[2]],['pending',0]);
    assert.deepEqual([await later('10 hours'),await waits(open.id)],[[],['pending',0,1800]]);
    await s.guards.prepare(open,'fixture',s.detect);
    assert.deepEqual([await later('6 days'),(await row(open.id)).state,(await row(never.id)).state],[['The invoice is on its way'],'done','pending']);
    assert.deepEqual([await later('8 days'),(await row(never.id)).state,(await row(never.id)).reason],[[],'skipped','not_ready']);

    // Why a task stands as it does is told as long as the chat goes back, and never from a message the owner hid since (ADR-0508).
    await s.guards.prepare(never,'fixture',s.detect);
    const explained=async(at:number)=>{await say(OWNER,'Any news?',at,{name:'Owner'});assert.equal(await s.taskReads.run(),1);return asked.at(-1)!.tasks.filter((entry:any)=>entry.because).map((entry:any)=>entry.title).sort();};
    assert.deepEqual(await explained(16),['Invoice export','Login page','Review every step','Ship the coupon page']);
    await s.retirements.set(owner,started.id,{retired:true,expected_revision:0,operation_id:key+':hide-started'});
    assert.deepEqual(await explained(16),['Login page','Review every step','Ship the coupon page']);
    assert.deepEqual(await explained(8*1440),[]);

    // Turned off again: a message asks for no read, and one that still waits is left unread.
    const waiting=await say(OWNER,'Payment API is done',16,{name:'Owner'});
    settings=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:settings.revision,auto_update:false});
    assert.equal(await row((await say(OWNER,'Not read',17)).id),undefined);
    assert.equal(await s.taskReads.run(),1);
    assert.equal((await row(waiting.id)).reason,'turned_off');
  } finally {restore();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});}
});
