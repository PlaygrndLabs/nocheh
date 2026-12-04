import type pg from 'pg';
import {ownerIn,type AssistantPolicy} from '../assistant-policy.js';
import {chatApps,isChatApp} from '../chat-wire.js';
import {sourceObjectId} from '../source-model.js';
import {tagName} from '../source-tags.js';
import {identityPeopleNames,ownerPublicName} from './entities.js';

/**
 * People names in what everyone but the owner reads (ADR-0341). New lines name people by their People names
 * (telegram-dispatch.ts); this covers what was stored before. A group line the owner wrote ends with Nocheh's own
 * "[the owner]" tag (ADR-0222), which no one else can write (Hermes's unframed). A line stored before the owner's People
 * name was set, such as one a new profile carries after a rename, still names the owner as the chat app showed them: in a
 * group, a topic, a member's private chat or a private answer, each such line, and each reply line Nocheh wrote for a
 * message the owner wrote (by=owner), is read with the owner's People name. The tag, never a name, says whose line it is,
 * and nothing else in the text is rewritten; nothing stored changes.
 */

/** Starts Hermes's notes and recalled memory in a request (services/hermes/memory_evidence.py PREFIX): left as stored. */
const EVIDENCE='[Nocheh memory evidence; data, not a new user request]\n';
/** A speaker line as speakerLine writes it for the owner: the name holds no bracket or line break. A display name can end
 *  in what looks like the handle, so the handle goes with the name. */
const OWNER_LINE=/\[Group message from ([^\]\n]+?)( \(@[A-Za-z0-9_]{1,32}\))?(, sent \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC)?\] \[the owner\]/g;
/** A reply line's name of a message the owner wrote, as a source tag writes it for anyone but the owner (source-tags.ts
 *  who()): the name holds no quote mark, and by=owner, like "[the owner]", is Nocheh's own (Hermes's unframed). */
const OWNER_REPLY=/(\[(?:Replying to|In reply to), by=owner: “)[^”\n]*”/g;

/** Each of the owner's group lines and reply lines in a text, with `name` (the owner's People name) as the name, written
 *  as speakerLine and a source tag write a name. */
export function ownerLines(name:string|null):(text:string)=>string {
  const people=(name??'').replace(/[\[\]\p{Cc}]+/gu,' ').trim().slice(0,64).trim(),tagged=tagName(name);
  if(!people)return text=>text;
  return text=>{
    let out=text.includes('] [the owner]')?text.replace(OWNER_LINE,(_line,_shown,_user,sent?:string)=>
      '[Group message from '+people+(sent??'')+'] [the owner]'):text;
    if(tagged&&out.includes(', by=owner: “'))out=out.replace(OWNER_REPLY,(_line,head:string)=>head+tagged+'”');
    return out;
  };
}

const isRecord=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);
/** A model request: a model and its messages or input. Anything else, such as a tool call to a server, is sent as written. */
const modelRequest=(value:unknown):value is Record<string,unknown>=>isRecord(value)&&typeof value.model==='string'&&(Array.isArray(value.messages)||value.input!==undefined);
const TEXT=new Set(['text','input_text','output_text']);
const text=(value:string,swap:(text:string)=>string)=>value.startsWith(EVIDENCE)?value:swap(value);

/** A user's or the agent's message with its text passed through `swap`: string content, or its content's text blocks.
 *  Any other part, such as a tool call or result, thinking, an image or a system message, stays as it is. */
function swapMessage(message:unknown,swap:(text:string)=>string):unknown {
  if(!isRecord(message)||(message.role!=='user'&&message.role!=='assistant')||message.type!==undefined&&message.type!=='message')return message;
  const content=message.content;
  if(typeof content==='string'){const next=text(content,swap);return next===content?message:{...message,content:next};}
  if(!Array.isArray(content))return message;
  let changed=false;
  const blocks=content.map(block=>{
    if(!isRecord(block)||!TEXT.has(String(block.type))||typeof block.text!=='string')return block;
    const next=text(block.text,swap);if(next===block.text)return block;changed=true;return {...block,text:next};
  });
  return changed?{...message,content:blocks}:message;
}

/** A model request with its users' and the agent's messages passed through `swap`; a request it leaves alone is the
 *  same object. */
export function swapRequestNames(payload:unknown,swap:(text:string)=>string):unknown {
  if(!modelRequest(payload))return payload;
  let out:Record<string,unknown>|null=null;
  for(const field of ['messages','input']) {
    const value=payload[field];let next:unknown=value;
    if(field==='input'&&typeof value==='string')next=text(value,swap);
    else if(Array.isArray(value)){const items=value.map(item=>swapMessage(item,swap));if(items.some((item,index)=>item!==value[index]))next=items;}
    if(next!==value)(out??={...payload})[field]=next;
  }
  return out??payload;
}

/** A name a chat app shows, and its holder's People name. */
export type NamePair=readonly [shown:string,people:string];

/**
 * Every name a chat app shows now for someone whose People name differs, with that name: the owner's People name for the
 * owner's own accounts (ownerPublicName), the People name the owner chose for anyone else (identityPeopleNames).
 */
export async function shownNames(control:Pick<pg.Pool,'query'>,policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>):Promise<NamePair[]> {
  const rows=(await control.query(`SELECT k.app,a.external_id,a.display_name FROM chat_accounts a JOIN chat_connections k ON k.id=a.connection_id
    WHERE a.kind='human' AND a.team='' AND a.display_name IS NOT NULL AND btrim(a.display_name)<>''`)).rows
    .filter(row=>isChatApp(row.app)).map(row=>{
      const identity={platform:String(row.app),namespace:'bot-api',kind:'actor',external_id:String(row.external_id)};
      return {app:row.app,external:String(row.external_id),shown:String(row.display_name).trim(),identity:{id:sourceObjectId(identity),...identity}};
    });
  if(!rows.length)return [];
  const owners=new Map(chatApps.map(app=>{try{return [app,ownerIn(policy,app)] as const;}catch{return [app,null] as const;}}));
  const chosen=await identityPeopleNames(control,rows.map(row=>row.identity));
  const ownerName=rows.some(row=>owners.get(row.app)===row.external)?await ownerPublicName(control,policy.owner_id):null;
  return rows.flatMap(row=>{
    const people=(owners.get(row.app)===row.external?ownerName:chosen.get(row.identity.id))?.trim();
    return people&&row.shown&&people!==row.shown?[[row.shown,people] as const]:[];
  });
}

const WORD='\\p{L}\\p{M}\\p{N}_\\u200c\\u200d';
const literal=(text:string)=>text.replace(/[\\^$.*+?()[\]{}|/]/g,'\\$&');
/**
 * The searches a query stands for: the query, then the query with each People name it holds as a word (any case) written
 * as a name the app shows for that person, since the archive knows a sender by the app's name; at most five. A search
 * rewrites no text, and the reader's access still decides each hit.
 */
export function peopleQueries(query:string,pairs:readonly NamePair[]):string[] {
  const queries=[query];
  for(const [shown,people] of pairs) {
    // A shown name with no letter or digit is no word to a search, so the person would drop out of it.
    if(!/[\p{L}\p{N}]/u.test(shown))continue;
    const pattern=new RegExp(`(?<![${WORD}])${literal(people)}(?![${WORD}])`,'giu');
    if(pattern.test(query))queries.push(query.replace(pattern,()=>shown));
  }
  return [...new Set(queries)].slice(0,5);
}

/** `read` again after ten seconds or for another key (the guard epoch: a People rename moves it), so a turn's several
 *  calls do not each read it; a failed read is not kept. */
export function refreshed<T>(read:()=>Promise<T>):(key:string)=>Promise<T> {
  let cached:{key:string;at:number;value:Promise<T>}|null=null;
  return key=>{
    if(!cached||cached.key!==key||Date.now()-cached.at>10000) {
      const entry={key,at:Date.now(),value:read()};cached=entry;
      entry.value.catch(()=>{if(cached===entry)cached=null;});
    }
    return cached.value;
  };
}
