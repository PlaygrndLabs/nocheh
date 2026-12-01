import { readFileSync } from 'node:fs';
import { HttpError, object } from './http.js';
import { accountIdFor, chats, chatsAfterMiss, isChatApp, isChatId, isChatMessage, type ChatApp, type ChatDirectory } from './chats.js';
import { appIds } from './chat-app-ids.js';
import { isProxyAccount } from './chats-telegram-updates.js';
import { freshMembers, members } from './members.js';
import { boundReader, boundReaderReadOnly, type Reader } from './access.js';
import { memberPrivate, otherPrivate } from './spaces.js';

/** Whether every topic of a group shares one memory ('group', the default) or each topic keeps its own ('topic'). */
export type TopicMemory='group'|'topic';
export interface AssistantPolicy {enabled:boolean;
  /** The owner's Telegram account: the owner's Telegram user id. Compared only with a sender (who sent, pressed or
   * asked); in another app the owner's account is their private chat's door there (ownerIn). */
  owner_id:string|null;
  /** Derived, never configured: the raw Telegram ids (current and old) of the active groups, which servedPolicy (stores/chats.ts)
   * fills from the chat directory, for comparing archive originals only. Settings and policy files never set it, and a
   * Nocheh chat is served when the directory says so (chats().served), never by finding its id here (ADR-0252, ADR-0253). */
  group_ids:string[];topic_memory?:TopicMemory;
  /** The owner's private chat, a Nocheh chat id: where the owner talks to Nocheh, separate from the owner's account.
   * Absent in a policy written before step 2b, where the owner's private chat is the chat named by owner_id. */
  owner_chat?:string|null;
  /** The owner's own WhatsApp number as WhatsApp's door writes a person (`pn:<digits>`, WHATSAPP_OWNER_ID), or null:
   * configured, never learned from a message. App start makes it the WhatsApp door of the owner's private chat
   * (startOwnerChat), so the owner is known there (ownerIn) before their first WhatsApp message. Absent counts as none. */
  whatsapp_owner_id?:string|null}
/** The owner's WhatsApp number from WHATSAPP_OWNER_ID: `pn:<digits>` that WhatsApp's door could write, or null when
 * empty. Anything else stops startup: a typo must not leave the owner refused, nor let another number be the owner. */
export function whatsappOwnerId(value:string|undefined):string|null {
  const id=value?.trim()??'';
  if(!id)return null;
  if(!id.startsWith('pn:')||!appIds.whatsapp.isAccount(id))throw new Error('Invalid WHATSAPP_OWNER_ID');
  return id;
}
/** The owner's private chat (ADR-0252): policy.owner_chat, or for a policy without one the chat owner_id names. */
export const ownerChat=(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>):string|null=>policy.owner_chat===undefined?policy.owner_id:policy.owner_chat;
/** The owner as stored rows name them: their private chat (a row's chat) and their account (who asked or decided). */
export interface OwnerIds {chat:string|null;account:string|null}
export const ownerIds=(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>):OwnerIds=>({chat:ownerChat(policy),account:policy.owner_id});
/**
 * The configured policy. Which groups Nocheh serves is never configured: the owner adds Nocheh to a group or turns it on
 * in Chats (chats.state, ADR-0253), so TELEGRAM_GROUP_IDS is not read and a policy file's group_ids is ignored; group_ids
 * starts empty and servedPolicy fills it from the chat directory.
 */
export function assistantPolicy(path?:string):AssistantPolicy {
  const enabled=process.env.TELEGRAM_ENABLED ?? 'false';
  if (!path && !['true','false'].includes(enabled)) throw new Error('Invalid TELEGRAM_ENABLED');
  const value=path ? object(JSON.parse(readFileSync(path,'utf8'))) : {
    enabled:enabled==='true',owner_id:process.env.TELEGRAM_OWNER_ID || null,
    topic_memory:process.env.TELEGRAM_TOPIC_MEMORY || 'group',
  };
  if (typeof value.enabled!=='boolean' || (value.owner_id!==null && (typeof value.owner_id!=='string' || !/^[1-9]\d{0,18}$/.test(value.owner_id))) ||
      (value.enabled && !value.owner_id) || !['group','topic',undefined].includes(value.topic_memory as string|undefined)) throw new Error('Invalid assistant policy');
  // Step 2b-1 seeds the owner's private chat under the id it always had: the owner's Telegram user id.
  const ownerChatId=(value as Record<string,unknown>).owner_chat===undefined?value.owner_id as string|null:(value as Record<string,unknown>).owner_chat;
  if(ownerChatId!==null&&!isChatId(ownerChatId)||ownerChatId===null&&value.owner_id!==null)throw new Error('Invalid assistant policy');
  // The owner's WhatsApp number is a setting of its own, also beside a policy file.
  const whatsapp=whatsappOwnerId(process.env.WHATSAPP_OWNER_ID);
  return {enabled:value.enabled,owner_id:value.owner_id as string|null,group_ids:[],topic_memory:(value.topic_memory as TopicMemory|undefined)??'group',
    owner_chat:ownerChatId as string|null,...(whatsapp?{whatsapp_owner_id:whatsapp}:{})};
}
/** A person's account (chat_accounts id) in a chat app, or null for a value that names none. */
export const appAccount=(app:ChatApp,user:string|null|undefined):string|null=>{if(!user||!isChatApp(app))return null;try{return accountIdFor(app,user);}catch{return null;}};
/** A Telegram user's account (chat_accounts id), or null for a value that names none. */
export const telegramAccount=(user:string|null|undefined):string|null=>appAccount('telegram',user);
/**
 * The owner's account in `app`, as that app names a person: the Telegram user id the policy holds, or in another app
 * the owner's private chat's door there (a private chat's id is its person's, src/chat-app-ids.ts). Null while the
 * owner has no door in that app: nobody there is the owner until the owner links it.
 */
export function ownerIn(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>,app:ChatApp,directory:ChatDirectory=chats()):string|null {
  if(app==='telegram')return policy.owner_id;
  const owner=ownerChat(policy),door=owner===null||!isChatApp(app)?null:directory.appIds(owner,app);
  return door&&directory.kind(owner)==='private'&&appIds[app].isPrivate(door.chat)?door.chat:null;
}
/** The app a chat lives in: a group's or topic's own app, a private chat's home app; null for an unknown id. */
export const chatAppOf=(chat:string|null|undefined,directory:ChatDirectory=chats()):ChatApp|null=>directory.get(chat)?.app??null;
/** A person who wrote in a group or topic (a raw account id there, as a stored requester or presser names them), as an
 * account of the app that group lives in. Null for an unknown chat or a value that names no account. */
export const groupAccount=(chat:string|null|undefined,user:string|null|undefined,directory:ChatDirectory=chats()):string|null=>{
  const app=chatAppOf(chat,directory);return app===null?null:appAccount(app,user);
};
/** Whether `user` (a raw account id in `app`) is the owner there. */
export const isOwnerIn=(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>,app:ChatApp,user:string|null|undefined):boolean=>{
  const owner=user?ownerIn(policy,app):null;return owner!==null&&user===owner;
};
/** Whether `user`, a raw account id in the app `chat` lives in (a group's requester or presser), is the owner. */
export const isOwnerInChat=(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>,chat:string|null|undefined,user:string|null|undefined,
  directory:ChatDirectory=chats()):boolean=>{const app=chatAppOf(chat,directory);return app!==null&&isOwnerIn(policy,app,user);};
/** The owner's account in every app they have one in: what the Python services compare a sender with. */
export function ownerAccounts(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>,directory:ChatDirectory=chats()):{app:ChatApp;external:string}[] {
  const apps:ChatApp[]=['telegram',...directory.doors(ownerChat(policy)).filter(app=>app!=='telegram')];
  return apps.flatMap(app=>{const external=ownerIn(policy,app,directory);return external?[{app,external}]:[];});
}
/**
 * Whether a person (a raw account id in `app`) may talk to Nocheh in `chat` (a group or one of its topics): the owner,
 * or a member who talks there (members().talks: the group is served, the member active with talk on, and the group's
 * switch on or never set, step 3). Owner first, so the owner's outcome never depends on the member directory. A proxy
 * account (an anonymous admin, a channel, Telegram's service account) is nobody and never talks.
 */
export function talksIn(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>,chat:string,user:string,app:ChatApp):boolean {
  if(isOwnerIn(policy,app,user))return true;
  if(isProxyAccount(user))return false;
  return members().talks(appAccount(app,user),chat);
}
/**
 * Who wrote a live chat app message in `scope` (its raw chat id in `app`), whether or not they may talk there: the
 * owner, or a person's account. Null for an edit or anything but a message, one in a channel's or group's own name
 * (sender_chat), one from a bot or a proxy account, and one it cannot read. For the effect sites that check a member
 * again (step 3).
 */
export function messageSender(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>,payload:unknown,scope:string,app:ChatApp):{owner:true;account:null}|{owner:false;account:string}|null {
  const message=payload!==null&&typeof payload==='object'?(payload as Record<string,any>).message:null;
  const sender=message!==null&&typeof message==='object'?message.from:null;
  if(!sender||typeof sender!=='object'||sender.is_bot===true||message.sender_chat!==undefined&&message.sender_chat!==null||String(message.chat?.id)!==scope)return null;
  const user=typeof sender.id==='number'||typeof sender.id==='string'?String(sender.id):'';
  if(!isChatApp(app)||!appIds[app].isAccount(user)||isProxyAccount(user))return null;
  if(isOwnerIn(policy,app,user))return {owner:true,account:null};
  const account=appAccount(app,user);
  return account?{owner:false,account}:null;
}
/**
 * Whom a live message turn is for, as conversationScope admits it: the owner (in their own private chat or a served
 * group), a member who talks in a served group, or a member in their own private chat with Nocheh (step 4, ADR-0262).
 * `member` (a members.id) is set only for the last: it says the turn reads and answers as that member's own private
 * chat, never as the owner and never as a group.
 */
export interface ConversationScope {owner:boolean;chat_id:string;user_id:string;member?:string}
/** The Nocheh chat a raw chat id of `app` names, or null: an id that is not that app's chat names none. */
export function appChat(app:unknown,scope:unknown,directory:ChatDirectory=chats()):string|null {
  return isChatApp(app)&&appIds[app].isChat(scope)?directory.resolve(app,scope):null;
}
/**
 * Whom a live chat app message comes from, and in which chat Nocheh may answer it: the owner in their own private
 * chat, the owner or a member who talks there (talksIn) in a served group, or a member in their own private chat when
 * the member directory admits it (privateTalks: active, private chat on; group talk and group switches do not count,
 * step 4). A message in a channel's or group's own name (sender_chat) or from a proxy account is nobody's, so it is
 * never admitted in a group. `scope` is the archive's raw chat id in `app` (the original's channel); chat_id is the
 * Nocheh chat it names, from the chat directory (ADR-0252), so a chat with no row is answered nowhere (ADR-0242). A
 * person's private chat is one Nocheh chat however many apps it has a door in.
 */
export function conversationScope(policy:AssistantPolicy,payload:unknown,scope:string,app:ChatApp):ConversationScope|null {
  if (!policy.enabled) return null;
  const update=object(payload);
  if (!update.message) return null; // Edits, reactions and callbacks are archived without creating old replies.
  const message=object(update.message),chat=object(message.chat),sender=object(message.from ?? {});
  if (String(chat.id)!==scope) throw new HttpError(400,'source_scope_mismatch');
  if (sender.is_bot===true || !sender.id) return null;
  const directory=chats(),id=appChat(app,scope,directory),user=String(sender.id);
  if (id===null) return null;
  const owner=chat.type==='private' && directory.kind(id)==='private' && id===ownerChat(policy) && isOwnerIn(policy,app,user);
  if (owner) return {owner,chat_id:id,user_id:user};
  if (chat.type==='private') {
    const member=privateMember(policy,id,user,String(chat.id),app);
    return member===null?null:{owner:false,chat_id:id,user_id:user,member};
  }
  if (!['group','supergroup'].includes(String(chat.type)) || directory.kind(id)!=='group' || !directory.served(id)) return null;
  if (message.sender_chat!==undefined && message.sender_chat!==null || isProxyAccount(user)) return null;
  if (!talksIn(policy,id,user,app)) return null;
  return {owner,chat_id:id,user_id:user};
}
/**
 * The member whose own private chat `chat` (a Nocheh chat id) is, when that member may talk to Nocheh there now; else
 * null. The chat is a private chat itself (never a topic) that is not the owner's, its person wrote the message
 * (`user`, the sender, is the chat's own id `external` in `app`, as in every private chat), the person is not the owner
 * nor a proxy account, and the member directory admits them (memberPrivate: active, private chat on). Through the chat's
 * home app the person is chats.account_id; through its door in another app, an account linked to the same member.
 * A stranger, a paused or removed member and one with private chat off get null, and so the fixed private reply.
 */
function privateMember(policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>,chat:string,user:string,external:string,app:ChatApp):string|null {
  const directory=chats(),row=directory.get(chat);
  if(!row||row.kind!=='private'||row.owner||user!==external||!appIds[app].isAccount(user)||isProxyAccount(user))return null;
  if(isOwnerIn(policy,app,user))return null;
  const account=appAccount(app,user);
  if(account===null||!memberPrivate(chat,directory))return null;
  const member=members().memberOf(account)?.id??null;
  if(row.app===app)return row.account_id===account?member:null;
  return row.account_id!==null&&member!==null&&members().memberOf(row.account_id)?.id===member?member:null;
}
/**
 * Why a reader may not have Nocheh do anything but read and answer (ADR-0249, step 4): the read-only code of its bound
 * reader (an "Answer privately" answer, a member in their own private chat, the owner's ask about a member), or, for a
 * turn whose chat is a private chat that is not the owner's without a member bound to it, the member code too (fail
 * closed: such a turn may only ever be a member's). Null for every other reader. Every effect site asks this before it
 * records anything.
 */
export function readOnlyReader(principal:Pick<Reader,'scope'|'space'|'answer'|'member'|'memberRead'>):string|null {
  const bound=boundReader(principal);
  if(bound!==null)return boundReaderReadOnly[bound];
  return otherPrivate(principal.scope)||otherPrivate(principal.space)?boundReaderReadOnly.member:null;
}
/** readOnlyReader as a refusal: 403 with the reader's read-only code. */
export function assertActingReader(principal:Pick<Reader,'scope'|'space'|'answer'|'member'|'memberRead'>):void {
  const code=readOnlyReader(principal);if(code!==null)throw new HttpError(403,code);
}

/**
 * Whether a captured chat app message, new or edited, or a reaction, was sent by the owner or by a member who talks in
 * that served group (talksIn). Telegram does not say who an anonymous admin is, nor who wrote a post or reacted in a
 * channel's or group's own name (sender_chat, actor_chat), so none of them counts as a member, nor as the owner; neither
 * do bots, proxy accounts, reaction counts, other updates and senders it cannot identify (ADR-0251). Unlike
 * conversationScope, it reads edits and reactions and does not depend on chat replies being on. `scope` is the
 * archive's raw chat id in `app`; the group is the chat the directory finds for it, so a chat with no row allows only
 * the owner (ADR-0252).
 */
export function allowedSender(policy:AssistantPolicy,payload:unknown,scope:string,app:ChatApp):boolean {
  if(payload===null||typeof payload!=='object'||Array.isArray(payload))return false;
  const update=payload as Record<string,unknown>,reaction=update.message_reaction,found=update.message??update.edited_message??reaction;
  if(found===null||typeof found!=='object'||Array.isArray(found))return false;
  // A reaction names who reacted as `user`, or the chat it was made in the name of as `actor_chat`.
  const message=found as Record<string,unknown>,chat=message.chat as Record<string,unknown>|undefined,
    sender=(found===reaction?message.user:message.from) as Record<string,unknown>|undefined;
  if(message.sender_chat!==undefined&&message.sender_chat!==null||message.actor_chat!==undefined&&message.actor_chat!==null)return false;
  if(!chat||typeof chat!=='object'||!sender||typeof sender!=='object'||sender.is_bot===true)return false;
  const user=typeof sender.id==='number'||typeof sender.id==='string'?String(sender.id):'';
  if(!isChatApp(app)||!appIds[app].isAccount(user)||String(chat.id)!==scope)return false;
  if(isOwnerIn(policy,app,user))return true;
  if(!['group','supergroup'].includes(String(chat.type)))return false;
  const directory=chats(),id=appChat(app,scope,directory);
  if(id===null||directory.kind(id)!=='group'||!directory.served(id))return false;
  return talksIn(policy,id,user,app);
}

/**
 * Whether an archived event may go into the owner's own notes review: a live chat app update only from an allowed
 * sender (allowedSender), Nocheh's own messages in the owner's chat or a group, and the owner's web chat always. Nocheh's
 * messages in anyone else's private chat (a member's, step 4) or in a chat the directory does not know are refused. Any
 * other kind is refused, so a kind added later stays out until it is named here. Group memory and replies do not ask this.
 */
export function notesSender(policy:AssistantPolicy,event:{channel:string;kind:string;scope:string;payload:unknown}):'review'|'sender_not_allowed' {
  const app=event.channel as ChatApp;
  if(isChatMessage(event))return allowedSender(policy,event.payload,event.scope,app)?'review':'sender_not_allowed';
  if(isChatMessage(event,true)) {
    const directory=chats(),id=appChat(app,event.scope,directory);
    return id!==null&&(id===ownerChat(policy)&&directory.kind(id)==='private'||directory.kind(id)==='group')?'review':'sender_not_allowed';
  }
  if(event.channel==='browser'&&['browser_input','browser_delivered_message'].includes(event.kind))return 'review';
  return 'sender_not_allowed';
}

/**
 * A live chat app update from a chat Nocheh does not serve: a private chat with
 * anyone but the owner, a group or channel that is not active, or a chat
 * the chat directory does not know (ADR-0252). It is kept as received, but never
 * prepared, learned from or read by the assistant.
 */
export function outsideChat(policy:AssistantPolicy,source:{origin:string;channel:string;kind:string;scope:string}):boolean {
  if(!policy.enabled||!policy.owner_id||source.origin!=='live'||!isChatMessage(source))return false;
  // Updates without a chat (scope "system") are not a conversation anyone holds.
  if(!appIds[source.channel as ChatApp].isChat(source.scope))return false;
  const directory=chats(),id=directory.resolve(source.channel as ChatApp,source.scope);
  return id===null||!(id===ownerChat(policy)&&directory.kind(id)==='private'||directory.kind(id)==='group'&&directory.served(id));
}

/**
 * Whether a live chat app update that outsideChat keeps out is from a member's own private chat that is open now
 * (memberPrivate, step 4): it is prepared like the owner's, so the member's turn can read it. Read, learned from and
 * shown to the owner's turns it still is not: storage reads such a chat only for the reader bound to it. Skipping is
 * final, so a member this process has not loaded yet (added or switched on a moment ago) is looked up again first.
 * Only nocheh-app holds a member directory; without one no chat is admitted here.
 */
export async function preparedMemberChat(policy:AssistantPolicy,source:{origin:string;channel:string;kind:string;scope:string}):Promise<boolean> {
  if(!policy.enabled||!policy.owner_id||source.origin!=='live'||!isChatMessage(source))return false;
  const id=appChat(source.channel,source.scope);
  if(id===null||chats().kind(id)!=='private'||chats().isOwner(id))return false;
  if(memberPrivate(id))return true;
  await freshMembers();
  return memberPrivate(id);
}

/**
 * For a decision that cannot be taken back (a turn refused, a message left unprepared): when this process's chat
 * directory does not hold the chat a live chat app original came from, or holds it but does not serve it, waits until
 * the loader has looked again (ADR-0252). The capture that recorded the chat, a served group's new id after an
 * upgrade, or the owner's add that turned it on (ADR-0253) commits before its workflows run, but this process may not
 * have reloaded yet. A chat still unknown or unserved afterwards stays so, and the caller fails closed as before.
 */
export async function settleChat(source:{channel:string;scope:string}):Promise<void> {
  if(!isChatApp(source.channel)||!appIds[source.channel].isChat(source.scope))return;
  const id=chats().resolve(source.channel,source.scope);
  if(id===null||!chats().served(id))await chatsAfterMiss();
}

/** Final chat app send authorization uses the captured original, never a prepared representation. An answer reader's
 * pass (ADR-0249) delivers only into the owner's own private chat, from the owner's own update there, and only with
 * its read set bound from its open record; never into a group. The owner's ask about a member (memberRead, step 4b)
 * delivers the same way, only into the owner's own private chat from the owner's own update there, and only with the
 * asked member's chat bound from its running record. A member in their own private chat (step 4) delivers only into
 * that chat, from their own update there, and only with that very chat bound as theirs. */
export function chatDeliveryAllowed(policy:AssistantPolicy,principal:{scope:string|null;answer?:string;reads?:unknown;member?:string;memberRead?:string;memberChat?:string},
  source:{origin:string;channel:string;kind:string;scope:string;payload:Buffer}|null):boolean {
  if(!source)return false;
  // Every bound reader answers only in a chat app and only with its reads bound for this request; one bound to a
  // member's chat (a member, or the owner's ask about a member) only with that chat bound too.
  const bound=boundReader(principal),app=source.channel;
  if(bound!==null&&(!isChatApp(app)||!principal.reads))return false;
  if((bound==='member'||bound==='memberRead')&&!principal.memberChat)return false;
  if(!isChatApp(app))return true;
  if(source.origin!=='live'||!isChatMessage(source))return false;
  try {
    const selected=conversationScope(policy,JSON.parse(source.payload.toString()),source.scope,app) as {owner:boolean;chat_id:string;member?:string}|null;
    if(bound==='answer'||bound==='memberRead')return !!selected&&selected.owner&&selected.chat_id===principal.scope;
    if(bound==='member')return !!selected&&!selected.owner&&selected.member===principal.member&&selected.chat_id===principal.scope&&
      principal.memberChat===principal.scope;
    // A private chat that is not the owner's delivers only for its own member's reader (fail closed).
    if(selected&&!selected.owner&&chats().kind(selected.chat_id)==='private')return false;
    return !!selected&&(selected.owner?null:selected.chat_id)===principal.scope;
  }catch{return false;}
}
