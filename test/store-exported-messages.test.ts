import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {chatDirectory,chatIdFor,installChatsForTest} from '../src/chats.js';
import {telegramLink} from '../src/chats-telegram.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {desktopActor,telegramMessageObject} from '../src/observed-source.js';
import {sourceObjectId} from '../src/source-model.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {exportedPlace} from '../src/stores/exported-messages.js';
import {fixtureServices} from './fixture-agent.js';
import {OWNER,fixtureChats,seedChats,type FixtureChats} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null},DANA=9301,EVE=9302,BOT=9399,start=1_750_000_000;
type Chat={id:number;type:string};
/** One message of an export: its number there, how many minutes after the start it was sent, its words, who sent it, and
 *  what else the export writes on it. */
type Exported={id:number;at:number;text?:string;by?:number;[field:string]:unknown};
/** The local time an export writes, here 4 hours ahead. */
const local=(at:number)=>new Date((start+Math.round(at*60)+4*3600)*1000).toISOString().slice(0,19);
/** An exported message as the importer writes it, under the key everything on it gives. */
function written(chat:Chat,{id,at,text='',by=DANA,...fields}:Exported) {
  const message={id,type:'message',date:local(at),date_unixtime:String(start+Math.round(at*60)),from:'Someone',from_id:'user'+by,text,...fields},revision=digest(JSON.stringify(message));
  return {message,revision,key:`telegram-desktop:${chat.type}:${chat.id}:${id}:${revision}`};
}

/** A basic group Nocheh is in, and one that became a supergroup since it joined, so that Telegram numbers it anew. */
async function open(label:string) {
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),tail=Number(String(Date.now()).slice(-9)),key=label+':'+Date.now();
  const basic=String(-tail),before=String(-tail-1),after='-100'+tail,served=[basic,before,after],base=fixtureChats(served);
  const group=(id:string,app_type:string)=>({id,app:'telegram' as const,kind:'group' as const,parent_id:null,topic_key:null,state:'active' as const,title:'Garden club',is_forum:false,account_id:null,app_type});
  const BASIC=chatIdFor('telegram',basic),GROWN=chatIdFor('telegram',before);
  const fixture:FixtureChats={...base,chats:[...base.chats,group(BASIC,'group'),group(GROWN,'supergroup')],ids:[...base.ids,{app:'telegram',external_id:basic,chat_id:BASIC,state:'current'},
    {app:'telegram',external_id:before,chat_id:GROWN,state:'old'},{app:'telegram',external_id:after,chat_id:GROWN,state:'current'}]};
  const restore=installChatsForTest(chatDirectory(fixture));await seedChats(stores.control,fixture);
  const runtime=async()=>{throw Error('an import asks nobody anything');};
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-exported-messages-fixture',serviceToken:digest(key),detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served}),
    runtime,memoryEngine:honchoEngine(runtime as any)});
  let serial=0;
  /** What Nocheh received itself: a message by the number it has for Nocheh, a newer version of it, or what Nocheh sent. */
  const live=async(chat:string,id:number,at:number,text:string|null,{by=DANA,kind='message',...fields}:Record<string,any>={})=>{
    const update=++serial,sent=kind==='sent',message={message_id:id,date:start+Math.round(at*60),chat:{id:Number(chat),type:chat===after?'supergroup':'group'},from:{id:by,is_bot:sent,first_name:'Someone'},...(text===null?{}:{text}),...fields};
    const value:Envelope={version:1,key:`${key}:live:${update}`,origin:'live',bot_id:String(BOT),kind:sent?'telegram_delivered_message':'telegram_update',scope:chat,source_id:String(id),
      revision:String(update),occurred_at:String(start+Math.round(at*60)),text,payload:{update_id:update,[sent?'message':kind]:message}};
    return (await s.capture.capture(value)).source.reference.id;
  };
  /** A whole export of a chat, as the importer brings it: each message with the row its sender sent close together. */
  const bring=async(scope:string,chat:Chat,messages:Exported[],{emojis={},...job}:{emojis?:Record<string,string>;id?:string}={})=>{
    const rows=new Map<number,[number,string][]>(),places=new Map<Exported,{row:[number,string][];place:number}>(),results:any[]=[];
    for(const one of [...messages].sort((a,b)=>a.at-b.at)) {
      const {at,by=DANA,text=''}=one,sent=start+Math.round(at*60);let row=rows.get(by);
      if(!row||sent-row.at(-1)![0]>6)rows.set(by,row=[]);
      places.set(one,{row,place:row.push([sent,digest(text.replace(/\s+/g,' ')).slice(0,16)])-1});
    }
    for(const one of messages) {
      const {message,revision,key}=written(chat,one);
      const event:Envelope={version:1,key,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',scope,source_id:String(one.id),revision,occurred_at:message.date_unixtime,
        text:one.text??'',payload:{chat:{...chat,name:'Garden club'},message}};
      results.push(await s.imports.record(owner,{event,export:{...places.get(one),emojis},artifacts:[],derived:[]},job.id?job:undefined));
    }
    return results;
  };
  const job=async()=>{
    const id=randomUUID();await stores.control.query("INSERT INTO workflow_imports(id,configuration_hash,review_approved,total,state) VALUES($1,$2,true,9,'running')",[id,digest(id)]);
    return {id,review_approved:true};
  };
  const count=async(...chats:string[])=>Number((await stores.archive.query('SELECT count(*) AS n FROM events WHERE scope=ANY($1::text[])',[chats])).rows[0].n);
  return {s,stores,basic,before,after,tail,live,bring,job,count,close:async()=>{restore();await s.prepared.settled();await stores.close();}};
}
const fixture={skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000};
const ids=(results:any[])=>results.map(result=>result.id as string);

test('what the importer says of an exported message is taken only in its exact shape',()=>{
  const words=digest('Watered').slice(0,16),row=[[start,words],[start+1,words]];
  assert.deepEqual(exportedPlace(undefined),{row:[],place:0,emojis:new Map()});
  assert.deepEqual(exportedPlace({row,place:1,emojis:{'stickers/a.tgs':'✅'}}),{row,place:1,emojis:new Map([['stickers/a.tgs','✅']])});
  for(const bad of [null,'x',{place:1},{row,place:-1},{row,place:2},{row,place:'1'},{row:'x'},{row:[start]},{row:[[start]]},{row:[[String(start),words]]},{row:[[start,'Watered']]},
    {row:Array.from({length:101},()=>[start,words])},{emojis:[]},{emojis:{'stickers/a.tgs':''}},{emojis:{'stickers/a.tgs':'more than sixteen'}}])
    assert.throws(()=>exportedPlace(bad),{status:400},JSON.stringify(bad));
});

// ADR-0464. A basic group numbers its messages for each member, so an export has other numbers than Nocheh.
test('an export of a basic group brings each message once, found by who sent it, when and its words',fixture,async()=>{
  const {s,stores,basic,after,tail,live,bring,job,count,close}=await open('exported-basic'),chat={id:tail,type:'private_group'},db=stores.control;
  try{
    const plain=await live(basic,101,0,'Ready to plant?');
    // An album: photos sent in the same second, the first with words and the others with none.
    const album=[await live(basic,102,1,'Three beds'),await live(basic,103,1,null,{media_group_id:'a'}),await live(basic,104,1,null,{media_group_id:'a'})];
    await live(basic,105,2,'Watered');const edited=await live(basic,105,2,'Watered and weeded',{kind:'edited_message',edit_date:start+180});
    const pair=[await live(basic,106,4,'First',{by:EVE}),await live(basic,107,4,'Second',{by:EVE})];
    const own=await live(basic,108,5,'Saved the list',{by:BOT,kind:'sent'}),notice=await live(basic,109,6,null,{new_chat_title:'Garden club'});
    const list=await live(basic,110,7,'Spring list: beds, seeds',{checklist:{title:'Spring list',tasks:[]}});
    const received=[plain,...album,edited,...pair,own,notice,list],before=await count(basic);
    const messages:Exported[]=[{id:5001,at:-10,text:'From before Nocheh came'},{id:5002,at:0,text:'Ready to  plant?'},{id:5003,at:1,text:'Three beds'},{id:5004,at:1},{id:5005,at:1},
      {id:5006,at:2,text:'Watered and weeded',edited_unixtime:String(start+180)},{id:5007,at:4,text:'First',by:EVE},{id:5008,at:4,text:'Second',by:EVE},{id:5009,at:5,text:'Saved the list',by:BOT},
      {id:5010,at:6,type:'service',from_id:undefined,actor_id:'user'+DANA,action:'edit_group_title'},{id:5011,at:7,text:'Spring list'},{id:5012,at:8,text:'Sent while Nocheh was away'}];
    const reads=async()=>(await db.query('SELECT count(*)::int AS n FROM task_reads')).rows[0].n,epoch=(await s.guards.state()).epoch,asked=await reads();

    // Only the two that Nocheh never received are stored. An edited message is its newest version, and two that say nothing
    // are told apart by the order they were sent in.
    const first=await job(),results=await bring(basic,chat,messages,first),brought=[results[0].id,results[11].id].sort();
    assert.deepEqual(ids(results).slice(1,-1),received);
    assert.deepEqual(results.map(result=>[result.duplicate,result.held,result.live_copy]),messages.map((_,index)=>index===0||index===11?[false,undefined,undefined]:[true,true,true]));
    assert.equal(await count(basic),before+2);
    const listed=async(id:string)=>(await db.query('SELECT event_id FROM import_sources WHERE job_id=$1 ORDER BY event_id',[id])).rows.map(row=>row.event_id);
    assert.deepEqual(await listed(first.id),brought,'what Nocheh received itself is no part of the import');
    assert.deepEqual([(await s.guards.state()).epoch,await reads()],[epoch,asked],'it changes no answer and starts no read');

    // The same export once more, and a later one, in which everything on a message may be written differently.
    assert.deepEqual(ids(await bring(basic,chat,messages)),ids(results));
    const second=await job(),later=messages.map(one=>({...one,from:'Someone else'})),again=await bring(basic,chat,later,second);
    assert.deepEqual([ids(again),again.map(result=>result.duplicate)],[ids(results),again.map(()=>true)]);
    assert.deepEqual([await count(basic),await listed(second.id)],[before+2,brought]);

    // The owner's yes to learn an import names its messages by the ids the export gave them, and no other import's.
    const offered=later.map(one=>digest(written(chat,one).key));
    const approved=await s.imports.approveLearning(owner,{approved:true,batch:second.id,event_ids:offered},second) as any;
    assert.deepEqual([approved.accepted,approved.newly_enabled],[2,2]);
    assert.deepEqual((await db.query('SELECT event_id FROM learning_consent WHERE event_id=ANY($1::text[]) ORDER BY event_id',[[...received,...brought]])).rows.map(row=>row.event_id),brought);
    await assert.rejects(s.imports.approveLearning(owner,{approved:true,batch:second.id,event_ids:[plain]},second),{status:403,code:'import_source_denied'});

    // An export from another account numbers the same messages otherwise, and finds them the same way. A message that is not
    // here cannot take the number of another one, and nothing of a chat goes to another chat.
    assert.deepEqual(ids(await bring(basic,chat,[{id:5001,at:8,text:'Sent while Nocheh was away'},{id:5002,at:-10,text:'From before Nocheh came'}])),[results[11].id,results[0].id]);
    await assert.rejects(bring(basic,chat,[{id:5012,at:20,text:'Never seen'}]),{status:409,code:'import_other_account'});
    await assert.rejects(bring(after,chat,[messages[0]!]),{status:409,code:'import_mapped_elsewhere'});
    assert.equal(await count(basic),before+2);
  }finally{await close();}
});

// ADR-0470. Telegram dates a basic group's message for each member anew, sometimes a second or more apart.
test('a message is found when Telegram dated it a few seconds apart for its sender and for Nocheh',fixture,async()=>{
  const {basic,tail,live,bring,count,close}=await open('exported-apart'),chat={id:tail,type:'private_group'},second=1/60;
  try{
    const text=await live(basic,101,second,'See you at the gate');
    // An album that Nocheh received in two seconds, and two photos that it received in one, of which one has words.
    const album:string[]=[];for(let index=0;index<8;index++)album.push(await live(basic,110+index,1+(index>4?second:0),null,{by:EVE,media_group_id:'a'}));
    const pair=[await live(basic,120,2+second,'Three beds'),await live(basic,121,2+second,null)];
    // Two photos a second apart, both dated a second later for Nocheh: each is found, and none for the other.
    const later=[await live(basic,122,3+second,null),await live(basic,123,3+2*second,null)];
    // Edited since, without Nocheh's knowing, right after another message of the same sender.
    const near=[await live(basic,124,4,'Bring gloves'),await live(basic,125,4+3*second,'And a spade')];
    // Nocheh missed the first of two that say the same, and one that it received is gone from Telegram.
    const yes=await live(basic,126,5+3*second,'Yes');await live(basic,127,6,'Gone since');
    // Two that Telegram dated for Nocheh the other way round.
    const turned=[await live(basic,128,8+2*second,'The gate is open'),await live(basic,129,8+second,'Come in')];
    const received=[text,...album,...pair,...later,...near,yes,...turned],before=await count(basic);
    const messages:Exported[]=[{id:5001,at:0,text:'See you at the gate'},...album.map((_,index)=>({id:5010+index,at:1,by:EVE})),{id:5020,at:2,text:'Three beds'},{id:5021,at:2+second},
      {id:5022,at:3},{id:5023,at:3+second},{id:5024,at:4,text:'Bring gloves'},{id:5025,at:4+second,text:'And a big spade'},{id:5026,at:5,text:'Yes'},{id:5027,at:5+2*second,text:'Yes'},
      {id:5028,at:6+4*second,text:'Said to nobody else'},{id:5029,at:7,text:'See you at the gate'},{id:5030,at:8,text:'The gate is open'},{id:5031,at:8+second,text:'Come in'}];
    const results=await bring(basic,chat,messages),news=[5026,5028,5029],found=results.filter((_,index)=>!news.includes(messages[index]!.id));
    assert.deepEqual(ids(found),received);assert.ok(found.every(result=>result.held&&result.live_copy));
    assert.deepEqual(results.filter((_,index)=>news.includes(messages[index]!.id)).map(result=>result.duplicate),[false,false,false],'what Nocheh never received is stored');
    assert.equal(await count(basic),before+3);
    assert.deepEqual(ids(await bring(basic,chat,messages.map(one=>({...one,from:'Someone else'})))),ids(results));assert.equal(await count(basic),before+3);
  }finally{await close();}
});

// A group that becomes a supergroup starts its numbers anew. An export then gives its older messages numbers below zero.
test('the older messages of a group that became a supergroup are found or stored once, with their replies',fixture,async()=>{
  const {s,stores,before,after,tail,live,bring,count,close}=await open('exported-grown'),old={id:tail+1,type:'private_group'},chat={id:tail,type:'private_supergroup'};
  try{
    // Imported from an export of the time, received by Nocheh then, and received since under the new numbers.
    const [imported]=ids(await bring(before,old,[{id:7001,at:-20,text:'Who brings the seeds?'}])) as [string],then=await live(before,31,0,'I will'),now=await live(after,3,10,'They are here');
    assert.equal(await count(before,after),3);
    const messages:Exported[]=[{id:-999992999,at:-20,text:'Who brings the seeds?'},{id:-999992998,at:-15,text:'Not me',reply_to_message_id:-999992999},
      {id:-999992997,at:-14,text:'Why not?',reply_to_message_id:-999992998,by:EVE},{id:-999992996,at:0,text:'I will'},{id:3,at:10,text:'They are here'},{id:4,at:11,text:'Good',by:EVE}];
    const results=await bring(after,chat,messages);
    assert.deepEqual([results[0].id,results[3].id,results[4].id,results.map(result=>result.held)],[imported,then,now,[true,undefined,undefined,true,true,undefined]]);
    assert.equal(await count(before,after),6);assert.deepEqual(ids(await bring(after,chat,messages)),ids(results));assert.equal(await count(before,after),6);
    // One of them answers the other by its number, in the group itself, as a supergroup had no topics then.
    const answers=(await stores.archive.query(`SELECT r.event_id,o.event_id AS answers FROM source_relations r JOIN source_revisions v ON v.object_id=r.target_id JOIN source_observations o ON o.revision_id=v.id
      WHERE r.kind='reply_to' AND r.event_id=ANY($1::text[])`,[ids(results)])).rows;
    assert.deepEqual(answers,[{event_id:results[2].id,answers:results[1].id}]);
    assert.equal(await s.access.space(results[2].reference),chatIdFor('telegram',before));
    assert.equal(telegramLink(after,null,['-999992998']),null,'Telegram opens no message below zero');
    assert.equal(telegramLink(after,null,['4']),`https://t.me/c/${tail}/4`);
    // There a number is one message for everyone: a photo Nocheh missed is not taken for another of its album.
    const album=[await live(after,5,12,null,{media_group_id:'b'}),await live(after,7,12,null,{media_group_id:'b'})],photos=await bring(after,chat,[{id:5,at:12},{id:6,at:12},{id:7,at:12}]);
    assert.deepEqual([photos[0].id,photos[2].id,photos.map(result=>result.held)],[...album,[true,undefined,true]]);assert.equal(await count(before,after),9);
  }finally{await close();}
});

// ADR-0514. An export writes the words of a rich message in its blocks, and none as its text.
test('an exported rich message brings its words, and one an earlier import stored without them stays as it is',fixture,async()=>{
  const {s,stores,after,tail,live,bring,count,close}=await open('exported-rich'),chat={id:tail,type:'private_supergroup'};
  const rich=(...lines:string[])=>({rich_message:{part:false,rtl:false,blocks:lines.map(text=>({type:'paragraph',text:{type:'plain',text}}))}});
  const words=async(id:string)=>(await stores.archive.query('SELECT original_text FROM events WHERE id=$1',[id])).rows[0].original_text?.toString()??null;
  try{
    const page:Exported[]=[{id:5,at:0,...rich('Open day','Bring gloves')},{id:6,at:1,...rich('Water the beds')},{id:7,at:2,...rich('Dana weighs')}],{message,revision,key}=written(chat,page[1]!);
    const older=(await s.capture.capture({version:1,key,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',scope:after,source_id:'6',revision,occurred_at:message.date_unixtime,
      text:'',payload:{chat:{...chat,name:'Garden club'},message}})).source.reference.id,received=await live(after,7,2,null,{rich_message:{blocks:[{type:'paragraph',text:'Dana weighs'}]}});
    const results=await bring(after,chat,page);
    assert.deepEqual([results.map(result=>result.duplicate),ids(results).slice(1),await count(after)],[[false,true,true],[older,received],3]);
    assert.deepEqual([await words(results[0].id),await words(older)],['Open day\nBring gloves','']);
    assert.deepEqual([ids(await bring(after,chat,page)),await count(after)],[ids(results),3]);
    // Edited since, it is stored as its newer version, which has them.
    const [newer]=ids(await bring(after,chat,[{id:6,at:1,edited:local(9),...rich('Water the beds','And the pots')}])) as [string];
    assert.deepEqual([await words(newer),await count(after)],['Water the beds\nAnd the pots',4]);
  }finally{await close();}
});

test('the reactions an export lists are kept beside their message, as the last import showed them',fixture,async()=>{
  const {stores,basic,tail,live,bring,count,close}=await open('exported-reactions'),chat={id:tail,type:'private_group'};
  const by=(...people:[number|string,number][])=>people.map(([who,at])=>({from:'Person '+who,from_id:typeof who==='number'?'user'+who:who,date:local(at)}));
  const kept=async()=>(await stores.control.query('SELECT target_id,actor_id,actor,name,scope,put_at,reaction FROM exported_reactions WHERE scope=$1 ORDER BY put_at,actor',[basic])).rows
    .map(row=>[row.target_id===received?'received':row.target_id===brought?'brought':row.target_id,row.actor,(Number(row.put_at)-start)/60,row.reaction]);
  const received=telegramMessageObject(basic,'101'),brought=sourceObjectId({platform:'telegram',namespace:JSON.stringify(['desktop','private_group',String(tail)]),kind:'message',external_id:'5002'});
  try{
    await live(basic,101,0,'The beds are ready');
    const page=(reactions:unknown[]):Exported[]=>[{id:5001,at:0,text:'The beds are ready',reactions},{id:5002,at:1,text:'Watered',reactions:[{type:'emoji',emoji:'👍',count:1,recent:by([DANA,2])}]}];
    // Two emojis of one person are one reaction, at the time of the later. A custom emoji is named by a file: the importer says
    // which emoji it is where it can. A count lists nobody, and Telegram stars are no emoji.
    await bring(basic,chat,page([{type:'emoji',emoji:'👀',count:2,recent:by([EVE,3],[DANA,4])},{type:'custom_emoji',document_id:'stickers/a.tgs',count:1,recent:by([EVE,90])},
      {type:'custom_emoji',document_id:'stickers/b.webp',count:1,recent:by(['channel77',5])},{type:'emoji',emoji:'🔥',count:7},{type:'emoji',emoji:'🎉',count:1,recent:by(['stranger',6])}]),{emojis:{'stickers/a.tgs':'✅'}});
    assert.deepEqual(await kept(),[['brought','user'+DANA,2,['👍']],['received','user'+DANA,4,['👀']],['received','channel77',5,['custom emoji']],['received','user'+EVE,90,['👀','✅']]]);
    assert.deepEqual((await stores.control.query('SELECT actor_id FROM exported_reactions WHERE scope=$1 AND actor=$2',[basic,'user'+EVE])).rows,[{actor_id:sourceObjectId(desktopActor('user'+EVE)!)}]);
    // A later export takes the place of the earlier one, also where nothing is left, and stores nothing else.
    const stored=await count(basic);
    await bring(basic,chat,page([{type:'custom_emoji',document_id:'stickers/c.tgs',count:1,recent:by([DANA,200])}]),{emojis:{'stickers/c.tgs':'✅'}});
    assert.deepEqual(await kept(),[['brought','user'+DANA,2,['👍']],['received','user'+DANA,200,['✅']]]);
    await bring(basic,chat,page([]));assert.deepEqual([await kept(),await count(basic)],[[['brought','user'+DANA,2,['👍']]],stored]);
  }finally{await close();}
});
