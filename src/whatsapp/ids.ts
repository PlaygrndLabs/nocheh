import {appIds} from '../chat-app-ids.js';

/*
 * WhatsApp's own ids (JIDs) and the ids Nocheh stores for them (src/chat-app-ids.ts). Only the WhatsApp front door reads
 * a JID; everything past it sees `pn:<digits>` (a person by phone number), `lid:<digits>` (a person by WhatsApp's private
 * id) or `g:<id>` (a group). A JID may carry a device (`:3`) or agent (`_1`) suffix, which never changes who it is.
 */

export type PersonId=`pn:${string}`|`lid:${string}`;
export type GroupId=`g:${string}`;
export type ChatId=PersonId|GroupId;

const JID=/^([0-9]{1,40}(?:-[0-9]{1,20})?)(?:_[0-9]+)?(?::[0-9]+)?@(s\.whatsapp\.net|c\.us|lid|hosted\.lid|g\.us)$/;

/** What a JID names, and its bare user part: `pn` a phone number, `lid` a private id, `group` a group; null for anything
 * else (a broadcast list, a status update, a newsletter, a server). */
export function parseJid(jid:unknown):{kind:'pn'|'lid'|'group';user:string}|null {
  if(typeof jid!=='string')return null;
  const match=JID.exec(jid);
  if(!match)return null;
  const [,user,server]=match as unknown as [string,string,string];
  if(server==='g.us')return user.length?{kind:'group',user}:null;
  if(user.includes('-'))return null;
  return {kind:server==='lid'||server==='hosted.lid'?'lid':'pn',user};
}
/** `pn:<digits>` or `lid:<digits>` for a person's JID, or null. Not sticky: People picks one id per person. */
export function personOf(jid:unknown):PersonId|null {
  const parsed=parseJid(jid);
  if(!parsed||parsed.kind==='group')return null;
  const id=`${parsed.kind}:${parsed.user}` as PersonId;
  return appIds.whatsapp.isAccount(id)?id:null;
}
/** `g:<id>` for a group's JID, or null. */
export function groupOf(jid:unknown):GroupId|null {
  const parsed=parseJid(jid);
  if(!parsed||parsed.kind!=='group')return null;
  const id=`g:${parsed.user}` as GroupId;
  return appIds.whatsapp.isChat(id)?id:null;
}
/** The JID that reaches a Nocheh WhatsApp id: a person's chat or a group. Throws for anything else. */
export function jidOf(id:string):string {
  if(!appIds.whatsapp.isChat(id))throw new Error('invalid_whatsapp_id');
  const [kind,user]=[id.slice(0,id.indexOf(':')),id.slice(id.indexOf(':')+1)];
  return kind==='pn'?`${user}@s.whatsapp.net`:kind==='lid'?`${user}@lid`:`${user}@g.us`;
}
export const isGroupId=(id:string):id is GroupId=>id.startsWith('g:')&&appIds.whatsapp.isChat(id);
export const isPersonId=(id:unknown):id is PersonId=>appIds.whatsapp.isAccount(id);
