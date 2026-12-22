import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import {observedSource} from '../src/observed-source.js';
import {sourceObjectId} from '../src/source-model.js';
import {initializeStoreDatabases,connectStores} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {honchoEngine} from '../src/memory/honcho.js';

const desktop=(scope:string,chat:{id:number;type:string},message:Record<string,unknown>,label=''):Envelope=>({version:1,
  key:`telegram-desktop:${chat.type}:${chat.id}:${message.id}:${label}`,origin:'import',bot_id:'desktop-export',kind:'telegram_desktop_message',
  scope,source_id:String(message.id),revision:digest(label+JSON.stringify(message)),occurred_at:null,text:String(message.text??''),
  payload:{chat:{...chat,name:'Example group'},message:{type:'message',...message}}});
const live=(chat:string,id:number,update:number,text:string):Envelope=>({version:1,key:'desktop-identity:live:'+chat+':'+update,origin:'live',bot_id:'fixture',
  kind:'telegram_update',scope:chat,source_id:String(id),revision:String(update),occurred_at:null,text,
  payload:{update_id:update,message:{message_id:id,date:1700000000,chat:{id:Number(chat),type:'supergroup'},from:{id:7,first_name:'Example'},text}}});
const author=(value:Envelope)=>observedSource(value).relations.find(relation=>relation.kind==='authored_by')?.target;

test('a Desktop export observes the live message and person only where Telegram proves the identity',()=>{
  const supergroup={id:1234567890,type:'private_supergroup'},message={id:5,from:'Example',from_id:'user7',text:'hello',reply_to_message_id:4};
  const mapped=observedSource(desktop('-1001234567890',supergroup,message)),bot=observedSource(live('-1001234567890',5,9,'hello'));
  assert.equal(sourceObjectId(mapped.object),sourceObjectId(bot.object),'a supergroup mapped to its own live chat is the same message');
  assert.deepEqual(author(desktop('-1001234567890',supergroup,message)),author(live('-1001234567890',5,9,'hello')),'a user id is one account everywhere');
  assert.deepEqual(mapped.relations.find(relation=>relation.kind==='reply_to')?.target,{...bot.object,external_id:'4'});
  assert.deepEqual(mapped.relations.find(relation=>relation.kind==='contained_in')?.target,bot.relations.find(relation=>relation.kind==='contained_in')?.target);
  // A reply to another chat records that chat's message id beside reply_to_peer_id: this chat's message 4 is another
  // message, so no reply relation is made, mapped or not.
  for(const scope of ['-1001234567890','desktop:private_supergroup:1234567890'])
    assert.ok(!observedSource(desktop(scope,supergroup,{...message,reply_to_peer_id:'channel42'})).relations.some(relation=>relation.kind==='reply_to'),scope);
  // Unmapped, mapped elsewhere, or a basic group that numbers messages per member: the message stays a Desktop object.
  for(const value of [desktop('desktop:private_supergroup:1234567890',supergroup,message),desktop('-1009999999999',supergroup,message),
    desktop('-1234567890',{id:1234567890,type:'private_group'},message)]) {
    assert.notEqual(sourceObjectId(observedSource(value).object),sourceObjectId(bot.object));
    assert.deepEqual(author(value),author(live('-1001234567890',5,9,'hello')));
  }
  assert.deepEqual(author(desktop('-1001234567890',supergroup,{...message,from_id:'channel42'})),{platform:'telegram',namespace:'bot-api',kind:'conversation',external_id:'-10042'});
  assert.equal(author(desktop('-1001234567890',supergroup,{...message,from_id:'user7x'}))?.namespace,'desktop','an unknown sender form is not guessed');
});

test('a Desktop forum message joins the live topic the importer found for it',()=>{
  const supergroup={id:1234567890,type:'private_supergroup'},message={id:5,from:'Example',from_id:'user7',text:'hello',reply_to_message_id:3};
  const inTopic=(scope:string)=>{const value=desktop(scope,supergroup,message);(value.payload as any).topic_id=3;return observedSource(value);};
  const bot=live('-1001234567890',5,9,'hello');
  (bot.payload as any).message={...(bot.payload as any).message,chat:{id:-1001234567890,type:'supergroup',is_forum:true},message_thread_id:3,is_topic_message:true};
  const thread=(value:ReturnType<typeof observedSource>)=>value.relations.find(relation=>relation.kind==='in_thread')?.target;
  assert.deepEqual(thread(inTopic('-1001234567890')),thread(observedSource(bot)));
  assert.equal(thread(inTopic('desktop:private_supergroup:1234567890')),undefined,'an unmapped export has no live topic');
  assert.equal(thread(observedSource(desktop('-1001234567890',supergroup,message))),undefined,'General and unlinked messages have none');
});

test('a mapped Desktop export has the audience of the chat it was mapped to; an unmapped one has none',()=>{
  const supergroup={id:1234567890,type:'private_supergroup'},message={id:5,from:'Example',from_id:'user7',text:'hello',reply_to_message_id:3};
  const audience=(scope:string,chat:{id:number;type:string}=supergroup,topic?:number)=>{
    const value=desktop(scope,chat,message);if(topic!==undefined)(value.payload as any).topic_id=topic;
    return observedSource(value).metadata?.audience;
  };
  assert.deepEqual(audience('-1001234567890',supergroup,3),{chat_id:'-1001234567890',topic_state:'known',topic_id:'3'});
  assert.deepEqual(audience('-1001234567890'),{chat_id:'-1001234567890',topic_state:'none'},'General is the group itself');
  assert.deepEqual(audience('42',supergroup,3),{chat_id:'42',topic_state:'none'},'an export added to the private chat has no topics');
  assert.deepEqual(audience('-1234567890',{id:1234567890,type:'private_group'}),{chat_id:'-1234567890',topic_state:'none'});
  assert.equal(audience('desktop:private_supergroup:1234567890'),undefined);
});

// ADR-0464: a message is kept once, however often its chat is exported. Only a photo or file the archive lacks brings a copy.
test('an export brings a copy of a live message only for the photo it lacks; newer exports replace older ones',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!},check=new pg.Pool(config);
  try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),bare=Date.now(),group='-100'+bare,owner={admin:true,scope:null};
  const s=fixtureServices(stores,{dataDir:'/tmp/nocheh-desktop-identity-fixture',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'42',group_ids:[group]}),
    runtime:async()=>{throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('honcho_not_expected');})});
  const chat={id:bare,type:'public_supergroup'};
  const record=async(value:Envelope,artifacts:unknown[]=[])=>await s.imports.record(owner,{event:value,artifacts,derived:[]}) as any;
  const photo=(value:Envelope)=>{const ref='desktop:photo:photos/a.jpg';return [{id:digest(digest(value.key)+':'+ref),source_ref:ref,kind:'photo',state:'pending',metadata:{}}];};
  const events=async()=>Number((await stores.archive.query('SELECT count(*) AS n FROM events WHERE scope=$1',[group])).rows[0].n);
  try{
    const seen=(await s.capture.capture(live(group,5,9,'seen live'))).source.reference;
    const again=await record(desktop(group,chat,{id:5,from:'Example',from_id:'user7',text:'seen live'}));
    assert.deepEqual(again,{id:seen.id,reference:seen,duplicate:true,held:true,live_copy:true,telegram_replies:0});assert.equal(await events(),1);
    // The bot's own reply, repeated by the export, is also already saved live.
    const sent=(await s.capture.capture({version:1,key:'desktop-identity:delivered:'+group,origin:'live',kind:'telegram_delivered_message',bot_id:'fixture',
      scope:group,source_id:'8',revision:'8',occurred_at:null,text:'bot reply',
      payload:{message:{message_id:8,date:1700000001,chat:{id:Number(group),type:'supergroup'},from:{id:9,is_bot:true,first_name:'Bot'},text:'bot reply'}}})).source.reference;
    assert.equal((await record(desktop(group,chat,{id:8,from:'Bot',from_id:'user9',text:'bot reply'}))).id,sent.id);assert.equal(await events(),2);
    // A photo Nocheh could not fetch: the export has it, so its copy is kept beside the live message, in the topic Telegram gave
    // that one. An export tells a topic only by replies, and may tell none or another.
    const pictured=live(group,11,10,'the new sign');
    (pictured.payload as any).message={...(pictured.payload as any).message,chat:{id:Number(group),type:'supergroup',is_forum:true},message_thread_id:3,is_topic_message:true,
      photo:[{file_id:'photo-11',file_unique_id:'p11',width:90,height:90}]};
    const shown=(await s.capture.capture(pictured)).source.reference;
    const exported=desktop(group,chat,{id:11,from:'Example',from_id:'user7',text:'the new sign',photo:'photos/a.jpg'});(exported.payload as any).topic_id=4;
    const copy=await record(exported,photo(exported));
    assert.notEqual(copy.id,shown.id);assert.deepEqual([copy.live_copy,copy.duplicate,copy.held],[true,false,undefined]);
    assert.equal(await s.access.space(copy.reference),group+'/topic/3');
    assert.deepEqual(await s.retirements.revisions(shown.id),[copy.id,shown.id],'the live copy is the one memory learns');
    assert.deepEqual([...await s.retirements.liveCopies([copy.id,shown.id])],[copy.id]);
    const hits=await s.sources.search(owner,'the new sign');
    assert.equal(hits.find(hit=>hit.id===copy.id)?.live_copy,true);assert.equal(hits.find(hit=>hit.id===shown.id)?.live_copy,undefined);
    assert.deepEqual([(await record(exported,photo(exported))).id,await events()],[copy.id,4],'an import that was cut short goes on with the same copy');
    // Mapped imports are read and learned in their chat, under their topic when the importer found one.
    const topical=desktop(group,chat,{id:7,from:'Example',from_id:'user7',text:'in a topic',reply_to_message_id:3});(topical.payload as any).topic_id=3;
    assert.equal(await s.access.space((await record(topical)).reference),group+'/topic/3');
    assert.equal(await s.access.space((await record(desktop(group,chat,{id:9,from:'Example',from_id:'user7',text:'in General'}))).reference),group);
    assert.equal(await s.access.space((await record(desktop('desktop:public_supergroup:'+bare,chat,{id:10,from:'Example',from_id:'user7',text:'unmapped'}))).reference),null);
    const people=await stores.archive.query("SELECT DISTINCT target_id FROM source_relations WHERE kind='authored_by' AND event_id=ANY($1::text[])",[[copy.id,shown.id]]);
    assert.equal(people.rowCount,1,'the export and the live chat share one person');
    // A newer export of an edited message replaces the older export, whatever order they arrive in.
    const edited=await record(desktop(group,chat,{id:6,from:'Example',from_id:'user7',text:'edited',edited_unixtime:'1700000100'},'second'));
    const first=await record(desktop(group,chat,{id:6,from:'Example',from_id:'user7',text:'original'},'first'));
    assert.equal(edited.live_copy,undefined);assert.equal(first.live_copy,undefined);
    assert.deepEqual(await s.retirements.revisions(first.id),[first.id,edited.id]);
    assert.equal((await record(desktop(group,chat,{id:6,from:'Example',from_id:'user7',text:'original'},'first'))).duplicate,true);
  }finally{await stores.close();}
});
