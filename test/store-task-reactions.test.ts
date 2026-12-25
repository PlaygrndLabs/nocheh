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
import {fixtureServices} from './fixture-agent.js';
import {readFileForTest} from './fixture-files.js';
import {ALI,GP_GROUP_IDS,MEMBER_GP,NG_GROUP_IDS,OWNER,fixtureChats,memberAppMembers,seedAssignee,seedChats,seedMembers,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null};
/** A reaction as an export lists it: its emoji, or a custom one, which it names by a file, and who put it, how many minutes
 *  after the start. */
type Listed={emoji?:string;by:{user:number;name:string;at:number}[]};

// ADR-0460: whoever reads a group's chat for its task list also sees the reactions on its messages, each at its own time
// and with the message it is on: a tick often says what no message says.
test('a read, the workflow note and a history scan are shown who put which reaction on which message, and when',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-reactions-')),key='task-reactions:'+Date.now();
  // A group of its own, a forum with a topic, in a project of its own: the archive keeps every message a test writes.
  const tail=Number(String(Date.now()).slice(-9)),A_TG='-100'+tail,A=chatIdFor('telegram',A_TG),A_TOPIC=chatIdFor('telegram',A_TG,'7'),project=digest(key+':project');
  const served=[...GP_GROUP_IDS,...NG_GROUP_IDS,A_TG],base=fixtureChats(served);
  const fixture:FixtureChats={...base,chats:[...base.chats,
      {id:A,app:'telegram',kind:'group',parent_id:null,topic_key:null,state:'active',title:'Shop team',is_forum:true,account_id:null,app_type:'supergroup'},
      {id:A_TOPIC,app:'telegram',kind:'topic',parent_id:A,topic_key:'7',state:'active',title:'Website',is_forum:false,account_id:null,app_type:null}],
    ids:[...base.ids,{app:'telegram',external_id:A_TG,chat_id:A,state:'current'}]};
  const restoreChats=installChatsForTest(chatDirectory(fixture)),restoreMembers=installMembersForTest(memberAppMembers());
  const asked:Record<string,any>[]=[],learned:Record<string,any>[]=[],scanned:Record<string,any>[]=[],looked:Record<string,any>[]=[],named:string[][]=[];
  let answer:(question:any)=>unknown[]=()=>[],scanAnswer:(question:any)=>unknown[]=()=>[];
  const change=(set:string[],values:Record<string,unknown>)=>({task:'new',set,title:'',stage:'',priority:0,waits_on:[],blocked_by:[],due:'',sure:true,why:'',...values});
  // What Telegram says the custom emojis it knows stand for; null while it cannot be asked.
  let telegram:Record<string,string>|null={'5400000000000000001':'✅','5400000000000000002':'🏆'};
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-reactions-token'),policy:()=>({enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served}),
    runtime:async(operation,input:any)=>{
      if(operation==='guard.detect')return {literals:String(input.text).includes('saffronpass')?['saffronpass']:[]};
      if(operation==='telegram.notice'||operation==='telegram.approval')return {state:'done'};
      if(operation==='telegram.custom_emoji') {
        named.push(input.ids);
        if(!telegram)throw new HttpError(503,'telegram_unavailable');
        return {emoji:Object.fromEntries(input.ids.filter((id:string)=>telegram![id]).map((id:string)=>[id,telegram![id]]))};
      }
      assert.equal(operation,'tasks.read');
      const question=JSON.parse(JSON.stringify(input.question));
      if(input.mode==='workflow'){learned.push(question);return {note:'A tick means the work is done.'};}
      (input.mode==='look'?looked:input.mode==='scan'?scanned:asked).push(question);
      return {changes:input.mode==='look'?[]:(input.mode==='scan'?scanAnswer:answer)(question)};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  // Two days ago, on the minute: a rebuild's scan reads up to now, so also a reaction put after the last message, and what the
  // last week brought is read one by one (ADR-0473).
  const start=Math.floor(Date.now()/60000)*60-2*86400,bot=9499,dana=9301,eve=9302;
  let serial=9000;
  const live=async(at:number,fields:(update:number)=>Record<string,unknown>,text:string|null,id=0)=>{
    const update=++serial,chat={id:Number(A_TG),type:'supergroup',title:'Shop team'};
    const payload={update_id:update,...Object.fromEntries(Object.entries(fields(update)).map(([name,value])=>[name,{date:start+at*60,chat,...value as object}]))};
    const envelope:Envelope={version:1,key:key+':'+update,origin:'live',bot_id:String(bot),kind:'telegram_update',scope:A_TG,source_id:String(id||update),revision:String(update),
      occurred_at:String(start+at*60),text,payload};
    const reference=(await s.capture.capture(envelope)).source.reference;await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:update};
  };
  const person=(id:string|number,first_name:string)=>({id:Number(id),is_bot:false,first_name});
  // A live message, `at` minutes after the start, in the group or its topic, or one that answers another; and a reaction to
  // one, which replaces what the same person had on it.
  const say=(from:string|number,name:string,text:string,at:number,topic=false,replies=0)=>live(at,update=>({message:{message_id:update,from:person(from,name),text,...(topic?{message_thread_id:7,is_topic_message:true}:{}),
    ...(replies?{reply_to_message:{message_id:replies,date:start,chat:{id:Number(A_TG),type:'supergroup'}}}:{})}}),text);
  const react=(from:string|number,name:string,message:number,at:number,now:object[],before:object[]=[])=>live(at,()=>({message_reaction:{message_id:message,user:person(from,name),old_reaction:before,new_reaction:now}}),null);
  // A picture without a word, and what Nocheh reads in it; null for one with nothing to read.
  const picture=async(from:string|number,name:string,at:number,shows:string|null)=>{
    const {message,...source}=await live(at,update=>({message:{message_id:update,from:person(from,name),photo:[{file_id:key+update,file_unique_id:'p'+update,width:90,height:90}]}}),null);
    await readFileForTest(s,source,shows===null?'extraction_status':'extracted_text',shows??'Nothing to read');return message;
  };
  const emoji=(...list:string[])=>list.map(one=>({type:'emoji',emoji:one})),custom=(...ids:string[])=>ids.map(id=>({type:'custom_emoji',custom_emoji_id:id}));
  // One message of a Telegram Desktop export, which writes the local time where it was made, here 4 hours ahead.
  const local=(at:number)=>new Date((start+at*60+4*3600)*1000).toISOString().slice(0,19);
  const imported=async(user:number,name:string,text:string,at:number,reactions?:Listed[],{id=++serial,emojis={},replies}:{id?:number;emojis?:Record<string,string>;replies?:number}={})=>{
    const chat={id:Number(A_TG.replace(/^-100/,'')),type:'private_supergroup',name:'Shop team'};
    const message={type:'message',id,date:local(at),date_unixtime:String(start+at*60),from:name,from_id:'user'+user,text,
      ...(replies?{reply_to_message_id:replies}:{}),...(reactions?{reactions:reactions.map(({emoji,by})=>({...(emoji?{type:'emoji',emoji}:{type:'custom_emoji',document_id:'stickers/AnimatedSticker.tgs'}),count:by.length,
        recent:by.map(({user,name,at})=>({from:name,from_id:'user'+user,date:local(at)}))}))}:{})};
    const event:Envelope={version:1,key:`telegram-desktop:${chat.type}:${chat.id}:${id}:${digest(JSON.stringify(message))}`,origin:'import',bot_id:'desktop-export',
      kind:'telegram_desktop_message',scope:A_TG,source_id:String(id),revision:digest(JSON.stringify(message)),occurred_at:String(start+at*60),text,payload:{chat,message}};
    const result=await s.imports.record(owner,{event,export:{emojis},artifacts:[],derived:[]}) as any;
    await s.guards.prepare((await s.access.archive.captured(result.id)).reference,'fixture',s.detect);return result;
  };
  // The reactions among a question's messages, without the times, which are checked on their own, or the ids of a scan's.
  const put=(messages:any[])=>messages.filter(entry=>'reaction' in entry).map(({at:_at,id:_id,...entry})=>entry);
  const when=(at:number)=>new Date((start+at*60)*1000).toISOString().slice(0,16).replace('T',' ');
  const minutes=(messages:any[])=>messages.filter(entry=>'reaction' in entry).map(entry=>(Date.parse(entry.at.replace(' ','T')+':00Z')/1000-start)/60);
  const alias=(question:any)=>question.people.find((one:any)=>one.name==='Ali the reviewer').id as string;
  const task=(question:any,title:string)=>[...question.tasks,...question.other_tasks??[]].find((one:any)=>one.title===title).id as string;
  const branch='wallet-screen | Show what is left on a card | The amount left, the last five uses';
  try {
    await seedChats(db,fixture);await seedMembers(db,memberAppMembers());
    await s.guards.reconcile();await s.guards.setMode('on');
    // No read or scan another test left waits before this test's own. Times are told in UTC here.
    for(const table of ['task_reads','task_scans'])await db.query(`DELETE FROM ${table}`);
    await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'Shop','','active',1,false)`,[project]);
    await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1)`,[A,project]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    await ensureConnection(db as any,'telegram',String(bot));
    await seedAssignee(db,'Ali the reviewer',ALI,'Ali T',[A]);
    await s.tasks.create(owner,{operation_id:key+':card',title:'Gift card balance page',scope:project,group:A});

    // 46 messages from before Nocheh joined. On the fourth, a like by Eve and one by Nocheh's own account soon after, and
    // Ali's own picture 40 minutes later, long after the messages that follow; on the last, a like after everything. The
    // sixth and the forty-third answer the fourth.
    const from=serial,textOf=new Map<string,string>();
    for(let index=0;index<46;index++)textOf.set((await imported(index%2?dana:Number(ALI),index%2?'Dana':'Ali T',index===3?branch:'History line '+index,index,
      index===3?[{emoji:'👍',by:[{user:eve,name:'Eve',at:4},{user:bot,name:'Helper Bot',at:4}]},{by:[{user:Number(ALI),name:'Ali T',at:43}]}]:
      index===45?[{emoji:'🎉',by:[{user:dana,name:'Dana',at:90}]}]:undefined,index===5||index===42?{replies:from+4}:{})).id,index===3?branch:'History line '+index);
    const on={at:when(3),from:'Dana',text:branch},last={at:when(45),from:'Dana',text:'History line 45'},newest=serial;

    // The workflow note is learned from the messages with the reactions on them, so it can say what one means to the team.
    assert.equal(await s.taskReads.learnWorkflows(10),1);
    assert.deepEqual(put(learned[0]!.messages),[{from:'Eve',reaction:['👍'],about:on},{from:'Ali T',reaction:['custom emoji'],about:on},{from:'Dana',reaction:['🎉'],about:last}]);
    assert.deepEqual(minutes(learned[0]!.messages),[4,43,90]);
    assert.equal((await db.query('SELECT messages FROM task_workflows WHERE group_id=$1',[A])).rows[0].messages,46,'a reaction is no message');

    // A history scan reads 40 messages at a time. A reaction comes in the window it was put in, with its message, however
    // long ago that was sent; the last window has the ones put after the last message. Each change names what it comes from.
    const said=(question:any,which:(entry:any)=>boolean)=>question.messages.find(which).id as string;
    scanAnswer=question=>question.messages.some((entry:any)=>entry.text===branch)
      ?[change(['title','stage'],{title:'Wallet screen',stage:'doing',item:said(question,entry=>entry.text===branch),why:'Dana posted the branch.'})]
      :[change(['stage'],{task:question.messages.find((entry:any)=>entry.reaction&&entry.from==='Ali T').about.tasks[0],stage:'done',item:said(question,entry=>entry.reaction&&entry.from==='Ali T'),why:'Ali ticked it.'}),
        change([],{task:task(question,'Wallet screen'),item:said(question,entry=>entry.text==='History line 44'),why:'Ali tells of it.'}),
        change(['title'],{title:'Check the card',item:'m99',why:'Nobody knows where from.'})];
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':rebuild'});
    while(await s.taskReads.scanNext());
    assert.equal(scanned.length,2);
    assert.deepEqual(scanned.map(question=>question.messages.map((entry:any)=>entry.id).join()),[41,8].map(count=>Array.from({length:count},(_,index)=>'m'+(index+1)).join()));
    // A later window is told which task the message was about that a reaction is on, or a reply answers (ADR-0465), and since
    // when it stands as it does: since the message, or the reaction, that a read or a scan set it from (ADR-0468).
    const wallet=task(scanned[1],'Wallet screen'),since=(question:any,title:string)=>question.tasks.find((one:any)=>one.title===title).since;
    assert.equal(since(scanned[1],'Wallet screen'),when(3));
    assert.deepEqual(put(scanned[0]!.messages),[{from:'Eve',reaction:['👍'],about:on}]);
    assert.deepEqual(put(scanned[1]!.messages),[{from:'Ali T',person:alias(scanned[1]),reaction:['custom emoji'],about:{...on,tasks:[wallet]}},{from:'Dana',reaction:['🎉'],about:last}]);
    assert.deepEqual(scanned.flatMap(question=>question.messages.filter((entry:any)=>entry.replies_to).map((entry:any)=>[entry.text,entry.replies_to])),
      [['History line 5',on],['History line 42',{...on,tasks:[wallet]}]]);
    // A look at what is open then (ADR-0498) sees the reactions on the messages it shows, each at its own time, with the task it was about.
    assert.deepEqual(looked.map(question=>[question.look_at.map((one:any)=>one.title),put(question.messages),minutes(question.messages)]),
      [[['Check the card'],[{from:'Dana',reaction:['🎉'],about:{...last,tasks:[looked[0]!.look_at[0].id]}}],[90]]]);
    // The history says which message each change comes from, or who put the reaction on it; the last of the window when it names none.
    const made=async(title:string)=>{const id=(await db.query('SELECT id FROM owner_tasks WHERE project_id=$1 AND title=$2 AND deleted_at IS NULL',[project,title])).rows[0].id;
      return (await s.tasks.get(owner,id)).activity.map((item:any)=>[item.why,item.message.from,textOf.get(item.message.event)]);};
    assert.deepEqual(await made('Wallet screen'),[['Ali ticked it.','Ali the reviewer',branch],['Dana posted the branch.','Dana',branch]]);
    assert.deepEqual((await made('Check the card')).map((item:string[])=>item[2]),['History line 45']);
    // And it was added when Dana posted the branch, and finished when Ali ticked it (ADR-0472).
    const dated=(await db.query("SELECT created_at,done_at FROM owner_tasks WHERE project_id=$1 AND title='Wallet screen' AND deleted_at IS NULL",[project])).rows[0];
    assert.deepEqual([dated.created_at,dated.done_at].map(at=>(at.getTime()/1000-start)/60),[3,43]);
    scanAnswer=()=>[];
    assert.deepEqual([minutes(scanned[0]!.messages),minutes(scanned[1]!.messages)],[[4],[43,90]]);
    assert.equal(scanned[1]!.messages.findIndex((entry:any)=>entry.reaction)-1,scanned[1]!.messages.findIndex((entry:any)=>entry.text==='History line 43'),'in the order it all happened');
    assert.deepEqual([scanned[1]!.history.to,scanned[1]!.messages.length],[scanned[1]!.messages.at(-1).at,8]);
    assert.equal((await db.query('SELECT messages FROM task_scans WHERE project_id=$1',[project])).rows[0].messages,46);

    // A live reaction is read with the message it is on and when that was sent; its own chat does not show it again. Which
    // emoji a custom one stands for, Telegram tells: while it cannot be asked, that read waits, and no other does.
    await db.query('DELETE FROM task_reads');
    const page=await say(MEMBER_GP,'Mira','The export page is up, saffronpass opens it',200,true),plan=await say(OWNER,'Owner','Shall we ship it on Monday?',201);
    await react(OWNER,'Owner',page.message,202,emoji('👀'));
    await react(OWNER,'Owner',page.message,203,custom('5400000000000000001'),emoji('👀'));
    await react(MEMBER_GP,'Mira',page.message,204,emoji('🔥'));
    await react(MEMBER_GP,'Mira',page.message,205,[],emoji('🔥'));
    await react(MEMBER_GP,'Mira',plan.message,206,emoji('👍','🎉'));
    await react(dana,'Dana',newest,207,emoji('👏'),emoji('🎉'));
    await react(OWNER,'Owner',newest-1,208,emoji('👌'));
    const known=telegram;telegram=null;
    await s.taskReads.run(50);
    assert.deepEqual((await db.query(`SELECT state,tries,waits_since IS NULL AS free FROM task_reads WHERE state<>'done' AND state<>'skipped'`)).rows,[{state:'pending',tries:0,free:false}]);
    telegram=known;await db.query('UPDATE task_reads SET next_at=now()');await s.taskReads.run(50);
    const reactions=asked.filter(question=>question.message.reaction);
    assert.deepEqual(reactions.map(question=>[question.topic,question.message.from,question.message.reaction,question.about[0].at,question.about[0].text.slice(0,18)]),
      [[null,'Mira',['👍','🎉'],when(201),'Shall we ship it o'],[null,'Owner',['👌'],when(44),'History line 44'],['Website','Owner',['✅'],when(200),'The export page is']],'not one that was replaced or taken back, nor one of someone who may not move tasks');
    assert.deepEqual(reactions.map(question=>put(question.chat).filter(entry=>entry.from===question.message.from)),[[],[],[]]);
    // A reaction or a reply to a message that only an export brought is read with it all the same, and with the task the scan
    // found it to be about while it changed nothing (ADR-0465).
    await say(OWNER,'Owner','This one is out',209,false,newest-1);await s.taskReads.run();
    const reply=asked.at(-1)!,old=(question:any)=>[{at:when(44),from:'Ali T',person:alias(question),text:'History line 44',tasks:[task(question,'Wallet screen')]}];
    assert.deepEqual([reactions[1]!.about,reply.message.text,reply.replies_to],[old(reactions[1]),'This one is out',old(reply)]);
    assert.equal(since(reply,'Wallet screen'),when(43),'the message that changed nothing of it does not count');

    // The read of a later message is shown them as they stand: each person's newest, in place of the one an export lists too,
    // and none that was taken back. A topic and its group stay two conversations.
    const chatOf=async(text:string,at:number,topic=false)=>{asked.length=0;await say(OWNER,'Owner',text,at,topic);await s.taskReads.run();assert.equal(asked.length,1);return asked[0]!.chat as any[];};
    const group=await chatOf('What is left?',300),lines=put(group);
    assert.deepEqual(lines.map(entry=>[entry.from,entry.reaction,entry.about.text]),
      [['Eve',['👍'],branch],['Ali T',['custom emoji'],branch],['Mira',['👍','🎉'],'Shall we ship it on Monday?'],['Dana',['👏'],'History line 45'],['Owner',['👌'],'History line 44']]);
    assert.deepEqual(minutes(group),[4,43,206,207,208]);
    assert.deepEqual(group.filter(entry=>entry.replies_to).map(entry=>[entry.text,entry.replies_to]),[['History line 5',on],['History line 42',on],['This one is out',{at:when(44),from:'Ali T',person:alias(asked[0]),text:'History line 44'}]],
      'with the message each reply answers');
    const topic=await chatOf('And here?',301,true);
    assert.deepEqual(put(topic).map(entry=>[entry.from,entry.reaction]),[['Owner',['✅']]]);
    assert.match(put(topic)[0].about.text,/^The export page is up, .+ opens it$/);
    assert.ok(!JSON.stringify([topic,asked]).includes('saffronpass'));
    // One put after the message that is read has not happened yet.
    assert.deepEqual(put(await chatOf('Good morning',205)).map(entry=>entry.from),['Eve','Ali T']);

    // A chat is read without Telegram too, with a custom emoji it never told of as just that. One Telegram does not know stays
    // so, and none is asked about again once Telegram has answered.
    telegram=null;await react(MEMBER_GP,'Mira',page.message,302,custom('5400000000000000002','5400000000000000003'));
    const marks=async(at:number)=>put(await chatOf('Good morning',at,true)).map(entry=>entry.reaction);
    assert.deepEqual(await marks(303),[['✅'],['custom emoji','custom emoji']]);
    telegram=known;named.length=0;
    assert.deepEqual([await marks(304),await marks(305)],[[['✅'],['🏆','custom emoji']],[['✅'],['🏆','custom emoji']]]);
    assert.deepEqual(named,[['5400000000000000002','5400000000000000003']]);

    // ADR-0464: Nocheh received these messages and no reaction on them. A later export lists the reactions: one hours after its
    // message, one on a message from before Nocheh came, one of someone who may not move tasks, and one that Nocheh did receive.
    await db.query('DELETE FROM task_reads');
    const built=await say(OWNER,'Owner','The balance page is built',400),fine=await say(MEMBER_GP,'Mira','Looks good to me',401),next=await say(OWNER,'Owner','Next is the export',600);
    await react(OWNER,'Owner',fine.message,402,emoji('👌'));await db.query("DELETE FROM task_reads WHERE event_id NOT IN (SELECT unnest($1::text[]))",[[built.id,fine.id,next.id]]);
    const mark={'stickers/AnimatedSticker.tgs':'✅'},ownerNumber=Number(OWNER),miraNumber=Number(MEMBER_GP);
    const listed=await imported(ownerNumber,'Owner','The balance page is built',400,[{by:[{user:ownerNumber,name:'Owner',at:500}]},{emoji:'👀',by:[{user:miraNumber,name:'Mira',at:403},{user:dana,name:'Dana',at:404}]}],{id:built.message,emojis:mark});
    await imported(miraNumber,'Mira','Looks good to me',401,[{emoji:'👌',by:[{user:ownerNumber,name:'Owner',at:402}]}],{id:fine.message});
    await imported(dana,'Dana','History line 45',45,[{emoji:'🎉',by:[{user:miraNumber,name:'Mira',at:450}]}],{id:newest});
    assert.deepEqual([listed.id,listed.held],[built.id,true]);
    assert.equal((await db.query('SELECT 1 FROM task_reads WHERE put IS NOT NULL')).rowCount,0,'an import starts no read');

    // The read of a later message is shown them, each at its own time.
    asked.length=0;await s.taskReads.run(50);
    const shown=(question:any)=>put(question.chat).filter(entry=>!/^History/.test(entry.about.text)||entry.from==='Mira').map(entry=>[entry.from,entry.reaction,entry.about.text]);
    const [first,second,older]=['The balance page is built','Looks good to me','History line 45'];
    assert.deepEqual(asked.map(question=>question.message.text),[first,second,'Next is the export']);
    assert.deepEqual(shown(asked[2]).slice(-5),[['Owner',['👌'],second],['Mira',['👀'],first],['Dana',['👀'],first],['Mira',['🎉'],older],['Owner',['✅'],first]]);

    // A rebuild reads each of them in its turn among the messages, as a received one is read, and the scan shows none of them.
    const counted=await s.taskReads.rebuild(owner,{project,apply:false}) as any;
    assert.equal(counted.reads,3+4,'the messages, and the reactions put since the first of them that only an export lists');
    answer=question=>question.message.text===first?[change(['title','stage'],{title:'Balance page',stage:'doing',why:'The page is built.'})]:
      question.message.reaction?.includes('✅')?[change(['stage'],{task:question.about[0].tasks[0],stage:'done',why:'The owner ticked it.'})]:[];
    asked.length=scanned.length=0;
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':again'});
    while(await s.taskReads.scanNext());while(await s.taskReads.run(50));
    assert.ok(scanned.length>0&&!scanned.some(question=>put(question.messages).some(entry=>['✅','🎉'].includes(entry.reaction[0])&&entry.from!=='Dana')));
    assert.deepEqual(asked.map(question=>question.message.text??[question.message.from,question.message.reaction,question.about[0].text]),
      [first,second,['Mira',['👀'],first],['Mira',['🎉'],older],['Owner',['✅'],first],'Next is the export']);
    assert.deepEqual([asked[4]!.message.at,asked[4]!.about[0].at,shown(asked[4]).slice(-3)],[when(500),when(400),[['Mira',['👀'],first],['Dana',['👀'],first],['Mira',['🎉'],older]]],'it is not shown to its own read');
    assert.deepEqual(shown(asked[5]).at(-1),['Owner',['✅'],first]);
    assert.deepEqual([since(asked[4],'Balance page'),since(asked[5],'Balance page')],[when(400),when(500)]);
    // What it changed is the owner's doing, on the message the reaction is on.
    const {updates}=await s.taskReads.list(owner,{show:'all',scope:project}),ticked=updates.find(row=>row.message)!;
    assert.deepEqual([ticked.message,ticked.applied.map(entry=>[entry.title,entry.fields])],[built.id,[['Balance page',{stage:'done'}]]]);
    const entry=(await s.tasks.get(owner,ticked.applied[0]!.task!)).activity[0];
    assert.deepEqual([entry.why,entry.message.event,entry.message.by],['The owner ticked it.',built.id,'owner']);
    assert.deepEqual((await db.query("SELECT put->>'name' AS name,state,reason FROM task_reads WHERE put IS NOT NULL ORDER BY created_at")).rows.map(row=>[row.name,row.state,row.reason]),
      [['Mira','done',null],['Dana','skipped','sender_not_allowed'],['Mira','done',null],['Owner','done',null]]);
    // Another rebuild reads them once more; what a later export no longer lists is not read again.
    await imported(dana,'Dana','History line 45',45,[],{id:newest});
    assert.equal((await s.taskReads.rebuild(owner,{project,apply:false}) as any).reads,3+3);

    // What is put on a picture that was sent without a word, or answers it, is read with the words its sender sent right with it, as
    // if they were its caption, and with the tasks those were about (ADR-0494).
    await db.query('DELETE FROM task_reads');asked.length=0;
    const adds:Record<string,string>={'The refund page is up':'Refund page','Totals by month':'Totals table'};
    answer=({message})=>adds[message.text]?[change(['title','stage'],{title:adds[message.text],stage:'doing'})]:[];
    await say(OWNER,'Owner','The refund page is up',700);const shot=await picture(OWNER,'Owner',701,'Refund amount'),plain=await picture(OWNER,'Owner',702,null);
    await say(MEMBER_GP,'Mira','I look at it tonight',703);
    // Between two messages of the same person it is nobody's caption that is missing, and a read of its own knows better what it shows.
    const coming=await say(OWNER,'Owner','Invoices are next',720);const among=await picture(OWNER,'Owner',721,'Invoice list'),lost=await picture(OWNER,'Owner',721,null);await say(OWNER,'Owner','Reports come after',722);
    await say(OWNER,'Owner','Two more things',740);const totals=await picture(OWNER,'Owner',741,'Totals by month');
    await s.taskReads.run(50);asked.length=0;
    for(const [index,message] of [shot,plain,among,lost,totals].entries())await react(MEMBER_GP,'Mira',message,750+index,emoji('✅'));
    await say(MEMBER_GP,'Mira','Works for me',760,false,shot);await s.taskReads.run(50);
    const under=(question:any)=>(question.about??question.replies_to).map(({at,from,text,tasks}:any)=>[at,from,text,tasks?.map((name:string)=>question.tasks.find((one:any)=>one.id===name).title)]);
    const refund=['The refund page is up Refund amount',['Refund page']];
    assert.deepEqual(asked.map(question=>[question.message.text??question.message.reaction,...under(question)]),[[['✅'],[when(700),'Owner',...refund]],[['✅'],[when(700),'Owner','The refund page is up',['Refund page']]],
      [['✅'],[when(721),'Owner','Invoice list',undefined]],[['✅'],[when(741),'Owner','Totals by month',['Totals table']]],['Works for me',[when(700),'Owner',...refund]]]);
    assert.deepEqual((await db.query("SELECT reason,count(*)::int FROM task_reads WHERE state='skipped' GROUP BY reason")).rows,[{reason:'no_words',count:3}],'the two with nothing to read, and the tick on the one that has no words beside it alone');
    // The text of a page is long, and what its picture shows stands under it in a paragraph of its own. A later read is shown how a
    // text starts, so that comes first (ADR-0495); the picture's own read is shown all of it.
    const menus=Array.from({length:80},(_,index)=>'Menu '+index).join('\n'),shows='The settings page with the new export button.';
    asked.length=0;const settings=await picture(OWNER,'Owner',765,menus+'\n\n'+shows);
    await react(MEMBER_GP,'Mira',settings,766,emoji('✅'));await s.taskReads.run(50);
    assert.deepEqual(asked.map(question=>question.message.text??question.message.reaction),[menus.replaceAll('\n',' ')+' '+shows,['✅']]);
    for(const {text} of [asked[1]!.about[0],asked[1]!.chat.find((message:any)=>message.at===when(765))]){assert.ok(text.startsWith(shows+' Menu 0 Menu 1 '));assert.equal(text.length,500);}
    // So is one that only an export lists, which finds the new work that the read of its message was not sure of too (ADR-0502).
    await db.query('DELETE FROM task_reads WHERE event_id IN (SELECT event_id FROM reaction_states)');await db.query('DELETE FROM reaction_states');
    const sure=answer;answer=question=>question.message.text==='Invoices are next'?[change(['title'],{title:'Invoice page',sure:false})]
      :question.message.at===when(756)?[change(['stage'],{task:question.about[0].tasks[0],stage:'done'})]:sure(question);
    await imported(ownerNumber,'Owner','',701,[{emoji:'🎉',by:[{user:miraNumber,name:'Mira',at:755}]}],{id:shot});
    await imported(ownerNumber,'Owner','Invoices are next',720,[{emoji:'🎉',by:[{user:miraNumber,name:'Mira',at:756}]}],{id:coming.message});asked.length=0;
    await s.taskReads.rebuild(owner,{project,apply:true,operation_id:key+':pictures'});
    while(await s.taskReads.scanNext());while(await s.taskReads.run(50));
    assert.deepEqual(asked.filter(question=>question.message.reaction?.includes('🎉')&&question.message.at===when(755)).map(under),[[[when(700),'Owner',...refund]]]);
    const invoice=asked.find(question=>question.message.at===when(756))!;assert.deepEqual([invoice.suggested,invoice.about[0].tasks],[[{id:'s1',title:'Invoice page'}],['s1']]);
    assert.equal((await db.query("SELECT state FROM owner_tasks WHERE project_id=$1 AND title='Invoice page' AND deleted_at IS NULL",[project])).rows[0].state,'done');

    // A message can be read after a newer one: its picture waited for its words, or Telegram could not say what a reaction is. What was
    // sent before the task came to stand as it does moves neither its stage nor who it waits on (ADR-0501). The rest of what it says
    // counts, and the owner's list of updates holds what was left out, with the reason.
    await db.query('DELETE FROM task_reads');asked.length=0;telegram=null;
    const review='Ali, please review the gift export',gift=(question:any)=>task(question,'Gift export');
    const tells:Record<string,(question:any)=>unknown>={'The gift export is built':()=>change(['title','stage'],{title:'Gift export',stage:'doing'}),
      [review]:question=>change(['stage','waits_on','notes'],{task:gift(question),stage:'waiting',waits_on:[alias(question)],notes:'One line for each card.',why:'Ali is asked for a review.'}),
      'It is merged':question=>change(['stage'],{task:gift(question),stage:'done'}),'A line is missing':question=>change(['stage'],{task:gift(question),stage:'doing'})};
    answer=question=>question.message.reaction?[change(['stage'],{task:question.about[0].tasks[0],stage:'waiting'})]
      :Object.entries(tells).filter(([words])=>question.message.text.startsWith(words)).map(([,told])=>told(question));
    const again=async()=>{await db.query('UPDATE task_reads SET next_at=now()');await s.taskReads.run(50);};
    const read=async(event:string)=>(await db.query('SELECT state,applied,unsure,tasks FROM task_reads WHERE event_id=$1',[event])).rows[0];
    const stands=async()=>{const {id}=(await db.query("SELECT id FROM owner_tasks WHERE project_id=$1 AND title='Gift export' AND deleted_at IS NULL",[project])).rows[0],one=await s.tasks.get(owner,id);
      return [one.status,one.assignees.map((who:any)=>who.name),one.notes];};
    const thanks=await say(MEMBER_GP,'Mira','Thanks',790),news=await say(MEMBER_GP,'Mira','The gift export is built',800);
    const waits=await live(801,update=>({message:{message_id:update,from:person(OWNER,'Owner'),caption:review,photo:[{file_id:key+update,file_unique_id:'p'+update,width:90,height:90}]}}),review);
    const eyes=await react(OWNER,'Owner',news.message,802,custom('5400000000000000004'));
    await say(OWNER,'Owner','It is merged',803.5);await again();
    assert.deepEqual([(await read(waits.id)).state,(await read(eyes.id)).state,await stands()],['pending','pending',['done',[],'']]);
    await readFileForTest(s,waits,'extracted_text','A table with the cards');telegram=known;await again();
    assert.deepEqual(await stands(),['done',[],'One line for each card.']);
    const {applied,unsure}=await read(waits.id),left=await read(eyes.id);
    assert.deepEqual([applied.map((entry:any)=>entry.fields),unsure.map(({shown,was,problem,why}:any)=>[shown,was,problem,why])],[[{notes:'One line for each card.'}],
      [[{stage:'Waiting',waits_on:['Ali the reviewer']},{stage:'Done',waits_on:[]},'task_moved_on','Ali is asked for a review.']]]);
    assert.deepEqual([left.applied,left.unsure.map((entry:any)=>[entry.fields,entry.problem]),left.tasks],[[],[[{stage:'waiting'},'task_moved_on']],[unsure[0].task]],'it is still about the task');
    assert.deepEqual((await s.taskReads.list(owner,{scope:project})).updates.map(row=>[row.event,row.unsure.map(entry=>entry.problem)]),[[eyes.id,['task_moved_on']]],'the last one read is offered');
    // A question tells times by the minute, so what is of the same minute counts, and an edit counts from when it was made.
    await say(MEMBER_GP,'Mira','A line is missing',803);await again();assert.equal((await stands())[0],'doing');
    await live(805,()=>({edited_message:{message_id:thanks.message,date:start+790*60,edit_date:start+805*60,from:person(MEMBER_GP,'Mira'),text:'It is merged'}}),'It is merged',thanks.message);
    await again();assert.equal((await stands())[0],'done');
  } finally {
    await db.query('DELETE FROM task_reads WHERE project_id=$1 OR group_id=ANY($2::text[])',[project,[A,A_TOPIC]]);
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_scans WHERE project_id=$1',[project]);
    await db.query('DELETE FROM task_workflows WHERE group_id=$1',[A]);
    await db.query('DELETE FROM project_assignments WHERE project_id=$1',[project]);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    restoreMembers();restoreChats();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  }
});
