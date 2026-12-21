import {digest} from '../archive.js';
import {HttpError} from '../http.js';
import type {TurnReceipt} from '../agent/agent.js';
import type {RuntimeCall} from '../runtime.js';
import type {TurnInput} from './telegram-turn.js';
import {chatTarget,doorUnavailable} from '../frontdoor/doors.js';
import {chats,isChatApp,type ChatApp} from '../chats.js';
import type {SendClass} from '../send-classes.js';
import type pg from 'pg';
import {ownerPrompts,stepLine} from '../prompts.js';

/**
 * Nocheh's own bot answers a chat app's turn (ADR-0235), through the front door of the app the message came in. The
 * agent only returns the reply; Nocheh shows typing and the working reaction while the agent works, then asks its bot to
 * send the reply. The bot keeps a receipt per reply id, so asking again after a lost answer never sends twice.
 */
export type ReplyFinish='answered'|'failed'|'clear';

/** One id per turn attempt for its presence and its reply in the bot. */
export const deliveryId=(event:string,attempt:number|string)=>digest(event+':'+attempt);

/** The app a turn's message came in through (its channel), where its reply goes back. */
export function turnApp(input:TurnInput):ChatApp {
  const app=input.body.channel??'telegram';
  if(!isChatApp(app))throw new HttpError(409,'chat_not_found');
  return app;
}
/** The asking message, from the routed payload, in the turn's chat and topic where its app has them now: the front
 * door's translation of the turn's space through the door the message came in, the same the turn pass is bound to
 * (ADR-0252). A space with no chat row, or no door in that app, is never sent to. */
export function replyTarget(input:TurnInput,attempt:number|string,credential:string) {
  const message=(input.body.payload as {message?:{message_id?:unknown}})?.message??{},target=chatTarget(input.principal.space,turnApp(input));
  const event=input.principal.turnEvent??String(input.body.event_id);
  return {app:target.app,id:deliveryId(event,attempt),event_id:event,attempt,chat_id:target.chat_id,message_id:String(message.message_id),
    ...(target.topic!==undefined?{topic:target.topic}:{}),archive_credential:credential};
}

/** Whether the bot is connected to the app, so a turn's reply can be sent. An agent turn starts only then, as a reply
 * that cannot be sent would cost a model call for nothing. */
export async function botReady(call:RuntimeCall,app:ChatApp):Promise<boolean> {
  return await botState(call,app)==='ready';
}
/** The same, telling a door that is down or not linked yet ('waiting': it may come back) from an app with no door here,
 * or a door that cannot answer turns ('missing': nothing changes that but a new setup, so a turn need not wait for it). */
export async function botState(call:RuntimeCall,app:ChatApp):Promise<'ready'|'waiting'|'missing'> {
  try{return ['connected','recovering'].includes(String((await call('telegram.identity',{app},5000)).state))?'ready':'waiting';}
  catch(error){return doorUnavailable(error)?'missing':'waiting';}
}
/** The closed receipt of a reply no door could take: nothing was handed to any app, and asking again changes nothing. */
const noDoor={state:'failed',error_code:'front_door_unavailable'} as const;

/**
 * Show typing and 👀 while the agent works, or keep them showing; they lapse on their own if Nocheh stops asking. With
 * `status`, Telegram's bot shows that line instead of typing in a private chat, as a live preview with a Stop button
 * (ADR-0343). The answer is `stop_asked` once Stop was pressed on that preview, so the caller stops the turn; else null.
 */
export async function showPresence(call:RuntimeCall,target:ReturnType<typeof replyTarget>,status?:string):Promise<'stop_asked'|null> {
  try{
    const shown=await call('telegram.presence',{...target,...(status&&target.app==='telegram'?{status}:{})},5000);
    return shown?.state==='stop_asked'?'stop_asked':null;
  }catch{return null;/* Presence is cosmetic. */}
}
/** The live preview's line for a running turn in a private chat (ADR-0343): the owner's wording (or the built-in one) for
 * the kind of tool the agent started last, or undefined before its first tool and in a group or topic, which keep
 * typing. It is one plain line of at most 200 characters, as the bot takes no other; when the wording cannot be read,
 * the chat shows typing instead. */
export async function stepStatus(control:Pick<pg.Pool,'query'>,receipt:TurnReceipt,input:TurnInput):Promise<string|undefined> {
  if(receipt.step===undefined||chats().kind(input.principal.space)!=='private')return undefined;
  try {
    const line=stepLine((await ownerPrompts(control))['telegram.step_texts'],receipt.step)?.replace(/[\p{Cc}\u2028\u2029]+/gu,' ').trim();
    return line?[...line].slice(0,200).join('').trim():undefined;
  }catch{return undefined;}
}

/** Stop typing and leave 👍, 👎 or no reaction. */
export async function finishPresence(call:RuntimeCall,target:ReturnType<typeof replyTarget>,finish:ReplyFinish):Promise<void> {
  try{await call('telegram.presence',{...target,finish},10000);}catch{/* The bot clears an unrenewed presence itself. */}
}

/** How a closed agent receipt that has no reply to send ends the working reaction. */
export const unansweredFinish=(state:string):ReplyFinish=>state==='failed'?'failed':'clear';

/** The one button a group reply may carry: Answer privately under the owner's own answer (ADR-0249). Its data is `np`
 * and the record's id, which the bot checks is the one for this turn's question. */
/** Answer privately's button (ADR-0249), or the link under a group command's fixed reply that opens this bot's own app
 * (ADR-0453). */
export type ReplyButton={text:string;data:string}|{text:string;url:string};
/**
 * Send a done turn's reply. A follow-up notifies, as nobody watched it being typed. The answer is the bot's closed
 * receipt, `running` while it still sends, or null when the bot did not answer, so the same call is made again. The send
 * class says what kind of message it is, so memory can leave Nocheh's own cards out (ADR-0256). With `refused`, a
 * request the bot refuses as malformed (400: nothing was sent, and the same request is refused again) comes back as a
 * failed receipt (`reply_refused`) instead of null, so the caller stops asking.
 */
export async function sendReply(call:RuntimeCall,target:ReturnType<typeof replyTarget>,dispatchKey:string,reply:{text:string;session_id:string},
  options:{notify:boolean;presence:boolean;button?:ReplyButton;sendClass:SendClass;refused?:boolean}):Promise<Record<string,unknown>|null> {
  const {button,sendClass,refused,...rest}=options;
  try{return await call('telegram.reply',{...target,dispatch_key:dispatchKey,text:reply.text,session_id:reply.session_id,...rest,send_class:sendClass,...(button?{button}:{})},30000);}
  catch(error) {
    if(doorUnavailable(error))return {...noDoor};
    return refused&&error instanceof HttpError&&error.status===400?{state:'failed',error_code:'reply_refused'}:null;
  }
}

/** Withdraw a reply that has not gone out yet; one already sent keeps its receipt. */
export async function cancelReply(call:RuntimeCall,app:ChatApp,event:string,attempt:number|string):Promise<void> {
  try{await call('telegram.reply',{app,id:deliveryId(event,attempt),cancel:true},10000);}catch{/* The bot's receipt stays authoritative. */}
}

/** Stops a reply the bot may still be sending and returns what became of it, or null when the bot did not answer. */
export async function withdrawReply(call:RuntimeCall,app:ChatApp,event:string,attempt:number|string):Promise<Record<string,unknown>|null> {
  try{return await call('telegram.reply',{app,id:deliveryId(event,attempt),cancel:true},10000);}
  catch(error){return doorUnavailable(error)?{...noDoor}:null;}
}
/** A withdrawn reply that the bot already sent, may have sent, or settled as silence: its receipt stands. */
export const replyOutcome=(sent:Record<string,unknown>)=>['done','ambiguous','suppressed'].includes(String(sent.state));

/** The turn's receipt with the agent's timings and the bot's send: queued and assistant from the agent, delivery and
 * finished from the bot. */
export function deliveredReceipt(agent:TurnReceipt,delivery:Record<string,unknown>):Record<string,unknown> {
  const record=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
  const window=record(agent.window),sent=record(delivery.window);
  return {...delivery,timings:{...record(agent.timings),...record(delivery.timings)},
    window:{...(window.queued!==undefined?{queued:window.queued}:{}),...(window.assistant!==undefined?{assistant:window.assistant}:{}),
      ...(sent.delivery!==undefined?{delivery:sent.delivery}:{}),finished:sent.finished??window.finished}};
}
