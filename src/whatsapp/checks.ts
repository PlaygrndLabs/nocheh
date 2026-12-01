import {createHmac,timingSafeEqual} from 'node:crypto';
import {canonical} from './durable.js';
import type {Served,ServedList} from './served.js';

/*
 * What one WhatsApp send may do, ported from services/telegram/checks.py: a turn's pass binds a reply or presence to the
 * one chat its turn was admitted for, and the app is asked again before each message whether that pass, an approved send
 * or a leave still stands. Every answer the app cannot give is a no (ADR-0242, fail closed).
 */

/** A send that handed nothing to WhatsApp reached nobody, so the app may retry it under a fresh attempt. */
export const NOT_TRANSMITTED={state:'failed',error_code:'assistant_runtime_unavailable',error_stage:'whatsapp_send_not_transmitted'} as const;
// The reactions on the message a turn answers: 👀 while it works, then 👍 when answered or 👎 when it failed.
export const EYES='\u{1F440}',THUMBS_UP='\u{1F44D}',THUMBS_DOWN='\u{1F44E}';

/** A request the door refuses as malformed or not allowed: 400 with this fixed code. */
export class RequestError extends Error {constructor(readonly code:string){super(code);}}
/** The door cannot answer now: 503. */
export class Unavailable extends Error {constructor(readonly code='whatsapp_unavailable'){super(code);}}
/** A file over the door's limit: 413, which the app settles as too large instead of retrying. */
export class TooLarge extends Error {constructor(){super('attachment_too_large');}}

const SOURCE_CITATION=/\s*【nocheh:event:[a-f0-9]{64}】/g,SOURCE_ID=/nocheh:event:[a-f0-9]{64}/g;
/** Keep internal archive identifiers out of the text people read. */
export const renderReplyCitations=(text:string)=>text.replace(SOURCE_CITATION,'').replace(SOURCE_ID,'the Archive');

/** One message handed (or not) to WhatsApp during a send: what decides a failed send's result. */
export type Attempt={state:'sent'|'refused'|'uncertain'};
/** A failed send's result from what it handed to WhatsApp: none handed (every try refused before it left, or none made)
 * is NOT_TRANSMITTED and may be retried; once one may have left only reconciliation is safe, so null (the caller's
 * ambiguous). */
export function deliveryFailure(attempts:Attempt[]):Record<string,unknown>|null {
  return attempts.every(attempt=>attempt.state==='refused')?{...NOT_TRANSMITTED}:null;
}

// The one-time keys a reply is sent with (ADR-0305); a run's, a review's or a filter's key never reaches WhatsApp.
const REPLY_KEYS=['turn','follow_up','member_ask'];
const HEX32=/^[a-f0-9]{32}$/,HEX64=/^[a-f0-9]{64}$/;
const sameBinding=(a:unknown,b:unknown)=>a!==null&&b!==null&&a!==undefined&&b!==undefined&&canonical(a)===canonical(b);

export type Claims=Record<string,unknown>&{event_id:string;space:string;scope:string|null;member_read?:string|null};

/**
 * The turn pass Nocheh minted for this event and WhatsApp chat, unexpired and signed with the service token, and the served
 * list it was checked against: checks.py verify_turn_credential with the app 'whatsapp'. Its app binding names this chat
 * (WhatsApp has no topics), and the served list agrees that its space is there now and belongs to its scope: a served
 * group, the owner's private chat for the owner's own turn, an answer or an ask, or a member's own private chat for that
 * member's pass. Every pass is a one-time key for one reply; only a reply's key passes. Whether the space still allows
 * delivery is asked per message (Archive.memoryCheck).
 */
export async function verifyTurnCredential(credential:string,eventId:string,chat:string,list:Pick<ServedList,'get'>,secret:string,
  now=Date.now()):Promise<{claims:Claims;served:Served}> {
  try {
    const [prefix,body,signature,...rest]=credential.split('.');
    if(prefix!=='turn'||body===undefined||signature===undefined||rest.length)throw Error();
    const expected=Buffer.from(createHmac('sha256',secret).update(body).digest('base64url'));
    if(Buffer.byteLength(signature)!==expected.length||!timingSafeEqual(Buffer.from(signature),expected))throw Error();
    const claims=JSON.parse(Buffer.from(body,'base64url').toString('utf8')) as Record<string,unknown>;
    if(!claims||typeof claims!=='object'||Array.isArray(claims))throw Error();
    const expires=claims.expires;
    if(claims.event_id!==eventId||claims.audience!=='nocheh-assistant'||typeof expires!=='number'||!(now<expires&&expires<=now+3600000))throw Error();
    const binding={app:'whatsapp',chat,topic:null};
    if(!sameBinding(claims.app,binding))throw Error();
    const {scope=null,space,answer=null,member=null,member_read:memberRead=null}=claims;
    if(typeof space!=='string'||!Number.isSafeInteger(claims.revision)||(claims.revision as number)<1)throw Error();
    // Storage binds what a member may read on the server; a pass never carries it, under any spelling.
    if(['reads','member_chat','memberChat','memberRead','keyKind'].some(key=>key in claims))throw Error();
    if([answer,member,memberRead].filter(value=>value!==null).length>1)throw Error();
    const {jti,person,key_kind:kind,agent}=claims;
    if(typeof jti!=='string'||!HEX32.test(jti))throw Error();
    if(person!=='owner'&&(typeof person!=='string'||!HEX64.test(person)))throw Error();
    // Which agent is plugged in is core's to check; here its name has only to be one.
    if(!REPLY_KEYS.includes(kind as string)||typeof agent!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(agent))throw Error();
    if((memberRead!==null)!==(kind==='member_ask')||(claims.purpose??'assistant')!=='assistant')throw Error();
    if(member!==null&&person!==member||(scope===null||answer!==null||memberRead!==null)&&person!=='owner')throw Error();
    const epoch=Number.isSafeInteger(claims.guard_epoch)?claims.guard_epoch as number:null;
    // A WhatsApp door first seen a moment ago is only in a list read after the app recorded it.
    const served=await list.get(epoch,60,current=>sameBinding(current.binding(space,'whatsapp'),binding));
    if(!sameBinding(served.binding(space,'whatsapp'),binding))throw Error();
    const owner=served.owner_chat;
    if(answer!==null||memberRead!==null) {
      if(typeof (answer??memberRead)!=='string'||!HEX32.test((answer??memberRead) as string)||!owner||scope!==owner||space!==scope)throw Error();
    } else if(member!==null) {
      if(typeof member!=='string'||!HEX64.test(member)||typeof scope!=='string'||space!==scope||!served.memberPrivate(scope)||served.isOwner(scope))throw Error();
    } else if(scope===null) {
      if(!owner||space!==owner)throw Error();
    } else if(served.group(scope)!==scope||space!==scope&&served.parent(space)!==scope)throw Error();
    return {claims:claims as Claims,served};
  } catch {
    throw new RequestError('archive_capability_scope_mismatch');
  }
}

type Fetch=typeof fetch;
/** The app's answers the door asks for before it sends: GET /v1/memory/check under a turn's pass, and the approved-send
 * and leave checks under the service token. Each is asked per message, so a space switched off mid-reply stops the rest. */
export class Archive {
  constructor(private readonly options:{url:string;token:string;fetch?:Fetch}) {}

  private async ask(path:string,init:RequestInit):Promise<Record<string,unknown>> {
    const response=await (this.options.fetch??fetch)(this.options.url.replace(/\/+$/,'')+path,{...init,signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error('archive_refused');
    const value=JSON.parse((await response.text()).slice(0,4096)) as unknown;
    if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('archive_answer_invalid');
    return value as Record<string,unknown>;
  }
  private post(path:string,body:Record<string,unknown>) {
    return this.ask(path,{method:'POST',body:canonical(body),headers:{authorization:`Bearer ${this.options.token}`,'content-type':'application/json'}});
  }

  /** Whether the turn's space still allows delivery under this pass. */
  async memoryCheck(credential:string):Promise<boolean> {
    try {return (await this.ask('/v1/memory/check',{headers:{authorization:`Bearer ${credential}`}})).valid===true;}
    catch {return false;}
  }
  /** Whether this approved send may go now, to this WhatsApp chat with this exact text. */
  async authorizeAction(body:{id:string;destination:string;chat_id:string;text:string}):Promise<boolean> {
    try {return (await this.post('/internal/actions/authorize',{id:body.id,destination:body.destination,chat_id:body.chat_id,text:body.text,app:'whatsapp'})).valid===true;}
    catch {return false;}
  }
  /** The app's last word on a leave (ADR-0253): true while the group is still pending from this add, false once it is not,
   * null when the app cannot answer. */
  async leaveStands(body:{id:string;chat_id:string}):Promise<boolean|null> {
    try {const valid=(await this.post('/internal/chats/leave',{id:body.id,chat_id:body.chat_id})).valid;return typeof valid==='boolean'?valid:null;}
    catch {return null;}
  }
}
