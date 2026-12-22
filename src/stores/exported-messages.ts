import type pg from 'pg';
import type {Envelope} from '../archive.js';
import {desktopChannelTypes,telegramTopicId} from '../chats-telegram.js';
import {HttpError,object} from '../http.js';
import {desktopActor,observedSource} from '../observed-source.js';
import {sourceObjectId,type SourceIdentity} from '../source-model.js';
import {archiveScopes,sourceChat} from '../spaces.js';
import type {SourceReference} from './archive.js';

/**
 * A Telegram Desktop export beside the messages the archive already holds (ADR-0464): one Nocheh received itself, or one an
 * earlier export brought, is kept once, however often its chat is exported. The reactions an export lists on a message are kept
 * beside it: one row for each person, as the last import showed them. A reaction Nocheh receives itself is a message update of
 * its own, and stands in reaction_states.
 */
export const exportedReactionSchema=`
CREATE TABLE IF NOT EXISTS exported_reactions (
 target_id text NOT NULL,actor_id text NOT NULL,actor text NOT NULL,name text NOT NULL,scope text NOT NULL,
 put_at bigint NOT NULL,reaction text[] NOT NULL,PRIMARY KEY(target_id,actor_id)
);
CREATE INDEX IF NOT EXISTS exported_reactions_put ON exported_reactions(scope,put_at);
`;
/** The plain emoji custom emojis stand for, by what names each: its id in a received reaction, its file in an export's. */
export type EmojiNames=ReadonlyMap<string,string>;
/** A reaction in a word: its emoji. A custom emoji goes by the plain one it stands for, and by what it is when nothing tells
 *  which that is. What either means to a group is for its note to say (ADR-0413). */
export const reactionWord=(value:any,names:EmojiNames):string=>value?.type==='custom_emoji'?names.get(value.custom_emoji_id??value.document_id)||'custom emoji'
  :value?.type==='paid'?'⭐':typeof value?.emoji==='string'?value.emoji.slice(0,16):'';

/** What the importer says of a message beside it: `place`, how many messages of the same sender, second and words come before it
 *  in its chat; `alone`, whether it is its sender's only one of that second; `emojis`, the emoji its custom reactions stand for. */
export interface ExportedPlace {place:number;alone:boolean;emojis:EmojiNames}
export function exportedPlace(input:unknown):ExportedPlace {
  const {place=0,alone=false,emojis={}}=input===undefined?{}:object(input),names=Object.entries(object(emojis));
  if(!Number.isSafeInteger(place)||Number(place)<0||typeof alone!=='boolean'||names.length>100||names.some(([,name])=>typeof name!=='string'||!name||name.length>16))
    throw new HttpError(400,'invalid_exported_message');
  return {place:Number(place),alone,emojis:new Map(names as [string,string][])};
}

/** A message the archive holds, by any number it goes by: `live` when Nocheh received or sent it itself, `file` when its photo or
 *  file is there, `events` every original of it, `reference` the newest and `topic` the forum topic that one is in. */
export interface HeldMessage {id:string;identity:SourceIdentity;reference:SourceReference;events:ReadonlySet<string>;live:boolean;file:boolean;topic:unknown}
type Found=HeldMessage&{events:Set<string>;scopes:Set<string>;words:Set<string>;sent:string|null;sender:string|null};
const record=(value:unknown):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,any>:{};
const messageOf=(payload:unknown):Record<string,any>=>{const body=record(payload);return record(body.message??body.edited_message??body.channel_post??body.edited_channel_post);};
/** The second a message was sent, however often it was edited since; null when an old export gives only a local time. */
const sentAt=(message:Record<string,any>):string|null=>{const at=String(message.date_unixtime??message.date??'');return /^[0-9]{1,12}$/.test(at)?at:null;};
/** Who a message or notice is from, by Telegram's number: as an export names them, or a received update. */
const senderOf=(message:Record<string,any>):string|null=>{
  const named=message.from_id??message.actor_id,id=named===undefined||named===null?record(message.sender_chat).id??record(message.from).id:desktopActor(named)?.external_id;
  return id===undefined||id===null?null:String(id);
};
const wordsOf=(text:string|null|undefined):string=>(text??'').normalize('NFC').replace(/\s+/g,' ').trim();

/**
 * The message of the archive that an exported message is, or null when it holds none, or only an earlier version of it.
 * Telegram numbers a supergroup's or channel's messages once for everyone, so there its number alone tells, but below zero,
 * where an export puts what was said before the group became one. A basic group's are numbered for each member, so what Nocheh
 * received has other numbers there: it is found by who sent it, the second it was sent and its words, and among several alike,
 * as photos sent together are, by its place. A number that belongs to another message says that the export was made from
 * another account than an earlier one, which nothing may be stored under.
 */
export async function heldMessage(archive:Pick<pg.Pool,'query'>,value:Envelope,id:string,{place,alone}:ExportedPlace):Promise<HeldMessage|null> {
  const own=sourceObjectId(observedSource(value).object),message=messageOf(value.payload),sent=sentAt(message),sender=senderOf(message),words=wordsOf(value.text);
  const chat=sourceChat({channel:'telegram',scope:value.scope}),scopes=chat?archiveScopes([chat]):[value.scope],found=new Map<string,Found>();
  for(const row of (await archive.query(`WITH near AS (SELECT r.object_id FROM events e JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
        WHERE e.scope=ANY($1::text[]) AND e.occurred_at=$2 AND e.channel='telegram' UNION SELECT $3
        UNION SELECT r.object_id FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id WHERE o.event_id=$4)
      SELECT x.id AS object_id,x.platform,x.namespace,x.kind,x.external_id,e.id,e.revision,e.payload_hash,e.scope,e.origin,e.payload,e.original_text,
        EXISTS (SELECT 1 FROM artifacts a WHERE a.event_id=e.id AND a.file_hash IS NOT NULL AND a.kind<>'thumbnail' AND a.source_ref NOT LIKE 'desktop:thumbnail:%') AS file
      FROM near JOIN source_objects x ON x.id=near.object_id AND x.platform='telegram' AND x.kind='message' JOIN source_revisions r ON r.object_id=x.id
        JOIN source_observations o ON o.revision_id=r.id JOIN events e ON e.id=o.event_id ORDER BY e.capture_sequence`,[scopes,sent,own,id])).rows) {
    const payload=JSON.parse(row.payload.toString()),kept=messageOf(payload),reference:SourceReference={store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash};
    const item:Found=found.get(row.object_id)??{id:row.object_id,identity:{platform:row.platform,namespace:row.namespace,kind:row.kind,external_id:row.external_id},
      reference,events:new Set(),live:false,file:false,topic:undefined,scopes:new Set(),words:new Set(),sent:sentAt(kept),sender:senderOf(kept)};
    item.events.add(row.id);item.scopes.add(row.scope);item.words.add(wordsOf(row.original_text?.toString()));
    found.set(row.object_id,Object.assign(item,{reference,topic:payload.topic_id??telegramTopicId(kept),live:item.live||row.origin==='live',file:item.file||row.file===true}));
  }
  const again=[...found.values()].find(item=>item.events.has(id)),mine=again??found.get(own);
  if(mine&&!scopes.some(scope=>mine.scopes.has(scope)))throw new HttpError(409,'import_mapped_elsewhere');
  if(again)return again;
  if(mine&&(mine.sent===null||sent===null||mine.sent===sent))return mine.live||mine.words.has(words)?mine:null;
  const told=desktopChannelTypes.has(record(record(value.payload).chat).type)&&Number(value.source_id)>0;
  const others=told||sent===null?[]:[...found.values()].filter(item=>item!==mine&&item.sent===sent&&item.sender===sender);
  // What Nocheh received itself comes before an older numbering of the same chat. A message that is alone in its second is the
  // same one in other words too: an edited one, or a to-do list, which an export writes differently.
  for(const live of [true,false]) {
    const near=others.filter(item=>item.live===live),alike=near.filter(item=>item.words.has(words)).sort((a,b)=>Number(a.identity.external_id)-Number(b.identity.external_id));
    const other=alike[place]??(alone&&near.length===1?near[0]:undefined);
    if(other)return other;
  }
  if(mine)throw new HttpError(409,'import_other_account');
  return null;
}

/** What one person put on a message, as an export lists it: their account as it names them (user7), and when. */
export interface ListedReaction {actor:string;name:string;at:number;reaction:string[]}
/** The reactions an export lists on a message, one for each person. An export writes local times, and a message's own time both
 *  ways, which tells how far the two are apart. */
export function listedReactions(payload:unknown,emojis:EmojiNames):ListedReaction[] {
  const local=(value:unknown)=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(value)?Date.parse(value+'Z')/1000:NaN;
  const message=messageOf(payload),sent=Number(sentAt(message)??NaN),ahead=local(message.date)-sent,people=new Map<string,ListedReaction>();
  if(!Number.isFinite(sent))return [];
  for(const item of Array.isArray(message.reactions)?message.reactions.slice(0,20):[]) {
    const word=reactionWord(item,emojis);
    for(const who of word&&Array.isArray(item.recent)?item.recent.slice(0,100):[]) {
      const {from_id:actor,from,date}=record(who),at=local(date)-ahead;
      if(!desktopActor(actor))continue;
      const kept=people.get(actor)??{actor,name:typeof from==='string'?from.slice(0,200):'',at:sent,reaction:[]};
      people.set(actor,{...kept,at:Math.max(kept.at,Number.isFinite(at)?at:sent),reaction:[...new Set([...kept.reaction,word])]});
    }
  }
  return [...people.values()];
}
/** What an export lists on a message takes the place of what an earlier one listed: a reaction taken back since is gone. */
export async function keepReactions(control:Pick<pg.Pool,'query'>,target:string,scope:string,put:readonly ListedReaction[]):Promise<void> {
  await control.query(`WITH now AS (SELECT * FROM jsonb_to_recordset($3::jsonb) v(actor_id text,actor text,name text,at bigint,reaction jsonb)),
      gone AS (DELETE FROM exported_reactions WHERE target_id=$1 AND actor_id NOT IN (SELECT actor_id FROM now))
    INSERT INTO exported_reactions(target_id,actor_id,actor,name,scope,put_at,reaction) SELECT $1,actor_id,actor,name,$2,at,ARRAY(SELECT jsonb_array_elements_text(reaction)) FROM now
    ON CONFLICT(target_id,actor_id) DO UPDATE SET actor=excluded.actor,name=excluded.name,scope=excluded.scope,put_at=excluded.put_at,reaction=excluded.reaction`,
    [target,scope,JSON.stringify(put.map(item=>({...item,actor_id:sourceObjectId(desktopActor(item.actor)!)})))]);
}
