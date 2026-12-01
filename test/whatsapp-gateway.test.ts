import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type Server} from 'node:http';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import type {WAMessage,WAMessageKey} from '@whiskeysockets/baileys';
import {turnToken} from '../src/access.js';
import {chatSend} from '../src/stores/chat-sends.js';
import {Archive} from '../src/whatsapp/checks.js';
import {digest} from '../src/whatsapp/durable.js';
import {Gateway,type Mapper,type Messages} from '../src/whatsapp/gateway.js';
import type {ChatId} from '../src/whatsapp/ids.js';
import {ServedList} from '../src/whatsapp/served.js';
import {doorServer} from '../src/whatsapp/server.js';
import {RECEIPTS,Spool} from '../src/whatsapp/spool.js';
import {TransportError,type Envelope,type LinkState,type LinkStatus,type StoredMessage,type Transport,type TransportEvent} from '../src/whatsapp/types.js';

// Synthetic ids only.
const TOKEN='t'.repeat(32),BOT='pn:15550000099',OWNER_PN='pn:15550000001',STRANGER='pn:15550000002',MEMBER_PN='pn:15550000003';
const GROUP='g:120363000000000001',PENDING='g:120363000000000002',MESSAGE='3EB0AAAA0000000000000001';
const EYES='\u{1F440}',UP='\u{1F44D}';

const servedList=()=>({epoch:1,owner_chat:'c-owner',
  owner_accounts:[{app:'telegram',external:'1001'},{app:'whatsapp',external:OWNER_PN}],
  chats:[
    {id:'c-owner',app:'telegram',kind:'private',state:'active',app_ids:[{external:'1001',state:'current'},{app:'whatsapp',external:OWNER_PN,state:'current'}]},
    {id:'c-group',app:'whatsapp',kind:'group',state:'active',app_ids:[{external:GROUP,state:'current'}]},
    {id:'c-pending',app:'whatsapp',kind:'group',state:'pending',app_ids:[{external:PENDING,state:'current'}]},
  ]});

/** The app's side of the door's checks: the served list, the memory check, approved sends and leaves. */
class FakeApp {
  revoked=new Set<string>();
  authorize=true;
  leave:boolean|null=true;
  calls:string[]=[];
  server:Server=createServer(async(req,res)=>{
    for await(const _ of req);
    this.calls.push(req.url??'');
    const answer=(value:unknown)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));};
    if(req.headers.authorization===undefined)return void res.writeHead(401).end();
    if(req.url==='/internal/chats')return answer(servedList());
    if(req.url==='/v1/memory/check')return answer({valid:!this.revoked.has(req.headers.authorization.slice(7))});
    if(req.url==='/internal/actions/authorize')return answer({valid:this.authorize});
    if(req.url==='/internal/chats/leave')return answer(this.leave===null?{}:{valid:this.leave});
    res.writeHead(404).end();
  });
  async listen():Promise<string> {
    await new Promise<void>(resolve=>this.server.listen(0,'127.0.0.1',resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
}

/** The linked device, as the gateway sees it, without WhatsApp. */
class FakeTransport implements Transport {
  state:LinkState='connected';
  sent:{jid:string;text:string;quoted:boolean}[]=[];
  reactions:string[]=[];presences:string[]=[];reads:WAMessageKey[][]=[];left:string[]=[];
  failSend:Error|null=null;
  gate:Promise<void>|null=null;
  pairing:{code:string;expires_at:string}|null=null;
  private count=0;
  status():LinkStatus {
    return {state:this.state,error_code:null,account:{pn:BOT,lid:null,name:'Nocheh'},last_connected_at:null,last_message_at:null,pairing:this.pairing,retry_at:null};
  }
  async start() {}
  async stop() {}
  onEvent(_:(event:TransportEvent)=>void) {}
  async sendText(jid:string,text:string,quoted?:WAMessage):Promise<WAMessage> {
    if(this.gate)await this.gate;
    if(this.failSend)throw this.failSend;
    this.sent.push({jid,text,quoted:!!quoted});
    return {key:{remoteJid:jid,fromMe:true,id:`3EB0${String(++this.count).padStart(20,'0')}`},message:{conversation:text},messageTimestamp:1700000000};
  }
  async react(_:WAMessageKey,emoji:string) {this.reactions.push(emoji);}
  async presence(_:string,state:'composing'|'paused') {this.presences.push(state);}
  async read(keys:WAMessageKey[]) {this.reads.push(keys);}
  async groupMetadata():Promise<never> {throw new Error('unused');}
  async leaveGroup(jid:string) {this.left.push(jid);}
  async download() {return Buffer.from('voice bytes');}
  async pnForLid() {return null;}
  async lidForPn() {return null;}
  async pair(phone:string) {
    if(this.state!=='unlinked')throw new TransportError('whatsapp_already_linked');
    this.state='pairing';
    this.pairing={code:`ABCD${phone.slice(-4)}`,expires_at:'2026-11-30T00:01:00.000Z'};
    return this.pairing;
  }
  async unlink() {this.state='unlinked';this.pairing=null;}
}

const stored=(chat:ChatId,id:string,update:Record<string,unknown>|null=null):StoredMessage=>({chat,id,key:{remoteJid:'15550000001@s.whatsapp.net',id,fromMe:false},
  from:OWNER_PN,from_me:false,date:1700000000,message:{conversation:'hi'},update,reactions:{}});
class FakeStore implements Messages {
  messages=new Map<string,StoredMessage>([[`${OWNER_PN}:${MESSAGE}`,stored(OWNER_PN,MESSAGE)]]);
  files=new Map<string,{stored:StoredMessage;kind:string}>();
  get(chat:ChatId,id:string) {return this.messages.get(`${chat}:${id}`)??null;}
  media(fileId:string) {return this.files.get(fileId)??null;}
  waMessage(message:StoredMessage):WAMessage {return {key:message.key,message:{conversation:'hi'}};}
}
// Set while a test plays a door that is not linked (any more).
let unlinked=false;
const mapper:Mapper={
  bot:()=>unlinked?null:({id:BOT,pn:BOT,lid:null,name:'Nocheh'}),
  delivered:({chat,sent,text,send_class,answers})=>({version:1,channel:'whatsapp',origin:'live',bot_id:BOT,kind:'whatsapp_delivered_message',
    key:`whatsapp:${BOT}:delivered:${chat}:${sent.key.id}`,scope:chat,source_id:sent.key.id!,revision:'0',occurred_at:'1700000000',text,
    payload:{message:{message_id:sent.key.id,chat:{id:chat}},...(send_class?{send_class}:{}),...(answers?{answers}:{})}}),
};

async function harness(options:{pace?:number;replyWait?:number;typing?:boolean;reactions?:boolean;root?:string}={}) {
  const app=new FakeApp(),url=await app.listen();
  const root=options.root??mkdtempSync(join(tmpdir(),'nocheh-whatsapp-'));
  const transport=new FakeTransport(),store=new FakeStore(),spool=new Spool(root,()=>BOT.slice(3));
  const gateway=new Gateway({transport,store,mapper,spool,served:new ServedList({url,token:TOKEN}),archive:new Archive({url,token:TOKEN}),token:TOKEN,
    typing:options.typing??true,reactions:options.reactions??true,timings:{pace:options.pace??0,typing:30,ttl:400,replyWait:options.replyWait??5000,tick:40}});
  gateway.start();
  const server=doorServer(()=>gateway,TOKEN);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const door=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post=async(path:string,body:unknown,token=TOKEN)=>{
    const response=await fetch(door+path,{method:'POST',body:JSON.stringify(body),headers:{authorization:`Bearer ${token}`,'content-type':'application/json'}});
    return {status:response.status,body:await response.json() as Record<string,any>};
  };
  const envelopes=()=>readdirSync(join(root,'pending')).map(name=>JSON.parse(readFileSync(join(root,'pending',name),'utf8')) as Envelope);
  const records=async()=>{
    await spool.sends.settle();
    let names:string[]=[];
    try {names=readdirSync(join(root,'sends'));} catch {}
    return names.map(name=>JSON.parse(readFileSync(join(root,'sends',name),'utf8')) as Record<string,unknown>);
  };
  const close=async()=>{
    await gateway.stop();
    await new Promise(resolve=>server.close(resolve));
    await new Promise(resolve=>app.server.close(resolve));
  };
  return {app,transport,store,spool,gateway,root,door,post,envelopes,records,close};
}

/** A turn on update `n`: its event id, attempt, request id, dispatch key and pass, bound to `chat` for `space`. */
function turn(n:number,chat:string=OWNER_PN,space='c-owner',scope:string|null=null,extra:Record<string,unknown>={}) {
  const dispatch=`whatsapp:${BOT}:update:${n}`,event=digest(dispatch),attempt=1;
  const credential=turnToken(TOKEN,scope,Date.now()+600000,event,{space,revision:1,app:{app:'whatsapp',chat,topic:null},person:'owner',
    jti:randomBytes(16).toString('hex'),kind:'turn',...extra});
  return {id:digest(`${event}:${attempt}`),event_id:event,attempt,chat_id:chat,message_id:MESSAGE,archive_credential:credential,dispatch_key:dispatch};
}
const reply=(t:ReturnType<typeof turn>,text:string,extra:Record<string,unknown>={})=>({...t,text,session_id:'session-1',notify:false,presence:true,...extra});
const until=async(test:()=>boolean,ms=2000)=>{const end=Date.now()+ms;while(!test()){if(Date.now()>end)throw new Error('timed_out');await new Promise(r=>setTimeout(r,10));}};

test('every route needs the service token; health answers anyone and names the account',async()=>{
  const h=await harness();
  try {
    assert.equal((await h.post('/internal/whatsapp/identity',{},'wrong'.repeat(8))).status,401);
    const health=await (await fetch(h.door+'/health')).json() as Record<string,any>;
    assert.deepEqual(health,{ok:true,service:'whatsapp',whatsapp:'connected',whatsapp_details:{state:'connected',error_code:null,account_name:'Nocheh',
      account:BOT,last_connected_at:null,last_message_at:null,retry_at:null}});
    assert.deepEqual((await h.post('/internal/whatsapp/identity',{})).body,{state:'connected',bot_id:BOT,first_name:'Nocheh',username:null});
    assert.equal((await h.post('/internal/whatsapp/nope',{})).status,404);
    const array=await fetch(h.door+'/internal/whatsapp/identity',{method:'POST',body:'[]',headers:{authorization:`Bearer ${TOKEN}`}});
    assert.equal(array.status,400);
  } finally {await h.close();}
});

test('presence reads the message, shows 👀 and typing, renews it, and finishes with 👍',async()=>{
  const h=await harness();
  try {
    const t=turn(1);
    assert.deepEqual((await h.post('/internal/whatsapp/presence',t)).body,{state:'shown'});
    await until(()=>h.transport.presences.filter(state=>state==='composing').length>=2&&h.transport.reactions.length===1&&h.transport.reads.length===1);
    assert.equal(h.transport.reactions[0],EYES);
    assert.equal(h.transport.reads[0]![0]!.id,MESSAGE);
    assert.deepEqual((await h.post('/internal/whatsapp/presence',t)).body,{state:'shown'},'renewed');
    assert.deepEqual((await h.post('/internal/whatsapp/presence',{...t,finish:'answered'})).body,{state:'finished'});
    assert.equal(h.transport.reactions.at(-1),UP);
    assert.equal(h.transport.presences.at(-1),'paused');
    const reactions=(await h.records()).filter(record=>record.kind==='reaction');
    assert.deepEqual(reactions.map(record=>record.detail).sort(),[EYES,UP].sort());
    for(const record of await h.records())assert.ok(chatSend(record),'chat-sends accepts every record');
    // A presence nobody renews ends by itself, its reaction cleared.
    await h.post('/internal/whatsapp/presence',turn(2));
    await until(()=>h.transport.reactions.includes(''),2000);
    assert.equal((await h.post('/internal/whatsapp/presence',{...t,topic:'1'})).status,400,'WhatsApp has no topics');
  } finally {await h.close();}
});

test('a reply is sent quoting the answered message, archived, recorded and receipted once',async()=>{
  const h=await harness();
  try {
    const t=turn(3);
    const {status,body}=await h.post('/internal/whatsapp/reply',reply(t,'**Hello** 【nocheh:event:'+'a'.repeat(64)+'】 there'));
    assert.equal(status,200);
    assert.equal(body.state,'done');
    assert.equal(body.timings.telegram_send.calls,1);
    assert.ok(body.window.finished>=body.window.delivery);
    assert.deepEqual(h.transport.sent,[{jid:'15550000001@s.whatsapp.net',text:'*Hello* there',quoted:true}]);
    const envelopes=h.envelopes();
    const result=envelopes.find(envelope=>envelope.kind==='assistant_result')!;
    assert.deepEqual([result.key,result.origin,result.scope,result.text,result.payload],
      [`assistant:${t.event_id}:1`,'generated',OWNER_PN,'**Hello** there',{event_id:t.event_id,session_id:'session-1'}]);
    const delivered=envelopes.find(envelope=>envelope.kind==='whatsapp_delivered_message')!;
    assert.deepEqual([delivered.payload.send_class,delivered.payload.answers],['reply',t.event_id]);
    const sends=(await h.records()).filter(record=>record.kind==='reply');
    assert.equal(sends.length,1);
    assert.ok(chatSend(sends[0]));
    assert.deepEqual([sends[0]!.state,sends[0]!.chat,sends[0]!.account,sends[0]!.reference],['sent',OWNER_PN,'15550000099',t.dispatch_key]);
    assert.ok(h.transport.reactions.includes(UP),'answered');
    // The receipt answers a repeat and an observer; nothing is sent twice.
    assert.equal((await h.post('/internal/whatsapp/reply',reply(t,'again'))).body.state,'done');
    assert.equal((await h.post('/internal/whatsapp/reply',{id:t.id,observe_only:true})).body.state,'done');
    assert.equal(h.transport.sent.length,1);
    assert.deepEqual((await h.post('/internal/whatsapp/reply',{id:'0'.repeat(64),observe_only:true})).body,{state:'not_found'});
    // Unlinked since: the sent reply still answers from its receipt, and a new one is not sent.
    unlinked=true;
    try {
      assert.equal((await h.post('/internal/whatsapp/reply',reply(t,'again'))).body.state,'done');
      assert.equal((await h.post('/internal/whatsapp/reply',reply(turn(6),'new'))).body.error_stage,'whatsapp_send_not_transmitted');
    } finally {unlinked=false;}
    // A long reply goes in parts; only the first quotes.
    const long=turn(4);
    assert.equal((await h.post('/internal/whatsapp/reply',reply(long,'word '.repeat(700)+'\n\n'+'word '.repeat(700)))).body.state,'done');
    assert.deepEqual(h.transport.sent.slice(1).map(sent=>sent.quoted),[true,false]);
    // Silence sends nothing.
    assert.deepEqual((await h.post('/internal/whatsapp/reply',reply(turn(5),'  '))).body,{state:'suppressed',error_code:'intentional_silence'});
    assert.equal(h.transport.sent.length,3);
  } finally {await h.close();}
});

test('a revoked pass, a wrong chat or a malformed reply sends nothing',async()=>{
  const h=await harness();
  try {
    const t=turn(6);
    h.app.revoked.add(t.archive_credential);
    assert.deepEqual((await h.post('/internal/whatsapp/reply',reply(t,'hi'))).body,{state:'failed',error_code:'space_policy_changed'});
    // A pass bound to the owner's chat never reaches another.
    const wrong=turn(7);
    assert.deepEqual(await h.post('/internal/whatsapp/reply',reply({...wrong,chat_id:STRANGER},'hi')),{status:400,body:{error:'archive_capability_scope_mismatch'}});
    assert.equal((await h.post('/internal/whatsapp/reply',reply({...turn(8),dispatch_key:`whatsapp:${BOT}:update:9`},'hi'))).status,400,'another turn\'s key');
    assert.equal((await h.post('/internal/whatsapp/reply',reply(turn(10),'hi',{button:{text:'Answer privately',data:'np'}}))).status,400);
    assert.equal((await h.post('/internal/whatsapp/reply',reply({...turn(11),id:'1'.repeat(64)},'hi'))).status,400);
    assert.equal(h.transport.sent.length,0);
  } finally {await h.close();}
});

test('member_read goes only to the owner\'s private chat, under an ask\'s own pass',async()=>{
  const h=await harness();
  try {
    const group=turn(12,GROUP,'c-group','c-group');
    assert.equal((await h.post('/internal/whatsapp/reply',reply(group,'hi',{send_class:'member_read'}))).status,400);
    const ask=turn(13,OWNER_PN,'c-owner','c-owner',{kind:'member_ask',memberRead:'b'.repeat(32)});
    assert.equal((await h.post('/internal/whatsapp/reply',reply(ask,'about them',{send_class:'reply'}))).status,400,'an ask sends no other class');
    assert.equal((await h.post('/internal/whatsapp/reply',reply(ask,'about them'))).body.state,'done');
    const delivered=h.envelopes().find(envelope=>envelope.kind==='whatsapp_delivered_message')!;
    assert.equal(delivered.payload.send_class,'member_read','an ask\'s answer always carries its class');
  } finally {await h.close();}
});

test('a send that never reached WhatsApp may be retried; one that may have is ambiguous',async()=>{
  const h=await harness();
  try {
    h.transport.failSend=new TransportError('whatsapp_not_connected');
    const t=turn(14);
    const failed=(await h.post('/internal/whatsapp/reply',reply(t,'hi'))).body;
    assert.deepEqual([failed.state,failed.error_code,failed.error_stage],['failed','assistant_runtime_unavailable','whatsapp_send_not_transmitted']);
    h.transport.failSend=new Error('socket closed');
    assert.deepEqual((await h.post('/internal/whatsapp/reply',reply(turn(15),'hi'))).body.state,'ambiguous');
    const records=await h.records();
    assert.deepEqual(records.filter(record=>record.kind==='reply').map(record=>record.state).sort(),['failed','uncertain']);
    h.transport.failSend=null;
    h.transport.state='logged_out';
    assert.deepEqual((await h.post('/internal/whatsapp/reply',reply(turn(16),'hi'))).body.error_stage,'whatsapp_send_not_transmitted');
  } finally {await h.close();}
});

test('a cancel before the send goes stops it; observe follows a running reply',async()=>{
  const h=await harness({replyWait:100});
  try {
    let release=()=>{};
    h.transport.gate=new Promise(resolve=>{release=resolve;});
    const first=turn(17),second=turn(18);
    assert.deepEqual((await h.post('/internal/whatsapp/reply',reply(first,'one'))).body,{state:'running'});
    // The second waits behind the first in the same chat.
    assert.deepEqual((await h.post('/internal/whatsapp/reply',reply(second,'two'))).body,{state:'running'});
    assert.deepEqual((await h.post('/internal/whatsapp/reply',{id:second.id,cancel:true})).body,{state:'running'});
    h.transport.gate=null;
    release();
    await until(()=>h.spool.receipts.result(`reply-${second.id}`)!==null);
    assert.equal((await h.post('/internal/whatsapp/reply',{id:second.id,observe_only:true})).body.state,'cancelled');
    assert.equal((await h.post('/internal/whatsapp/reply',{id:first.id,observe_only:true})).body.state,'done');
    assert.deepEqual(h.transport.sent.map(sent=>sent.text),['one']);
  } finally {await h.close();}
});

test('after a restart an intent without a result reads ambiguous and is never sent again',async()=>{
  const root=mkdtempSync(join(tmpdir(),'nocheh-whatsapp-'));
  const t=turn(19);
  mkdirSync(join(root,RECEIPTS),{recursive:true});
  writeFileSync(join(root,RECEIPTS,`reply-${t.id}.intent`),'{}');
  const h=await harness({root});
  try {
    assert.deepEqual((await h.post('/internal/whatsapp/reply',{id:t.id,observe_only:true})).body,{state:'ambiguous',error_code:'runtime_restart_during_dispatch'});
    assert.equal((await h.post('/internal/whatsapp/reply',reply(t,'hi'))).body.state,'ambiguous');
    assert.equal(h.transport.sent.length,0);
  } finally {await h.close();rmSync(root,{recursive:true,force:true});}
});

test('a stranger gets one refusal a day; the owner none; one that never left is tried again',async()=>{
  const h=await harness();
  try {
    const refusal=(user:string,extra:Record<string,unknown>={})=>({event_id:'c'.repeat(64),chat_id:user,user_id:user,message_id:MESSAGE,private:true,reply:'Not allowed.',...extra});
    h.transport.failSend=new TransportError('whatsapp_not_connected');
    assert.equal((await h.post('/internal/whatsapp/refusal',refusal(STRANGER))).body.state,'failed');
    h.transport.failSend=null;
    assert.deepEqual((await h.post('/internal/whatsapp/refusal',refusal(STRANGER))).body,{state:'done'});
    assert.deepEqual((await h.post('/internal/whatsapp/refusal',refusal(STRANGER,{event_id:'d'.repeat(64)}))).body,{state:'done'});
    assert.equal(h.transport.sent.length,1,'once a day');
    assert.equal((await h.post('/internal/whatsapp/refusal',refusal(STRANGER,{once:'daily_limit'}))).body.state,'done','the cap\'s reply is apart');
    assert.equal(h.transport.sent.length,2);
    assert.deepEqual((await h.post('/internal/whatsapp/refusal',refusal(OWNER_PN))).body,{state:'skipped'});
    // In a group: only a served one, and only for a kind.
    const group={event_id:'c'.repeat(64),chat_id:GROUP,user_id:MEMBER_PN,message_id:MESSAGE,once:'not_allowed',reply:'Not here.'};
    assert.equal((await h.post('/internal/whatsapp/refusal',group)).body.state,'done');
    assert.equal((await h.post('/internal/whatsapp/refusal',{...group,chat_id:PENDING})).status,400);
    assert.equal((await h.post('/internal/whatsapp/refusal',{...group,once:undefined})).status,400);
    assert.equal((await h.post('/internal/whatsapp/refusal',refusal(STRANGER,{chat_id:MEMBER_PN}))).status,400,'a private refusal goes to its sender');
    assert.equal(h.transport.sent.length,3);
    for(const record of await h.records())assert.ok(chatSend(record));
  } finally {await h.close();}
});

test('Nocheh leaves a pending group, never a served one, and only while the app says so',async()=>{
  const h=await harness();
  try {
    const leave=(chat:string)=>({id:'e'.repeat(64),chat_id:chat});
    assert.deepEqual(await h.post('/internal/whatsapp/leave',leave(GROUP)),{status:400,body:{error:'leave_chat_not_allowed'}});
    h.app.leave=false;
    assert.deepEqual((await h.post('/internal/whatsapp/leave',leave(PENDING))).body,{state:'not_started',error_code:'leave_superseded'});
    h.app.leave=null;
    assert.deepEqual((await h.post('/internal/whatsapp/leave',leave(PENDING))).body,{state:'not_started',error_code:'leave_check_unavailable'});
    h.app.leave=true;
    assert.deepEqual((await h.post('/internal/whatsapp/leave',leave(PENDING))).body,{state:'done'});
    assert.deepEqual((await h.post('/internal/whatsapp/leave',leave(PENDING))).body,{state:'done'},'its receipt answers again');
    assert.deepEqual(h.transport.left,['120363000000000002@g.us']);
    assert.equal((await h.post('/internal/whatsapp/leave',leave(STRANGER))).status,400,'only a group');
    const record=(await h.records()).find(record=>record.kind==='leave')!;
    assert.ok(chatSend(record));
    assert.match(record.reference as string,/^leave:e{64}:[a-f0-9]{32}$/);
  } finally {await h.close();}
});

test('an approved send goes once while the app allows it, and is denied once it does not',async()=>{
  const h=await harness();
  try {
    const action={id:'f'.repeat(64),chat_id:GROUP,destination:'c-group',text:'The report',send_class:'job_report'};
    assert.deepEqual((await h.post('/internal/whatsapp/action',action)).body,{state:'done'});
    assert.deepEqual((await h.post('/internal/whatsapp/action',action)).body,{state:'done'});
    assert.equal(h.transport.sent.length,1);
    assert.ok(h.app.calls.some(call=>call==='/internal/actions/authorize'));
    h.app.authorize=false;
    assert.deepEqual((await h.post('/internal/whatsapp/action',{...action,id:'a'.repeat(64)})).body,{state:'denied'});
    assert.deepEqual((await h.post('/internal/whatsapp/action',{id:'b'.repeat(64),observe_only:true})).body,{state:'not_found'});
    assert.equal((await h.post('/internal/whatsapp/action',{...action,topic:'1'})).status,400);
  } finally {await h.close();}
});

test('a file is read by the id the door wrote; an unknown or too large one is refused',async()=>{
  const h=await harness();
  try {
    const small='1'.repeat(48),large='2'.repeat(48);
    h.store.files.set(small,{stored:stored(OWNER_PN,'3EB0B1',{voice:{file_id:small,file_size:11}}),kind:'voice'});
    h.store.files.set(large,{stored:stored(OWNER_PN,'3EB0B2',{photo:[{file_id:large,file_size:10},{file_id:large,file_size:60*1024*1024}]}),kind:'photo'});
    assert.deepEqual((await h.post('/internal/whatsapp/file',{file_id:small})).body,{bytes_base64:Buffer.from('voice bytes').toString('base64')});
    assert.deepEqual(await h.post('/internal/whatsapp/file',{file_id:'3'.repeat(48)}),{status:400,body:{error:'file_not_found'}});
    assert.deepEqual(await h.post('/internal/whatsapp/file',{file_id:large}),{status:413,body:{error:'attachment_too_large'}});
    assert.equal((await h.post('/internal/whatsapp/file',{file_id:'../x'})).status,400);
  } finally {await h.close();}
});

test('linking: status, a pairing code while unlinked, and unlink',async()=>{
  const h=await harness();
  try {
    assert.deepEqual((await h.post('/internal/whatsapp/link',{action:'status'})).body,
      {state:'connected',error_code:null,account_name:'Nocheh',account:BOT,pairing:null,retry_at:null});
    assert.deepEqual(await h.post('/internal/whatsapp/link',{action:'pair',phone:'15550000099'}),{status:400,body:{error:'whatsapp_already_linked'}});
    assert.deepEqual((await h.post('/internal/whatsapp/link',{action:'unlink'})).body,{state:'unlinked'});
    assert.equal((await h.post('/internal/whatsapp/link',{action:'pair',phone:'12'})).status,400);
    assert.deepEqual((await h.post('/internal/whatsapp/link',{action:'pair',phone:'15550000099'})).body,
      {state:'pairing',code:'ABCD0099',expires_at:'2026-11-30T00:01:00.000Z'});
    const health=await (await fetch(h.door+'/health')).json() as Record<string,any>;
    assert.equal(JSON.stringify(health).includes('ABCD0099'),false,'health never shows the code');
  } finally {await h.close();}
});

test('the door paces its messages, one at a time across chats',async()=>{
  const h=await harness({pace:150});
  try {
    const started=Date.now();
    const refusal=(user:string)=>({event_id:'c'.repeat(64),chat_id:user,user_id:user,message_id:MESSAGE,private:true,reply:'Not allowed.'});
    await Promise.all([h.post('/internal/whatsapp/refusal',refusal(STRANGER)),h.post('/internal/whatsapp/refusal',refusal('pn:15550000004')),
      h.post('/internal/whatsapp/refusal',refusal('pn:15550000005'))]);
    assert.equal(h.transport.sent.length,3);
    assert.ok(Date.now()-started>=290,'two pauses between three messages');
  } finally {await h.close();}
});
