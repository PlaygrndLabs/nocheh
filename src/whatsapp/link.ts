import {join} from 'node:path';
import {Browsers,DisconnectReason,downloadMediaMessage,fetchLatestBaileysVersion,isJidBroadcast,isJidNewsletter,isJidStatusBroadcast,jidNormalizedUser,
  makeCacheableSignalKeyStore,makeWASocket,normalizeMessageContent,type BaileysEventMap,type ConnectionState,type GroupMetadata,type MediaDownloadOptions,
  type SignalKeyStore,type UserFacingSocketConfig,type WAMessage,type WAMessageKey,type WASocket,type WAVersion,type proto} from '@whiskeysockets/baileys';
import {fileAuthState,wipeAuth} from './auth-state.js';
import {bytesOf,readJson,replaceFile} from './durable.js';
import {groupOf,parseJid,personOf,type ChatId} from './ids.js';
import type {MessageStore} from './store.js';
import {FILE_LIMIT,TransportError,type LinkState,type LinkStatus,type StoredMessage,type Transport,type TransportEvent} from './types.js';

/*
 * Nocheh's linked device (ADR-0333): the one part of the WhatsApp front door that talks to WhatsApp, as WhatsApp Web
 * does, through Baileys. A spare number is linked once with a pairing code the owner types on its phone; after that the
 * door only reconnects with the keys it kept. WhatsApp bans numbers that behave like bots, so the link is careful:
 * it never relinks by itself, never shows a QR code, stops for good when WhatsApp ends or refuses the link (logout,
 * restriction, an outdated version, another client on the same keys), backs off between reconnects, and after
 * BREAKER failed reconnects in a row waits PAUSE_MS, a wait it writes down so a restart cannot skip it.
 */

type ILogger=UserFacingSocketConfig['logger'] & {};
/** What the link uses of a Baileys socket, so tests drive it with a fake one. */
export type LinkSocket=Pick<WASocket,'ev'|'requestPairingCode'|'sendMessage'|'sendPresenceUpdate'|'readMessages'|'groupMetadata'|'groupLeave'|
  'updateMediaMessage'|'logout'|'end'>;
export interface LinkClock {now():number;setTimeout(run:()=>void,ms:number):unknown;clearTimeout(handle:unknown):void;random():number}
type Download=(message:WAMessage,options:MediaDownloadOptions,reupload:(message:WAMessage)=>Promise<WAMessage>)=>Promise<Buffer>;

const BACKOFF_MIN_MS=2000,BACKOFF_MAX_MS=5*60_000;
const BREAKER=10,PAUSE_MS=30*60_000;
/** How long a pairing code is shown as valid: Baileys ends an unlinked socket once its pairing refs run out (60 s, then
 * 20 s each, about 160 s), so a little less than that. */
const PAIRING_MS=150_000;
const CODE_WAIT_MS=30_000,LOGOUT_WAIT_MS=10_000,VERSION_WAIT_MS=5000;
/** A connection counts as working (its failures are forgotten) only once it has stayed up this long. */
const STABLE_MS=60_000;
/** Two restart requests closer than this are a loop, not a restart: the second one backs off. */
const RESTART_LOOP_MS=30_000;
const PHONE=/^[1-9][0-9]{6,14}$/;
const MAPPED=/^[0-9]{1,40}$/;

// Baileys logs whole stanzas and messages; nothing of them may reach the door's log.
const silent:ILogger={level:'silent',child:()=>silent,trace(){},debug(){},info(){},warn(){},error(){}};
/** Status updates, broadcast lists and newsletters are never decrypted nor seen: Nocheh is in none of them. */
const ignored=(jid:string)=>!!(isJidStatusBroadcast(jid)||isJidBroadcast(jid)||isJidNewsletter(jid));
const statusOf=(error:unknown):number|null=>{
  const code=(error as {output?:{statusCode?:unknown}}|undefined)?.output?.statusCode;
  return typeof code==='number'?code:null;
};
function within<T>(promise:Promise<T>,ms:number,clock:LinkClock):Promise<T> {
  promise.catch(()=>{});
  let timer:unknown;
  return Promise.race([promise,new Promise<never>((_,reject)=>{timer=clock.setTimeout(()=>reject(new Error('timeout')),ms);})])
    .finally(()=>clock.clearTimeout(timer));
}
const systemClock:LinkClock={now:()=>Date.now(),setTimeout:(run,ms)=>setTimeout(run,ms),clearTimeout:handle=>clearTimeout(handle as NodeJS.Timeout),random:Math.random};

interface LinkFile {failures:number;paused_until:string|null;failed:string|null}
interface Pairing {phone:string;requested:boolean;settle:{resolve:(value:{code:string;expires_at:string})=>void;reject:(error:Error)=>void}|null}

export class BaileysLink implements Transport {
  private readonly directory:string;
  private readonly enabled:boolean;
  private readonly store:MessageStore;
  private readonly log:(event:string,fields?:Record<string,unknown>)=>void;
  private readonly factory:(config:UserFacingSocketConfig)=>LinkSocket;
  private readonly clock:LinkClock;
  private readonly latest:()=>Promise<WAVersion|null>;
  private readonly fetchMedia:Download;
  private current:LinkStatus;
  private auth:Awaited<ReturnType<typeof fileAuthState>>|null=null;
  private keys:SignalKeyStore|null=null;
  private socket:LinkSocket|null=null;
  /** Every socket's events carry the generation it was made in; a socket that was replaced or ended is not heard. */
  private generation=0;
  private failures=0;
  private lastRestart=0;
  private pairing:Pairing|null=null;
  private version:WAVersion|null|undefined;
  private started=false;
  private stopped=false;
  private readonly timers=new Map<string,unknown>();
  private readonly listeners:((event:TransportEvent)=>void|Promise<void>)[]=[];
  private events:Promise<void>=Promise.resolve();
  /** Pairing, unlinking and giving up on a link change the keys: one at a time, so none wipes keys another just made. */
  private changing:Promise<void>=Promise.resolve();
  /** Group metadata for Baileys' sends (cachedGroupMetadata): filled from what WhatsApp sends, dropped when members change. */
  private readonly groups=new Map<string,GroupMetadata>();

  constructor(options:{directory:string;enabled:boolean;store:MessageStore;log?:(event:string,fields?:Record<string,unknown>)=>void;
    socket?:(config:UserFacingSocketConfig)=>LinkSocket;clock?:LinkClock;version?:()=>Promise<WAVersion|null>;download?:Download}) {
    this.directory=options.directory;this.enabled=options.enabled;this.store=options.store;this.log=options.log??(()=>{});
    this.factory=options.socket??(config=>makeWASocket(config));
    this.clock=options.clock??systemClock;
    this.latest=options.version??(async()=>{
      const found=await within(fetchLatestBaileysVersion(),VERSION_WAIT_MS,this.clock);
      return found.isLatest?found.version as WAVersion:null;
    });
    this.fetchMedia=options.download??(async(message,media,reupload)=>{
      // Streamed, so a file whose sender understated its size stops at the limit instead of filling memory.
      const stream=await downloadMediaMessage(message,'stream',media,{reuploadRequest:reupload,logger:silent});
      const parts:Buffer[]=[];
      let size=0;
      for await(const chunk of stream as AsyncIterable<Buffer>) {
        size+=chunk.length;
        if(size>FILE_LIMIT) {
          stream.destroy();
          throw new TransportError('attachment_too_large');
        }
        parts.push(chunk);
      }
      return Buffer.concat(parts);
    });
    this.current={state:this.enabled?'starting':'disabled',error_code:null,account:{pn:null,lid:null,name:null},last_connected_at:null,
      last_message_at:null,pairing:null,retry_at:null};
  }

  status():LinkStatus {return structuredClone(this.current);}
  onEvent(listener:(event:TransportEvent)=>void|Promise<void>):void {this.listeners.push(listener);}

  async start():Promise<void> {
    if(this.started)return;
    this.started=true;this.stopped=false;
    if(!this.enabled) {this.set({state:'disabled'});return;}
    let saved:LinkFile;
    try {saved=this.readLink();await this.newAuth(false);}
    catch(error) {
      // Keys or link state that cannot be read are never guessed at: the door stays off until the owner links again.
      this.log('whatsapp_state_unreadable',{error_type:error instanceof Error?error.constructor.name:null});
      this.set({state:'failed',error_code:'whatsapp_state_unreadable'});return;
    }
    this.failures=saved.failures;
    if(!this.auth!.registered()) {
      const out=saved.failed==='whatsapp_logged_out';
      this.set({state:out?'logged_out':'unlinked',error_code:out?saved.failed:null});return;
    }
    this.account();
    if(saved.failed) {this.set({state:'failed',error_code:saved.failed});return;}
    const until=saved.paused_until?Date.parse(saved.paused_until):NaN;
    if(until>this.clock.now()) {this.pause(until);return;}
    this.set({state:'starting',error_code:null});
    await this.connect();
  }
  async stop():Promise<void> {
    this.stopped=true;
    if(this.pairing)this.settle(this.pairing,new TransportError('whatsapp_stopped'));
    await this.teardown();
  }

  async pair(phoneDigits:string):Promise<{code:string;expires_at:string}> {
    if(!this.enabled)throw new TransportError('whatsapp_disabled');
    if(typeof phoneDigits!=='string'||!PHONE.test(phoneDigits))throw new TransportError('invalid_phone');
    // The change ends once the link is asked for, not when (or whether) the code comes: it is handed back wrapped, so
    // waiting for it holds no other change up.
    const {code}=await this.exclusive(async()=>{
      if(!(['unlinked','logged_out','failed','pairing'] as LinkState[]).includes(this.current.state))throw new TransportError('whatsapp_already_linked');
      if(this.pairing?.settle)throw new TransportError('whatsapp_pairing_busy');
      this.started=true;this.stopped=false;
      const previous=this.pairing;
      this.pairing=null;
      if(previous)this.settle(previous,new TransportError('whatsapp_pairing_cancelled'));
      await this.teardown();
      // A new link starts from new keys: whatever an earlier link or a failed pairing left is gone first.
      await this.newAuth(true);
      this.failures=0;this.saveLink({failures:0,paused_until:null,failed:null});
      const pairing:Pairing={phone:phoneDigits,requested:false,settle:null};
      const code=new Promise<{code:string;expires_at:string}>((resolve,reject)=>{pairing.settle={resolve,reject};});
      this.pairing=pairing;
      this.set({state:'starting',error_code:null,pairing:null,retry_at:null,account:{pn:null,lid:null,name:null}});
      this.timer('code',CODE_WAIT_MS,()=>void this.abandon(pairing,'whatsapp_pairing_failed'));
      await this.connect();
      return {code};
    });
    return code;
  }
  async unlink():Promise<void> {
    await this.exclusive(async()=>{
      const socket=this.socket,online=this.current.state==='connected',pairing=this.pairing;
      this.generation++;
      this.pairing=null;
      // Tells WhatsApp to drop this device from the phone's Linked devices; the keys go either way.
      if(socket&&online)try {await within(socket.logout(),LOGOUT_WAIT_MS,this.clock);} catch {}
      await this.teardown();
      await this.newAuth(true);
      this.failures=0;this.saveLink({failures:0,paused_until:null,failed:null});
      this.set({state:this.enabled?'unlinked':'disabled',error_code:null,pairing:null,retry_at:null,account:{pn:null,lid:null,name:null}});
      if(pairing)this.settle(pairing,new TransportError('whatsapp_pairing_cancelled'));
    });
  }

  async sendText(jid:string,text:string,quoted?:WAMessage):Promise<WAMessage> {
    const socket=this.ready();
    if(!parseJid(jid))throw new TransportError('invalid_whatsapp_jid');
    const sent=await socket.sendMessage(jid,{text},quoted?{quoted}:{});
    // Baileys handed it over but returned nothing: it may have left, so it is not a TransportError.
    if(!sent)throw new Error('whatsapp_send_unconfirmed');
    return sent;
  }
  async react(key:WAMessageKey,emoji:string):Promise<void> {
    const socket=this.ready();
    if(!key.remoteJid||!parseJid(key.remoteJid))throw new TransportError('invalid_whatsapp_jid');
    await socket.sendMessage(key.remoteJid,{react:{text:emoji,key}});
  }
  async presence(jid:string,state:'composing'|'paused'):Promise<void> {
    const socket=this.ready();
    if(!parseJid(jid))throw new TransportError('invalid_whatsapp_jid');
    await socket.sendPresenceUpdate(state,jid);
  }
  async read(keys:WAMessageKey[]):Promise<void> {
    const socket=this.ready();
    await socket.readMessages(keys);
  }
  async groupMetadata(jid:string):Promise<GroupMetadata> {
    const cached=this.groups.get(jid);
    if(cached)return cached;
    const socket=this.ready();
    if(!groupOf(jid))throw new TransportError('invalid_whatsapp_jid');
    const meta=await socket.groupMetadata(jid);
    this.groups.set(jid,meta);
    return meta;
  }
  async leaveGroup(jid:string):Promise<void> {
    const socket=this.ready();
    if(!groupOf(jid))throw new TransportError('invalid_whatsapp_jid');
    await socket.groupLeave(jid);
    this.groups.delete(jid);
  }
  async download(message:WAMessage):Promise<Buffer> {
    const content=normalizeMessageContent(message.message);
    const media=content?.imageMessage??content?.videoMessage??content?.ptvMessage??content?.audioMessage??content?.documentMessage??content?.stickerMessage;
    if(!media)throw new TransportError('whatsapp_not_media');
    // Baileys 7.0.0-rc14 downloads from the host of the message's url; WhatsApp now sends urls on a.whatsapp.net, which
    // serves no media (ENOTFOUND). The file itself is at its directPath on the media host.
    let host:string|null=null;
    try {host=media.url?new URL(media.url).hostname:null;} catch {}
    const options:MediaDownloadOptions=host==='a.whatsapp.net'?{host:'mmg.whatsapp.net'}:{};
    let reuploaded:WAMessage|null=null;
    const bytes=await this.fetchMedia(message,options,async expired=>{
      // WhatsApp no longer holds the file: the sender's phone is asked to upload it again, which needs the link.
      reuploaded=await this.ready().updateMediaMessage(expired);
      return reuploaded;
    });
    if(reuploaded)await this.keepReupload(reuploaded);
    return bytes;
  }
  async pnForLid(lidJid:string):Promise<string|null> {
    const parsed=parseJid(lidJid);
    if(parsed?.kind!=='lid'||!this.keys)return null;
    const value=(await this.keys.get('lid-mapping',[`${parsed.user}_reverse`]))[`${parsed.user}_reverse`];
    return typeof value==='string'&&MAPPED.test(value)?`${value}@s.whatsapp.net`:null;
  }
  async lidForPn(pnJid:string):Promise<string|null> {
    const parsed=parseJid(pnJid);
    if(parsed?.kind!=='pn'||!this.keys)return null;
    // The local mapping only: Baileys' own lookup would ask WhatsApp about a number Nocheh never talked to.
    const value=(await this.keys.get('lid-mapping',[parsed.user]))[parsed.user];
    return typeof value==='string'&&MAPPED.test(value)?`${value}@lid`:null;
  }

  /** The socket, when the link is up; otherwise nothing is sent and the caller knows it (TransportError). */
  private ready():LinkSocket {
    if(this.current.state!=='connected'||!this.socket)throw new TransportError('whatsapp_not_connected');
    return this.socket;
  }
  private set(change:Partial<LinkStatus>):void {
    const next={...this.current,...change};
    if(next.state!=='pairing')next.pairing=null;
    if(next.state!=='paused')next.retry_at=null;
    if(JSON.stringify(next)===JSON.stringify(this.current))return;
    this.current=next;
    this.emit({type:'status',status:this.status()});
  }
  private emit(event:TransportEvent):void {
    for(const listener of this.listeners) {
      this.events=this.events.then(()=>listener(event)).catch(error=>{
        this.log('whatsapp_listener_failed',{type:event.type,error_type:error instanceof Error?error.constructor.name:null});
      });
    }
  }
  private timer(name:string,ms:number,run:()=>void):void {
    this.clear(name);
    this.timers.set(name,this.clock.setTimeout(()=>{this.timers.delete(name);run();},ms));
  }
  private clear(name:string):void {
    if(this.timers.has(name)) {this.clock.clearTimeout(this.timers.get(name));this.timers.delete(name);}
  }
  private readLink():LinkFile {
    const value=readJson(join(this.directory,'link.json')) as Partial<LinkFile>|undefined;
    if(value===undefined)return {failures:0,paused_until:null,failed:null};
    const {failures,paused_until,failed}=value;
    if(typeof failures!=='number'||!Number.isSafeInteger(failures)||failures<0||paused_until!==null&&typeof paused_until!=='string'||
      failed!==null&&(typeof failed!=='string'||!/^[a-z_]{1,64}$/.test(failed)))throw new Error('whatsapp_link_state_invalid');
    return {failures,paused_until,failed};
  }
  private saveLink(value:LinkFile):void {replaceFile(this.directory,'link.json',bytesOf({version:1,...value}));}
  private async newAuth(wipe:boolean):Promise<void> {
    if(wipe) {
      // Even keys never loaded (a link that never started, or keys that cannot be read) are wiped.
      if(this.auth)await this.auth.wipe();
      else wipeAuth(join(this.directory,'auth'));
    }
    this.auth=await fileAuthState(join(this.directory,'auth'));
    this.keys=makeCacheableSignalKeyStore(this.auth.state.keys,silent);
  }
  /** The linked number's ids and name, from the keys: known once WhatsApp registered this device. */
  private account():void {
    const me=this.auth?.registered()?this.auth.state.creds.me:undefined;
    const pn=me?.id?personOf(jidNormalizedUser(me.id)):null,lid=me?.lid?personOf(jidNormalizedUser(me.lid)):null;
    const name=typeof me?.name==='string'&&me.name.trim()&&me.name!=='~'?me.name.trim().slice(0,128):null;
    this.set({account:{pn:pn?.startsWith('pn:')?pn:null,lid:lid?.startsWith('lid:')?lid:null,name}});
  }
  private async teardown():Promise<void> {
    this.generation++;
    for(const name of [...this.timers.keys()])this.clear(name);
    const socket=this.socket;
    this.socket=null;
    if(socket)try {await socket.end(undefined);} catch {}
  }
  private settle(pairing:Pairing,error:Error|null,value?:{code:string;expires_at:string}):void {
    const settle=pairing.settle;
    if(!settle)return;
    pairing.settle=null;
    if(error)settle.reject(error);else settle.resolve(value!);
  }
  private exclusive<T>(run:()=>Promise<T>):Promise<T> {
    const result=this.changing.then(run);
    this.changing=result.then(()=>{},()=>{});
    return result;
  }

  private async connect():Promise<void> {
    const generation=++this.generation;
    if(this.version===undefined) {
      // Once per process: WhatsApp refuses outdated clients (405), and the version Baileys shipped with ages.
      this.version=await this.latest().catch(()=>null);
      if(generation!==this.generation||this.stopped)return;
    }
    const auth=this.auth!,keys=this.keys!;
    const config:UserFacingSocketConfig={auth:{creds:auth.state.creds,keys},logger:silent,browser:Browsers.macOS('Chrome'),
      syncFullHistory:false,markOnlineOnConnect:false,fireInitQueries:true,generateHighQualityLinkPreview:false,shouldIgnoreJid:ignored,
      getMessage:async key=>this.resend(key),cachedGroupMetadata:async jid=>this.groups.get(jid),...this.version?{version:this.version}:{}};
    let socket:LinkSocket;
    try {socket=this.factory(config);}
    catch(error) {this.closed(generation,error);return;}
    this.socket=socket;
    this.listen(socket,generation);
  }
  private listen(socket:LinkSocket,generation:number):void {
    const on=<E extends keyof BaileysEventMap>(event:E,run:(value:BaileysEventMap[E])=>void)=>socket.ev.on(event,value=>{
      if(generation!==this.generation)return;
      try {run(value);}
      catch(error) {this.log('whatsapp_event_failed',{event,error_type:error instanceof Error?error.constructor.name:null});}
    });
    on('creds.update',()=>{
      // Baileys has applied the update to the creds object already; the file follows it whole.
      void this.auth?.saveCreds().catch(error=>this.log('whatsapp_creds_unsaved',{error_type:error instanceof Error?error.constructor.name:null}));
      if(this.current.state==='connected')this.account();
    });
    on('connection.update',update=>this.connection(update,socket,generation));
    on('messages.upsert',({messages,type})=>{
      if(type!=='notify'&&type!=='append')return;
      this.set({last_message_at:new Date(this.clock.now()).toISOString()});
      this.emit({type:'messages',messages,upsert:type});
    });
    on('messages.reaction',reactions=>this.emit({type:'reactions',reactions}));
    on('group-participants.update',change=>{
      // The member list changed: Baileys fetches it again before its next send to the group.
      this.groups.delete(change.id);
      this.emit({type:'group-participants',id:change.id,author:change.author,...change.authorPn?{authorPn:change.authorPn}:{},
        participants:change.participants,action:change.action});
    });
    on('groups.upsert',groups=>{
      for(const group of groups)this.groups.set(group.id,group);
      this.emit({type:'groups-upsert',groups});
    });
    on('groups.update',groups=>{
      for(const group of groups) {
        if(!group.id)continue;
        const cached=this.groups.get(group.id);
        if(Array.isArray(group.participants)&&typeof group.subject==='string')this.groups.set(group.id,{...cached,...group} as GroupMetadata);
        else if(cached)this.groups.set(group.id,{...cached,...group});
      }
      this.emit({type:'groups-update',groups});
    });
    on('lid-mapping.update',mapping=>this.emit({type:'lid-mapping',mappings:[{lid:mapping.lid,pn:mapping.pn}]}));
  }
  private connection(update:Partial<ConnectionState>,socket:LinkSocket,generation:number):void {
    // The pairing code is asked for once the server offers a link (a QR it sends that is never shown): before that the
    // socket is not open, and the request would fail.
    if(update.qr&&this.pairing&&!this.pairing.requested)this.requestCode(socket,generation,this.pairing);
    if(update.connection==='open')this.opened(generation);
    if(update.connection==='close')this.closed(generation,update.lastDisconnect?.error);
  }
  private requestCode(socket:LinkSocket,generation:number,pairing:Pairing):void {
    pairing.requested=true;
    socket.requestPairingCode(pairing.phone).then(code=>{
      if(generation!==this.generation||this.pairing!==pairing)return;
      this.clear('code');
      const expires_at=new Date(this.clock.now()+PAIRING_MS).toISOString();
      this.set({state:'pairing',error_code:null,pairing:{code,expires_at}});
      this.timer('pairing',PAIRING_MS,()=>{if(!this.auth?.registered())void this.abandon(pairing,'whatsapp_pairing_expired');});
      this.settle(pairing,null,{code,expires_at});
    },()=>{if(generation===this.generation)void this.abandon(pairing,'whatsapp_pairing_failed');});
  }
  /** A pairing that did not finish: its half-made keys go, and the link waits for the owner to try again. */
  private abandon(pairing:Pairing,code:string):Promise<void> {
    return this.exclusive(async()=>{
      if(this.pairing!==pairing)return;
      this.pairing=null;
      await this.teardown();
      await this.newAuth(true).catch(error=>this.log('whatsapp_wipe_failed',{error_type:error instanceof Error?error.constructor.name:null}));
      this.set({state:'unlinked',error_code:code,account:{pn:null,lid:null,name:null}});
      // The pair call fails only once the link is back to waiting, so a new pair call finds it ready.
      this.settle(pairing,new TransportError(code));
    });
  }
  private opened(generation:number):void {
    this.clear('pairing');this.clear('code');this.clear('retry');
    this.pairing=null;
    this.set({state:'connected',error_code:null,last_connected_at:new Date(this.clock.now()).toISOString()});
    this.account();
    this.timer('stable',STABLE_MS,()=>{
      if(generation!==this.generation||this.failures===0)return;
      this.failures=0;this.saveLink({failures:0,paused_until:null,failed:null});
    });
  }
  private closed(generation:number,error:unknown):void {
    if(generation!==this.generation||this.stopped)return;
    this.socket=null;
    this.clear('stable');
    const code=statusOf(error);
    if(this.pairing&&!this.auth?.registered()) {void this.abandon(this.pairing,this.pairing.settle?'whatsapp_pairing_failed':'whatsapp_pairing_expired');return;}
    if(code===DisconnectReason.loggedOut) {void this.loggedOut();return;}
    // 402 is a temporary ban and 406 a ban: like 403, trying again would only look more like a bot.
    if(code===DisconnectReason.forbidden||code===402||code===406)return this.fail('whatsapp_restricted');
    if(code===405)return this.fail('whatsapp_version_refused');
    if(code===DisconnectReason.connectionReplaced)return this.fail('whatsapp_connection_replaced');
    if(!this.auth?.registered()) {this.set({state:'unlinked',error_code:null});return;}
    const now=this.clock.now();
    if(code===DisconnectReason.restartRequired&&now-this.lastRestart>=RESTART_LOOP_MS) {
      // WhatsApp asks for this once a device is paired, and now and then after: it is not a failure.
      this.lastRestart=now;
      this.set({state:this.current.state==='connected'?'recovering':'starting',error_code:null});
      void this.connect();
      return;
    }
    this.failed();
  }
  /** WhatsApp ended the link (the phone removed it, or the number was banned): the keys go, and only the owner links again. */
  private loggedOut():Promise<void> {
    const generation=this.generation;
    return this.exclusive(async()=>{
      // An unlink or a new pairing that came first already settled the keys.
      if(generation!==this.generation)return;
      this.pairing=null;
      await this.teardown();
      await this.newAuth(true).catch(error=>this.log('whatsapp_wipe_failed',{error_type:error instanceof Error?error.constructor.name:null}));
      this.failures=0;this.saveLink({failures:0,paused_until:null,failed:'whatsapp_logged_out'});
      this.set({state:'logged_out',error_code:'whatsapp_logged_out',account:{pn:null,lid:null,name:null}});
    });
  }
  /** WhatsApp refused this client: trying again would look like a bot that ignores it, so the link stops. A restricted
   * number stays stopped across restarts until the owner links again; a refused version or a replaced connection is tried
   * once more at the next start (an update, or the owner's restart), with its keys kept. */
  private fail(code:string):void {
    void this.teardown();
    this.saveLink({failures:this.failures,paused_until:null,failed:code==='whatsapp_restricted'?code:null});
    this.set({state:'failed',error_code:code});
  }
  private failed():void {
    this.failures+=1;
    if(this.failures>=BREAKER) {
      this.failures=0;
      this.pause(this.clock.now()+PAUSE_MS);
      return;
    }
    this.saveLink({failures:this.failures,paused_until:null,failed:null});
    const base=Math.min(BACKOFF_MAX_MS,BACKOFF_MIN_MS*2**(this.failures-1));
    const delay=Math.round(Math.min(BACKOFF_MAX_MS,Math.max(BACKOFF_MIN_MS,base*(0.75+0.5*this.clock.random()))));
    this.set({state:'recovering',error_code:'whatsapp_connect_failed'});
    this.timer('retry',delay,()=>void this.connect());
  }
  private pause(until:number):void {
    const retry_at=new Date(until).toISOString();
    this.saveLink({failures:0,paused_until:retry_at,failed:null});
    this.set({state:'paused',error_code:'whatsapp_reconnect_paused',retry_at});
    this.timer('retry',Math.max(0,until-this.clock.now()),()=>{
      this.saveLink({failures:0,paused_until:null,failed:null});
      this.set({state:'recovering',error_code:null});
      void this.connect();
    });
  }

  /** The stored message a key names, under whichever of the person's ids the door wrote it. */
  private async stored(key:WAMessageKey):Promise<StoredMessage|null> {
    if(typeof key.id!=='string')return null;
    const group=groupOf(key.remoteJid);
    if(group)return this.store.get(group,key.id);
    const ids=new Set<ChatId>();
    for(const jid of [key.remoteJid,key.remoteJidAlt])if(jid) {
      const id=personOf(jid);if(id)ids.add(id);
      const other=await (parseJid(jid)?.kind==='lid'?this.pnForLid(jid):this.lidForPn(jid)).catch(()=>null);
      const mapped=personOf(other);if(mapped)ids.add(mapped);
    }
    for(const id of ids) {const found=this.store.get(id,key.id);if(found)return found;}
    return null;
  }
  /** Baileys' getMessage: a recipient's phone asks again for a message it could not decrypt. Only the door's own. */
  private async resend(key:WAMessageKey):Promise<proto.IMessage|undefined> {
    try {
      const found=await this.stored(key);
      return found?.from_me?this.store.waMessage(found).message??undefined:undefined;
    } catch {return undefined;}
  }
  /** A file uploaded again lives at a new path: kept, so the next download does not ask the phone again. */
  private async keepReupload(message:WAMessage):Promise<void> {
    try {
      const found=await this.stored(message.key);
      if(found&&message.message)this.store.put({...found,message:message.message});
    } catch(error) {this.log('whatsapp_reupload_unsaved',{error_type:error instanceof Error?error.constructor.name:null});}
  }
}
