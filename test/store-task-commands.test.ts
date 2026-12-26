import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {chatDirectory,installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {boardLink} from '../src/board-link.js';
import {isTaskCommand,TaskCommands,taskCommand} from '../src/stores/task-commands.js';
import {fixtureServices,fixtureTelegram,type FakeCall} from './fixture-agent.js';
import {GP1,GP1_TOPIC,GP1_TOPIC_KEY,GP4,GP_GROUP_IDS,MEMBER_GP,MEMBER_GP_ACCOUNT,MEMBER_GP_ID,NG_GROUP_IDS,OWNER,P1,fixtureChats,memberAppMembers,seedChats,seedGroups,
  seedMembers} from './fixture-groups.js';

const served=[...GP_GROUP_IDS,...NG_GROUP_IDS],owner:Reader={admin:true,scope:null};
/** A line and a list under it, as Telegram sends a message with a list: without a text. */
const listed=(first:string,...items:string[])=>({rich_message:{blocks:[{type:'paragraph',text:first},
  {type:'list',items:items.map(text=>({label:'•',has_checkbox:true,blocks:[{type:'paragraph',text}]}))}]}});

test('/status, /track, /list and /todo are read as commands only when they are this bot\'s own, and never from a forward',()=>{
  assert.deepEqual(taskCommand({text:'/status'},'Nocheh_Bot'),{name:'status',title:'',text:''});
  assert.deepEqual(taskCommand({text:' /Track   Fix the\n login  page '},null),{name:'track',title:'Fix the login page',text:'Fix the\n login  page'});
  assert.deepEqual(taskCommand({text:'/track@nocheh_bot Ship it'},'Nocheh_Bot'),{name:'track',title:'Ship it',text:'Ship it'});
  assert.deepEqual(taskCommand({text:'/status@Nocheh_Bot'},'Nocheh_Bot'),{name:'status',title:'',text:''});
  assert.deepEqual(taskCommand({text:'/list'},'Nocheh_Bot'),{name:'list',title:'',text:''});
  // /todo keeps its lines (ADR-0453).
  assert.deepEqual(taskCommand({text:'/todo@Nocheh_Bot\n- Book the hall\n2. Send invites'},'Nocheh_Bot'),{name:'todo',title:'- Book the hall 2. Send invites',text:'- Book the hall\n2. Send invites'});
  // Written with a list, it comes as a rich message, without a text (ADR-0515).
  assert.deepEqual(taskCommand(listed('/todo@Nocheh_Bot','Book the hall','Send invites'),'Nocheh_Bot'),{name:'todo',title:'☐ Book the hall ☐ Send invites',text:'☐ Book the hall\n☐ Send invites'});
  assert.equal(taskCommand(listed('Before Friday','/todo'),'Nocheh_Bot'),null);
  // A command that names a bot waits until this bot knows its own name, and is left alone when it names another.
  assert.equal(taskCommand({text:'/status@Nocheh_Bot'},null),'unknown_bot');
  assert.equal(taskCommand({text:'/status@Another_Bot'},'Nocheh_Bot'),null);
  for(const text of ['status','/statusnow','/tracker x','please /track this','/start','/track@ x','/lists','/todos x',7,null,undefined])assert.equal(taskCommand({text},'Nocheh_Bot'),null,String(text));
  assert.equal(taskCommand(null,'Nocheh_Bot'),null);
  // A forward carries words from elsewhere: it never runs a command (ADR-0250).
  assert.equal(taskCommand({text:'/track Fix it',forward_origin:{type:'user',sender_user:{id:9,first_name:'Someone'},date:1700000000}},'Nocheh_Bot'),null);
  // Auto update leaves every such message alone, whichever bot it names.
  for(const text of ['/status','/track Fix it','/track@Another_Bot x','  /STATUS  ','/list','/todo\nOne\nTwo'])assert.equal(isTaskCommand(text),true,text);
  for(const text of ['track this','/tracking',7,null])assert.equal(isTaskCommand(text),false,String(text));
});

// ADR-0399: fixed replies in a project's group, from storage alone. No agent runs.
test('/status answers with the group\'s tasks and /track adds one, with no agent and once per message',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-commands-')),base=Date.now(),key='task-commands:'+base;
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  // The topic has a name in Telegram, which the directory knows.
  const known=fixtureChats(served);known.chats.find(chat=>chat.id===GP1_TOPIC)!.title='Login flow';
  const restoreChats=installChatsForTest(chatDirectory(known)),restoreMembers=installMembersForTest(memberAppMembers());
  const started:unknown[]=[],replies:Record<string,any>[]=[];
  const runtime:FakeCall=async(operation,input)=>{
    if(operation==='guard.detect')return {literals:[]};
    assert.equal(operation,'run.start');started.push(input);return {state:'done',stage:'delivery'};
  };
  const fake=fixtureTelegram((operation,input)=>{if(operation==='telegram.reply')replies.push(JSON.parse(JSON.stringify(input)));});
  // The bot has a main Mini App, so /list and /todo get the button that opens it (ADR-0453).
  const telegram:FakeCall=async(operation,input,timeout)=>operation==='telegram.identity'?{...await fake(operation,input,timeout),main_app:true}:fake(operation,input,timeout);
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-commands:'+base),policy:()=>policy,runtime,telegram,
    memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');}),groupReplies:{mode:'addressed',names:['Nocheh']}});
  const authority=(family:string)=>db.query('SELECT epoch FROM workflow_owners WHERE family=$1',[family]).then(r=>({owner:'inngest' as const,epoch:Number(r.rows[0].epoch)}));
  let update=base;
  /** One group message through capture, preparation and its turn; returns the turn's state and the reply it sent. */
  const say=async(text:string|null,more:Record<string,unknown>={},from:string=OWNER,chat:string=GP1)=>{
    update++;
    const message={message_id:update,date:1700000000,chat:{id:Number(chat),type:'supergroup'},from:{id:Number(from),is_bot:false,first_name:from===OWNER?'Owner':'Mira'},...(text===null?{}:{text}),...more};
    const id=(await s.capture.capture({version:1,key:`telegram:123456:update:${update}`,origin:'live',kind:'telegram_update',bot_id:'123456',scope:chat,
      source_id:String(update),revision:'1',occurred_at:null,text,payload:{update_id:update,message}})).source.reference.id;
    assert.equal((await s.preparation.run(id,async()=>{throw Error('unexpected download');},'fixture',s.detect,await authority('preparation'))).state,'completed');
    const before=replies.length,result=await s.telegram.run(id,await authority('telegram'));
    return {id,state:result.state,reply:replies.slice(before),code:(await db.query('SELECT error_code FROM dispatches WHERE event_id=$1',[id])).rows[0]?.error_code??null};
  };
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await seedChats(db,known);await seedMembers(db,memberAppMembers());await seedGroups(db);
    await db.query('DELETE FROM owner_tasks');await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await s.tasks.create(owner,{operation_id:key+':api',title:'Payment API',scope:P1,group:GP1,priority:4});
    const made=async()=>(await db.query(`SELECT title,group_id,tracks_topic,origin,created_by->>'kind' AS by,created_by_account AS account,source_event FROM owner_tasks
      WHERE origin='chat' ORDER BY created_at,title`)).rows;
    const answer=(said:Awaited<ReturnType<typeof say>>)=>[said.state,said.reply.map(item=>[item.chat_id,item.text,item.send_class,item.presence])];

    // /status: the group's open tasks by stage, as its status message shows them, to the owner and to a member.
    const status=await say('/status');
    assert.deepEqual(answer(status),['completed',[[GP1,'P1\n\nTo do\n• Payment API\n   Urgent','card',false]]]);
    assert.equal(status.reply[0]?.button,undefined);
    // /list: the same list, with a button that opens the members' app on the project's list (ADR-0453).
    const open={text:'Open list',url:boardLink('Nocheh_Bot',{tab:'tasks',project:P1})};
    const list=await say('/list',{},MEMBER_GP);
    assert.deepEqual([...answer(list),list.reply[0]?.button],['completed',[[GP1,'P1\n\nTo do\n• Payment API\n   Urgent','card',false]],open]);
    assert.equal((await say('/status@Nocheh_Bot',{},MEMBER_GP)).reply[0]?.text,'P1\n\nTo do\n• Payment API\n   Urgent');
    // Another bot's command is an ordinary message: in a group that answers only what addresses Nocheh, it gets no turn.
    const other=await say('/status@Another_Bot');
    assert.deepEqual([other.state,other.code,other.reply],['skipped','not_addressed',[]]);

    // /track <title>: a task with those words, where it was sent, by who sent it, from that message.
    const fix=await say('/track  Fix the\n login page');
    assert.deepEqual(answer(fix),['completed',[[GP1,'📌 Fix the login page · To do','card',false]]]);
    const call=await say('/track@Nocheh_Bot Call the printer',{},MEMBER_GP);
    assert.equal(call.reply[0]?.text,'📌 Call the printer · To do');
    // As a reply to a message: that message's first line is the title.
    const posters=await say('/track',{reply_to_message:{message_id:5,date:1700000000,chat:{id:Number(GP1),type:'supergroup'},
      from:{id:Number(MEMBER_GP),is_bot:false,first_name:'Mira'},text:'  We need new posters before Friday \nand flyers too'}});
    assert.equal(posters.reply[0]?.text,'📌 We need new posters before Friday · To do');
    assert.deepEqual(await made(),[
      {title:'Fix the login page',group_id:GP1,tracks_topic:false,origin:'chat',by:'owner',account:null,source_event:fix.id},
      {title:'Call the printer',group_id:GP1,tracks_topic:false,origin:'chat',by:'member',account:MEMBER_GP_ACCOUNT,source_event:call.id},
      {title:'We need new posters before Friday',group_id:GP1,tracks_topic:false,origin:'chat',by:'owner',account:null,source_event:posters.id}]);
    // One message adds one task, whatever is built again.
    const again=await s.tasks.track({event:fix.id,project:P1,group:GP1,actor:{kind:'owner'},account:null},{title:'Fix the login page'});
    assert.equal((await made()).length,3);assert.equal(again.title,'Fix the login page');

    // /track alone in a topic starts tracking the topic, by its name. Telegram names the topic's first service message
    // as what the command replies to; it has no words. Sent again, it answers with the same task.
    const inTopic={message_thread_id:Number(GP1_TOPIC_KEY),is_topic_message:true,
      reply_to_message:{message_id:7,date:1700000000,chat:{id:Number(GP1),type:'supergroup'},forum_topic_created:{name:'Login flow',icon_color:7322096}}};
    assert.equal((await say('/track',inTopic)).reply[0]?.text,'📌 Login flow · To do');
    assert.equal((await say('/track',inTopic,MEMBER_GP)).reply[0]?.text,'📌 Login flow · To do');
    assert.deepEqual((await made()).filter(row=>row.tracks_topic).map(row=>[row.title,row.group_id]),[['Login flow',GP1_TOPIC]]);
    // With a title, a task of the topic like any other.
    assert.equal((await say('/track Reset password email',inTopic)).reply[0]?.text,'📌 Reset password email · To do');
    assert.deepEqual((await made()).filter(row=>row.title==='Reset password email').map(row=>[row.group_id,row.tracks_topic]),[[GP1_TOPIC,false]]);

    // /todo: one task per line, without its marks, by who sent it, from that message (ADR-0453); the reply lists them,
    // with the button.
    const todo=await say('/todo\n- Book the hall\n\nP2. Send the invites\n[ ] Order the cake',{},MEMBER_GP);
    assert.deepEqual([...answer(todo),todo.reply[0]?.button],['completed',[[GP1,'Added to the list:\n• Book the hall\n• Send the invites\n• Order the cake','card',false]],open]);
    const fromTodo=async(id:string)=>(await db.query(`SELECT title,group_id,created_by->>'kind' AS by,created_by_account AS account FROM owner_tasks WHERE source_event=$1
      ORDER BY created_at`,[id])).rows;
    assert.deepEqual(await fromTodo(todo.id),['Book the hall','Send the invites','Order the cake'].map(title=>({title,group_id:GP1,by:'member',account:MEMBER_GP_ACCOUNT})));
    // Built again, each line adds nothing twice.
    for(const [item,title] of ['Book the hall','Send the invites','Order the cake'].entries())
      await s.tasks.track({event:todo.id,project:P1,group:GP1,actor:{kind:'member',name:'Mira'},account:MEMBER_GP_ACCOUNT},{title},item);
    assert.equal((await fromTodo(todo.id)).length,3);
    // As a reply to a list someone wrote: that list's lines; in a topic, the tasks are the topic's.
    const pasted=await say('/todo',{...inTopic,reply_to_message:{message_id:8,date:1700000000,chat:{id:Number(GP1),type:'supergroup'},
      from:{id:Number(MEMBER_GP),is_bot:false,first_name:'Mira'},text:'1. Write the release note\n2. Tag the build'}});
    assert.equal(pasted.reply[0]?.text,'Added to the list:\n• Write the release note\n• Tag the build');
    assert.deepEqual((await fromTodo(pasted.id)).map(row=>[row.title,row.group_id]),[['Write the release note',GP1_TOPIC],['Tag the build',GP1_TOPIC]]);
    // Written with a list under it, and as a reply to such a message: both come without a text (ADR-0515).
    const rich=await say(null,listed('/todo','Hang the posters','Fold the chairs'),MEMBER_GP);
    assert.equal(rich.reply[0]?.text,'Added to the list:\n• Hang the posters\n• Fold the chairs');
    const others=(more:Record<string,unknown>,is_bot=false)=>({reply_to_message:{message_id:9,date:1700000000,chat:{id:Number(GP1),type:'supergroup'},from:{id:Number(MEMBER_GP),is_bot,first_name:'Mira'},...more}});
    assert.equal((await say('/todo',others(listed('Sweep the yard','Water the plants')))).reply[0]?.text,'Added to the list:\n• Sweep the yard\n• Water the plants');
    assert.equal((await say('/track',others(listed('Paint the fence','Buy paint')))).reply[0]?.text,'📌 Paint the fence · To do');
    // Nocheh's own pinned list holds tasks already: none is added twice.
    assert.match((await say('/todo',others(listed('Open tasks','Payment API'),true))).reply[0]?.text,/^Send \/todo with one to-do per line/);
    // Nothing to add, and a topic's own first message has no lines.
    assert.match((await say('/todo')).reply[0]?.text,/^Send \/todo with one to-do per line/);
    assert.match((await say('/todo',inTopic)).reply[0]?.text,/^Send \/todo with one to-do per line/);
    // The button needs the bot's main Mini App, its username and a project, and only /list and /todo carry it.
    const commands=new TaskCommands(db,s.projects,s.tasks,async()=>{throw Error('no sender');});
    const button=(text:string,space:string,main_app=true)=>commands.button({message:{text},space,identity:async()=>({username:'Nocheh_Bot',main_app})});
    assert.deepEqual([await button('/list',GP1),await button('/todo x',GP1_TOPIC)],[open,open]);
    assert.deepEqual([await button('/list',GP1,false),await button('/status',GP1),await button('/track x',GP1),await button('/list',GP4),await button('/list@Another_Bot',GP1)],
      [null,null,null,null,null]);

    // Nothing to add: the owner's own words say how, and the owner can change them.
    assert.match((await say('/track')).reply[0]?.text,/^Send \/track with a title/);
    await db.query(`UPDATE owner_prompts SET texts=texts||jsonb_build_object('tasks.group_texts',$1::text)`,['track_usage: عنوان را بعد از /track بنویسید.']);
    assert.equal((await say('/track')).reply[0]?.text,'عنوان را بعد از /track بنویسید.');
    await db.query(`UPDATE owner_prompts SET texts=texts-'tasks.group_texts'`);
    // A forward never runs a command (ADR-0250): it is an ordinary message.
    const forwarded=await say('/track Not mine',{forward_origin:{type:'user',sender_user:{id:9,is_bot:false,first_name:'Someone'},date:1700000000}});
    assert.deepEqual([forwarded.state,forwarded.code,forwarded.reply],['skipped','not_addressed',[]]);
    // A member whose tasks are read only reads the list and adds nothing.
    const count=(await made()).length,readOnly=installMembersForTest(memberAppMembers({[MEMBER_GP_ID]:{tasks:'read'}}));
    try {
      assert.match((await say('/track Not allowed',{},MEMBER_GP)).reply[0]?.text,/^You can read this project’s tasks/);
      assert.match((await say('/status',{},MEMBER_GP)).reply[0]?.text,/^P1\n\nTo do/);
      assert.match((await say('/todo Not allowed either',{},MEMBER_GP)).reply[0]?.text,/^You can read this project’s tasks/);
    } finally {readOnly();}
    // A group in no project has no list.
    assert.match((await say('/status',{},OWNER,GP4)).reply[0]?.text,/^This group is not in a project yet/);
    assert.match((await say('/track Nowhere',{},OWNER,GP4)).reply[0]?.text,/^This group is not in a project yet/);
    assert.equal((await made()).length,count);

    // Auto update leaves a command's message alone: read too, a /track would add its task twice (ADR-0395).
    for(let pass=0;pass<6;pass++)await s.taskReads.run();
    const read=async(id:string)=>{const row=(await db.query('SELECT state,reason FROM task_reads WHERE event_id=$1',[id])).rows[0];return [row.state,row.reason];};
    assert.deepEqual([await read(fix.id),await read(call.id),await read(todo.id),await read(rich.id)],Array(4).fill(['skipped','task_command']));
    // A command with no other words is never read at all (ADR-0346).
    assert.deepEqual([await read(status.id),await read(posters.id)],[['skipped','not_read'],['skipped','not_read']]);
    // No agent ran for any of it.
    assert.equal(started.length,0);
  } finally {restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});}
});
