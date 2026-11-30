/**
 * Each chat app's own id formats, the only place outside an app's adapter that knows them. The archive, the chat
 * records and the turn checks ask here whether a value is a chat or a person of that app; nothing reads an id's shape to
 * decide which app it is from (an id is always read together with its channel).
 *
 * - Telegram: numeric Bot API ids (src/chats-telegram.ts): a chat is negative for groups and positive for a private chat,
 *   which is also its person's user id.
 * - WhatsApp: its front door writes every id with a prefix that says what it names, since WhatsApp's own ids (JIDs)
 *   carry an '@' that no Nocheh app id holds: `pn:<phone digits>` for a person by phone number, `lid:<digits>` for a
 *   person by WhatsApp's private id, and `g:<id>` for a group. A private chat's id is its person's id.
 * - Slack: designed for, not served: no id is accepted.
 */
import type {ChatApp} from './chat-wire.js';
import {isTelegramAccount,isTelegramChat} from './chats-telegram.js';

export interface AppIds {
  /** A chat's id in the app, as the archive's events.scope holds it. */
  isChat(value:unknown):value is string;
  /** A person's (or bot's) id in the app. */
  isAccount(value:unknown):value is string;
  /** Whether a chat id names a private chat, whose id is its person's. */
  isPrivate(value:string):boolean;
}

const whatsappPerson=/^(?:pn:[1-9][0-9]{4,19}|lid:[1-9][0-9]{0,24})$/;
const whatsappGroup=/^g:[0-9]{1,40}(?:-[0-9]{1,20})?$/;
const none:AppIds={isChat:(value):value is string=>false,isAccount:(value):value is string=>false,isPrivate:()=>false};

export const appIds:Readonly<Record<ChatApp,AppIds>>=Object.freeze({
  telegram:{isChat:isTelegramChat,isAccount:isTelegramAccount,isPrivate:(value:string)=>isTelegramAccount(value)},
  whatsapp:{
    isChat:(value:unknown):value is string=>typeof value==='string'&&(whatsappPerson.test(value)||whatsappGroup.test(value)),
    isAccount:(value:unknown):value is string=>typeof value==='string'&&whatsappPerson.test(value),
    isPrivate:(value:string)=>whatsappPerson.test(value),
  },
  slack:none,
});
