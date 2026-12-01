import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Browsers,proto,type UserFacingSocketConfig,type WAMessage} from '@whiskeysockets/baileys';
import {fileAuthState} from '../src/whatsapp/auth-state.js';
import {BaileysLink,type LinkClock,type LinkSocket} from '../src/whatsapp/link.js';
import {MessageStore} from '../src/whatsapp/store.js';
import {TransportError,type LinkStatus,type TransportEvent} from '../src/whatsapp/types.js';

/*
 * Nocheh's linked device (ADR-0333), driven with a fake Baileys socket and a fake clock: when it connects, when it waits,
 * and when it stops for good. WhatsApp bans numbers that act like bots, so every stop rule here is a ban-risk rule.
 * Synthetic numbers only.
 */

const NOW=1_800_000_000_000;
const PHONE='15550000099';

class FakeClock implements LinkClock {
  t=NOW;
  private next=1;
  private readonly timers=new Map<number,{at:number;run:()=>void}>();
  now() {return this.t;}
  setTimeout(run:()=>void,ms:number) {const id=this.next++;this.timers.set(id,{at:this.t+ms,run});return id;}
  clearTimeout(handle:unknown) {this.timers.delete(handle as number);}
  random() {return 0.5;}
  pending() {return [...this.timers.values()].map(timer=>timer.at-this.t).sort((a,b)=>a-b);}
  async advance(ms:number) {
    const end=this.t+ms;
    for(;;) {
      const due=[...this.timers].filter(([,timer])=>timer.at<=end).sort(([,a],[,b])=>a.at-b.at)[0];
      if(!due)break;
      this.timers.delete(due[0]);this.t=due[1].at;due[1].run();
      await flush();
    }
    this.t=end;
    await flush();
  }
}
const flush=async()=>{for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));};

class FakeSocket {
  readonly ev=new EventEmitter();
  readonly codes:string[]=[];
  readonly sent:[string,unknown][]=[];
  ended=0;loggedOut=0;
  code:()=>Promise<string>=async()=>'ABCD1234';
  constructor(readonly config:UserFacingSocketConfig) {}
  // As Baileys does: the keys learn the number being linked before the request goes out.
  requestPairingCode=async(phone:string)=>{
    this.codes.push(phone);
    this.config.auth.creds.me={id:`${phone}@s.whatsapp.net`,name:'~'};
    this.ev.emit('creds.update',this.config.auth.creds);
    return this.code();
  };
  sendMessage=async(jid:string,content:unknown)=>{this.sent.push([jid,content]);return {key:{remoteJid:jid,fromMe:true,id:'3EB0F0000000000001'},messageTimestamp:NOW/1000} as WAMessage;};
  sendPresenceUpdate=async()=>{};
  readMessages=async()=>{};
  groupMetadata=async(jid:string)=>({id:jid,subject:'Family',owner:undefined,participants:[]});
  groupLeave=async()=>{};
  updateMediaMessage=async(message:WAMessage)=>{
    const updated=structuredClone(message);
    updated.message!.audioMessage!.directPath='/v/t62.7117-24/new.enc';
    return updated;
  };
  logout=async()=>{this.loggedOut+=1;};
  end=async()=>{this.ended+=1;};
  update(value:Record<string,unknown>) {this.ev.emit('connection.update',value);}
  close(code:number) {this.update({connection:'close',lastDisconnect:{error:Object.assign(new Error('closed'),{output:{statusCode:code}}),date:new Date(NOW)}});}
}

/** A state folder, a link on it and every socket and status the link made. */
function rig(options:{enabled?:boolean;directory?:string;version?:()=>Promise<[number,number,number]|null>}={}) {
  const directory=options.directory??mkdtempSync(join(tmpdir(),'whatsapp-link-'));
  const clock=new FakeClock(),sockets:FakeSocket[]=[],events:TransportEvent[]=[],downloads:{options:unknown}[]=[];
  const store=new MessageStore(directory);
  let versionCalls=0;
  const link=new BaileysLink({directory,enabled:options.enabled??true,store,clock,
    socket:config=>{const socket=new FakeSocket(config);sockets.push(socket);return socket as unknown as LinkSocket;},
    version:async()=>{versionCalls+=1;return options.version?options.version():[2,3000,1];},
    download:async(message,media,reupload)=>{
      downloads.push({options:media});
      if(message.key.id==='3EB0D0000000000002')await reupload(message);
      return Buffer.from('bytes');
    }});
  link.onEvent(event=>{events.push(event);});
  const statuses=()=>events.filter((event):event is Extract<TransportEvent,{type:'status'}>=>event.type==='status').map(event=>event.status.state);
  const socket=()=>sockets.at(-1)!;
  return {directory,clock,sockets,socket,events,statuses,store,link,downloads,versionCalls:()=>versionCalls,
    done:()=>rmSync(directory,{recursive:true,force:true})};
}
/** Keys of a device WhatsApp registered, as a finished pairing leaves them. */
async function registered(directory:string) {
  const auth=await fileAuthState(join(directory,'auth'));
  auth.state.creds.registered=true;
  auth.state.creds.me={id:`${PHONE}:12@s.whatsapp.net`,lid:'88000000000099:12@lid',name:'Nocheh Spare'};
  await auth.saveCreds();
  await auth.state.keys.set({'lid-mapping':{'15550000002':'88000000000002','88000000000002_reverse':'15550000002'}});
}
const linkFile=(directory:string)=>JSON.parse(readFileSync(join(directory,'link.json'),'utf8'));
const authFiles=(directory:string)=>existsSync(join(directory,'auth'))?readdirSync(join(directory,'auth')).filter(name=>!name.startsWith('.')):[];

test('the keys keep every key type whole, revive buffers and protos, delete on null, and stop writing once wiped',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'whatsapp-auth-'));
  try {
    const auth=await fileAuthState(directory);
    assert.equal(auth.registered(),false,'fresh keys are not a linked device');
    await auth.saveCreds();
    await auth.state.keys.set({
      session:{'88000000000002.0':Buffer.from([1,2,3])},'pre-key':{'1':{public:Buffer.alloc(32,1),private:Buffer.alloc(32,2)}},
      'sender-key':{'120363000000000001@g.us::88000000000002::0':Buffer.from([4])},'sender-key-memory':{'120363000000000001@g.us':{'88000000000002:0@lid':true}},
      'app-state-sync-key':{AAAAAQ:{keyData:Buffer.from([5]),timestamp:1}},'app-state-sync-version':{regular:{version:3,hash:Buffer.alloc(128),indexValueMap:{}}},
      'lid-mapping':{'15550000002':'88000000000002'},'device-list':{'15550000002':['0','2']},tctoken:{'88000000000002@lid':{token:Buffer.from([6]),timestamp:'1'}},
      'identity-key':{'88000000000002.0':new Uint8Array([7,8])}});
    const again=await fileAuthState(directory);
    const get=async(type:Parameters<typeof again.state.keys.get>[0],id:string)=>(await again.state.keys.get(type,[id]))[id];
    assert.deepEqual(await get('session','88000000000002.0'),Buffer.from([1,2,3]));
    assert.deepEqual(await get('pre-key','1'),{public:Buffer.alloc(32,1),private:Buffer.alloc(32,2)});
    assert.deepEqual(await get('sender-key','120363000000000001@g.us::88000000000002::0'),Buffer.from([4]));
    const syncKey=await get('app-state-sync-key','AAAAAQ');
    assert.ok(syncKey instanceof proto.Message.AppStateSyncKeyData,'app-state keys come back as protos');
    assert.equal(await get('lid-mapping','15550000002'),'88000000000002');
    assert.deepEqual(await get('device-list','15550000002'),['0','2']);
    assert.deepEqual(await get('tctoken','88000000000002@lid'),{token:Buffer.from([6]),timestamp:'1'});
    assert.deepEqual(await get('identity-key','88000000000002.0'),Buffer.from([7,8]));
    assert.deepEqual(again.state.creds.noiseKey,auth.state.creds.noiseKey,'the creds come back as written');
    assert.deepEqual(await again.state.keys.get('session',['88000000000009.0']),{},'a missing key is absent');
    await again.state.keys.set({session:{'88000000000002.0':null}});
    assert.deepEqual(await auth.state.keys.get('session',['88000000000002.0']),{});
    // No temporary files are left behind, and no file name carries a path.
    assert.ok(readdirSync(directory).every(name=>!name.startsWith('.')&&!name.includes('/')));
    await assert.rejects(async()=>again.state.keys.set({'../x':{a:1}} as never),/invalid_key_type/);
    // A key file that does not parse is never guessed at.
    writeFileSync(join(directory,readdirSync(directory).find(name=>name.startsWith('lid-mapping-'))!),'{broken');
    await assert.rejects(async()=>again.state.keys.get('lid-mapping',['15550000002']));
    // After a wipe nothing is left, and a late write from a closing socket brings nothing back.
    await auth.wipe();
    assert.deepEqual(readdirSync(directory),[]);
    await auth.saveCreds();
    await auth.state.keys.set({session:{'88000000000002.0':Buffer.from([1])}});
    assert.deepEqual(readdirSync(directory),[]);
    assert.equal(auth.registered(),false);
  } finally {rmSync(directory,{recursive:true,force:true});}
});

test('disabled, the link connects nothing and refuses to pair or send',async()=>{
  const r=rig({enabled:false});
  try {
    await r.link.start();
    assert.equal(r.link.status().state,'disabled');
    assert.equal(r.sockets.length,0);
    await assert.rejects(r.link.pair(PHONE),(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_disabled');
    await assert.rejects(r.link.sendText(`${PHONE}@s.whatsapp.net`,'hi'),(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_not_connected');
  } finally {r.done();}
});

test('without registered keys the link stays unlinked: no connection, and never a QR code',async()=>{
  const r=rig();
  try {
    await r.link.start();
    assert.equal(r.link.status().state,'unlinked');
    assert.equal(r.sockets.length,0);
    await r.clock.advance(3600_000);
    assert.equal(r.sockets.length,0,'nothing retries an unlinked device');
    await assert.rejects(r.link.pair('0123'),(error:unknown)=>error instanceof TransportError&&error.code==='invalid_phone');
  } finally {r.done();}
});

test('pairing: one code once the server offers a link, then connected once the phone confirms',async()=>{
  const r=rig();
  try {
    await r.link.start();
    const pending=r.link.pair(PHONE);
    await flush();
    const socket=r.socket();
    const config=socket.config;
    assert.deepEqual(config.browser,Browsers.macOS('Chrome'));
    assert.equal(config.syncFullHistory,false);
    assert.equal(config.markOnlineOnConnect,false);
    assert.deepEqual(config.version,[2,3000,1]);
    assert.equal(config.logger?.level,'silent');
    for(const jid of ['status@broadcast','123@broadcast','120363000000000009@newsletter'])assert.equal(config.shouldIgnoreJid?.(jid),true,jid);
    for(const jid of [`${PHONE}@s.whatsapp.net`,'88000000000002@lid','120363000000000001@g.us'])assert.equal(config.shouldIgnoreJid?.(jid),false,jid);
    // 'connecting' comes before the socket is open: the code is asked for on the server's first link offer.
    socket.update({connection:'connecting'});
    await flush();
    assert.deepEqual(socket.codes,[]);
    socket.update({qr:'2@fixture-ref'});
    socket.update({qr:'2@fixture-ref-2'});
    const code=await pending;
    assert.deepEqual(code,{code:'ABCD1234',expires_at:new Date(NOW+150_000).toISOString()});
    assert.deepEqual(socket.codes,[PHONE],'asked once');
    assert.equal(r.link.status().state,'pairing');
    assert.deepEqual(r.link.status().pairing,code);
    // The phone confirms: Baileys marks the keys registered, then WhatsApp asks for a restart (515).
    const creds=config.auth.creds;
    creds.registered=true;creds.me={id:`${PHONE}:12@s.whatsapp.net`,lid:'88000000000099:12@lid',name:'Nocheh Spare'};
    socket.ev.emit('creds.update',creds);
    await flush();
    socket.close(515);
    await flush();
    assert.equal(r.sockets.length,2,'reconnected at once');
    r.socket().update({connection:'open'});
    await flush();
    const status=r.link.status();
    assert.equal(status.state,'connected');
    assert.deepEqual(status.account,{pn:`pn:${PHONE}`,lid:'lid:88000000000099',name:'Nocheh Spare'});
    assert.equal(status.pairing,null);
    assert.equal(status.last_connected_at,new Date(NOW).toISOString());
    // The keys are on disk, registered: a restart reconnects without pairing.
    assert.equal((await fileAuthState(join(r.directory,'auth'))).registered(),true);
    await r.clock.advance(150_000);
    assert.equal(r.link.status().state,'connected','the pairing timer does nothing once linked');
    assert.equal(r.versionCalls(),1,'the WhatsApp version is looked up once');
    assert.ok(r.statuses().includes('pairing')&&r.statuses().at(-1)==='connected');
  } finally {r.done();}
});

test('a pairing code nobody types expires: its keys go and the link waits for the owner',async()=>{
  const r=rig();
  try {
    await r.link.start();
    const pending=r.link.pair(PHONE);
    await flush();
    r.socket().update({qr:'2@fixture-ref'});
    await pending;
    assert.ok(authFiles(r.directory).length>0,'pairing keys were written');
    await r.clock.advance(150_000);
    assert.deepEqual([r.link.status().state,r.link.status().error_code],['unlinked','whatsapp_pairing_expired']);
    assert.equal(r.link.status().pairing,null);
    assert.equal(r.socket().ended,1);
    assert.deepEqual(authFiles(r.directory),[]);
    const sockets=r.sockets.length;
    await r.clock.advance(3600_000);
    assert.equal(r.sockets.length,sockets,'never relinks by itself');
  } finally {r.done();}
});

test('a pairing request WhatsApp refuses, or a socket that closes first, fails the pair call',async()=>{
  const r=rig();
  try {
    await r.link.start();
    let pending=r.link.pair(PHONE);
    await flush();
    r.socket().code=async()=>{throw new Error('bad-request');};
    r.socket().update({qr:'2@fixture-ref'});
    await assert.rejects(pending,(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_pairing_failed');
    assert.equal(r.link.status().state,'unlinked');
    pending=r.link.pair(PHONE);
    await flush();
    r.socket().close(428);
    await assert.rejects(pending,(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_pairing_failed');
    // No offer within the wait fails it too.
    pending=r.link.pair(PHONE);
    await flush();
    const failed=assert.rejects(pending,(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_pairing_failed');
    await r.clock.advance(30_000);
    await failed;
    assert.deepEqual(authFiles(r.directory),[]);
  } finally {r.done();}
});

test('a dropped connection reconnects with growing, jittered waits; ten failures in a row pause it, across a restart too',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    assert.equal(r.link.status().state,'starting');
    assert.equal(r.link.status().account.pn,`pn:${PHONE}`,'the account is known before the first connection');
    r.socket().update({connection:'open'});
    await flush();
    assert.equal(r.link.status().state,'connected');
    r.socket().close(428);
    await flush();
    assert.deepEqual([r.link.status().state,r.link.status().error_code],['recovering','whatsapp_connect_failed']);
    await assert.rejects(r.link.sendText('15550000002@s.whatsapp.net','hi'),(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_not_connected');
    assert.deepEqual(r.clock.pending(),[2000]);
    await r.clock.advance(1999);
    assert.equal(r.sockets.length,1);
    await r.clock.advance(1);
    assert.equal(r.sockets.length,2);
    r.socket().close(408);
    await flush();
    assert.deepEqual(r.clock.pending(),[4000],'the wait doubles');
    for(let failures=2;failures<10;failures++) {
      await r.clock.advance(r.clock.pending()[0]!);
      r.socket().close(408);
      await flush();
    }
    assert.deepEqual([r.link.status().state,r.link.status().error_code,r.link.status().retry_at],
      ['paused','whatsapp_reconnect_paused',new Date(r.clock.t+30*60_000).toISOString()]);
    assert.equal(linkFile(r.directory).paused_until,r.link.status().retry_at);
    const sockets=r.sockets.length;
    // A restart during the pause waits out the rest of it.
    await r.link.stop();
    const restarted=rig({directory:r.directory});
    restarted.clock.t=r.clock.t+10*60_000;
    await restarted.link.start();
    assert.equal(restarted.link.status().state,'paused');
    assert.equal(restarted.sockets.length,0);
    await restarted.clock.advance(20*60_000-1);
    assert.equal(restarted.sockets.length,0);
    await restarted.clock.advance(1);
    assert.equal(restarted.sockets.length,1);
    assert.equal(restarted.link.status().state,'recovering');
    assert.equal(linkFile(r.directory).paused_until,null);
    assert.equal(r.sockets.length,sockets);
  } finally {r.done();}
});

test('the failure count is forgotten only after a connection stays up, so a flapping link still trips the breaker',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    r.socket().close(428);
    await flush();
    await r.clock.advance(2000);
    r.socket().update({connection:'open'});
    await flush();
    assert.equal(linkFile(r.directory).failures,1,'an open alone does not forget');
    await r.clock.advance(60_000);
    assert.equal(linkFile(r.directory).failures,0);
  } finally {r.done();}
});

test('WhatsApp ending the link (401) wipes the keys and stops; a restricted or banned number stops for good; refused and replaced stop until a restart',async()=>{
  for(const [code,state,error] of [[401,'logged_out','whatsapp_logged_out'],[403,'failed','whatsapp_restricted'],[402,'failed','whatsapp_restricted'],
    [406,'failed','whatsapp_restricted'],[405,'failed','whatsapp_version_refused'],[440,'failed','whatsapp_connection_replaced']] as const) {
    const r=rig();
    try {
      await registered(r.directory);
      await r.link.start();
      r.socket().update({connection:'open'});
      await flush();
      r.socket().close(code);
      await flush();
      assert.deepEqual([r.link.status().state,r.link.status().error_code],[state,error],String(code));
      await r.clock.advance(24*3600_000);
      assert.equal(r.sockets.length,1,`${code}: never retried`);
      if(code===401) {
        assert.deepEqual(authFiles(r.directory),[],'the keys are gone');
        assert.deepEqual(r.link.status().account,{pn:null,lid:null,name:null});
      }
      else assert.ok(authFiles(r.directory).length>0,`${code}: the keys stay; only the owner decides`);
      await r.link.stop();
      const restarted=rig({directory:r.directory});
      await restarted.link.start();
      if(code===405||code===440) {
        // An update or the owner's restart tries once more, with the same keys.
        assert.equal(restarted.sockets.length,1,`${code}: tried again at start`);
        await restarted.link.stop();
        restarted.done();
        continue;
      }
      // A restart keeps it stopped.
      assert.deepEqual([restarted.link.status().state,restarted.link.status().error_code],[state,error]);
      assert.equal(restarted.sockets.length,0);
      // Only the owner's new pairing starts again, from new keys.
      const pending=restarted.link.pair(PHONE);
      await flush();
      restarted.socket().update({qr:'2@fixture-ref'});
      assert.equal((await pending).code,'ABCD1234');
      assert.equal(linkFile(r.directory).failed,null);
    } finally {r.done();}
  }
});

test('a restart request reconnects at once, but two in a row back off',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    r.socket().update({connection:'open'});
    await flush();
    r.socket().close(515);
    await flush();
    assert.equal(r.sockets.length,2);
    r.socket().close(515);
    await flush();
    assert.equal(r.sockets.length,2);
    assert.equal(r.link.status().state,'recovering');
    assert.deepEqual(r.clock.pending(),[2000]);
  } finally {r.done();}
});

test('a connected link sends, reacts, reads and passes WhatsApp\'s events on; an old socket is never heard',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    const socket=r.socket();
    socket.update({connection:'open'});
    await flush();
    await assert.rejects(r.link.pair(PHONE),(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_already_linked');
    const sent=await r.link.sendText('15550000002@s.whatsapp.net','hello');
    assert.equal(sent.key.id,'3EB0F0000000000001');
    await r.link.react({remoteJid:'15550000002@s.whatsapp.net',fromMe:false,id:'3EB0A1'},'👀');
    assert.deepEqual(socket.sent.map(([jid,content])=>[jid,content]),[['15550000002@s.whatsapp.net',{text:'hello'}],
      ['15550000002@s.whatsapp.net',{react:{text:'👀',key:{remoteJid:'15550000002@s.whatsapp.net',fromMe:false,id:'3EB0A1'}}}]]);
    await assert.rejects(r.link.sendText('status@broadcast','x'),(error:unknown)=>error instanceof TransportError&&error.code==='invalid_whatsapp_jid');
    const message={key:{remoteJid:'88000000000002@lid',fromMe:false,id:'3EB0A2'},message:{conversation:'hi'}};
    socket.ev.emit('messages.upsert',{messages:[message],type:'notify'});
    socket.ev.emit('messages.upsert',{messages:[message],type:'append'});
    socket.ev.emit('messages.reaction',[{key:message.key,reaction:{text:'👍'}}]);
    socket.ev.emit('groups.upsert',[{id:'120363000000000001@g.us',subject:'Family',participants:[]}]);
    assert.deepEqual(await socket.config.cachedGroupMetadata?.('120363000000000001@g.us'),{id:'120363000000000001@g.us',subject:'Family',participants:[]});
    socket.ev.emit('groups.update',[{id:'120363000000000001@g.us',subject:'Family trip'}]);
    assert.equal((await socket.config.cachedGroupMetadata?.('120363000000000001@g.us'))?.subject,'Family trip');
    socket.ev.emit('group-participants.update',{id:'120363000000000001@g.us',author:'88000000000001@lid',participants:[{id:'88000000000003@lid'}],action:'add'});
    assert.equal(await socket.config.cachedGroupMetadata?.('120363000000000001@g.us'),undefined,'a member change drops the cached members');
    socket.ev.emit('lid-mapping.update',{lid:'88000000000004@lid',pn:'15550000004@s.whatsapp.net'});
    await flush();
    const seen=r.events.filter(event=>event.type!=='status').map(event=>event.type);
    assert.deepEqual(seen,['messages','messages','reactions','groups-upsert','groups-update','group-participants','lid-mapping']);
    assert.deepEqual(r.events.find(event=>event.type==='lid-mapping'),{type:'lid-mapping',mappings:[{lid:'88000000000004@lid',pn:'15550000004@s.whatsapp.net'}]});
    assert.ok(r.link.status().last_message_at);
    // After a reconnect, the old socket's events are not the link's.
    socket.close(428);
    await r.clock.advance(2000);
    const count=r.events.length;
    socket.ev.emit('messages.upsert',{messages:[message],type:'notify'});
    socket.update({connection:'open'});
    await flush();
    assert.equal(r.events.length,count);
    assert.equal(r.link.status().state,'recovering');
  } finally {r.done();}
});

test('WhatsApp gets back only the door\'s own messages, under any of the person\'s ids, from the local mapping',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    const getMessage=r.socket().config.getMessage!;
    const own={chat:'pn:15550000002' as const,id:'3EB0E0000000000001',key:{remoteJid:'15550000002@s.whatsapp.net',fromMe:true,id:'3EB0E0000000000001'},
      from:'pn:15550000099' as const,from_me:true,date:NOW/1000,message:{conversation:'Dinner is at 8.'},update:null,reactions:{}};
    r.store.put(own);
    r.store.put({...own,id:'3EB0E0000000000002',key:{...own.key,fromMe:false,id:'3EB0E0000000000002'},from:'pn:15550000002',from_me:false});
    assert.equal((await getMessage({remoteJid:'88000000000002@lid',fromMe:true,id:'3EB0E0000000000001'}))?.conversation,'Dinner is at 8.',
      'by the LID WhatsApp now uses for the same person');
    assert.equal((await getMessage({remoteJid:'15550000002@s.whatsapp.net',fromMe:true,id:'3EB0E0000000000001'}))?.conversation,'Dinner is at 8.');
    assert.equal(await getMessage({remoteJid:'15550000002@s.whatsapp.net',fromMe:false,id:'3EB0E0000000000002'}),undefined,'someone else\'s words are never resent');
    assert.equal(await getMessage({remoteJid:'15550000002@s.whatsapp.net',fromMe:true,id:'3EB0E00000000000FF'}),undefined);
    assert.equal(await r.link.pnForLid('88000000000002@lid'),'15550000002@s.whatsapp.net');
    assert.equal(await r.link.lidForPn('15550000002:3@s.whatsapp.net'),'88000000000002@lid');
    assert.equal(await r.link.pnForLid('88000000000009@lid'),null);
    assert.equal(await r.link.lidForPn('88000000000002@lid'),null);
  } finally {r.done();}
});

test('media on a.whatsapp.net downloads from the media host; an expired file is uploaded again only over the link',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    const audio=(id:string,url:string):WAMessage=>({key:{remoteJid:'15550000002@s.whatsapp.net',fromMe:false,id},
      message:{audioMessage:{url,directPath:'/v/t62.7117-24/fixture.enc',mediaKey:Buffer.alloc(32,1),ptt:true}}});
    assert.deepEqual(await r.link.download(audio('3EB0D0000000000001','https://a.whatsapp.net/v/t62.7117-24/fixture.enc')),Buffer.from('bytes'));
    await r.link.download(audio('3EB0D0000000000001','https://mmg.whatsapp.net/v/t62.7117-24/fixture.enc'));
    assert.deepEqual(r.downloads.map(item=>item.options),[{host:'mmg.whatsapp.net'},{}]);
    await assert.rejects(r.link.download({key:{id:'3EB0D0000000000003'},message:{conversation:'text'}}),
      (error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_not_media');
    // Expired, while the link is down: nothing is asked of the phone.
    const expired=audio('3EB0D0000000000002','https://mmg.whatsapp.net/v/t62.7117-24/fixture.enc');
    await assert.rejects(r.link.download(expired),(error:unknown)=>error instanceof TransportError&&error.code==='whatsapp_not_connected');
    r.socket().update({connection:'open'});
    await flush();
    r.store.put({chat:'pn:15550000002',id:'3EB0D0000000000002',key:expired.key,from:'pn:15550000002',from_me:false,date:NOW/1000,message:expired.message,update:null,reactions:{}});
    await r.link.download(expired);
    const kept=r.store.waMessage(r.store.get('pn:15550000002','3EB0D0000000000002')!);
    assert.equal(kept.message?.audioMessage?.directPath,'/v/t62.7117-24/new.enc','the new path is kept');
  } finally {r.done();}
});

test('unlink tells WhatsApp, wipes the keys and leaves the link unlinked',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    const socket=r.socket();
    socket.update({connection:'open'});
    await flush();
    await r.link.unlink();
    // logout() makes Baileys close with 401; that close is the unlink's own, not WhatsApp ending the link.
    socket.close(401);
    await flush();
    assert.equal(socket.loggedOut,1);
    assert.deepEqual([r.link.status().state,r.link.status().error_code],['unlinked',null]);
    assert.deepEqual(r.link.status().account,{pn:null,lid:null,name:null});
    assert.deepEqual(authFiles(r.directory),[]);
    assert.deepEqual(linkFile(r.directory),{version:1,failures:0,paused_until:null,failed:null});
    await r.clock.advance(3600_000);
    assert.equal(r.sockets.length,1);
  } finally {r.done();}
});

test('link state that cannot be read keeps the link off; the version falls back when the lookup fails',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    writeFileSync(join(r.directory,'link.json'),'{"failures":"many"}');
    await r.link.start();
    assert.deepEqual([r.link.status().state,r.link.status().error_code],['failed','whatsapp_state_unreadable']);
    assert.equal(r.sockets.length,0);
  } finally {r.done();}
  // Keys that cannot be read are wiped unread, so the owner's new pairing still starts.
  const k=rig();
  try {
    await registered(k.directory);
    writeFileSync(join(k.directory,'auth','creds.json'),'{not json');
    await k.link.start();
    assert.deepEqual([k.link.status().state,k.link.status().error_code],['failed','whatsapp_state_unreadable']);
    const pending=k.link.pair(PHONE);
    await flush();
    k.socket().update({qr:'2@fixture-ref'});
    assert.equal((await pending).code,'ABCD1234');
  } finally {k.done();}
  const s=rig({version:async()=>{throw new Error('offline');}});
  try {
    await registered(s.directory);
    await s.link.start();
    assert.equal('version' in s.socket().config,false,'Baileys\' own version is used');
  } finally {s.done();}
});

test('status events follow every change, and a status read is a copy',async()=>{
  const r=rig();
  try {
    await registered(r.directory);
    await r.link.start();
    const status:LinkStatus=r.link.status();
    status.state='connected';
    assert.equal(r.link.status().state,'starting');
    r.socket().update({connection:'open'});
    await flush();
    assert.deepEqual(r.statuses(),['starting','connected']);
    await r.link.stop();
    r.socket().close(428);
    await flush();
    assert.equal(r.link.status().state,'connected','a stopped link does not react to its socket closing');
  } finally {r.done();}
});
