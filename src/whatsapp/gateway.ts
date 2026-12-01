import {randomUUID} from 'node:crypto';
import type {WAMessage,WAMessageKey} from '@whiskeysockets/baileys';
import {Archive,EYES,NOT_TRANSMITTED,RequestError,THUMBS_DOWN,THUMBS_UP,TooLarge,Unavailable,deliveryFailure,renderReplyCitations,
  verifyTurnCredential,type Attempt} from './checks.js';
import {digest} from './durable.js';
import {chunks,whatsappText} from './format.js';
import {isGroupId,isPersonId,jidOf,type ChatId,type PersonId} from './ids.js';
import type {Served,ServedList} from './served.js';
import type {SendKind,Spool} from './spool.js';
import {FILE_LIMIT,TransportError,type Envelope,type LinkStatus,type StoredMessage,type Transport} from './types.js';

/*
 * The WhatsApp front door's routes, ported from services/telegram/gateway.py: presence, replies, approved sends, refusals,
 * leaves, files and linking, each journaled. Nocheh's core decides what to send and when; this door decides only whether a
 * request may leave, and records what it sent. Receipts make every send at most once. Cards, notices, member reads and
 * answer-privately stay Telegram's (ADR-0331 point 7): this door has no route for them.
 *
 * Ban-risk safety lives here too: the door only ever answers (a reply to a turn, an approved send, one refusal a day), and
 * at a human pace, one text message at a time across the whole door with a pause between them.
 */

// WhatsApp shows "typing…" for about ten seconds, so presence renews it a little sooner.
const TYPING_INTERVAL=8000;
// Presence ends by itself when Nocheh stops renewing it, such as after a crash between start and finish.
const PRESENCE_TTL=30000;
// How long a reply call waits for its send before answering "running"; the send goes on.
const REPLY_WAIT=20000;
// One outbound text message per this many ms across the door: a person cannot type faster.
const PACE=1500;
// The largest file the door hands to the app; a larger one settles as too large rather than being retried.
const HEX=/^[a-f0-9]{64}$/,MESSAGE=/^[A-Za-z0-9]{1,128}$/,FILE_ID=/^[a-f0-9]{48}$/,ERROR_NAME=/^[A-Za-z_]{1,64}$/;
// The kinds of a group's fixed reply, each sent at most once a UTC day per person and group.
const REFUSAL_KINDS=['not_allowed','daily_limit'];
// The classes the app may ask for on each route (ADR-0256); anything else gets the route's own, and the send still goes.
const REPLY_CLASSES=['reply','follow_up','private_answer','card'];
const ACTION_CLASSES=['approved_post','job_report','scheduled_run','notice'];
// The owner's ask about a member (step 4b): answered only in the owner's private chat, under its own pass.
const MEMBER_READ='member_read';

export type Log=(event:string,fields?:Record<string,unknown>)=>void;
/** What the gateway reads of the message store (src/whatsapp/store.ts MessageStore). */
export interface Messages {
  get(chat:ChatId,id:string):StoredMessage|null;
  media(fileId:string):{stored:StoredMessage;kind:string}|null;
  waMessage(stored:StoredMessage):WAMessage;
}
/** What the gateway reads of the update mapper (src/whatsapp/updates.ts UpdateMapper). */
export interface Mapper {
  bot():{id:PersonId;pn:PersonId;lid:PersonId|null;name:string|null}|null;
  delivered(input:{chat:ChatId;sent:WAMessage;text:string;send_class:string|null;answers:string|null;reply_to:string|null}):Envelope;
}
export interface GatewayOptions {
  transport:Transport;store:Messages;mapper:Mapper;spool:Spool;served:Pick<ServedList,'get'>;archive:Archive;
  /** SERVICE_TOKEN: it signs turn passes. */
  token:string;typing:boolean;reactions:boolean;log?:Log;
  /** Tests shorten the waits. */
  timings?:{pace?:number;typing?:number;ttl?:number;replyWait?:number;tick?:number};
}

/** A send this door held back itself; its code says why. */
class Held extends Error {constructor(readonly code:'cancelled'|'authority_revoked'){super(code);}}
const errorName=(error:unknown)=>{const name=(error as Error)?.constructor?.name;return typeof name==='string'&&ERROR_NAME.test(name)?name:null;};
const routeClass=(value:unknown,allowed:string[],fallback:string)=>typeof value==='string'&&allowed.includes(value)?value:fallback;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms).unref());
const isChat=(value:string):value is ChatId=>isGroupId(value)||isPersonId(value);
/** A reaction's or send's code from a transport answer: a refusal names its own code, anything else may have arrived. */
const outcomeOf=(error:unknown)=>error instanceof TransportError?{state:'failed' as const,code:/^[a-z0-9_]{1,64}$/.test(error.code)?error.code:'rejected'}:
  {state:'uncertain' as const,code:/time/i.test(String((error as Error)?.message))?'timed_out':'network_error'};
/** Baileys' HTTP-like status on a refused request, when it has one. */
const statusOf=(error:unknown)=>{const status=(error as {output?:{statusCode?:unknown}})?.output?.statusCode;return typeof status==='number'?status:null;};

/** One at a time: a mutex for sends that must not interleave. */
class Lock {
  private tail:Promise<unknown>=Promise.resolve();
  run<T>(task:()=>Promise<T>):Promise<T> {
    const next=this.tail.then(task);
    this.tail=next.catch(()=>{});
    return next;
  }
}

/** The door's pace: each outbound text waits its turn, at least `gap` ms after the one before. Reactions and "typing…"
 * never wait: they are not messages. */
class Pacer {
  private next=0;
  private lock=new Lock();
  constructor(private readonly gap:number) {}
  turn():Promise<void> {
    return this.lock.run(async()=>{
      const wait=this.next-Date.now();
      if(wait>0)await sleep(wait);
      this.next=Date.now()+this.gap;
    });
  }
}

class Presence {
  expires:number;
  stopped=false;
  typing:Promise<void>|null=null;
  eyes:Promise<void>|null=null;
  private wake:(()=>void)|null=null;
  constructor(readonly chat:ChatId,readonly message:string,public credential:string,ttl:number) {this.expires=Date.now()+ttl;}
  stop():void {this.stopped=true;this.wake?.();}
  /** Waits `ms`, or less when stopped meanwhile. */
  pause(ms:number):Promise<void> {
    return new Promise(resolve=>{
      const timer=setTimeout(done,ms);timer.unref();
      const self=this;
      function done() {clearTimeout(timer);self.wake=null;resolve();}
      this.wake=done;
    });
  }
}

/** What every message of one send shares: where it goes, the check that may hold it, what it left, and what it is. */
type SendInput={chat:ChatId;check:()=>Promise<Held|null>;attempts:Attempt[];kind:SendKind;reference:string;sendClass:string;answers:string|null};
type Turn={chat:ChatId;message:string;credential:string;served:Served;claims:Record<string,unknown>};
type Result=Record<string,unknown>;

export class Gateway {
  private readonly pacer:Pacer;
  private readonly sendLock=new Lock();
  private readonly chatLocks=new Map<string,Lock>();
  private readonly presences=new Map<string,Presence>();
  private readonly replies=new Map<string,Promise<Result>>();
  private readonly cancels=new Map<string,{cancelled:boolean}>();
  private readonly timings:{typing:number;ttl:number;replyWait:number;tick:number};
  private readonly log:Log;
  private watcher:NodeJS.Timeout|null=null;
  private stopping=false;
  /** Set once the process met an error it cannot recover from: health says so until compose restarts it. */
  failure:string|null=null;

  constructor(private readonly options:GatewayOptions) {
    const t=options.timings??{};
    this.pacer=new Pacer(t.pace??PACE);
    this.timings={typing:t.typing??TYPING_INTERVAL,ttl:t.ttl??PRESENCE_TTL,replyWait:t.replyWait??REPLY_WAIT,tick:t.tick??2000};
    this.log=options.log??(()=>{});
    // On boot, a send that recorded its intent but no result may have reached WhatsApp.
    const recovered=options.spool.receipts.recover();
    if(recovered)this.log('whatsapp_receipts_recovered',{count:recovered});
  }

  start():void {
    if(this.watcher)return;
    this.watcher=setInterval(()=>void this.expire(),this.timings.tick);
    this.watcher.unref();
  }

  /** Lets sends under way finish, so they leave a result instead of an ambiguous intent, then ends every presence. */
  async stop():Promise<void> {
    this.stopping=true;
    if(this.watcher)clearInterval(this.watcher);
    this.watcher=null;
    await Promise.race([Promise.allSettled([...this.replies.values()]),sleep(20000)]);
    for(const presence of this.presences.values())presence.stop();
    await Promise.race([Promise.allSettled([...this.presences.values()].flatMap(p=>[p.typing,p.eyes].filter(Boolean))),sleep(5000)]);
    await this.options.spool.sends.settle();
  }

  private get transport():Transport {return this.options.transport;}
  /** Recovering means the link dropped a moment ago; sends still try, and a real outage fails them on its own. */
  connected():boolean {const state=this.transport.status().state;return !this.stopping&&(state==='connected'||state==='recovering');}

  health():Result {
    const status=this.transport.status();
    const state=this.failure?'failed':status.state;
    return {state,error_code:this.failure??status.error_code,account_name:status.account.name,account:this.options.mapper.bot()?.id??status.account.pn,
      last_connected_at:status.last_connected_at,last_message_at:status.last_message_at,retry_at:status.retry_at};
  }

  identity():Result {
    const bot=this.options.mapper.bot();
    // Never empty: a group turn that cannot tell whether it was addressed would wait for a name forever.
    return {state:this.health().state,bot_id:bot?.id??null,first_name:bot?.name?.trim()||'Nocheh',username:null};
  }

  // ── presence: read, the working reaction and "typing…" ─────────────────────────────────────────

  /** The chat and answered message of a turn, checked against its pass and the served list. */
  private async turn(body:Result):Promise<Turn> {
    const event=body.event_id,attempt=body.attempt;
    if(typeof event!=='string'||!HEX.test(event)||!(typeof attempt==='string'||Number.isSafeInteger(attempt)))throw new RequestError('invalid_turn');
    if(typeof body.id!=='string'||!HEX.test(body.id)||body.id!==digest(`${event}:${String(attempt)}`))throw new RequestError('invalid_turn');
    const chat=String(body.chat_id??''),message=String(body.message_id||body.reply_to||'');
    // WhatsApp has no topics: a turn that names one is not a WhatsApp turn.
    if(!isChat(chat)||!MESSAGE.test(message)||body.topic!==undefined&&body.topic!==null||this.transport.status().state==='disabled')
      throw new RequestError('invalid_turn');
    const credential=body.archive_credential;
    if(typeof credential!=='string')throw new RequestError('invalid_turn');
    const {claims,served}=await verifyTurnCredential(credential,event,chat,this.options.served,this.options.token);
    return {chat,message,credential,served,claims};
  }

  async presence(body:Result):Promise<Result> {
    const {chat,message,credential}=await this.turn(body);
    const key=body.id as string,finish=body.finish;
    if(finish!==undefined&&finish!==null&&!['answered','failed','clear'].includes(finish as string))throw new RequestError('invalid_presence');
    if(typeof finish==='string')return this.finish(key,chat,message,credential,finish as 'answered'|'failed'|'clear');
    if(!this.connected())return {state:'not_started'};
    const current=this.presences.get(key);
    if(current&&!current.stopped) {
      current.expires=Date.now()+this.timings.ttl;
      current.credential=credential;
      return {state:'shown'};
    }
    // Read as a person would read it, whatever the owner chose for typing and reactions.
    const fresh=new Presence(chat,message,credential,this.timings.ttl);
    this.presences.set(key,fresh);
    const answered=this.keyOf(chat,message);
    if(answered)void this.markRead(answered,()=>fresh.credential);
    if(!(this.options.typing||this.options.reactions)) {this.presences.delete(key);return {state:'off'};}
    if(this.options.reactions)fresh.eyes=this.react(chat,message,()=>fresh.credential,EYES);
    if(this.options.typing)fresh.typing=this.typing(fresh);
    return {state:'shown'};
  }

  /** WhatsApp's key for a message the door saw; a private chat's own messages can be named without it, a group's cannot
   * (its key names the sender). */
  private keyOf(chat:ChatId,message:string):WAMessageKey|null {
    const stored=this.options.store.get(chat,message);
    if(stored)return stored.key;
    return isGroupId(chat)?null:{remoteJid:jidOf(chat),id:message,fromMe:false};
  }

  private async markRead(key:WAMessageKey,credential:()=>string):Promise<void> {
    try {if(await this.options.archive.memoryCheck(credential()))await this.transport.read([key]);}
    catch {/* A missed read receipt is cosmetic. */}
  }

  private async typing(presence:Presence):Promise<void> {
    const jid=jidOf(presence.chat);
    let shown=false;
    while(!presence.stopped) {
      // Each renewal is still this turn's, while its space allows delivery.
      try {
        if(await this.options.archive.memoryCheck(presence.credential)&&!presence.stopped) {await this.transport.presence(jid,'composing');shown=true;}
      } catch {/* A missed status is cosmetic; the next tick tries again. */}
      if(!presence.stopped)await presence.pause(this.timings.typing);
    }
    if(shown)try {await this.transport.presence(jid,'paused');} catch {}
  }

  /** Sets or clears ('') the working reaction on the answered message; a missed reaction is cosmetic, and only leaves its
   * send record. */
  private async react(chat:ChatId,message:string,credential:()=>string,emoji:string):Promise<void> {
    const key=this.keyOf(chat,message);
    if(!key)return;
    const note={kind:'reaction' as SendKind,method:'react',chat,message_id:message,detail:emoji||'clear'};
    if(!await this.options.archive.memoryCheck(credential())) {
      this.options.spool.sends.note({...note,state:'not_sent',error_code:'authority_revoked'});
      return;
    }
    const started=performance.now();
    try {
      await this.transport.react(key,emoji);
      this.options.spool.sends.note({...note,state:'sent',ms:Math.round(performance.now()-started)});
    } catch(error) {
      const outcome=outcomeOf(error);
      this.options.spool.sends.note({...note,state:outcome.state,error_code:outcome.code,ms:Math.round(performance.now()-started)});
    }
  }

  private async stopTyping(key:string):Promise<void> {
    const presence=this.presences.get(key);
    if(!presence)return;
    presence.stop();
    if(presence.typing)await presence.typing;
  }

  private async finish(key:string,chat:ChatId,message:string,credential:string,finish:'answered'|'failed'|'clear'):Promise<Result> {
    const presence=this.presences.get(key);
    this.presences.delete(key);
    if(presence) {
      presence.stop();
      await Promise.allSettled([presence.typing,presence.eyes].filter(Boolean));
    }
    // The final reaction replaces 👀; clearing removes it when there is no answer to mark.
    if(this.options.reactions&&this.connected())
      await this.react(chat,message,()=>credential,finish==='answered'?THUMBS_UP:finish==='failed'?THUMBS_DOWN:'');
    return {state:'finished'};
  }

  private async expire():Promise<void> {
    const now=Date.now();
    for(const [key,presence] of [...this.presences])
      if(presence.expires<now&&!presence.stopped)await this.finish(key,presence.chat,presence.message,presence.credential,'clear').catch(()=>{});
  }

  // ── sending ────────────────────────────────────────────────────────────────────────────────

  private chatLock(chat:string):Lock {
    let lock=this.chatLocks.get(chat);
    if(!lock)this.chatLocks.set(chat,lock=new Lock());
    return lock;
  }

  /**
   * One text message, at the door's pace. `check` runs right before it is handed to WhatsApp and may hold it back. Each try
   * lands in `attempts` and leaves a send record; the archive gets the delivered copy. Throws Held, TransportError (never
   * handed to WhatsApp) or anything else (it may have arrived).
   */
  private async sendText(input:SendInput&{text:string;quoted?:WAMessage|undefined;replyTo:string|null}):Promise<WAMessage> {
    await this.pacer.turn();
    const note={kind:input.kind,method:'sendText',chat:input.chat,reference:input.reference};
    const held=await input.check();
    if(held) {
      this.options.spool.sends.note({...note,state:'not_sent',error_code:held.code});
      throw held;
    }
    if(!this.connected()) {
      this.options.spool.sends.note({...note,state:'not_sent',error_code:'not_connected'});
      input.attempts.push({state:'refused'});
      throw new TransportError('whatsapp_not_connected');
    }
    const started=performance.now();
    let sent:WAMessage;
    try {sent=await this.transport.sendText(jidOf(input.chat),input.text,input.quoted);}
    catch(error) {
      const outcome=outcomeOf(error);
      input.attempts.push({state:outcome.state==='failed'?'refused':'uncertain'});
      this.options.spool.sends.note({...note,state:outcome.state,error_code:outcome.code,ms:Math.round(performance.now()-started)});
      throw error;
    }
    input.attempts.push({state:'sent'});
    this.options.spool.sends.note({...note,state:'sent',message_id:sent.key?.id??null,ms:Math.round(performance.now()-started)});
    // Nocheh's own words in the archive, so replies to them resolve and memory has both sides; losing the copy never
    // undoes the send.
    try {
      this.options.spool.enqueue(this.options.mapper.delivered({chat:input.chat,sent,text:input.text,send_class:input.sendClass,
        answers:input.answers,reply_to:input.replyTo}));
    } catch(error) {this.log('whatsapp_delivered_not_archived',{error_type:errorName(error)});}
    return sent;
  }

  /** A text as WhatsApp messages, in order, the first quoting `quoted`. Never interleaved with another send to the chat. */
  private sendAll(input:SendInput&{text:string;quoted?:WAMessage|undefined;message?:string}):Promise<void> {
    const parts=chunks(whatsappText(input.text));
    return this.chatLock(input.chat).run(async()=>{
      for(const [index,text] of parts.entries())
        await this.sendText({...input,text,quoted:index===0?input.quoted:undefined,replyTo:index===0&&input.quoted&&input.message?input.message:null});
    });
  }

  private quoted(chat:ChatId,message:string):WAMessage|undefined {
    const stored=this.options.store.get(chat,message);
    try {return stored?this.options.store.waMessage(stored):undefined;}
    catch {return undefined;}
  }

  private enqueue(envelope:Envelope):void {this.options.spool.enqueue(envelope);}

  // ── replies ────────────────────────────────────────────────────────────────────────────────

  async reply(body:Result):Promise<Result> {
    const key=String(body.id??'');
    if(!HEX.test(key))throw new RequestError('invalid_reply');
    if(body.observe_only===true)return this.observe(key);
    if(body.cancel===true) {
      const flag=this.cancels.get(key);
      if(flag)flag.cancelled=true;
      return this.observe(key);
    }
    const turn=await this.turn(body);
    const {text,session_id:session}=body;
    if(typeof text!=='string'||text.length>100000||typeof session!=='string'||!session.length||session.length>200||
      typeof (body.notify??false)!=='boolean'||typeof (body.presence??false)!=='boolean')throw new RequestError('invalid_reply');
    // Answer privately is a Telegram button (ADR-0249); WhatsApp has none.
    if(body.button!==undefined&&body.button!==null)throw new RequestError('invalid_reply');
    // An ask about a member is answered under its own class, and only in the owner's private chat; its pass sends nothing
    // else, and no other pass sends that class (step 4b).
    let sendClass=routeClass(body.send_class,[...REPLY_CLASSES,MEMBER_READ],'reply');
    if(turn.claims.member_read!=null||body.send_class===MEMBER_READ) {
      if(turn.claims.member_read==null||![undefined,null,MEMBER_READ].includes(body.send_class as string)||turn.chat!==turn.served.ownerExternal('whatsapp'))
        throw new RequestError('invalid_reply');
      sendClass=MEMBER_READ;
    } else if(sendClass===MEMBER_READ)sendClass='reply';
    const bot=this.options.mapper.bot();
    // Not linked (yet, or any more): nothing can leave now. A reply already sent or being sent under this id still
    // answers from its receipt or its running send, never as not sent.
    if(!bot) {
      const name=`reply-${key}`,receipts=this.options.spool.receipts;
      return this.replies.has(key)||receipts.result(name)||receipts.intended(name)?this.observe(key):{...NOT_TRANSMITTED};
    }
    const escaped=bot.id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const match=typeof body.dispatch_key==='string'?new RegExp(`^(whatsapp:${escaped}:update:(\\d{1,19}))(?::continuation:[a-f0-9]{64})?$`).exec(body.dispatch_key):null;
    if(!match||digest(match[1]!)!==body.event_id)throw new RequestError('invalid_reply');
    let task=this.replies.get(key);
    if(!task) {
      this.cancels.set(key,{cancelled:false});
      task=this.startReply(key,body,turn,sendClass);
      this.replies.set(key,task);
      void task.finally(()=>{this.replies.delete(key);this.cancels.delete(key);}).catch(()=>{});
    }
    let timer:NodeJS.Timeout|undefined;
    const running=new Promise<Result>(resolve=>{timer=setTimeout(()=>resolve({state:'running'}),this.timings.replyWait);});
    try {return await Promise.race([task,running]);}
    finally {clearTimeout(timer);}
  }

  private observe(key:string):Result {
    const name=`reply-${key}`,result=this.options.spool.receipts.result(name);
    if(result)return result;
    if(this.replies.has(key))return {state:'running'};
    return {state:this.options.spool.receipts.intended(name)?'ambiguous':'not_found'};
  }

  private async startReply(key:string,body:Result,turn:Turn,sendClass:string):Promise<Result> {
    const name=`reply-${key}`,receipts=this.options.spool.receipts;
    const saved=receipts.result(name);
    if(saved)return saved;
    if(receipts.intended(name))return {state:'ambiguous'};
    // Nothing is recorded yet, so a refusal here proves nothing was sent.
    if(!this.connected())return {...NOT_TRANSMITTED};
    if(!await this.options.archive.memoryCheck(turn.credential))return {state:'failed',error_code:'space_policy_changed'};
    const text=renderReplyCitations(body.text as string);
    if(!text.trim()) {
      // Intentional silence: no answer to mark, so the working reaction is cleared.
      if(body.presence)await this.finish(key,turn.chat,turn.message,turn.credential,'clear').catch(()=>{});
      return {state:'suppressed',error_code:'intentional_silence'};
    }
    return this.deliver(key,body,turn,text,sendClass);
  }

  private async deliver(key:string,body:Result,turn:Turn,text:string,sendClass:string):Promise<Result> {
    const name=`reply-${key}`,receipts=this.options.spool.receipts,flag=this.cancels.get(key)??{cancelled:false};
    const event=body.event_id as string,attempts:Attempt[]=[];
    const started=Date.now(),sending=performance.now();
    let result:Result;
    let handing=false;
    try {
      receipts.intend(name,{event_id:event,attempt:body.attempt});
      // The archive keeps the reply as the agent gave it, whatever WhatsApp later does with it.
      this.enqueue({version:1,channel:'whatsapp',origin:'generated',key:`assistant:${event}:${String(body.attempt)}`,bot_id:this.options.mapper.bot()?.id??'',
        kind:'assistant_result',scope:turn.chat,source_id:`assistant:${event}:${String(body.attempt)}`,revision:'0',occurred_at:null,text,
        payload:{event_id:event,session_id:body.session_id}});
      // Stop typing before the reply: a status sent after it would show again.
      await this.stopTyping(key);
      handing=true;
      await this.sendAll({chat:turn.chat,text,quoted:this.quoted(turn.chat,turn.message),message:turn.message,attempts,kind:'reply',
        reference:body.dispatch_key as string,sendClass,answers:event,
        check:async()=>flag.cancelled?new Held('cancelled'):await this.options.archive.memoryCheck(turn.credential)?null:new Held('authority_revoked')});
      result={state:'done'};
    } catch(error) {
      const failure=deliveryFailure(attempts);
      if(handing) {
        // A send that stopped part way: only what reached WhatsApp decides.
        result=failure?failure.state==='failed'&&flag.cancelled?{state:'cancelled'}:failure:{state:'ambiguous',error_code:'delivery_unconfirmed'};
      } else {
        // Once the intent is down only reconciliation is safe, unless nothing was handed to WhatsApp.
        result=failure??{state:'ambiguous',error_code:'dispatch_interrupted'};
        const type=errorName(error);
        if(type&&result.error_type===undefined)result.error_type=type;
      }
    }
    const finished=Math.max(started,Date.now());
    result.timings={telegram_send:{ms:Math.min(86400000,Math.max(0,Math.round(performance.now()-sending))),calls:1}};
    result.window={delivery:started,finished};
    // The final reaction before the receipt: core closes the reply's one-time key once it reads the closed receipt
    // (ADR-0305), so the receipt is written last. A missed reaction is cosmetic and never holds the receipt back.
    if(body.presence) {
      const outcome=result.state==='done'?'answered':result.state==='failed'||result.state==='suppressed'?'failed':'clear';
      await this.finish(key,turn.chat,turn.message,turn.credential,outcome).catch(()=>{});
    }
    try {receipts.settle(name,result);}
    catch(error) {
      // The intent stays, so the next look reads ambiguous: never a send that looks unsent.
      this.log('whatsapp_receipt_failed',{error_type:errorName(error)});
    }
    return result;
  }

  // ── approved sends ─────────────────────────────────────────────────────────────────────────

  async action(body:Result):Promise<Result> {
    const id=String(body.id??''),receipts=this.options.spool.receipts;
    if(!HEX.test(id))throw new RequestError('invalid_action');
    const name=`action-${id}`;
    if(body.observe_only===true)return receipts.result(name)??{state:receipts.intended(name)?'ambiguous':'not_found'};
    const chat=String(body.chat_id??''),{destination,text}=body;
    if(!isChat(chat)||typeof destination!=='string'||!destination.length||destination.length>200||typeof text!=='string'||!text.trim().length||
      text.length>12000||body.topic!==undefined&&body.topic!==null)throw new RequestError('invalid_action');
    const request={id,destination,chat_id:chat,text};
    return this.sendLock.run(async()=>{
      const saved=receipts.result(name);
      if(saved)return saved;
      if(receipts.intended(name))return {state:'ambiguous'};
      // No intent exists for this action, so a refusal now proves no send was attempted; the caller may retry while the
      // approval stands.
      if(!this.connected())return {state:'not_started',error_code:'whatsapp_not_connected'};
      if(!await this.options.archive.authorizeAction(request)) {
        const denied={state:'denied'};
        receipts.settle(name,denied);
        return denied;
      }
      receipts.intend(name,{action_id:id});
      const attempts:Attempt[]=[];
      let result:Result;
      try {
        await this.sendAll({chat,text,attempts,kind:'approved_send',reference:`action:${id}`,sendClass:routeClass(body.send_class,ACTION_CLASSES,'approved_post'),
          answers:null,check:async()=>await this.options.archive.authorizeAction(request)?null:new Held('authority_revoked')});
        result={state:'done'};
      } catch(error) {
        if(deliveryFailure(attempts)) {
          // Nothing reached WhatsApp: a withdrawn approval is a denial; a link that took nothing is tried again later.
          if(error instanceof Held)result={state:'denied'};
          else {
            receipts.withdraw(name);
            return {state:'not_started',error_code:error instanceof TransportError?error.code:'whatsapp_not_transmitted'};
          }
        } else result={state:'ambiguous'};
      }
      receipts.settle(name,result);
      return result;
    });
  }

  // ── refusals ───────────────────────────────────────────────────────────────────────────────

  /**
   * The owner's fixed reply to someone who may not talk to Nocheh, in a served group where they addressed it (at most once
   * a UTC day per person, group and kind), or privately to anyone but the owner (at most once a UTC day per person; a
   * member over the daily cap in their own chat gets that cap's reply apart from it). No model runs. The app has already
   * decided the sender may not talk there. Only a reply that may have reached WhatsApp uses up the day's: one that surely
   * never left keeps it for their next message.
   */
  async refusal(body:Result):Promise<Result> {
    const chat=String(body.chat_id??''),user=String(body.user_id??''),message=String(body.message_id??'');
    const personal=body.private===true,once=body.once??null;
    if(!(personal?[null,'daily_limit']:REFUSAL_KINDS).includes(once as string)||body.topic!==undefined&&body.topic!==null)throw new RequestError('invalid_refusal');
    if(typeof body.event_id!=='string'||!HEX.test(body.event_id)||!isPersonId(user)||!MESSAGE.test(message)||!isChat(chat))throw new RequestError('invalid_refusal');
    const reply=body.reply;
    if(typeof reply!=='string'||!reply.trim()||reply.length>1000)throw new RequestError('invalid_refusal');
    const served=await this.options.served.get(null,5,personal?undefined:current=>current.resolve(chat,null,'whatsapp')!==null);
    // Who the owner is comes from the list: without it this could be the owner, so nothing is sent.
    if(!served.available)return {state:'not_started',error_code:'served_list_unavailable'};
    const group=personal?null:served.group(served.resolve(chat,null,'whatsapp'));
    if(personal?chat!==user:group===null||served.address(group,'whatsapp')?.[0]!==chat)throw new RequestError('invalid_refusal');
    if(user===served.ownerUser('whatsapp'))return {state:'skipped'};
    if(!this.connected())return {state:'not_started',error_code:'whatsapp_not_connected'};
    // One reply a day: someone who keeps writing can't make Nocheh keep answering. The ids' colons become underscores, so
    // a name is one file name whatever the id.
    const day=new Date().toISOString().slice(0,10).replace(/-/g,''),safe=(id:string)=>id.replace(/:/g,'_');
    const name=personal?`refusal-private-${once===null?'':`${once}-`}${safe(user)}-${day}`:`refusal-${once}-${safe(chat)}-${safe(user)}-${day}`;
    const receipts=this.options.spool.receipts;
    return this.sendLock.run(async()=>{
      const saved=receipts.result(name);
      if(saved)return saved;
      if(receipts.intended(name))return {state:'ambiguous'};
      receipts.intend(name,{event_id:body.event_id});
      const attempts:Attempt[]=[];
      let result:Result;
      try {
        await this.sendAll({chat:chat as ChatId,text:reply,quoted:this.quoted(chat as ChatId,message),message,attempts,kind:'refusal',
          reference:`refusal:${body.event_id as string}`,sendClass:'refusal',answers:null,check:async()=>null});
        result={state:'done'};
      } catch {result=deliveryFailure(attempts)??{state:'ambiguous'};}
      // A reply surely not delivered drops its intent, so their next message that day still gets one. A restart before that
      // keeps the intent, and the reply counts as sent.
      if(result.state==='done'||result.state==='ambiguous')receipts.settle(name,result);
      else receipts.withdraw(name);
      return result;
    });
  }

  // ── leaving a group ────────────────────────────────────────────────────────────────────────

  /**
   * Nocheh leaves a group someone other than the owner added it to (ADR-0253), when the app asks. Never the owner's chat or
   * a served one: the served list decides, read again right before WhatsApp is asked, and one that cannot be read leaves
   * nothing. Then only while the app says the group is still pending from this add. At most once by its id: WhatsApp's
   * answer is kept, and a group Nocheh is no longer in counts as left. A leave whose answer never came keeps no receipt and
   * is tried again, rather than left ambiguous: leaving twice changes nothing.
   */
  async leave(body:Result):Promise<Result> {
    const id=String(body.id??''),chat=String(body.chat_id??'');
    if(!HEX.test(id)||!isGroupId(chat))throw new RequestError('invalid_leave');
    const unserved=async():Promise<Result|null>=>{
      const served=await this.options.served.get(null,5,current=>current.served(current.resolve(chat,null,'whatsapp')));
      if(!served.available)return {state:'not_started',error_code:'served_list_unavailable'};
      const found=served.resolve(chat,null,'whatsapp');
      if(served.isOwner(found)||served.served(found))throw new RequestError('leave_chat_not_allowed');
      return null;
    };
    const refused=await unserved();
    if(refused)return refused;
    if(!this.connected())return {state:'not_started',error_code:'whatsapp_not_connected'};
    const name=`leave-${id}-${chat.replace(/:/g,'_')}`,receipts=this.options.spool.receipts;
    return this.sendLock.run(async()=>{
      const saved=receipts.result(name);
      if(saved) {const {chat_id:_,...rest}=saved;return rest;}
      // The owner may have turned the group on, or someone added Nocheh again, while this leave waited: the list decides
      // again, then the app says whether the group is still pending from this add. Neither keeps a receipt.
      const again=await unserved();
      if(again)return again;
      const stands=await this.options.archive.leaveStands({id,chat_id:chat});
      if(stands!==true)return {state:'not_started',error_code:stands===false?'leave_superseded':'leave_check_unavailable'};
      const note={kind:'leave' as SendKind,method:'leaveGroup',chat,reference:`leave:${id}:${randomUUID().replace(/-/g,'')}`};
      const started=performance.now(),ms=()=>Math.round(performance.now()-started);
      let result:Result;
      try {
        await this.transport.leaveGroup(jidOf(chat));
        this.options.spool.sends.note({...note,state:'sent',ms:ms()});
        result={state:'done'};
      } catch(error) {
        const status=statusOf(error);
        if(!(error instanceof TransportError)&&(status===403||status===404)) {
          // Not in that group any more: there is nothing left to leave.
          this.options.spool.sends.note({...note,state:'failed',error_code:'already_left',ms:ms()});
          result={state:'done'};
        } else {
          const outcome=outcomeOf(error);
          this.options.spool.sends.note({...note,state:outcome.state,error_code:outcome.code,ms:ms()});
          return {state:'not_started',error_code:error instanceof TransportError?error.code:'whatsapp_leave_unconfirmed'};
        }
      }
      receipts.settle(name,{...result,chat_id:chat});
      return result;
    });
  }

  // ── files and linking ──────────────────────────────────────────────────────────────────────

  /** A media file's bytes, by the file_id the door wrote into its update. */
  async file(body:Result):Promise<Result> {
    const fileId=body.file_id;
    if(typeof fileId!=='string'||!FILE_ID.test(fileId))throw new RequestError('invalid_file_id');
    const found=this.options.store.media(fileId);
    if(!found)throw new RequestError('file_not_found');
    // What the door wrote of its size: a file that cannot be handed over is refused before it is downloaded.
    const shown=found.stored.update?.[found.kind],entry=Array.isArray(shown)?shown[shown.length-1]:shown;
    const size=(entry as {file_size?:unknown}|undefined)?.file_size;
    if(typeof size==='number'&&size>FILE_LIMIT)throw new TooLarge();
    let bytes:Buffer;
    try {bytes=await this.transport.download(this.options.store.waMessage(found.stored));}
    catch(error) {
      if(error instanceof TransportError&&error.code==='attachment_too_large')throw new TooLarge();
      this.log('whatsapp_file_unavailable',{error_type:errorName(error)});
      throw new Unavailable();
    }
    if(bytes.length>FILE_LIMIT)throw new TooLarge();
    return {bytes_base64:bytes.toString('base64')};
  }

  /** Settings › WhatsApp: the link's state, a pairing code for the spare phone, or Unlink. */
  async link(body:Result):Promise<Result> {
    const action=body.action;
    if(action==='status') {
      const status:LinkStatus=this.transport.status();
      return {state:status.state,error_code:status.error_code,account_name:status.account.name,account:this.options.mapper.bot()?.id??status.account.pn,
        pairing:status.pairing,retry_at:status.retry_at};
    }
    if(action==='pair') {
      const phone=body.phone;
      if(typeof phone!=='string'||!/^\d{7,15}$/.test(phone))throw new RequestError('invalid_phone');
      try {
        const {code,expires_at}=await this.transport.pair(phone);
        return {state:'pairing',code,expires_at};
      } catch(error) {
        if(error instanceof TransportError)throw new RequestError(error.code);
        throw error;
      }
    }
    if(action==='unlink') {
      await this.transport.unlink();
      return {state:this.transport.status().state};
    }
    throw new RequestError('invalid_link_action');
  }
}
