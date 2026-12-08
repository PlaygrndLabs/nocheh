import {chatDeliveredKinds} from './chat-wire.js';
/**
 * What kind of message Nocheh sent: a neutral class stamped where the send is decided and kept in the delivered
 * message's payload. Replies, follow-ups, private answers, job reports, scheduled results and approved posts are
 * learned like any message; cards, card updates, refusals, notices and reminders are Nocheh's own controls and
 * notices, kept and searchable but never learned. member_read (step 4b) is the owner's answer about what a member said
 * in their own private chat with Nocheh: sent only to the owner's private chat, never learned, never made learnable by
 * consent, and never read back by an owner turn. A message with no class is learned, as every one was before.
 */
export const sendClasses=['reply','follow_up','private_answer','job_report','scheduled_run','approved_post',
  'card','card_update','refusal','notice','reminder','member_read'] as const;
export type SendClass=typeof sendClasses[number];
/** The classes that are never learned. */
export const unlearnedSendClasses:ReadonlySet<SendClass>=new Set<SendClass>(['card','card_update','refusal','notice','reminder','member_read']);
/** The classes no learning consent can make learnable (setConsent refuses them; notLearned ignores consent for them):
 * they carry a member's private chat. Each is also unlearned. */
export const unconsentableSendClasses:ReadonlySet<SendClass>=new Set<SendClass>(['member_read']);
/** The class a stored value names, or null for anything else. */
export const sendClassOf=(value:unknown):SendClass|null=>typeof value==='string'&&(sendClasses as readonly string[]).includes(value)?value as SendClass:null;
/** Why an original is kept but not learned (access.notLearned): Nocheh's own card, card update, refusal, notice, reminder
 * or member read (`nocheh_message`, ADR-0256), a chat message that is only a bot command, and Nocheh's reply to it
 * (`bot_command`, ADR-0346), or the app's note that Nocheh's own account joined or left a group (`nocheh_membership`,
 * ADR-0349). */
export type NotLearnedReason='nocheh_message'|'bot_command'|'nocheh_membership';
/** Whether a chat message is only a bot command, such as /start or /help@a_bot, with no other words (ADR-0346): it says
 * nothing to learn, and Nocheh's reply to it is mostly its own introduction. */
export function bareCommand(update:unknown):boolean {
  const body=update as {message?:{text?:unknown};edited_message?:{text?:unknown}}|null|undefined;
  const text=(body?.message??body?.edited_message)?.text;
  return typeof text==='string'&&/^\/[A-Za-z0-9_]{1,32}(?:@[A-Za-z0-9_]{1,64})?$/.test(text.trim());
}
/** Whether a chat message is the app's own note that Nocheh's account (`bot`, the account the update came to) joined or
 * left a group, or that a group was made with it in (ADR-0349). Such a note holds no one's words, and learning it only
 * says that the bot was added. A note that adds other people with Nocheh is the same note. Told by account id equality. */
export function ownMembership(update:unknown,bot:string|null):boolean {
  const message=(update as {message?:Record<string,unknown>}|null|undefined)?.message;
  if(!message||typeof message!=='object'||!bot)return false;
  const own=(user:unknown)=>{const id=(user as {id?:unknown}|null|undefined)?.id;return (typeof id==='number'||typeof id==='string')&&String(id)===bot;};
  return Array.isArray(message.new_chat_members)&&message.new_chat_members.some(own)||own(message.left_chat_member)||message.group_chat_created===true;
}
/** The archive kinds of messages Nocheh delivered: its words, never a person's. */
export const deliveredKinds:ReadonlySet<string>=new Set([...chatDeliveredKinds,'browser_delivered_message']);
