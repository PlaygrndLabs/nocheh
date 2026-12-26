import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {accountIdFor,chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import type {SourceReference} from '../src/stores/archive.js';
import {ensureConnection} from '../src/stores/chats.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {storageServer} from '../src/stores/server.js';
import type {TaskViewer} from '../src/stores/task-messages.js';
import type {TaskMessage} from '../src/task-messages-wire.js';
import {fixtureServices} from './fixture-agent.js';
import {readFileForTest} from './fixture-files.js';
import {GP_GROUP_IDS,MEMBER_GP,NG_GROUP_IDS,OWNER,fixtureChats,memberAppMembers,seedChats,seedMembers,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null};

// ADR-0524: an opened task shows the messages it comes from as the chat they are, read from the archive each time.
test('a task shows the messages it comes from with what they answer and what answers them, each as this viewer may see it now',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-task-messages-')),key='task-messages:'+Date.now();
  // Two groups of their own in one project: the yard team, a forum with two topics, and the suppliers. The archive keeps what a test writes.
  const tail=Number(String(Date.now()).slice(-9)),YARD_TG='-100'+tail,SHOP_TG='-100'+(tail+1);
  const YARD=chatIdFor('telegram',YARD_TG),SIGNS=chatIdFor('telegram',YARD_TG,'7'),PLANTS=chatIdFor('telegram',YARD_TG,'8'),SHOP=chatIdFor('telegram',SHOP_TG),project=digest(key+':project');
  const served=[...GP_GROUP_IDS,...NG_GROUP_IDS,YARD_TG,SHOP_TG],base=fixtureChats(served);
  const group=(id:string,title:string,forum:boolean)=>({id,app:'telegram' as const,kind:'group' as const,parent_id:null,topic_key:null,state:'active' as const,title,is_forum:forum,account_id:null,app_type:'supergroup'});
  const topic=(id:string,topic_key:string,title:string)=>({id,app:'telegram' as const,kind:'topic' as const,parent_id:YARD,topic_key,state:'active' as const,title,is_forum:false,account_id:null,app_type:null});
  const fixture:FixtureChats={...base,chats:[...base.chats,group(YARD,'Yard team',true),topic(SIGNS,'7','Signs'),topic(PLANTS,'8','Plants'),group(SHOP,'Suppliers',false)],
    ids:[...base.ids,{app:'telegram',external_id:YARD_TG,chat_id:YARD,state:'current'},{app:'telegram',external_id:SHOP_TG,chat_id:SHOP,state:'current'}]};
  const restoreChats=installChatsForTest(chatDirectory(fixture)),restoreMembers=installMembersForTest(memberAppMembers());
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('task-messages-token'),policy:()=>({enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served}),
    runtime:async(operation,input:any)=>{
      if(operation==='guard.detect')return {literals:String(input.text).includes('saffronpass')?['saffronpass']:[]};
      if(operation==='tasks.read')return {changes:[]};
      return {state:'done'};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const start=1_800_000_000,bot=9599,dana=9301,eve=9302;
  let serial=20;
  type Sent=SourceReference&{message:number};
  // One Telegram update, `at` minutes after the start; its message is number `id`, or the next one.
  const update=async(chat:string,at:number,fields:Record<string,unknown>,text:string|null,id=++serial):Promise<Sent>=>{
    const number=++serial,[name,value]=Object.entries(fields)[0]!,sent={date:start+at*60,chat:{id:Number(chat),type:chat===OWNER?'private':'supergroup'},message_id:id,...value as object};
    const envelope:Envelope={version:1,key:key+':'+number,origin:'live',bot_id:String(bot),kind:'telegram_update',scope:chat,source_id:String(id),revision:String(number),occurred_at:String(start+at*60),text,
      payload:{update_id:number,[name]:sent}};
    const {reference}=(await s.capture.capture(envelope)).source;await s.guards.prepare(reference,'fixture',s.detect);return {...reference,message:id};
  };
  const person=(id:string|number,first_name:string)=>({id:Number(id),is_bot:Number(id)===bot,first_name});
  // What Telegram sends for a message in a topic: one that answers no other answers the message that opened the topic.
  const inTopic=(topic:number|null,replies=0)=>({...(topic?{message_thread_id:topic,is_topic_message:true}:{}),
    ...(replies||topic?{reply_to_message:{message_id:replies||topic,date:start,...(replies?{}:{forum_topic_created:{name:'Signs'}})}}:{})});
  const say=(from:string|number,name:string,text:string,at:number,{chat=YARD_TG,topic=chat===YARD_TG?7:null,replies=0,id=undefined as number|undefined,...more}:{chat?:string;topic?:number|null;replies?:number;id?:number}&Record<string,unknown>={})=>
    update(chat,at,{[id?'edited_message':'message']:{from:person(from,name),text,...inTopic(topic,replies),...(id?{date:start,edit_date:start+at*60}:{}),...more}},text,id);
  const send=async(from:string|number,name:string,file:Record<string,unknown>,at:number,{replies=0,caption=undefined as string|undefined}={})=>
    update(YARD_TG,at,{message:{from:person(from,name),...file,...(caption?{caption}:{}),...inTopic(7,replies)}},caption??null);
  const photo=(name:string)=>({photo:[{file_id:key+name,file_unique_id:name,width:90,height:60,file_size:12}]});
  const react=(from:string|number,name:string,message:number,at:number,now:string[],before:string[]=[])=>update(YARD_TG,at,{message_reaction:{message_id:message,user:person(from,name),
    old_reaction:before.map(emoji=>({type:'emoji',emoji})),new_reaction:now.map(emoji=>({type:'emoji',emoji}))}},null);
  // One message of a Telegram Desktop export of the yard team, with the reactions it lists.
  const imported=async(user:number,from:string,text:string,at:number,more:Record<string,unknown>={})=>{
    const chat={id:Number(YARD_TG.replace(/^-100/,'')),type:'private_supergroup',name:'Yard team'},local=(at:number)=>new Date((start+at*60)*1000).toISOString().slice(0,19);
    const message={type:'message',id:++serial,date:local(at),date_unixtime:String(start+at*60),from,from_id:'user'+user,text,...more},revision=digest(JSON.stringify(message));
    const event:Envelope={version:1,key:`telegram-desktop:${chat.type}:${chat.id}:${message.id}:${revision}`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',scope:YARD_TG,
      source_id:String(message.id),revision,occurred_at:String(start+at*60),text,payload:{chat,message,topic_id:7}};
    const {id}=await s.imports.record(owner,{event,artifacts:message.hasOwnProperty('photo')?[{kind:'photo',source_ref:'desktop:photo:'+(message as any).photo,metadata:{}}]:[],derived:[]}) as {id:string};
    await s.guards.prepare((await s.access.archive.captured(id)).reference,'fixture',s.detect);return {id,message:message.id};
  };
  const task=async(title:string)=>(await s.tasks.create(owner,{operation_id:key+':'+title,title,scope:project,group:SIGNS})).id as string;
  const tie=(task:string,...events:string[])=>db.query('INSERT INTO task_scan_links(event_id,task_id) SELECT event,$2 FROM unnest($1::text[]) event',[events,task]);
  // Keeps the bytes of the one file a message carries.
  const keep=async(event:string,bytes:string)=>{
    const id=(await stores.archive.query('SELECT id FROM artifacts WHERE event_id=$1',[event])).rows[0].id as string;await s.attachments.commit(id,Buffer.from(bytes));return id;
  };
  const mira:TaskViewer={accounts:[accountIdFor('telegram',MEMBER_GP)],groups:[YARD]};
  const said=(messages:readonly TaskMessage[])=>messages.map(({id,from,text,answers})=>[id,from,text,answers]),words=(list:{messages:readonly TaskMessage[]})=>list.messages.map(message=>message.text);
  const when=(at:number)=>new Date((start+at*60)*1000).toISOString(),spot=(message:Sent)=>`https://t.me/c/${tail}/7/${message.message}`;
  try {
    await seedChats(db,fixture);await seedMembers(db,memberAppMembers());
    await s.guards.reconcile();await s.guards.setMode('on');
    await db.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    await db.query(`INSERT INTO projects(id,name,description,state,revision,share_chats) VALUES($1,'Yard','','active',1,false)`,[project]);
    await db.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) SELECT space,$1,'assigned',1 FROM unnest($2::text[]) space`,[project,[YARD,SHOP]]);
    await db.query("UPDATE chat_connections SET bot_user_id=NULL,account=NULL WHERE app='telegram'");
    await ensureConnection(db as any,'telegram',String(bot));
    const sign=await task('Paint the gate sign again'),lamp=await task('Put a lamp at the gate');
    const seen=async(viewer:TaskViewer,around=false)=>s.taskMessages.list(sign,viewer,around);

    // A task that comes from no message has none to show, and one that is not there is refused.
    assert.deepEqual(await seen('owner'),{messages:[],more:0});
    await assert.rejects(s.taskMessages.list('f'.repeat(64),'owner'),{status:404,code:'task_not_found'});

    // The talk, in which nobody states the task in one message. It is tied to Mira's answer alone; the rest comes with it.
    await update(YARD_TG,-9,{message:{from:person(dana,'Dana'),forum_topic_created:{name:'Signs'}}},null,7);
    await say(eve,'Eve','Good morning all',-8);
    const first=await say(dana,'Dana','The sign at the gate is hard to read',0),which=await say(eve,'Eve','Which side?',1,{replies:first.message});
    await say(dana,'Dana','The side of the road, the code is saffronpass',2,{replies:which.message});
    const board=await send(dana,'Dana',photo('board'),3);await say(eve,'Eve','Lunch is here',9,{topic:8});
    const paint=await say(MEMBER_GP,'Mira','I will paint it again on Monday',20,{replies:first.message});await tie(sign,paint.id);
    const light=await say(eve,'Eve','We need a lamp there too',21,{replies:first.message});await tie(lamp,light.id);
    await imported(bot,'Nocheh','Noted',22,{reply_to_message_id:paint.message});
    // What it answers goes up to where the talk began, and what answers that comes too, with a picture sent right after one of them. The message that
    // opened the topic is not shown, nor what answers only that; what is about another task alone is not, nor what Nocheh itself said.
    const talk:[string,string,string,string|undefined][]=[['m1','Dana','The sign at the gate is hard to read',undefined],['m2','Eve','Which side?','m1'],
      ['m3','Dana','The side of the road, the code is ***','m2'],['m4','Dana','',undefined],['m5','Mira','I will paint it again on Monday','m1']];
    let list=await seen('owner');
    assert.deepEqual([said(list.messages),list.first,list.more],[talk,'m5',0]);
    assert.deepEqual(list.messages[4],{id:'m5',at:when(20),from:'Mira',text:'I will paint it again on Monday',place:{group:'Yard team',topic:'Signs'},link:spot(paint),event:paint.id,answers:'m1'});
    // Mira, who is in the group, sees the same: her own message as hers, and none of the owner's addresses in the archive.
    list=await seen(mira);
    assert.deepEqual([said(list.messages),list.messages.filter(message=>message.me).map(message=>message.id),list.messages.some(message=>'event' in message)],[talk,['m5'],false]);
    // Who is in no group of it sees none of it, though the task itself is on their board.
    assert.deepEqual(await seen({accounts:[],groups:[SHOP]}),{messages:[],more:0});

    // With the chat around it: what else was said in the topic then, marked, and still nothing of another topic or Nocheh's.
    list=await seen(mira,true);
    assert.deepEqual(list.messages.map(({text,near})=>[text,near]),[['Good morning all',true],...talk.map(([,,text])=>[text,undefined]),['We need a lamp there too',true]]);
    assert.equal(list.messages.at(-1)!.answers,'m2','it names the message it answers, by the number that one has here');

    // The newest version of an edited message, at the time it was sent; and who put which reaction on one, each with what they have on it now.
    await say(dana,'Dana','The sign at the gate is hard to read from the road',25,{id:first.message});
    await react(eve,'Eve',paint.message,30,['👍']);await react(dana,'Dana',paint.message,31,['✅']);await react(eve,'Eve',paint.message,32,['✅','🎉'],['👍']);
    list=await seen(mira);
    assert.deepEqual([list.messages[0]!.text,list.messages[0]!.edited,list.messages[0]!.at],['The sign at the gate is hard to read from the road',true,when(0)]);
    assert.deepEqual(list.messages[4]!.reactions,[{emoji:'✅',by:['Dana','Eve']},{emoji:'🎉',by:['Eve']}]);

    // Files: a picture whose bytes are not here yet, then with them; and what a recording says. Only those of the messages shown are given out.
    assert.deepEqual(list.messages[3]!.files!.map(({id:_id,...file})=>file),[{media:'image',ready:false,size:12,width:90,height:60}]);
    const picture=await keep(board.id,'the picture'),voice=await send(dana,'Dana',{voice:{file_id:key+'voice',file_unique_id:'voice',duration:4,mime_type:'audio/ogg'}},40,{replies:paint.message});
    await readFileForTest(s,voice,'transcript','It looks good from the road now');
    const other=await update(YARD_TG,41,{message:{from:person(eve,'Eve'),...photo('lamp'),caption:'This lamp?',...inTopic(8)}},'This lamp?'),shot=await keep(other.id,'the lamp');await tie(lamp,other.id);
    list=await seen(mira);
    assert.deepEqual([list.messages[3]!.files![0]!.ready,list.messages[3]!.files![0]!.id,list.messages.length],[true,picture,6]);
    const {files,answers}=list.messages[5]!;
    assert.deepEqual([files!.map(({id:_id,size:_size,...file})=>file),answers],[[{media:'audio',ready:true,seconds:4,words:'It looks good from the road now'}],'m5']);
    for(const viewer of ['owner',mira] as const) {
      const {type,bytes}=await s.taskMessages.file(sign,picture,viewer);assert.deepEqual([type,bytes.toString()],['image/jpeg','the picture']);
    }
    for(const [task,file,viewer] of [[lamp,shot,{accounts:[],groups:[SHOP]}],[sign,shot,'owner'],[sign,'f'.repeat(64),'owner']] as [string,string,TaskViewer][])
      await assert.rejects(s.taskMessages.file(task,file,viewer),{status:404,code:'task_file_not_found'});
    assert.equal((await s.taskMessages.file(lamp,shot,mira)).bytes.toString(),'the lamp');

    // A message the owner hid is gone, and so is its place as the one that another answers.
    await s.retirements.set(owner,which.id,{retired:true,expected_revision:0,operation_id:key+':hide'});await s.prepared.settled();
    list=await seen('owner');
    assert.deepEqual(said(list.messages).slice(0,3),[['m1','Dana','The sign at the gate is hard to read from the road',undefined],['m2','Dana','The side of the road, the code is ***',undefined],['m3','Dana','',undefined]]);

    // Other ways a task is tied to a message: from another group, from the owner's own chat, by a reaction to one, also one that only an export lists,
    // and by the owner's own hand. A member sees those of their groups, and none that the owner attached.
    const price=await say(dana,'Dana','The paint costs 40',50,{chat:SHOP_TG}),note=await say(OWNER,'Owner','Remind me of the gate sign',51,{chat:OWNER});
    const done=await say(eve,'Eve','The sign is up',52),tick=await react(dana,'Dana',done.message,53,['✅']);
    const old=await imported(dana,'Dana','The old sign fell down',-900,{reactions:[{type:'emoji',emoji:'👀',count:1,recent:[{from:'Eve',from_id:'user'+eve,date:new Date((start-890*60)*1000).toISOString().slice(0,19)}]}]});
    const plan=await say(eve,'Eve','The yard plan for spring',54,{topic:8});
    await tie(sign,price.id,tick.id);await db.query('UPDATE owner_tasks SET source_event=$2 WHERE id=$1',[sign,note.id]);
    const object=(await stores.archive.query('SELECT r.object_id AS id FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id WHERE o.event_id=$1',[old.id])).rows[0].id as string;
    await db.query(`INSERT INTO task_reads(event_id,state,tasks,put) VALUES($1,'done',$2,$3)`,[digest(key+':put'),[sign],JSON.stringify({object,at:start-890*60,name:'Eve',account:null,reaction:['👀']})]);
    await s.tasks.update(owner,sign,{operation_id:key+':attach',expected_revision:(await s.tasks.get(owner,sign)).revision,attachments:[{kind:'message',id:plan.id}]});
    list=await seen('owner');
    const mine=words(list);
    assert.deepEqual([mine[0],...mine.slice(6)],['The old sign fell down','The paint costs 40','Remind me of the gate sign','The sign is up','The yard plan for spring']);
    assert.deepEqual([list.messages[0]!.reactions,list.messages.at(-4)!.place,list.messages.at(-3)!.place,list.messages.at(-3)!.me,list.messages.at(-2)!.reactions],
      [[{emoji:'👀',by:['Eve']}],{group:'Suppliers',topic:null},undefined,true,[{emoji:'✅',by:['Dana']}]]);
    assert.deepEqual(words(await seen(mira)),mine.filter(text=>!['The paint costs 40','Remind me of the gate sign','The yard plan for spring'].includes(text)));
    assert.deepEqual(words(await seen({accounts:[],groups:[SHOP]})),['The paint costs 40']);

    // Messages without plain words: a to-do list and the notice of a tick, a sticker, a place, and a forward of someone else's words.
    const base=inTopic(7),items=[{id:1,text:'Paint',completed_by_user:person(eve,'Eve'),completion_date:start},{id:2,text:'Hang it up'}],checklist={title:'Gate work',tasks:items};
    const shapes=await task('Many shapes'),posted=await update(YARD_TG,60,{message:{from:person(dana,'Dana'),checklist,...base}},'Gate work');
    const ticked=await update(YARD_TG,61,{message:{from:person(eve,'Eve'),checklist_tasks_done:{checklist_message:{message_id:posted.message,date:start,chat:{id:Number(YARD_TG),type:'supergroup'},checklist},marked_as_done_task_ids:[1]},...base}},null);
    const sticker=await update(YARD_TG,62,{message:{from:person(eve,'Eve'),sticker:{file_id:key+'sticker',file_unique_id:'sticker',emoji:'🎨'},...base}},null);
    const place=await update(YARD_TG,63,{message:{from:person(eve,'Eve'),venue:{title:'The old gate',address:'Yard road 1',location:{latitude:1,longitude:2}},...base}},null);
    const passed=await update(YARD_TG,64,{message:{from:person(eve,'Eve'),forward_origin:{type:'hidden_user',sender_user_name:'Paint shop',date:start},text:'Open until six, see here',entities:[{type:'text_link',offset:20,length:4,url:'https://example.com/hours'}],...base}},'Open until six, see here');
    await tie(shapes,posted.id,ticked.id,sticker.id,place.id,passed.id);
    assert.deepEqual((await s.taskMessages.list(shapes,mira)).messages.map(({text,list,ticks,files,forwarded,links})=>({text,list,ticks,files,forwarded,links})),[
      {text:'',list:{title:'Gate work',items:[{text:'Paint',done:true,by:'Eve'},{text:'Hang it up',done:false}]}},{text:'',ticks:{title:'Gate work',done:['Paint'],undone:[],added:[]}},{text:'🎨'},{text:'The old gate · Yard road 1'},
      {text:'Open until six, see here',forwarded:{from:'Paint shop'},links:['https://example.com/hours']}].map(entry=>({list:undefined,ticks:undefined,files:undefined,forwarded:undefined,links:undefined,...entry})));

    // Of a long one it shows the message the task began with and the newest, and says how many more there are.
    const long=await task('A long talk'),lines:Sent[]=[];
    for(let index=0;index<65;index++)lines.push(await say(dana,'Dana','Line '+index,100+index*10,{topic:8}));
    await tie(long,...lines.map(line=>line.id));
    list=await s.taskMessages.list(long,'owner');
    assert.deepEqual([list.messages.length,list.first,list.more,...words(list).slice(0,2),words(list).at(-1)],[60,'m1',5,'Line 0','Line 6','Line 64']);

    // The owner's pages ask for them, and for a file as a type that a page may show, with the service token alone.
    const token=digest('task-messages-token'),server=storageServer(s,{service:'nocheh-app',token,dataDir:root} as never,(async()=>({})) as never);
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    try {
      const ask=(path:string,bearer=token)=>fetch(`http://127.0.0.1:${(server.address() as {port:number}).port}/v1/tasks/${path}`,{headers:{authorization:'Bearer '+bearer}});
      assert.deepEqual(await (await ask(sign+'/messages')).json(),JSON.parse(JSON.stringify(await seen('owner'))));
      assert.deepEqual(await (await ask(sign+'/messages/around')).json(),JSON.parse(JSON.stringify(await seen('owner',true))));
      const file=await ask(sign+'/files/'+picture);
      assert.deepEqual([file.status,file.headers.get('content-type'),file.headers.get('cache-control'),await file.text()],[200,'image/jpeg','no-store','the picture']);
      for(const path of ['f'.repeat(64)+'/messages',long+'/files/'+picture])assert.equal((await ask(path)).status,404,path);
      assert.equal((await ask(sign+'/files/'+picture,'x'.repeat(64))).status,401);
    } finally {await new Promise(resolve=>server.close(resolve));}
  } finally {
    await db.query('DELETE FROM owner_tasks WHERE project_id=$1',[project]);
    await db.query('DELETE FROM project_assignments WHERE project_id=$1',[project]);
    await db.query(`UPDATE projects SET state='archived' WHERE id=$1`,[project]);
    restoreChats();restoreMembers();await s.prepared.settled();await stores.close();await rm(root,{recursive:true,force:true});
  }
});
