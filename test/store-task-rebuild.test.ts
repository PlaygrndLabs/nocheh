import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {HttpError} from '../src/http.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {ensureConnection} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {AUTO_TASKS,AUTO_TITLES} from '../src/stores/tasks.js';
import {fixtureServices} from './fixture-agent.js';
import {readFileForTest} from './fixture-files.js';
import {GP_GROUP_IDS,MEMBER_GP,NG_GROUP_IDS,OWNER,fixtureChats,memberAppMembers,seedChats,seedMembers,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null};
const change=(task:string,set:string[],values:Record<string,unknown>={})=>({task,set,title:'',stage:'',priority:0,waits_on:[],blocked_by:[],due:'',sure:true,why:'The message says so.',...values});

// ADR-0473: a rebuild reads the last week's messages one by one, and the older ones in its scan. ADR-0472: what both write is
// dated by the messages it comes from, and a read still knows work that was finished in the month before its message.
test('a rebuild scans what is older than a week and dates work by its messages, and finished work stays known for a month',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-rebuild-')),key='task-rebuild:'+Date.now();
  // A group of its own, in a project of its own: the archive keeps every message a test writes.
  const A_TG='-100'+Number(String(Date.now()).slice(-9)),A=chatIdFor('telegram',A_TG),project=digest(key+':project');
  const served=[...GP_GROUP_IDS,...NG_GROUP_IDS,A_TG],base=fixtureChats(served);
  const fixture:FixtureChats={...base,chats:[...base.chats,{id:A,app:'telegram',kind:'group',parent_id:null,topic_key:null,state:'active',title:'Shop team',is_forum:false,account_id:null,app_type:'supergroup'}],
    ids:[...base.ids,{app:'telegram',external_id:A_TG,chat_id:A,state:'current'}]};
  const restoreChats=installChatsForTest(chatDirectory(fixture)),restoreMembers=installMembersForTest(memberAppMembers());
  // The questions about one message, about a window of messages, and about the reactions that no task got from those (ADR-0496).
  const asked:Record<string,any>[]=[],scanned:Record<string,any>[]=[],looked:Record<string,any>[]=[],turns:string[]=[],limits=new Set<string>();
  let answer:(question:any)=>unknown[]=()=>[],scanAnswer:(question:any)=>unknown[]=()=>[],lookAnswer:(question:any)=>unknown[]=()=>[];
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-rebuild-token'),policy:()=>({enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served}),
    runtime:async(operation,input:any,limit)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.notice'||operation==='telegram.approval')return {state:'done'};
      assert.equal(operation,'tasks.read');limits.add((input.mode??'read')+' '+limit);
      const question=JSON.parse(JSON.stringify(input.question)),[list,answers]=input.mode!=='scan'?[asked,answer]:question.messages.every((entry:any)=>entry.reaction)?[looked,lookAnswer]:[scanned,scanAnswer];
      list.push(question);turns.push(list===looked?'reactions':list===scanned?'messages':'one message');
      return {changes:answers(question)};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const now=Math.floor(Date.now()/60000)*60,ago=(days:number)=>now-days*86400,bot=9599,dana=9301,chat={id:Number(A_TG),type:'supergroup',title:'Shop team'};
  let serial=7000;
  const person=(id:string|number,first_name:string)=>({id:Number(id),is_bot:false,first_name});
  // An update of the group, as Nocheh's bot took it in at `at`: a message, a to-do list, an edit of `message`, or a reaction to it.
  const live=async(at:number,kind:string,fields:Record<string,unknown>,text:string|null,message=0)=>{
    const update=++serial,id=message||update;
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:String(bot),kind:'telegram_update',scope:A_TG,source_id:String(kind==='message_reaction'?update:id),revision:String(update),
      occurred_at:String(at),text,payload:{update_id:update,[kind]:{date:at,chat,message_id:id,...fields}}};
    const reference=(await s.capture.capture(envelope)).source.reference;await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:id};
  };
  const say=(from:string|number,name:string,text:string,at:number)=>live(at,'message',{from:person(from,name),text},text);
  const post=(items:string[],at:number)=>live(at,'message',{from:person(MEMBER_GP,'Mira'),checklist:{title:'Shop work',tasks:items.map((text,index)=>({id:index+1,text,completion_date:0})),
    others_can_add_tasks:true,others_can_mark_tasks_as_done:true}},['Shop work',...items.map(item=>'☐ '+item)].join('\n'));
  // A message of a Telegram Desktop export, with the reaction it lists on it: one of its own, or one Nocheh has as `message`. It may
  // answer another one, `reply`.
  const exported=async(from:string|number,name:string,text:string,at:number,message=0,by:{emoji:string;from:string;name:string;at:number}|null=null,reply=0,picture='')=>{
    const id=message||++serial,local=(moment:number)=>new Date(moment*1000).toISOString().slice(0,19),group={id:Number(A_TG.replace(/^-100/,'')),type:'private_supergroup',name:'Shop team'};
    const entry={type:'message',id,date:local(at),date_unixtime:String(at),from:name,from_id:'user'+from,text,...(reply?{reply_to_message_id:reply}:{}),
      ...(by?{reactions:[{type:'emoji',emoji:by.emoji,count:1,recent:[{from:by.name,from_id:'user'+by.from,date:local(by.at)}]}]}:{})};
    const event:Envelope={version:1,key:`telegram-desktop:${group.type}:${group.id}:${id}:${digest(JSON.stringify(entry))}`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',
      scope:A_TG,source_id:String(id),revision:digest(JSON.stringify(entry)),occurred_at:String(at),text,payload:{chat:group,message:entry}};
    const result=await s.imports.record(owner,{event,artifacts:picture?[{id:digest(digest(event.key)+':photo.jpg'),kind:'photo',source_ref:'photo.jpg',metadata:{},state:'pending'}]:[],derived:[]}) as any;
    const {reference}=await s.access.archive.captured(result.id);await s.guards.prepare(reference,'fixture',s.detect);if(picture)await readFileForTest(s,reference,'extracted_text',picture);
    return id;
  };
  const reads=async()=>(await db.query('SELECT event_id,state FROM task_reads WHERE put IS NULL ORDER BY created_at,event_id')).rows.map(row=>[row.event_id as string,row.state as string]);
  const words=(question:any)=>question.messages.map((entry:any)=>entry.text??[entry.from,entry.reaction,entry.about.text]);
  const task=(question:any,title:string)=>[...question.tasks,...question.other_tasks??[]].find((one:any)=>one.title===title);
  const dated=async(title:string)=>{const row=(await db.query('SELECT created_at,project_since,done_at FROM owner_tasks WHERE project_id=$1 AND title=$2 AND deleted_at IS NULL',[project,title])).rows[0];
    return [row.created_at,row.project_since,row.done_at].map(at=>at&&at.getTime()/1000);};
  const drain=async()=>{while(await s.taskReads.scanNext());while(await s.taskReads.run(50));};
  try {
    await seedChats(db,fixture);await seedMembers(db,memberAppMembers());
    await s.guards.reconcile();await s.guards.setMode('on');
    // No read or scan another test left waits before this test's own.
    for(const table of ['task_reads','task_scans'])await db.query(`DELETE FROM ${table}`);
    await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'Shop','','active',1,false)`,[project]);
    await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)`,[A,project]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    await ensureConnection(db as any,'telegram',String(bot));

    // Six weeks of the group. The first message is in an export alone; each of the others asks for its own read as it comes in.
    await exported(dana,'Dana','Where do we start?',ago(40));
    const [first,start,card,footer]=['Where do we start?','I start on the gift card page','The gift card page is live','I start on the footer links'];
    const begun=await say(OWNER,'Owner',start!,ago(20)),stranger=await say(dana,'Dana','Please add a wish list',ago(19)),list=await post(['Gift card page','Search page'],ago(18));
    const done=await say(OWNER,'Owner',card!,ago(17)),off=await say(OWNER,'Owner',footer!,ago(16));
    const liked=await live(ago(15.5),'message_reaction',{user:person(MEMBER_GP,'Mira'),old_reaction:[],new_reaction:[{type:'emoji',emoji:'👍'}]},null,done.message);
    const planned=await say(OWNER,'Owner','The search page is planned',ago(12)),recent=await say(OWNER,'Owner','The search page is next',ago(3));
    const edit=await live(ago(2),'edited_message',{date:ago(12),edit_date:ago(2),from:person(OWNER,'Owner'),text:'The search page is planned for May'},'The search page is planned for May',planned.message);
    const shipped=await say(OWNER,'Owner','The footer links are live',ago(1));
    while(await s.taskReads.run(50));
    assert.deepEqual((await db.query("SELECT event_id,reason FROM task_reads WHERE state='skipped'")).rows,[{event_id:stranger.id,reason:'sender_not_allowed'}]);
    // One of them came while auto update was off. And an export lists two reactions Nocheh never received.
    await db.query("UPDATE task_reads SET state='skipped',reason='turned_off' WHERE event_id=$1",[off.id]);
    await exported(OWNER,'Owner',card!,ago(17),done.message,{emoji:'🏆',from:OWNER,name:'Owner',at:ago(9)});
    await exported(OWNER,'Owner',footer!,ago(16),off.message,{emoji:'👀',from:MEMBER_GP,name:'Mira',at:ago(1)+60});

    // The last week is read one by one, an older message with an edit of that week too; of what is older, the to-do list, the
    // reaction Nocheh received and the message of someone who may not move tasks. The scan reads the rest, whether read before or not,
    // and once more the older reaction that only the export lists, should no task get it (ADR-0496).
    const kept=[stranger,list,liked,planned,recent,edit,shipped],before=await reads();
    const plan=await s.taskReads.rebuild(owner,{project,apply:false}) as any;
    assert.deepEqual([plan.reads,plan.scan,plan.model_calls],[kept.length+1,{messages:4,windows:2},'18 to 34']);
    assert.deepEqual([await reads(),before.length],[before,kept.length+3],'a count changes nothing');
    scanAnswer=question=>[change('new',['title','stage'],{title:'Gift card page',stage:'done',item:question.messages.find((entry:any)=>entry.text===card).id}),
      change('new',['title','stage'],{title:'Footer links',stage:'doing',item:question.messages.find((entry:any)=>entry.text===footer).id})];
    answer=question=>question.message.text==='The footer links are live'?[change(task(question,'Footer links').id,['stage'],{stage:'done'})]:[];
    asked.length=0;
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':1'});
    assert.deepEqual(await reads(),kept.map(read=>[read.id,'pending']),'the reads of what the scan reads are gone');
    await drain();
    assert.deepEqual(scanned.map(words),[[first,start,card,footer,['Owner',['🏆'],card]]]);
    assert.deepEqual(asked.map(question=>question.message.text??question.message.reaction??question.message.checklist.title),
      ['Shop work',['👍'],'The search page is planned','The search page is next','The search page is planned for May','The footer links are live',['👀']]);

    // Work is as old as what tells of it, not as the rebuild: so the group's list shows only what was finished in the last week.
    assert.deepEqual([await dated('Gift card page'),await dated('Footer links')],[[ago(17),ago(17),ago(17)],[ago(16),ago(16),ago(1)]]);
    assert.deepEqual((await s.tasks.seenIn(project,A)).done.map(item=>item.title),['Footer links']);
    // A read is shown finished work as of its message: in full while it is open or fresh, then by its title alone.
    const page=asked.map(question=>task(question,'Gift card page'));
    assert.deepEqual([page[0].stage,page[1].stage,page[3]],['done','done',{id:page[3].id,title:'Gift card page',closed:true}]);
    assert.equal(asked[0]!.message.checklist.items[0].task,page[0].id);

    // An item of a new list that has the title of work finished two weeks ago is that work once more: it gets its own task, and the
    // finished one is not shown beside it. One with the title of work finished yesterday stands for that.
    await post(['Gift card page','Footer links'],now);await s.taskReads.run();
    assert.deepEqual(asked.at(-1)!.message.checklist.items.map((item:any)=>[item.new,item.task]),[['n1',undefined],[undefined,task(asked.at(-1),'Footer links').id]]);
    assert.equal(task(asked.at(-1),'Gift card page'),undefined);
    // After a month the title goes too.
    await db.query("UPDATE owner_tasks SET done_at=now()-interval '31 days' WHERE project_id=$1 AND title='Gift card page'",[project]);
    await say(OWNER,'Owner','What is left?',now);await s.taskReads.run();
    assert.deepEqual([task(asked.at(-1),'Gift card page'),!!task(asked.at(-1),'Footer links')],[undefined,true]);

    // Another rebuild, a week later for that reaction: the scan shows it, and its own read goes.
    await db.query('UPDATE exported_reactions SET put_at=$1 WHERE put_at=$2',[ago(8),ago(1)+60]);
    assert.equal((await s.taskReads.rebuild(owner,{project,apply:false}) as any).reads,kept.length+2,'with the two new messages');
    scanned.length=0;scanAnswer=()=>[change('new',['title','stage'],{title:'Search page',stage:'doing',item:'m1'}),change('new',['title','stage'],{title:'Help page',stage:'todo',item:'m1'})];
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':2'});
    assert.equal((await db.query('SELECT 1 FROM task_reads WHERE put IS NOT NULL')).rowCount,0);
    await drain();
    assert.deepEqual(scanned.map(words),[[first,start,card,footer,['Owner',['🏆'],card],['Mira',['👀'],footer]]]);

    // A task may move twice within one window: each change starts from where the one before left it, also back to where the task stood.
    const moves=[['Search page','todo','m2'],['Search page','doing','m3'],['Help page','doing','m2'],['Help page','done','m4']] as const;
    scanAnswer=question=>moves.map(([title,stage,item])=>change(task(question,title).id,['stage'],{stage,item}));
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan'),project,[A]]);
    await drain();
    assert.deepEqual((await db.query(`SELECT t.title,array_agg(a.changes->'status_id'->>'to' ORDER BY a.id) AS moved,t.status_id FROM owner_tasks t JOIN owner_task_activity a ON a.task_id=t.id
      WHERE t.project_id=$1 AND t.deleted_at IS NULL AND a.changes ? 'status_id' GROUP BY t.id ORDER BY t.title`,[project])).rows,
      [{title:'Help page',moved:['doing','done'],status_id:'done'},{title:'Search page',moved:['todo','doing'],status_id:'doing'}]);

    // What five answers say of a busy window is a long list: what most of them make is written, and the guesses after it are counted.
    const busy=Array.from({length:15},(_,index)=>`Page number ${index+1}`);
    scanAnswer=()=>[...busy.map(title=>change('new',['title'],{title,item:'m1'})),change('page',['title'],{title:'No task of the list'}),...busy.map(title=>change('new',['title'],{title:title+', maybe',sure:false}))];
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan-2'),project,[A]]);
    await drain();
    assert.deepEqual((await db.query('SELECT state,windows,added,left_out FROM task_scans WHERE id=$1',[digest(key+':scan-2')])).rows,[{state:'done',windows:2,added:15,left_out:15}]);

    // A window is shown the messages right before it too (ADR-0477), each with the tasks the scan found it to be about.
    const old:number[]=[];
    for(let index=1;index<=42;index++)old.push(await exported(dana,'Dana',`Old message ${index}`,ago(60)+index*60));
    scanned.length=0;
    scanAnswer=question=>question.messages.filter((entry:any)=>entry.text==='Old message 40').map((entry:any)=>change('new',['title','stage'],{title:'Old work',stage:'doing',item:entry.id}));
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan-3'),project,[A]]);
    await drain();
    assert.deepEqual(scanned.map(question=>[question.before?.map((entry:any)=>[entry.id,entry.text,entry.tasks]),question.messages[0].text]),
      [[undefined,'Old message 1'],[Array.from({length:15},(_,index)=>[undefined,`Old message ${index+26}`,index===14?[task(scanned[1],'Old work').id]:undefined]),'Old message 41']]);

    // A window that fails is asked again at once with half as many messages, down to five; after one that works the next has all
    // it may have again (ADR-0486). So one whose answers never come in time holds up nothing, and no message is passed over.
    const all=[...Array.from({length:42},(_,index)=>`Old message ${index+1}`),first,start,card,footer];
    scanned.length=0;scanAnswer=question=>{if(question.messages.length>12)throw new HttpError(503,'runtime_unavailable');return [];};
    await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan-6'),project,[A]]);
    await drain();
    const texts=scanned.map(question=>question.messages.map((entry:any)=>entry.text).filter(Boolean) as string[]);
    assert.deepEqual(texts.slice(0,3).map(said=>[said.length,said[0]]),[[40,'Old message 1'],[20,'Old message 1'],[10,'Old message 1']]);
    assert.deepEqual([texts[3]!.length>20,texts[3]![0],texts[4]!.length,texts[5]!.length],[true,'Old message 11',20,10]);
    assert.deepEqual(texts.filter(said=>said.length<=12).flat().filter(text=>all.includes(text)),all);
    assert.deepEqual((await db.query('SELECT state,halved,problem FROM task_scans WHERE id=$1',[digest(key+':scan-6')])).rows,[{state:'done',halved:0,problem:null}]);

    // In a list too long for one question, the task that a message of the window answers, or is put on, keeps its place (ADR-0491).
    await db.query(`INSERT INTO owner_tasks SELECT (jsonb_populate_record(t,jsonb_build_object('id',md5('a'||n)||md5('b'||n),'title','Filler work '||n,'updated_at',now()-make_interval(days=>n)))).*
      FROM owner_tasks t,generate_series(1,$2::int) n WHERE t.project_id=$1 AND t.title='Old work' AND t.deleted_at IS NULL`,[project,AUTO_TASKS+AUTO_TITLES]);
    await db.query(`UPDATE owner_tasks SET updated_at=now()-interval '400 days' WHERE project_id=$1 AND title='Old work'`,[project]);
    scanAnswer=()=>[];
    const last=async(scan:string)=>{scanned.length=0;await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+scan),project,[A]]);await drain();return scanned.at(-1)!;};
    const without=await last(':scan-7');
    await exported(dana,'Dana','Old message 40',ago(60)+40*60,old[39],{emoji:'✅',from:OWNER,name:'Owner',at:ago(9)+60});
    const ticked=await last(':scan-8');
    assert.deepEqual([without,ticked].map(question=>question.tasks.length+question.other_tasks.length),[AUTO_TASKS+AUTO_TITLES,AUTO_TASKS+AUTO_TITLES]);
    assert.equal(task(without,'Old work'),undefined);
    // In full are the ones that last had news around the time of the window, here 60 days ago, whatever came since (ADR-0496).
    const full=without.tasks.flatMap((entry:any)=>/^Filler work (\d+)$/.exec(entry.title)?.[1]??[]).map(Number);
    assert.deepEqual([full.length>40,Math.min(...full)>25,Math.max(...full)<95],[true,true,true]);
    assert.deepEqual(ticked.messages.filter((entry:any)=>entry.about?.text==='Old message 40').map((entry:any)=>[entry.reaction,entry.about.tasks]),[[['✅'],[task(ticked,'Old work').id]]]);
    await db.query("DELETE FROM owner_tasks WHERE project_id=$1 AND title LIKE 'Filler work %'",[project]);

    // A scan passes over some of what its windows hold. Once it is over, each last word on the work it left open, a reaction or an
    // answer that it tied to nothing, gets a read of its own, after every other read (ADR-0492).
    const day=(days:number,minutes=0)=>ago(days)+minutes*60;
    const tell=(text:string,at:number,ticked=0,reply=0,picture='')=>exported(dana,'Dana',text,at,0,ticked?{emoji:'✅',from:MEMBER_GP,name:'Mira',at:day(ticked)}:null,reply,picture);
    await tell('Please paint the door',day(56),55);
    // Two are ticked on their picture, which has no words of its own (ADR-0494), one on a question sent right after it. A picture
    // between two asks is neither's.
    await tell('Please hang the sign',day(57));await tell('',day(57,1),56.5,0,'A sign on the floor');
    await tell('Please fix the lamp',day(54));await tell('',day(54,1),53);
    await tell('Please order paper',day(52));await tell('Who has the keys?',day(52,1),51);
    await tell('Please print the labels',day(50));await tell('',day(50,1),49);await tell('Please pack the boxes',day(50,2));
    // One is answered, and that answer too; one is answered with other talk, which is ticked; and one has later news once it is its turn.
    const page1=await tell('Please write the returns page',day(48)),soon=await tell('I am on it',day(47),0,page1);await tell('It is online now',day(46),0,soon);
    const table=await tell('Please build the size table',day(45));await tell('Lunch at one?',day(44),43,table);
    await tell('Please clean the desk',day(42),41);await say(OWNER,'Owner','I clean the desk now',now);
    const work=['paint the door','hang the sign','fix the lamp','order paper','print the labels','pack the boxes','write the returns page','build the size table','clean the desk'];
    scanAnswer=question=>question.messages.filter((entry:any)=>work.includes(entry.text?.slice(7))).map((entry:any)=>change('new',['title','stage'],{title:entry.text.slice(7),stage:'todo',item:entry.id}));
    const left=async(scan:string,since:number|null=null)=>{await db.query('INSERT INTO task_scans(id,project_id,groups,since,until) VALUES($1,$2,$3,to_timestamp($4),now())',[digest(key+scan),project,[A],since]);
      while(await s.taskReads.scanNext());
      return (await db.query("DELETE FROM task_reads WHERE state='pending' AND put ? 'tasks'")).rowCount;};
    looked.length=0;assert.equal(await left(':scan-9'),9);
    // First it asks again about the reactions that no task got, or only one that a rebuild put in the trash (ADR-0496), each on its
    // message, a picture with the words beside it.
    assert.deepEqual(looked.map(words),[[['Mira',['✅'],'Please hang the sign A sign on the floor'],['Mira',['✅'],'Who has the keys?'],['Mira',['✅'],'Lunch at one?'],['Mira',['👀'],footer]]]);
    scanAnswer=()=>[];assert.equal(await left(':scan-10',day(46.5)),4,'a scan since some day has the words since then read');
    // The owner may have the same done to a list that a scan built before that: counted first, and each asked once.
    const ask=async(apply:boolean)=>{const said=await s.taskReads.readLastWords(owner,{project,group:A,apply});if(apply){await assert.rejects(s.taskReads.readLastWords(owner,{project,group:A,apply}),{code:'task_scan_running'});while(await s.taskReads.scanNext());}return said;};
    const counted={groups:1,windows:1,reads:9,model_calls:'14 to 32'};
    assert.deepEqual([await ask(false),await ask(true),await ask(true)],[{apply:false,...counted},{apply:true,...counted},{apply:true,groups:1,windows:1,reads:0,model_calls:5}]);
    // A read changes only the work its word may be about, whatever else the reader names.
    const move=(question:any,title:string,stage:string,item='')=>change(task(question,title).id,['stage'],{stage,item}),stages:Record<string,[string,string]>={'I clean the desk now':['clean the desk','doing'],'I am on it':['write the returns page','doing'],
      'It is online now':['write the returns page','done']};
    answer=question=>{const {message,about}=question,told=stages[message.text];
      return told?[move(question,...told)]:about?[move(question,work.find(title=>about[0].text.includes(title))??'order paper','done'),move(question,'pack the boxes','done')]:[];};
    asked.length=0;await drain();
    assert.deepEqual(asked.map(question=>{const [under]=question.about??question.replies_to??[{}];return [question.message.text??question.message.reaction,under.text,under.tasks?.map((name:string)=>question.tasks.find((one:any)=>one.id===name).title)];}),
      [['I clean the desk now',undefined,undefined],[['✅'],'Please hang the sign A sign on the floor',['hang the sign']],[['✅'],'Please paint the door',['paint the door']],[['✅'],'Please fix the lamp',['fix the lamp']],[['✅'],'Who has the keys?',undefined],
        ['I am on it','Please write the returns page',['write the returns page']],['It is online now','I am on it',['write the returns page']],['Lunch at one?','Please build the size table',['build the size table']]]);
    assert.deepEqual((await db.query("SELECT put->'reaction' AS reaction,reason FROM task_reads WHERE put ? 'tasks' AND state='skipped' ORDER BY created_at")).rows,[{reaction:['✅'],reason:'moved_on'},{reaction:['✅'],reason:'moved_on'}]);
    // What it changes is as old as the word.
    const finished=(await db.query(`SELECT title,extract(epoch FROM done_at)::int AS at,extract(epoch FROM updated_at)::int AS touched FROM owner_tasks WHERE project_id=$1 AND title=ANY($2::text[]) AND deleted_at IS NULL
      AND status_id='done' ORDER BY done_at`,[project,work])).rows;
    assert.deepEqual(finished,([['hang the sign',56.5],['paint the door',55],['fix the lamp',53],['order paper',51],['write the returns page',46]] as const).map(([title,days])=>({title,at:day(days),touched:day(days)})));

    // The reactions that no task got are asked about ten at a time as they were put (ADR-0496), with the talk around their messages,
    // which names the tasks it was about, and with the other reactions there. One that a task got, or that has a read of its own, is
    // not asked about.
    for(let index=1;index<=12;index++)await exported(dana,'Dana',`Old message ${index*3}`,ago(60)+index*180,old[index*3-1],{emoji:'✅',from:OWNER,name:'Owner',at:day(59,index)});
    const at=async(title:string)=>(await db.query(`SELECT status_id AS stage,extract(epoch FROM created_at)::int AS made,extract(epoch FROM done_at)::int AS done,extract(epoch FROM updated_at)::int AS touched
      FROM owner_tasks WHERE project_id=$1 AND title=$2 AND deleted_at IS NULL`,[project,title])).rows[0];
    const returns=await at('write the returns page');
    lookAnswer=question=>question.messages.length<10?[change(task(question,'Count the chairs').id,['stage'],{stage:'done',item:'m1'})]:[change('new',['title','stage'],{title:'Count the chairs',stage:'done',item:'m1'}),
      move(question,'Old work','done','m2'),move(question,'write the returns page','todo','m3'),move(question,'print the labels','done','m99')];
    looked.length=0;assert.deepEqual(await ask(true),{apply:true,groups:1,windows:2,reads:0,model_calls:10});
    const olds=(numbers:number[])=>numbers.map(index=>`Old message ${index}`),range=(from:number,to:number)=>Array.from({length:to-from+1},(_,index)=>from+index);
    assert.deepEqual(looked.map(question=>question.messages.map((entry:any)=>entry.about.text)),[olds(range(1,10).map(index=>index*3)),[...olds([33,36]),footer]]);
    const shown=(question:any)=>question.before.map((entry:any)=>entry.text??`${entry.reaction} ${entry.about.text}`);
    assert.deepEqual(looked.map(shown),[olds(range(1,35)),[...olds(range(28,41)),'✅ Old message 30',card,footer,`👍 ${card}`,`🏆 ${card}`,'✅ Old message 40']]);
    assert.deepEqual(looked[1]!.before.filter((entry:any)=>entry.tasks).map((entry:any)=>[entry.text,entry.tasks]),[['Old message 40',[task(looked[1],'Old work').id]],[card,[task(looked[1],'Help page').id]]]);
    // What one of them tells is as old as that one, and work with later news stays as that has it.
    assert.deepEqual([await at('Count the chairs'),(await at('Old work')).stage,(await at('Old work')).done,(await at('Old work')).touched],[{stage:'done',made:day(59,1),done:day(59,1),touched:day(59,11)},'done',day(59,2),day(59,2)]);
    assert.deepEqual([await at('write the returns page'),(await at('print the labels')).stage],[returns,'todo']);
    // A window that fails is asked again with half as many. What a task got meanwhile, also without a change, is not asked again.
    lookAnswer=question=>{if(question.messages.length>2)throw new HttpError(503,'runtime_unavailable');return [];};
    looked.length=0;await ask(true);
    assert.deepEqual([looked.slice(0,3).map(question=>question.messages.length),looked.filter(question=>question.messages.length<=2).flatMap(question=>question.messages.map((entry:any)=>entry.about.text))],
      [[9,5,2],[...olds([...range(3,10).map(index=>index*3),36]),footer]]);
    lookAnswer=()=>[];
    // A scan of several groups, here the same one twice, reads the messages of all of them first.
    turns.length=0;await db.query('INSERT INTO task_scans(id,project_id,groups,until) VALUES($1,$2,$3,now())',[digest(key+':scan-11'),project,[A,A]]);while(await s.taskReads.scanNext());
    assert.deepEqual(turns.filter((turn,index)=>turn!==turns[index-1]),['messages','reactions']);
    assert.deepEqual((await db.query('SELECT state,spot,puts FROM task_scans WHERE id=$1',[digest(key+':scan-11')])).rows,[{state:'done',spot:2,puts:true}]);

    // While no model answers at all, a scan then waits for up to a day and goes on where it was (ADR-0483); a window whose
    // answers cannot be used is tried five times.
    const refuse=(status:number)=>()=>{throw new HttpError(status,'runtime_unavailable');};
    const again=async(scan:string,waited='0 hours')=>{await db.query('UPDATE task_scans SET next_at=now(),waits_since=waits_since-$2::interval WHERE id=$1',[digest(key+scan),waited]);await s.taskReads.scanNext();
      const row=(await db.query('SELECT state,windows,waits_since IS NOT NULL AS waits,round(extract(epoch FROM next_at-now())/60) AS due FROM task_scans WHERE id=$1',[digest(key+scan)])).rows[0];
      return [row.state,row.windows,row.waits,Number(row.due)];};
    for(const scan of [':scan-4',':scan-5'])await db.query('INSERT INTO task_scans(id,project_id,groups,until,next_at) VALUES($1,$2,$3,now(),$4)',[digest(key+scan),project,[A],'infinity']);
    scanAnswer=refuse(503);
    for(let tries=0;tries<8;tries++)assert.deepEqual(await again(':scan-4'),['running',0,true,tries<3?0:5]);
    assert.deepEqual(await again(':scan-4','10 hours'),['running',0,true,30]);
    scanAnswer=()=>[];assert.deepEqual(await again(':scan-4'),['running',1,false,0]);
    scanAnswer=refuse(503);assert.deepEqual(await again(':scan-4'),['running',1,true,0]);
    assert.deepEqual((await again(':scan-4','25 hours')).slice(0,2),['failed',1]);
    scanAnswer=refuse(400);const tried:unknown[]=[];
    for(let tries=1;tries<=5;tries++){const [state,,,due]=await again(':scan-5');tried.push(state==='running'?due:state);}
    assert.deepEqual(tried,[0,0,0,40,'failed']);
    // A new rebuild's scan reads the answers among those last words again, so their reads go and are not counted.
    assert.equal((await s.taskReads.rebuild(owner,{project,apply:false}) as any).reads,kept.length+3);
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':3'});
    assert.equal((await db.query('SELECT 1 FROM task_reads WHERE put IS NOT NULL')).rowCount,0);
    // And its list starts empty, so it asks again about each older reaction, whatever task it was on before: here 22.
    assert.equal((await s.taskReads.readLastWords(owner,{project,group:A,apply:false})).windows,3);
    // The answer to a window may take longer than the one about a new message (ADR-0488).
    assert.deepEqual([...limits].sort(),['read 120000','scan 180000']);
  } finally {
    // What this test wrote outside the archive goes, so a later test finds no project or read of it.
    await db.query('DELETE FROM task_reads WHERE project_id=$1 OR group_id=$2',[project,A]);
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_scans WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_checklists WHERE group_id=$1',[A]);
    await db.query('DELETE FROM project_assignments WHERE project_id=$1',[project]);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  }
});
