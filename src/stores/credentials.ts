import type pg from 'pg';
import {groupAccount,isOwnerInChat,ownerChat,type AssistantPolicy} from '../assistant-policy.js';
import {HttpError,object} from '../http.js';
import {members} from '../members.js';
import {approvalLines,fillTemplate,ownerPrompts} from '../prompts.js';
import {flushVault,placeholder,vaultValue} from '../vault.js';

const MOST=5,LONGEST=4096,LABEL=60;

/** One #credential message as nocheh-telegram read it: its chat, its sender, the values it found and the words that
 *  name them. The message itself is never kept (ADR-0520). */
function credentialRequest(input:unknown) {
  // The chat and sender count only as the served chats and the owner's ids name them, below.
  const body=object(input),chat=body.chat_id,user=body.user_id,values=body.values,label=body.label,named=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=64;
  if(!named(chat)||!named(user)||!Array.isArray(values)||values.length>MOST||
    !values.every(value=>typeof value==='string'&&value.length>0&&value.length<=LONGEST&&!value.includes('\0'))||
    label!==null&&(typeof label!=='string'||label.length>LABEL))throw new HttpError(400,'invalid_credential');
  return {chat:chat as string,user:user as string,values:values as string[],label:label as string|null};
}

/**
 * Save the values of a #credential message in the vault, for the chat it came from, and give the reply Nocheh sends
 * there: the placeholder of each, which the agent reads in that chat from then on. Only the owner's private chat and a
 * served group take one, from the owner or an active member; anything else gets no reply. A message whose secret
 * nocheh-telegram could not tell gets a reply that says how to send it.
 */
export async function saveCredential(control:pg.Pool,derived:pg.Pool,policy:AssistantPolicy,input:unknown):Promise<{reply:string|null}> {
  const {chat,user,values,label}=credentialRequest(input);
  const owner=ownerChat(policy);
  const allowed=owner!==null&&chat===owner?user===String(policy.owner_id):policy.group_ids.map(String).includes(chat)&&
    (isOwnerInChat(policy,chat,user)||members().memberOf(groupAccount(chat,user))?.state==='active');
  if(!allowed)return {reply:null};
  const line=approvalLines((await ownerPrompts(control))['telegram.approval_texts']);
  if(!values.length)return {reply:line.secret_unclear};
  const names=[...new Set(values.map(value=>placeholder(value)))];
  if(names.includes('***'))return {reply:line.secret_not_saved};
  await flushVault();
  for(const name of names)if(await vaultValue(derived,name)===null)return {reply:line.secret_not_saved};
  // Each value is put back only in actions from this chat, or from the owner's private chat (ADR-0520).
  // Its name, when the message gave one, shows on the Keys page (ADR-0526).
  await derived.query(`UPDATE secret_vault SET chats=ARRAY(SELECT DISTINCT unnest(chats||ARRAY[$2::text]) ORDER BY 1),label=COALESCE($3,label)
    WHERE placeholder=ANY($1::text[])`,[names,chat,label||null]);
  return {reply:fillTemplate(label?line.secret_saved_named:line.secret_saved,{name:names.join(', '),label:label??''})};
}
