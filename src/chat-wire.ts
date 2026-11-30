// Chat shapes shared by storage, the Python services and the dashboard (ADR-0252). No imports: the dashboard reads
// these as types, and the values here are the only spelling of each chat word.

/** The chat apps Nocheh can be added to. Telegram and WhatsApp have front doors; Slack is designed for. Each is also the
 * archive channel its messages are captured under (events.channel). */
export const chatApps=['telegram','whatsapp','slack'] as const;
export type ChatApp=typeof chatApps[number];
export const isChatApp=(value:unknown):value is ChatApp=>typeof value==='string'&&(chatApps as readonly string[]).includes(value);
/** The chat apps with a front door: their messages come from Nocheh's own bot there, in the one chat message shape with
 * their files, and need no source descriptor of their own. Slack has none yet, so its originals still bring one. */
export const doorApps=['telegram','whatsapp'] as const satisfies readonly ChatApp[];
export type DoorApp=typeof doorApps[number];
export const isDoorApp=(value:unknown):value is DoorApp=>typeof value==='string'&&(doorApps as readonly string[]).includes(value);
/**
 * The archive kinds of a chat app's messages: one it received (`<app>_update`) and one Nocheh sent and the app
 * delivered (`<app>_delivered_message`). Every front door writes its app's messages in the one chat message shape the
 * Telegram front door writes (message.chat, message.from, text, reply_to_message, media), so the archive, chat records,
 * memory and the agent read every app alike; what differs is the channel, and the app ids inside.
 */
export const chatUpdateKind=(app:ChatApp)=>`${app}_update` as const;
export const chatDeliveredKind=(app:ChatApp)=>`${app}_delivered_message` as const;
/** Every chat app's received-message kinds, and its delivered-message kinds: what the archive's kind column holds for a
 * chat message of any app (the kind names its app). */
export const chatUpdateKinds:readonly string[]=chatApps.map(chatUpdateKind);
export const chatDeliveredKinds:readonly string[]=chatApps.map(chatDeliveredKind);
/** Whether a kind is a message some chat app received (`delivered` too: one Nocheh sent there). */
export const isChatKind=(kind:unknown,delivered=false):boolean=>typeof kind==='string'&&(chatUpdateKinds.includes(kind)||delivered&&chatDeliveredKinds.includes(kind));
/** Whether an archived original is a message a chat app received (`delivered` too: one Nocheh sent there). */
export function isChatMessage(source:{channel?:unknown;kind?:unknown},delivered=false):boolean {
  const app=source.channel===undefined?'telegram':source.channel;
  return isChatApp(app)&&(source.kind===chatUpdateKind(app)||delivered&&source.kind===chatDeliveredKind(app));
}
/** A private chat (one person and Nocheh), a group (a Telegram group or channel, a Slack channel), or a topic of
 * either (a Telegram forum topic or private-chat topic). A Slack thread, like a Telegram reply chain, is never a chat:
 * it stays with its channel's messages. */
export const chatKinds=['private','group','topic'] as const;
export type ChatKind=typeof chatKinds[number];
/**
 * Where Nocheh stands in a chat. 'active' is served. 'off' means Nocheh is there but the owner turned it off (it stays
 * silent and keeps archiving). 'pending' is seen but not decided. 'left' means Nocheh left, 'removed' that it was
 * removed or is not a member. 'could_not_leave' and 'archived' are for Slack. A topic's own state is not read: a
 * topic follows its parent.
 */
export const chatStates=['active','off','pending','left','removed','could_not_leave','archived'] as const;
export type ChatState=typeof chatStates[number];
/** A chat keeps every app id it ever had: the one in use now, and older ones (a group Telegram upgraded). */
export const chatIdStates=['current','old'] as const;
export type ChatIdState=typeof chatIdStates[number];

/** One app id of a chat, shown as a label (never a Nocheh id) and matched against archive originals. */
export interface ChatAppLabel {app:ChatApp;external:string;state:ChatIdState}

/**
 * The app a turn pass is bound to (ADR-0252): the chat's current id in that app, and the topic key there (a Telegram
 * forum topic's thread id as text), or null. Signed in a turn pass beside the Nocheh scope and space; the front door
 * that receives the turn checks it against its own update.
 */
export interface AppBinding {app:ChatApp;chat:string;topic:string|null}

/** One chat in GET /internal/chats. A topic carries no app ids of its own: it is its parent's ids plus topic_key.
 * `member_private` marks a member's own private chat with Nocheh that is open now (step 4, memberPrivate): listed only
 * so the bot takes a member pass there; it is never served (its state is not active) and never the owner's.
 * `member_assistant` marks such a chat whose member has Personal assistant on: their own schedules live and run there. */
export interface ServedChat {id:string;app:ChatApp;kind:ChatKind;parent_id:string|null;topic_key:string|null;state:ChatState;
  app_ids:ChatAppLabel[];member_private?:true;member_assistant?:true}
/**
 * GET /internal/chats, behind the service token: what the Python services may act for. The owner's private chat and
 * the owner's accounts are separate: owner_chat is a Nocheh chat id, owner_accounts the owner's id in each app it has
 * one in (the Telegram user id; the owner's door id in another app). `chats` holds every served chat with its topics
 * and the owner's private chat; a private chat's app_ids include its doors in other apps. `epoch` is the guard epoch the
 * list was read at; a pass that carries a newer one means the list is stale.
 */
export interface ServedChats {epoch:number;owner_chat:string|null;owner_accounts:{app:ChatApp;external:string}[];chats:ServedChat[]}

/**
 * The fields of a /v1/conversations item that come from the chat directory. The dashboard reads kind, parent, topic,
 * owner and state from here and never works them out from an id. `kind` is 'unknown' for a value with no chat row;
 * `app_ids` are labels such as "Telegram ID", current first; a topic's are its parent's.
 */
export interface ConversationChatFields {
  kind:ChatKind|'unknown';parent_space:string|null;topic_key:string|null;
  app_ids:ChatAppLabel[];is_forum:boolean|null;state:ChatState|null;
  /** The owner's private chat, or one of its topics. */
  owner:boolean;
  /** The chat's short label (chatShortId), the same one a card or notice adds after a name that reads like another's. */
  short_id:string;
}

/** A /search hit's chat: the Nocheh chat of the hit's archive original (its raw scope and topic, through chat_ids),
 * or null when no chat row names it. Compare chats with this, never with the hit's raw `scope`. */
export interface ChatHitFields {chat_id:string|null}
