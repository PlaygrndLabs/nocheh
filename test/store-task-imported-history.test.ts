import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {ChatSeeder} from '../src/stores/chat-seed.js';
import {ensureConnection,startChatDirectory} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {readFileForTest} from './fixture-files.js';
import {ALI,GP1,GP_GROUP_IDS,NG_GROUP_IDS,OWNER,fixtureChats,memberAppMembers,seedAssignee,seedChats,seedMembers,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null};
const change=(task:string,set:string[],values:Record<string,unknown>={})=>({task,set,title:'',stage:'',priority:0,waits_on:[],blocked_by:[],due:'',sure:true,why:'The message says so.',...values});
/** One message of a Telegram Desktop export of a group, sent at the second `at`, as the archive import writes it: the sender by name and `from_id`
 *  alone, the send time as the event's time, and the forum topic it was sent in, `topic`, beside it. */
const desktop=(group:string,fields:{id:number;type?:string;text:string}&Record<string,unknown>,at:number,topic?:number):Envelope=>{
  const chat={id:Number(group.replace(/^-100/,'')),type:'private_supergroup',name:'Fixture group'};
  const message={type:'message',date:new Date(at*1000).toISOString().slice(0,19),date_unixtime:String(at),...fields},revision=digest(JSON.stringify(message));
  return {version:1,key:`telegram-desktop:${chat.type}:${chat.id}:${message.id}:${revision}`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_'+message.type,scope:group,
    source_id:String(message.id),revision,occurred_at:String(at),text:message.text,payload:{chat,message,...(topic?{topic_id:topic}:{})}};
};

// ADR-0447: a group's imported history, a Telegram Desktop export of its messages from before, is its chat for the
// task tracker too: reads are shown it, the workflow note and a history scan read it, and a rebuild counts it. The
// export's copies of Nocheh's own messages are left out, as its live ones are. ADR-0448: a rebuild may redo one group.
test('the task tracker reads a group\'s imported history but not Nocheh\'s own exported messages, and rebuilds one group alone',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-history-')),key='task-history:'+Date.now();
  // Two groups of their own in a project of their own, since the archive keeps every message a test writes: A, a forum
  // with a topic, and B.
  const tail=Number(String(Date.now()).slice(-9)),A_TG='-100'+tail,B_TG='-100'+(tail+1);
  const A=chatIdFor('telegram',A_TG),A_TOPIC=chatIdFor('telegram',A_TG,'7'),B=chatIdFor('telegram',B_TG),project=digest(key+':project');
  const served=[...GP_GROUP_IDS,...NG_GROUP_IDS,A_TG,B_TG],base=fixtureChats(served);
  const group=(id:string,title:string,forum:boolean)=>({id,app:'telegram' as const,kind:'group' as const,parent_id:null,topic_key:null,state:'active' as const,title,is_forum:forum,account_id:null,app_type:'supergroup'});
  const fixture:FixtureChats={...base,chats:[...base.chats,group(A,'Group A',true),
      {id:A_TOPIC,app:'telegram',kind:'topic',parent_id:A,topic_key:'7',state:'active',title:'Releases',is_forum:false,account_id:null,app_type:null},group(B,'Group B',false)],
    ids:[...base.ids,{app:'telegram',external_id:A_TG,chat_id:A,state:'current'},{app:'telegram',external_id:B_TG,chat_id:B,state:'current'}]};
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  const restoreChats=installChatsForTest(chatDirectory(fixture)),restoreMembers=installMembersForTest(memberAppMembers());
  const asked:Record<string,any>[]=[],learned:Record<string,any>[]=[],scanned:Record<string,any>[]=[];
  let scanAnswer:(question:any)=>unknown[]=()=>[];
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-history-token'),policy:()=>policy,
    runtime:async(operation,input:any)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.notice'||operation==='telegram.approval')return {state:'done'};
      assert.equal(operation,'tasks.read');
      if(input.mode==='workflow'){learned.push(JSON.parse(JSON.stringify(input.question)));return {note:'Work moves from build to review.'};}
      if(input.mode==='scan'){scanned.push(JSON.parse(JSON.stringify(input.question)));return {changes:scanAnswer(scanned.at(-1)!)};}
      if(input.mode==='look')return {changes:[]};
      asked.push(JSON.parse(JSON.stringify(input.question)));
      return {changes:[]};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const start=1_800_000_000,bot=9399,dana=9301;
  let serial=5000;
  // A live Telegram update of a group, `at` minutes after the start, as Nocheh's bot `bot` took it in.
  const say=async(from:string,text:string,at:number,{chat=A_TG,name='Owner'}:{chat?:string;name?:string}={})=>{
    const update=++serial;
    const payload={update_id:update,message:{date:start+at*60,chat:{id:Number(chat),type:'supergroup',title:'Fixture group'},message_id:update,from:{id:Number(from),is_bot:false,first_name:name},text}};
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:String(bot),kind:'telegram_update',scope:chat,source_id:String(update),revision:String(update),
      occurred_at:String(start+at*60),text,payload};
    const reference=(await s.capture.capture(envelope)).source.reference;await s.guards.prepare(reference,'fixture',s.detect);return reference;
  };
  // One exported message, sent `at` minutes after the start.
  const imported=async(user:number,name:string,text:string,at:number,chat=A_TG)=>{
    const event=desktop(chat,{id:++serial,from:name,from_id:'user'+user,text},start+at*60);
    const result=await s.imports.record(owner,{event,artifacts:[],derived:[]}) as any;
    const source=(await s.access.archive.captured(result.id)).reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:key+':'+name,...body});
  const live=async()=>(await db.query(`SELECT title FROM owner_tasks WHERE project_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`,[project])).rows.map(row=>row.title as string);
  try {
    await seedChats(db,fixture);await seedMembers(db,memberAppMembers());
    await s.guards.reconcile();await s.guards.setMode('on');
    // No read or scan another test left waits before this test's own.
    for(const table of ['task_reads','task_scans'])await db.query(`DELETE FROM ${table}`);
    await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'History','','active',1,false)`,[project]);
    await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) SELECT space,$1,'assigned',1 FROM unnest($2::text[]) space`,[project,[A,B]]);
    // A fixture database is shared: the one bot account of Nocheh's here is `bot`, as a live update named it.
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    await ensureConnection(db as any,'telegram',String(bot));
    // Ali is someone People knows, by his Telegram account.
    await seedAssignee(db,'Ali the reviewer',ALI,'Ali T',[A]);
    await add('a',{title:'Old work in A',scope:project,group:A});
    await add('topic',{title:'Releases',scope:project,group:A_TOPIC,tracks_topic:true});
    await add('b',{title:'Work in B',scope:project,group:B});
    await add('loose',{title:'Work in no group',scope:project});

    // A's history from before Nocheh joined, with one message of Nocheh's own bot account, and a line of B's.
    for(let index=0;index<32;index++)await imported(index%2?dana:Number(ALI),index%2?'Dana':'Ali T','History line '+index,index-40);
    await imported(bot,'Helper Bot','Saved: the history is in',-8);
    await imported(dana,'Dana','B history line',-8,B_TG);

    // The workflow note is learned from the imported history, which is enough on its own; Nocheh's message is left out.
    assert.equal(await s.taskReads.learnWorkflows(10),1);
    assert.equal(learned.length,1);
    assert.deepEqual(learned[0]!.messages.slice(0,2).map((entry:any)=>[entry.from,entry.text]),[['Ali T','History line 0'],['Dana','History line 1']]);
    assert.equal(learned[0]!.messages.length,32,'never Nocheh\'s own message');

    // A live message's read is shown the history before it, with who sent each, and Ali as the person People knows.
    await say(OWNER,'The export page is done',0);
    assert.equal(await s.taskReads.run(),1);
    const chat=asked[0]!.chat as any[],ali=asked[0]!.people.find((person:any)=>person.name==='Ali the reviewer').id;
    const history=chat.filter(entry=>/^History line /.test(entry.text));
    assert.equal(history.length,32);
    assert.deepEqual([history[0].from,history[0].text,history[0].person,history[1].from,history[1].person],['Ali T','History line 0',ali,'Dana',undefined]);
    assert.ok(!chat.some(entry=>entry.text==='Saved: the history is in'||entry.text==='B history line'),'not Nocheh\'s message, nor another group\'s');

    // A rebuild counts the history it would scan. With `group`, it counts that group alone.
    const whole=await s.taskReads.rebuild(owner,{project,apply:false}) as any;
    assert.deepEqual([whole.groups,whole.tasks.total,whole.reads,whole.scan.messages],[2,4,1,34]);
    const plan=await s.taskReads.rebuild(owner,{project,group:A,apply:false}) as any;
    assert.deepEqual(plan,{apply:false,group:A,groups:1,tasks:{total:2,open:2,closed:0,archived:0,by_hand:2,topics:1},reads:1,
      scan:{messages:33,windows:1},model_calls:'6 to 8'});
    for(const bad of [{project,group:7,apply:false},{project,group:'',apply:false}])
      await assert.rejects(s.taskReads.rebuild(owner,bad),{code:'invalid_task_rebuild'},JSON.stringify(bad));
    await assert.rejects(s.taskReads.rebuild(owner,{project,group:GP1,apply:false}),{status:404,code:'task_group_not_found'},'another project\'s group');
    await assert.rejects(s.taskReads.rebuild(owner,{project,group:A_TOPIC,apply:false}),{status:404,code:'task_group_not_found'},'a topic is rebuilt with its group');
    assert.equal((await live()).length,4,'a count changes nothing');

    // A alone: its task goes to the trash; its topic's, B's and the one in no group stay. Its history is scanned while
    // its read waits, then the read is read again.
    scanAnswer=question=>question.messages.some((entry:any)=>entry.text==='History line 5')?[change('new',['title','stage'],{title:'Work from the history',stage:'doing'})]:[];
    const rebuilt=await s.taskReads.rebuild(owner,{project,group:A,apply:true,operation_id:key+':a'}) as any;
    assert.deepEqual([rebuilt.state,rebuilt.group,rebuilt.trashed],['started',A,1]);
    assert.deepEqual(await live(),['Releases','Work in B','Work in no group']);
    await assert.rejects(s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':a'}),{status:409,code:'task_rebuild_conflict'},'the same operation for other groups');
    assert.equal(await s.taskReads.run(),0,'reads wait while the scan runs');
    while(await s.taskReads.scanNext());
    const texts=scanned.flatMap(question=>question.messages.map((entry:any)=>entry.text));
    assert.equal(texts.filter(text=>/^History line /.test(text)).length,32);
    assert.ok(!texts.includes('Saved: the history is in')&&!texts.includes('B history line'),'not Nocheh\'s message, nor another group\'s');
    assert.ok(!texts.includes('The export page is done'),'a message a read holds waits for its read');
    const first=scanned[0]!.messages.find((entry:any)=>entry.text==='History line 0');
    assert.deepEqual([first.from,first.person],['Ali T',scanned[0]!.people.find((person:any)=>person.name==='Ali the reviewer').id]);
    while(await s.taskReads.run(50));
    assert.equal(asked.at(-1)!.message.text,'The export page is done','read again');
    assert.deepEqual(await live(),['Releases','Work in B','Work in no group','Work from the history']);

    // ADR-0512: that one group fell silent about work says nothing of another, where the talk may have gone on. So a scan is not shown what
    // the owner closed for silence alone in the project's other groups, and what its own group says of that work makes a task there. Of the
    // work that somebody ended it is shown what ended in the month before its first message, in every group (ADR-0472).
    const ago=(days:number)=>start-days*86400;
    for(const [title,space,state,days] of [['Order the tent',B,null,100],['Sweep the hall',A_TOPIC,null,100],['Print the banner',B,'done',100],['Rent a van',B,'dropped',100],['Paint the fence',B,'done',130]] as const) {
      const {id,revision}=await add('was '+title,{title,scope:project,group:space});
      if(state)await s.tasks.update(owner,id,{operation_id:key+':ends '+title,expected_revision:revision,state});
      await db.query(`UPDATE owner_tasks SET updated_at=to_timestamp($2),created_at=to_timestamp($2),project_since=to_timestamp($2),done_at=CASE WHEN state<>'open' THEN to_timestamp($2) END WHERE id=$1`,[id,ago(days)]);
    }
    assert.deepEqual(await s.tasks.closeOld(owner,{operation_id:key+':silent',scope:project,days:60}),{closed:2});
    for(const chat of [A_TG,B_TG])await imported(dana,'Dana','The tent is not ordered yet',(ago(90)-start)/60,chat);
    const shownTo=async(space:string)=>{
      scanned.length=0;await db.query('INSERT INTO task_scans(id,project_id,groups,since,until) VALUES($1,$2,$3,to_timestamp($4),to_timestamp($5))',[digest(key+':scan:'+space),project,[space],ago(91),ago(89)]);
      while(await s.taskReads.scanNext());
      assert.equal(scanned.length,1);return [...scanned[0]!.tasks,...scanned[0]!.other_tasks].map((task:any)=>task.title as string).sort();
    };
    const all=['Print the banner','Releases','Rent a van','Work from the history','Work in B','Work in no group'];
    scanAnswer=()=>[change('new',['title','stage'],{title:'Order the tent',stage:'todo',item:'m1'})];
    assert.deepEqual(await shownTo(A),[...all,'Sweep the hall'].sort());
    assert.deepEqual((await db.query(`SELECT group_id,state FROM owner_tasks WHERE project_id=$1 AND title='Order the tent' ORDER BY created_at`,[project])).rows,[{group_id:B,state:'dropped'},{group_id:A,state:'open'}]);
    scanAnswer=()=>[];
    assert.deepEqual(await shownTo(B),['Order the tent','Order the tent',...all],'its own closed one too');
  } finally {
    // What this test wrote outside the archive goes, so a later test finds no project, note or read of it.
    await db.query('DELETE FROM task_reads WHERE project_id=$1 OR group_id=ANY($2::text[])',[project,[A,A_TOPIC,B]]);
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_scans WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_workflows WHERE group_id=ANY($1::text[])',[[A,B]]);
    await db.query('DELETE FROM task_checklists WHERE group_id=ANY($1::text[])',[[A,A_TOPIC,B]]);
    await db.query('DELETE FROM project_assignments WHERE project_id=$1',[project]);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  }
});

// ADR-0509: what was said in a forum topic is read as that topic's chat. The chat list here is the product's own, not one a test installs, so a topic
// has a place only where something gave it one.
test('a rebuild is shown all it counts of an export: topics Nocheh never saw, by their name now, and what was said before the group had topics',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-topics-')),key='task-topics:'+Date.now();
  const group='-100'+Number(String(Date.now()).slice(-9)),project=digest(key+':project'),policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:[group]};
  const scanned:Record<string,any>[]=[],looked:Record<string,any>[]=[],work:Record<string,string>={};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-topics-token'),policy:()=>policy,
    runtime:async(operation,input:any)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.notice'||operation==='telegram.approval')return {state:'done'};
      assert.equal(operation,'tasks.read');
      const question=JSON.parse(JSON.stringify(input.question));
      if(input.mode!=='scan'){if(input.mode==='look')looked.push(question);return {changes:[]};}
      scanned.push(question);
      // A message is about the work it names here: it starts it, or changes nothing of it when it is on the list. A tick moves it on.
      return {changes:question.messages.flatMap((entry:any)=>{
        if(entry.reaction?.[0]==='✅'&&entry.about.tasks)return [change(entry.about.tasks[0],['stage'],{stage:'doing',item:entry.id})];
        const title=work[entry.text],known=question.tasks.find((task:any)=>task.title===title)?.id;
        return title?[known?change(known,[],{item:entry.id}):change('new',['title','stage'],{title,stage:'todo',item:entry.id})]:[];
      })};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const start=1_800_000_000,restoreChats=installChatsForTest(chatDirectory(fixtureChats([])));
  try {
    // Nocheh serves the group and has heard nothing in it.
    await new ChatSeeder(stores,policy).values([group]);
    const loader=await startChatDirectory(db,()=>policy);
    try {
      const space=(await loader.current()).resolve('telegram',group)!;
      await s.guards.reconcile();await s.guards.setMode('on');
      for(const table of ['task_reads','task_scans'])await db.query(`DELETE FROM ${table}`);
      await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'Topics','','active',1,false)`,[project]);
      await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)`,[space,project]);
      const dana={from:'Dana',from_id:'user9301'},opener={actor:'Dana',actor_id:'user9301',text:''};
      // An export numbers what was said before the group became a supergroup below zero.
      const history:[Parameters<typeof desktop>[1],number?,string?][]=[[{id:-999_000_900,...dana,text:'The stall needs a roof'}],[{id:-999_000_899,...dana,text:'It is up now',reply_to_message_id:-999_000_900}],
        [{id:3,type:'service',action:'topic_created',title:'Seeds',...opener},3],[{id:4,...dana,text:'Order the beans',reply_to_message_id:3},3],
        [{id:5,type:'service',action:'topic_edit',new_title:'Seed orders',reply_to_message_id:3,...opener},3],[{id:6,...dana,text:'Who has the keys?'}]];
      const bring=async(entries:typeof history,from=0)=>{
        for(const [index,[message,topic,shows]] of entries.entries()) {
          const event=desktop(group,message,start+(from+index)*60,topic),artifacts=shows?[{kind:'photo',source_ref:'desktop:photo:'+message.photo,metadata:{}}]:[];
          const result=await s.imports.record(owner,{event,artifacts,derived:[]}) as any,source=(await s.access.archive.captured(result.id)).reference;
          await s.guards.prepare(source,'fixture',s.detect);if(shows)await readFileForTest(s,source,'extracted_text',shows);
        }
      };
      await bring(history);
      const plan=await s.taskReads.rebuild(owner,{project,group:space,apply:false}) as any;
      assert.deepEqual([plan.reads,plan.scan.messages],[0,4]);
      await s.taskReads.rebuild(owner,{project,group:space,apply:true,operation_id:key+':all'});
      while(await s.taskReads.scanNext());
      const shown=scanned.flatMap(question=>question.messages as any[]);
      assert.deepEqual(shown.map(entry=>[entry.topic,entry.text]),[[undefined,'The stall needs a roof'],[undefined,'It is up now'],['Seed orders','Order the beans'],[undefined,'Who has the keys?']]);
      assert.match(JSON.stringify(shown[1].replies_to),/The stall needs a roof/);

      // ADR-0511: a look at open work shows the talk of the topic it was spoken of in, so what became of it is there however much the
      // group wrote elsewhere meanwhile. It goes on for sixty messages of that topic (ADR-0516).
      const chatter=Array.from({length:70},(_,index)=>`Chatter ${index+1}`),talk=(question:any)=>question.messages.map((entry:any)=>entry.text);
      await bring([[{id:7,...dana,text:'Bring the ladder'}],[{id:8,...dana,text:'Sow the peas',reply_to_message_id:3},3],...chatter.map((text,index):typeof history[number]=>[{id:9+index,...dana,text}]),
        [{id:79,...dana,text:'The rake is with the seeds',reply_to_message_id:3},3],[{id:80,...dana,text:'The peas are in the ground',reply_to_message_id:3},3]],history.length);
      Object.assign(work,{'Bring the ladder':'Ladder','Sow the peas':'Peas','Chatter 20':'Rake','Chatter 65':'Broom','The rake is with the seeds':'Rake'});
      await s.taskReads.rebuild(owner,{project,group:space,apply:true,operation_id:key+':looks'});
      while(await s.taskReads.scanNext());
      assert.deepEqual(looked.map(question=>[question.look_at.map((task:any)=>task.title),talk(question)]),[
        [['Ladder','Peas'],['The stall needs a roof','It is up now','Order the beans','Who has the keys?','Bring the ladder','Sow the peas',...chatter.slice(0,60),'The rake is with the seeds','The peas are in the ground']],
        // The broom's news came after the talk that the ladder's topic was shown up to, so it has a question of its own.
        [['Broom'],chatter.slice(59)],
        // The rake was asked for in the group's General chat and spoken of last in the topic.
        [['Rake'],['Order the beans','Sow the peas',...chatter.slice(14),'The rake is with the seeds','The peas are in the ground']]]);

      // ADR-0513: a scan shows what is put on a picture without a word, or answers it, with the words it was sent with, as the read of a new
      // message does. What others write in another topic meanwhile does not stand between the two.
      const mira={from:'Mira',from_id:'user9302'},put=(emoji:string,at:number)=>({reactions:[{type:'emoji',emoji,count:1,recent:[{...mira,date:new Date((start+at*60)*1000).toISOString().slice(0,19)}]}]});
      work['The gate is built']='Gate';scanned.length=looked.length=0;
      await bring([[{id:160,...dana,text:'The gate is built',reply_to_message_id:3},3],[{id:161,...mira,text:'Lunch is here'}],
        [{id:162,...dana,text:'',photo:'(File not included)',reply_to_message_id:3,...put('✅',180)},3],[{id:163,...dana,text:'',photo:'photos/163.jpg',reply_to_message_id:3,...put('🎉',181)},3,'A green gate'],
        [{id:164,...mira,text:'It sticks a little',reply_to_message_id:162},3],...chatter.map((text,index):typeof history[number]=>[{id:165+index,...mira,text:'Later: '+text}])],100);
      await db.query('INSERT INTO task_scans(id,project_id,groups,since,until) VALUES($1,$2,$3,to_timestamp($4),to_timestamp($5))',[digest(key+':pictures'),project,[space],start+100*60,start+200*60]);
      while(await s.taskReads.scanNext());
      const on=(question:any)=>question.messages.flatMap((entry:any)=>{const about=entry.about??entry.replies_to;return about?.text?[[entry.reaction?.[0]??entry.text,about.from,about.text,about.tasks?.map((name:string)=>[...question.tasks,...question.look_at??[]].find((task:any)=>task.id===name).title)]]:[];});
      const ticks=[['✅','Dana','The gate is built',['Gate']],['🎉','Dana','The gate is built A green gate',['Gate']]];
      assert.deepEqual(scanned.map(on),[[['It sticks a little','Dana','The gate is built',undefined]],ticks]);
      assert.deepEqual(looked.map(on),[[['It sticks a little','Dana','The gate is built',['Gate']],...ticks]]);
    } finally {loader.stop();}
  } finally {
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_scans WHERE project_id=$1',[project]);
    await db.query('DELETE FROM project_assignments WHERE project_id=$1',[project]);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  }
});
