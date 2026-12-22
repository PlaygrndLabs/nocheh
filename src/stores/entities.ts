import type pg from 'pg';
import {nochehTelegramAccounts} from './chats.js';
import {admin,boundReader,type Reader} from '../access.js';
import {canonical,digest} from '../archive.js';
import {HttpError,object,string} from '../http.js';
import type {SourceReference} from './archive.js';
import type {SourceAccessRepository} from './access.js';
import type {StorePools} from './connections.js';
import type {GuardBinding} from './guards.js';
import {OwnerCommands} from './owner-commands.js';
import type {NotesKept} from './notes-epochs.js';
import type {Project,ProjectRepository} from './projects.js';
import type {PreparedLearningContext} from './learning-context.js';
import {conventionWords,resultItems,withoutNulls,type LearningRejection} from '../interpretations.js';
import {archiveScopes,groupSpace,parentSpace,readSetGroups} from '../spaces.js';
import {ownerAccounts,ownerChat,type AssistantPolicy} from '../assistant-policy.js';
import type {EventClass,SourceFacts} from '../source-facts.js';
import {NoteSourceRepository} from './note-sources.js';
import {sourceObjectId} from '../source-model.js';
import {foldText} from './search-words.js';

const protocol='nocheh-connected-entities-v1';
export type EntityKind='person'|'project';
export type RelationshipKind='contextual'|'participates'|'responsible'|'depends_on'|'associated';
const relationshipKinds=['contextual','participates','responsible','depends_on','associated'];
export interface MemoryEntity {id:string;kind:EntityKind;name:string;state:'active'|'merged'|'rejected';project_id:string|null;merged_into:string|null;revision:number}
export interface EntityContext {speaker:MemoryEntity|null;project:MemoryEntity|null;mentioned_projects:MemoryEntity[];mentioned_people:MemoryEntity[];session_id:string}
/** A person an @username in a learning turn's message names (ADR-0349): the username without its @ and lower-cased, and
 *  the person Nocheh keeps for that account. */
export interface NamedPerson {username:string;id:string;name:string}
/** People already known to a learning turn: the owner, everyone else who wrote its evidence, and, only when there are
 *  any, the people its message names by @username. */
export interface KnownPeople {owner:MemoryEntity|null;participants:MemoryEntity[];usernames?:NamedPerson[]}
/** The @usernames a text names, without the @ and lower-cased: a Telegram username (5-32 letters, digits and _, starting
 *  with a letter) that does not follow a word character or a dot, so an email address names none. At most 20. */
export function mentionedUsernames(text:string):string[] {
  return [...new Set([...text.matchAll(/(?<![\p{L}\p{N}_.@])@([A-Za-z][A-Za-z0-9_]{4,31})(?![A-Za-z0-9_])/gu)].map(match=>match[1]!.toLowerCase()))].slice(0,20);
}
/** A person or project card still waiting for the owner, with every name folded into it. */
export interface WaitingSuggestion {id:string;kind:'person'|'project';name:string;also_called:string[]}
/** Cards a learning turn may see, so a new name for the same person or project joins its card. */
export interface WaitingCards {waiting?:WaitingSuggestion[]}
/** A People claim already saved about someone or something a learning turn knows, as that turn sees it. */
export interface SavedClaim {subject_id:string;predicate:string;content:string;object_entity_id?:string}
/** Claims a learning turn may see, so it leaves out what one already says (ADR-0358); only present when there are any. */
export interface SavedClaims {claims?:SavedClaim[]}
/** Where a fact's wording came from and who can read it besides the owner (ADR-0242). `sources` holds the conversation
 * of each piece of evidence, null when unknown; `readers` is null when only the owner can read it. */
export interface FactAudience {
 claim_id:string;revision:number;sources:(string|null)[];private_sources:string[];owner_private:boolean;
 confirm_required:boolean;readers:{space:string;group:string|null}|null;
}
export interface EntityClaimInput {
 subject_id:string;predicate:string;content:string;object_entity_id?:string;relationship_kind?:RelationshipKind;
 attribution:'direct'|'reported'|'inferred';speaker_entity_id?:string;uncertainty:'uncertain'|'supported'|'explicit';evidence:SourceReference[];
}

/** The person entity Nocheh makes by itself for a platform identity (a source object), and the name it gives one that
 *  came with no name. Both are what ensureIdentity writes; nothing reads an id's shape from them. */
export const automaticPersonId=(objectId:string)=>digest(canonical([protocol,'person',objectId]));
const automaticName=(identity:{platform:string;kind:string;external_id:string})=>`${identity.platform} ${identity.kind} ${identity.external_id}`;
/**
 * The name the owner chose for the person who wrote a message (ADR-0261), or null when the owner chose none: an untouched
 * identity Nocheh made by itself (bound exactly to its own automatic entity, never renamed: the identity ensureIdentity
 * keeps following Telegram's names), or one still named by its automatic fallback, which can hold the account's id. Only
 * a rename, a merge or a confirmed suggestion makes a name the owner's. Told by equality with what ensureIdentity
 * writes; no id is parsed.
 */
export function ownerChosenName(entity:{id:string;name:string;revision:number},binding:{entity_id:string;state:string},
  identity:{id:string;platform:string;kind:string;external_id:string}):string|null {
  const automatic=automaticPersonId(identity.id);
  if(binding.state==='exact'&&binding.entity_id===automatic&&entity.id===automatic&&Number(entity.revision)===1)return null;
  const name=typeof entity.name==='string'?entity.name.trim():'';
  return !name||name===automaticName(identity)?null:name;
}
/**
 * The People name the owner chose for each of these platform identities (source objects), by identity id
 * (ownerChosenName): its binding the owner confirmed or else its automatic one, and the active person entity it names,
 * following a merged entity to the one it was merged into. An identity with no such name is left out. Since ADR-0274
 * this is the person's name everywhere: the owner's chats, groups, members and memory. With `shown`, an identity the owner
 * named nothing keeps the name its People entry shows, Telegram's display name it follows (ADR-0348); the automatic
 * fallback, which holds the account's id, is never a name.
 */
export async function identityPeopleNames(control:Pick<pg.Pool,'query'>,identities:readonly {id:string;platform:string;kind:string;external_id:string}[],
  options:{shown?:boolean}={}):Promise<Map<string,string>> {
  const found=new Map<string,string>(),byId=new Map(identities.map(identity=>[identity.id,identity]));
  if(!byId.size)return found;
  const bindings=(await control.query(`SELECT DISTINCT ON (b.source_object_id) b.source_object_id,b.entity_id,b.state
    FROM memory_entity_bindings b WHERE b.source_object_id=ANY($1::text[]) AND b.binding_kind='source_identity' AND b.state IN ('exact','confirmed')
    ORDER BY b.source_object_id,b.state='confirmed' DESC,b.updated_at DESC,b.id`,[[...byId.keys()]])).rows;
  const entities=new Map<string,MemoryEntity>();
  let ids=[...new Set(bindings.map(row=>row.entity_id as string))];
  // A merged entity names the one it was merged into; a chain of merges is followed a few steps, never in a loop.
  for(let step=0;step<5&&ids.length;step++) {
    const rows=(await control.query('SELECT id,kind,name,state,merged_into,revision FROM memory_entities WHERE id=ANY($1::text[])',[ids])).rows as MemoryEntity[];
    for(const row of rows)entities.set(row.id,row);
    ids=rows.filter(row=>row.state==='merged'&&row.merged_into&&!entities.has(row.merged_into)).map(row=>row.merged_into!);
  }
  const active=(id:string)=>{let entity=entities.get(id);for(let step=0;step<5&&entity?.state==='merged'&&entity.merged_into;step++)entity=entities.get(entity.merged_into);
    return entity?.state==='active'&&entity.kind==='person'?entity:null;};
  for(const binding of bindings) {
    const identity=byId.get(binding.source_object_id),entity=active(binding.entity_id);
    if(!identity||!entity)continue;
    // A merge moved the binding to another entity, so it is the owner's choice, as a rename is.
    const name=ownerChosenName(entity,entity.id===binding.entity_id?binding:{...binding,state:'merged'},identity)??
      (options.shown?shownName(entity,identity):null);
    if(name)found.set(identity.id,name);
  }
  return found;
}
/** The name a People entry shows when the owner chose none, or null for the automatic fallback or no name. */
const shownName=(entity:{name:string},identity:{platform:string;kind:string;external_id:string})=>{
  const name=typeof entity.name==='string'?entity.name.trim():'';
  return !name||name===automaticName(identity)?null:name;
};
/**
 * The People name the owner chose for the sender of each of these events, by event id (identityPeopleNames): who wrote
 * it (its one authored_by identity). An event with no such name, or more than one author, is left out. With `shown`, the
 * name the sender's People entry shows when the owner chose none.
 */
export async function ownerPeopleNames(stores:{archive:Pick<pg.Pool,'query'>;control:Pick<pg.Pool,'query'>},eventIds:readonly string[],
  options:{shown?:boolean}={}):Promise<Map<string,string>> {
  const found=new Map<string,string>(),wanted=[...new Set(eventIds)];
  if(!wanted.length)return found;
  const authors=(await stores.archive.query(`SELECT r.event_id,min(o.id) AS id,min(o.platform) AS platform,min(o.kind) AS kind,min(o.external_id) AS external_id
    FROM source_relations r JOIN source_objects o ON o.id=r.target_id WHERE r.event_id=ANY($1::text[]) AND r.kind='authored_by'
    GROUP BY r.event_id HAVING count(*)=1`,[wanted])).rows;
  const names=await identityPeopleNames(stores.control,authors,options);
  for(const author of authors){const name=names.get(author.id);if(name)found.set(author.event_id,name);}
  return found;
}
/** The Telegram identity of a person's chat account: the source object its messages name as their author. */
export const telegramActor=(externalId:string)=>{
  const identity={platform:'telegram',namespace:'bot-api',kind:'actor',external_id:externalId};
  return {id:sourceObjectId(identity),...identity};
};
/**
 * The People name the owner chose for each of these chat accounts (ADR-0274), by account id: a person's account on the
 * Telegram connection with a plain user id, through its Telegram identity. Every other account is left out.
 */
export async function accountPeopleNames(control:Pick<pg.Pool,'query'>,accountIds:readonly string[]):Promise<Map<string,string>> {
  const found=new Map<string,string>(),wanted=[...new Set(accountIds)];
  if(!wanted.length)return found;
  const accounts=(await control.query(`SELECT a.id,a.external_id FROM chat_accounts a WHERE a.id=ANY($1::text[]) AND a.team='' AND a.kind='human'
    AND a.external_id ~ '^[0-9]{1,20}$' AND EXISTS(SELECT 1 FROM chat_connections k WHERE k.id=a.connection_id AND k.app='telegram')`,[wanted])).rows;
  const identities=accounts.map(row=>({account:row.id as string,...telegramActor(String(row.external_id))}));
  const names=await identityPeopleNames(control,identities);
  for(const identity of identities){const name=names.get(identity.id);if(name)found.set(identity.account,name);}
  return found;
}
/** The active person entity bound to the owner's own Telegram account (ADR-0318), following merges a few steps, or null. */
export async function ownerEntityId(control:Pick<pg.Pool,'query'>,ownerId:string|null):Promise<string|null> {
  if(!ownerId)return null;
  let id=(await control.query(`SELECT entity_id FROM memory_entity_bindings WHERE source_object_id=$1 AND binding_kind='source_identity'
    AND state IN ('exact','confirmed') ORDER BY state='confirmed' DESC,updated_at DESC,id LIMIT 1`,[telegramActor(ownerId).id])).rows[0]?.entity_id as string|undefined;
  for(let step=0;id&&step<5;step++) {
    const row=(await control.query('SELECT kind,state,merged_into FROM memory_entities WHERE id=$1',[id])).rows[0];
    if(row?.state==='active')return row.kind==='person'?id:null;
    id=row?.state==='merged'?row.merged_into:undefined;
  }
  return null;
}
/** The owner's People name (ADR-0318, ADR-0328): the name the owner chose for their own Telegram account on the People
 * page, else the name their People entry shows (Telegram's), or null when there is neither: no entry, or only the
 * automatic fallback, which holds the account's id. Nocheh names the owner by it to everyone else. */
export async function ownerPublicName(control:Pick<pg.Pool,'query'>,ownerId:string|null):Promise<string|null> {
  if(!ownerId)return null;
  const identity=telegramActor(ownerId),chosen=(await identityPeopleNames(control,[identity])).get(identity.id);
  if(chosen)return chosen;
  const entity=await ownerEntityId(control,ownerId);
  const name=entity?String((await control.query('SELECT name FROM memory_entities WHERE id=$1',[entity])).rows[0]?.name??'').trim():'';
  return !name||name===automaticName(identity)?null:name;
}
/** The owner's names, for a turn (ADR-0389): the People name (ownerPublicName) and the other names others may call the
 * owner by, so the agent reads them all as one person: each other name the owner confirmed for their People entry and
 * the @username of each of the owner's own chat accounts. Each is one short line; none repeats the People name. */
export async function ownerNames(control:Pick<pg.Pool,'query'>,policy:Pick<AssistantPolicy,'owner_id'|'owner_chat'>):Promise<{name:string|null;aliases:string[]}> {
  const name=await ownerPublicName(control,policy.owner_id),entity=await ownerEntityId(control,policy.owner_id);
  const labels=entity?(await control.query(`SELECT label FROM memory_entity_bindings WHERE entity_id=$1 AND binding_kind='mention'
    AND state='confirmed' ORDER BY created_at,id LIMIT 20`,[entity])).rows.map(row=>String(row.label??'')):[];
  const accounts=ownerAccounts(policy).map(account=>account.app+':'+account.external);
  const handles=accounts.length?(await control.query(`SELECT a.username FROM chat_accounts a JOIN chat_connections n ON n.id=a.connection_id
    WHERE n.app||':'||a.external_id=ANY($1::text[]) AND a.username IS NOT NULL ORDER BY a.id`,[accounts])).rows
    .map(row=>String(row.username)).filter(value=>/^[A-Za-z0-9_.]{1,64}$/.test(value)).map(value=>'@'+value):[];
  const seen=new Set(name?[nameKey(name)]:[]),aliases:string[]=[];
  for(const value of [...labels,...handles]) {
    const alias=value.replace(/[\p{Cc}\p{Zl}\p{Zp}\[\]"]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,100).trim(),key=nameKey(alias);
    if(!key||seen.has(key))continue;
    seen.add(key);aliases.push(alias);
    if(aliases.length===10)break;
  }
  return {name,aliases};
}
/**
 * The name memory's text gives each of these person entities in place of its participant id (ADR-0355), by entity id,
 * one for every id asked: `owner` for the owner's own entry; else the name its People entry shows, the owner's choice or
 * the Telegram name it follows; else `unnamed`, for the automatic fallback, which holds the account's id, for someone
 * else's name that reads as the owner's, and for an entry that is gone. A merged entry is named by the one it was
 * merged into. The same for every reader, since a People name is public (ADR-0274).
 */
export async function memoryPeopleNames(stores:{archive:Pick<pg.Pool,'query'>;control:Pick<pg.Pool,'query'>},ownerId:string|null,
  ids:readonly string[],words:{owner:string;unnamed:string}):Promise<Map<string,string>> {
  const wanted=[...new Set(ids)].filter(id=>/^[a-f0-9]{64}$/.test(id)),found=new Map(wanted.map(id=>[id,words.unnamed]));
  if(!wanted.length)return found;
  const entities=new Map<string,MemoryEntity>();
  let next=wanted;
  for(let step=0;step<6&&next.length;step++) {
    const rows=(await stores.control.query('SELECT id,kind,name,state,merged_into,revision FROM memory_entities WHERE id=ANY($1::text[])',[next])).rows as MemoryEntity[];
    for(const row of rows)entities.set(row.id,row);
    next=rows.filter(row=>row.state==='merged'&&row.merged_into&&!entities.has(row.merged_into)).map(row=>row.merged_into!);
  }
  const active=(id:string)=>{let entity=entities.get(id);for(let step=0;step<5&&entity?.state==='merged'&&entity.merged_into;step++)entity=entities.get(entity.merged_into);
    return entity?.state==='active'&&entity.kind==='person'?entity:null;};
  const people=new Map(wanted.flatMap(id=>{const entity=active(id);return entity?[[id,entity] as const]:[];}));
  if(!people.size)return found;
  const bindings=(await stores.control.query(`SELECT entity_id,source_object_id FROM memory_entity_bindings WHERE entity_id=ANY($1::text[])
    AND binding_kind='source_identity' AND state IN ('exact','confirmed')`,[[...new Set([...people.values()].map(entity=>entity.id))]])).rows;
  const identities=new Map(bindings.length?(await stores.archive.query('SELECT id,platform,kind,external_id FROM source_objects WHERE id=ANY($1::text[])',
    [[...new Set(bindings.map(row=>row.source_object_id as string))]])).rows.map(row=>[row.id as string,row]):[]);
  const fallbacks=new Map<string,Set<string>>();
  for(const binding of bindings) {
    const identity=identities.get(binding.source_object_id);if(!identity)continue;
    const set=fallbacks.get(binding.entity_id)??new Set<string>();set.add(automaticName(identity));fallbacks.set(binding.entity_id,set);
  }
  const owner=await ownerEntityId(stores.control,ownerId),ownerName=owner?await ownerPublicName(stores.control,ownerId):null;
  for(const [id,entity] of people) {
    if(entity.id===owner){found.set(id,words.owner);continue;}
    const name=typeof entity.name==='string'?entity.name.trim():'';
    if(!name||fallbacks.get(entity.id)?.has(name))continue;
    // Someone else's name that reads as the owner's would pass their facts off as the owner's (ADR-0348).
    if([words.owner,ownerName].some(value=>value!==null&&nameKey(value)===nameKey(name)))continue;
    found.set(id,name);
  }
  return found;
}
const entityId=(value:unknown):string=>{const id=string(value,64);if(!/^[a-f0-9]{64}$/.test(id))throw new HttpError(400,'invalid_entity_id');return id;};
export function attributedSpeaker(attribution:'direct'|'reported'|'inferred',subject:string,supplied:string|undefined,trusted:string|undefined):string|undefined {
  // A direct claim about the actual source speaker can omit a redundant speaker ID.
  // Never replace a conflicting explicit ID or infer who reported another subject.
  const speaker=supplied??(attribution==='direct'&&subject===trusted?trusted:undefined);
  if(attribution==='direct'&&(!speaker||speaker!==subject||speaker!==trusted)||
    attribution==='reported'&&(!speaker||speaker!==trusted))throw new HttpError(422,'entity_attribution_mismatch');
  return speaker;
}
const revision=(value:unknown):number=>{if(!Number.isSafeInteger(value)||Number(value)<0)throw new HttpError(400,'invalid_revision');return Number(value);};
const exact=(value:unknown,keys:string[])=>{const row=object(value);if(Object.keys(row).some(key=>!keys.includes(key)))throw new HttpError(400,'unknown_entity_field');return row;};
const participantName=(payload:unknown,fallback:string):string=>{
  try {
    const value=JSON.parse(Buffer.isBuffer(payload)?payload.toString():String(payload)),message=value.message??value.edited_message??value.channel_post??value.edited_channel_post??value;
    // A reaction update names its actor as message_reaction.user.
    const actor=message?.from??message?.sender??value.from??value.message_reaction?.user;
    if(!actor||typeof actor!=='object')return fallback;
    const part=(name:string)=>typeof actor[name]==='string'?actor[name].trim().slice(0,100):'';
    const name=[part('first_name'),part('last_name')].filter(Boolean).join(' ').trim()||part('username');
    return name.slice(0,200)||fallback;
  } catch{return fallback;}
};

const isBot=(payload:unknown):boolean=>{
  try {
    const value=JSON.parse(Buffer.isBuffer(payload)?payload.toString():String(payload)),message=value.message??value.edited_message??value.channel_post??value.edited_channel_post??value;
    return (message?.from??value.message_reaction?.user)?.is_bot===true;
  } catch{return false;}
};
/** A suggested name compared with another: case, an @ and a trailing "(…)", such as a username or
 * another spelling, never make someone or something new. */
export const nameKey=(name:string)=>name.replace(/\([^)]*\)\s*$/,'').replace(/^@/,'').trim().toLocaleLowerCase();
/** A person's name as words, to tell whether two names are one person's: compared as nameKey, with Persian and Arabic
 *  spellings folded as search folds them, and anything but a letter, mark or digit (a dot, a dash, an emoji) between words. */
export const nameWords=(name:string):string[]=>foldText(nameKey(name).normalize('NFC')).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
/**
 * How a name matches named entries (ADR-0356): `same` for the oldest entry with the same words (nameWords), else `part`
 * for the one entry with a name that is part of the name or holds all of its words: `any` of the entry's names, or
 * `every` one of them, so a name that only waits on a card never pulls others in. Two or more entries that fit match
 * none, so a shared first name is never a guess.
 */
export function nameMatch(name:string,entries:readonly {key:string;name:string}[],part:'any'|'every'|'none'='any'):{match:'same'|'part';key:string}|null {
  const words=nameWords(name);if(!words.length)return null;
  const key=words.join(' '),own=new Set(words),fits=new Map<string,boolean>();
  for(const entry of entries) {
    const other=nameWords(entry.name);if(!other.length)continue;
    if(other.join(' ')===key)return {match:'same',key:entry.key};
    if(part==='none')continue;
    const theirs=new Set(other),fit=other.every(word=>own.has(word))||words.every(word=>theirs.has(word)),before=fits.get(entry.key);
    fits.set(entry.key,before===undefined?fit:part==='every'?before&&fit:before||fit);
  }
  const found=[...fits].filter(([,fit])=>fit);
  return found.length===1?{match:'part',key:found[0]![0]}:null;
}

const projectEntityId=(projectId:string)=>digest(canonical([protocol,'project',projectId]));
/** A person or project as a memory engine participant. */
export const memoryPeerId=(entity:Pick<MemoryEntity,'kind'|'id'>):string=>`${entity.kind}_${entity.id}`;
export const evidencePeerId=(source:SourceReference):string=>`evidence_${digest(canonical(['nocheh-connected-evidence-v1',source.id])).slice(0,48)}`;

export interface FoldedName {id:string;name:string;reason:string;revision:number;source_reference:SourceReference;created_at:string|null}
/** The names folded into each waiting person or project card, oldest first. */
export async function foldedNames(control:Pick<StorePools['control'],'query'>,ids:string[]):Promise<Map<string,FoldedName[]>> {
  const names=new Map<string,FoldedName[]>();if(!ids.length)return names;
  for(const row of (await control.query(`SELECT id,name,reason,revision,source_reference,created_at,merged_into FROM memory_entity_suggestions
    WHERE merged_into=ANY($1::text[]) AND status='pending' ORDER BY created_at,id`,[ids])).rows) {
    const list=names.get(row.merged_into)??[];
    list.push({id:row.id,name:row.name,reason:row.reason,revision:Number(row.revision),source_reference:row.source_reference,
      created_at:row.created_at instanceof Date?row.created_at.toISOString():row.created_at??null});
    names.set(row.merged_into,list);
  }
  return names;
}
/** Canonical identities live in control; source evidence and inferred claims remain in their owned stores. */
/** The conversation object a source's Honcho session follows: its topic, else its chat. */
export async function conversationObject(archive:Pick<StorePools['archive'],'query'>,eventId:string):Promise<string|undefined> {
  const own=(await archive.query(`SELECT o.id,r.kind FROM source_relations r JOIN source_objects o ON o.id=r.target_id
    WHERE r.event_id=$1 AND r.kind IN ('contained_in','in_thread') ORDER BY CASE r.kind WHEN 'in_thread' THEN 0 ELSE 1 END,o.id`,[eventId])).rows;
  if(own[0]?.kind==='in_thread')return own[0].id;
  // A reaction update names no topic. Like its audience, it follows the message it
  // reacts to, so it lands in that topic's session; contradictory topics fall back to the chat.
  const topics=(await archive.query(`SELECT DISTINCT thread.target_id AS id FROM source_relations target
    JOIN source_revisions revision ON revision.object_id=target.target_id JOIN source_observations observation ON observation.revision_id=revision.id
    JOIN source_relations thread ON thread.event_id=observation.event_id AND thread.kind='in_thread'
    WHERE target.event_id=$1 AND target.kind='reaction_to'`,[eventId])).rows;
  return topics.length===1?topics[0].id:own[0]?.id;
}

/** Whether a message is its author's own typing: a new message, edit, reaction or web chat message of a person or the
 *  owner, with no forward of someone else's, no quote of someone else's message, no pin of someone else's message and
 *  no text read from a file or audio file (ownerTyped, for any author). The author's own voice, transcribed, is theirs.
 *  The owner's quote of Nocheh's own learned message (`quote_nocheh`, which NoteSourceRepository.classesFor finds through
 *  the archive's reply relation) is the owner's own words too: Nocheh's message is already learned as Nocheh's. */
const typed=(found:{facts:SourceFacts;class:EventClass}|undefined)=>{
  const f=found?.facts;
  return !!f&&(f.author==='owner'||f.author==='person')&&['message','edit','reaction','browser'].includes(f.act)&&
    (f.forward===null||f.forward==='own')&&(f.quote!=='other'||found!.class==='quote_nocheh')&&f.pinned!=='other'&&!f.file&&!f.audio;
};

export class EntityRepository {
  private readonly commands:OwnerCommands;
  constructor(readonly stores:StorePools,readonly access:SourceAccessRepository,readonly projects:ProjectRepository,
    readonly sources=new NoteSourceRepository(stores,()=>access.policy(),access)){this.commands=new OwnerCommands(stores.control);}

  private async row(id:string):Promise<MemoryEntity> {
    const row=(await this.stores.control.query('SELECT * FROM memory_entities WHERE id=$1',[entityId(id)])).rows[0];
    if(!row)throw new HttpError(404,'entity_not_found');return row;
  }
  async ensureProject(project:Project):Promise<MemoryEntity> {
    // A project has one entity, whichever path made it first: a confirmed card or this one. A name that did not change
    // rewrites nothing.
    const id=(await this.stores.control.query(`INSERT INTO memory_entities(id,kind,name,state,project_id)
      VALUES($1,'project',$2,'active',$3) ON CONFLICT(project_id) WHERE project_id IS NOT NULL DO UPDATE SET name=$2,updated_at=now()
      WHERE memory_entities.name IS DISTINCT FROM $2 RETURNING id`,[projectEntityId(project.id),project.name,project.id])).rows[0]?.id??
      (await this.stores.control.query('SELECT id FROM memory_entities WHERE project_id=$1',[project.id])).rows[0].id;
    const binding=digest(canonical([protocol,'project-binding',project.id]));
    await this.stores.control.query(`INSERT INTO memory_entity_bindings(id,entity_id,binding_kind,label,state)
      VALUES($1,$2,'project',$3,'exact') ON CONFLICT(id) DO UPDATE SET label=$3,updated_at=now()
      WHERE memory_entity_bindings.label IS DISTINCT FROM $3`,[binding,id,project.name]);
    return this.row(id);
  }
  async ensureParticipant(source:SourceReference):Promise<MemoryEntity|null> {
    await this.access.archive.verify(source);
    const found=(await this.stores.archive.query(`SELECT o.id,o.platform,o.namespace,o.kind,o.external_id,e.payload FROM source_relations r
      JOIN source_objects o ON o.id=r.target_id JOIN events e ON e.id=r.event_id
      WHERE r.event_id=$1 AND r.kind='authored_by' ORDER BY o.id LIMIT 2`,[source.id])).rows;
    return found.length===1?this.ensureIdentity(found[0]):null;
  }
  private async ensureIdentity(identity:{id:string;platform:string;kind:string;external_id:string;payload:unknown}):Promise<MemoryEntity|null> {
    const id=automaticPersonId(identity.id),binding=digest(canonical([protocol,'source-binding',identity.id]));
    const linked=(await this.stores.control.query('SELECT entity_id,state FROM memory_entity_bindings WHERE id=$1',[binding])).rows[0];
    const known=participantName(identity.payload,''),name=known||automaticName(identity);
    // Only an untouched exact platform identity follows platform display names, and only to a name
    // the update supplies, and an unchanged name rewrites nothing. Owner renames and confirmed or moved bindings retain their
    // chosen identity.
    if(!linked||linked.entity_id===id&&linked.state==='exact')await this.stores.control.query(`INSERT INTO memory_entities(id,kind,name,state)
      VALUES($1,'person',$2,'active') ON CONFLICT(id) DO UPDATE SET name=$2,updated_at=now()
      WHERE $4::boolean AND memory_entities.name IS DISTINCT FROM $2 AND memory_entities.revision=1 AND memory_entities.state='active' AND NOT EXISTS
        (SELECT 1 FROM memory_entity_bindings WHERE id=$3 AND (state<>'exact' OR entity_id<>$1))`,[id,name,binding,!!known]);
    if(!linked)await this.stores.control.query(`INSERT INTO memory_entity_bindings(id,entity_id,binding_kind,source_object_id,label,state)
      VALUES($1,$2,'source_identity',$3,$4,'exact') ON CONFLICT(id) DO NOTHING`,[binding,id,identity.id,name]);
    const current=(await this.stores.control.query(`SELECT e.* FROM memory_entity_bindings b JOIN memory_entities e ON e.id=b.entity_id
      WHERE b.id=$1 AND b.state IN ('exact','confirmed') AND e.state='active'`,[binding])).rows[0];
    return current??null;
  }
  /** Name a person Nocheh knows only from an imported export by the name Telegram gave for that account (ADR-0351), as
   *  a live message would: only an untouched exact platform identity still named by its automatic name takes it. */
  async nameIdentity(identity:{id:string;platform:string;kind:string;external_id:string},name:string):Promise<boolean> {
    const id=automaticPersonId(identity.id),binding=digest(canonical([protocol,'source-binding',identity.id])),value=name.trim().slice(0,200);
    if(!value)return false;
    return !!(await this.stores.control.query(`UPDATE memory_entities SET name=$2,updated_at=now() WHERE id=$1 AND name=$4 AND revision=1
      AND state='active' AND NOT EXISTS (SELECT 1 FROM memory_entity_bindings WHERE id=$3 AND (state<>'exact' OR entity_id<>$1))`,
      [id,value,binding,automaticName(identity)])).rowCount;
  }
  /** The person Nocheh keeps for a Telegram account, from the newest message the account wrote; null when it wrote none. */
  private async telegramPerson(externalId:string):Promise<MemoryEntity|null> {
    const found=(await this.stores.archive.query(`SELECT o.id,o.platform,o.namespace,o.kind,o.external_id,e.payload FROM source_objects o
      JOIN source_relations r ON r.target_id=o.id AND r.kind='authored_by' JOIN events e ON e.id=r.event_id
      WHERE o.platform='telegram' AND o.namespace='bot-api' AND o.kind='actor' AND o.external_id=$1 ORDER BY e.capture_sequence DESC LIMIT 1`,[externalId])).rows[0];
    return found?this.ensureIdentity(found):null;
  }
  /** The people a text names by @username (ADR-0349): a person's Telegram account Nocheh knows by that username, the
   *  owner's and members' included, newest seen first when two ever had it. A bot, and an account that never wrote, names
   *  no one. */
  async namedPeople(text:string):Promise<NamedPerson[]> {
    const wanted=mentionedUsernames(text);if(!wanted.length)return [];
    const accounts=(await this.stores.control.query(`SELECT DISTINCT ON (lower(a.username)) lower(a.username) AS username,a.external_id FROM chat_accounts a
      JOIN chat_connections n ON n.id=a.connection_id WHERE n.app='telegram' AND a.team='' AND a.kind='human' AND lower(a.username)=ANY($1::text[])
      ORDER BY lower(a.username),a.checked_at DESC NULLS LAST,a.first_seen_at DESC,a.id`,[wanted])).rows;
    const named:NamedPerson[]=[];
    for(const account of accounts) {
      const person=await this.telegramPerson(String(account.external_id));
      if(person)named.push({username:String(account.username),id:person.id,name:person.name});
    }
    return named;
  }
  /** The owner's own Telegram account and the other authors of the evidence are known people, and so is anyone the
   * message (`text`) names by a known @username, so learning links them by ID instead of asking the owner to remember
   * them again. */
  async knownPeople(references:SourceReference[],speaker:MemoryEntity|null,text=''):Promise<KnownPeople> {
    const ownerId=this.access.policy().owner_id;
    const owner=ownerId?await this.telegramPerson(ownerId):null;
    // A message an assistant wrote names the bot, which is not a person to remember.
    const authors=(await this.stores.archive.query(`SELECT DISTINCT ON (o.id) o.id,o.platform,o.namespace,o.kind,o.external_id,e.payload FROM source_relations r
      JOIN source_objects o ON o.id=r.target_id JOIN events e ON e.id=r.event_id
      WHERE r.event_id=ANY($1::text[]) AND r.kind='authored_by' AND o.kind='actor' ORDER BY o.id,e.capture_sequence DESC LIMIT 31`,[references.map(ref=>ref.id)])).rows;
    const participants:MemoryEntity[]=[],seen=new Set([owner?.id,speaker?.id]);
    // An export names Nocheh's own bot by its account alone, with no bot mark, so its account is told by id (ADR-0385).
    const own=new Set(authors.some(identity=>identity.namespace==='bot-api')?await nochehTelegramAccounts(this.stores.control):[]);
    for(const identity of authors.slice(0,30)) {
      if(isBot(identity.payload)||identity.platform==='telegram'&&identity.namespace==='bot-api'&&own.has(String(identity.external_id)))continue;
      const entity=await this.ensureIdentity(identity);
      if(entity&&!seen.has(entity.id)){seen.add(entity.id);participants.push(entity);}
    }
    // Left out when no one is named, so a message with no known @username asks what it asked before.
    const usernames=await this.namedPeople(text);
    return {owner,participants,...usernames.length?{usernames}:{}};
  }
  async context(source:SourceReference,knownProjects:Project[],text=''):Promise<EntityContext> {
    const speaker=await this.ensureParticipant(source),space=await this.access.space(source),effective=space?await this.projects.effective(space):null;
    const project=effective?.project?.state==='active'?await this.ensureProject(effective.project):null;
    const mentionedProjects=[];
    for(const candidate of knownProjects)if(candidate.state==='active'&&candidate.id!==project?.project_id)mentionedProjects.push(await this.ensureProject(candidate));
    const mentionedPeople:MemoryEntity[]=[],corpus=text.toLocaleLowerCase();
    if(corpus&&space) {
      const candidates=(await this.list(this.access.principal(space),{kind:'person'})).entities;
      for(const entity of candidates)if(entity.id!==speaker?.id) {
        const aliases=(await this.stores.control.query(`SELECT mention_key FROM memory_entity_bindings
          WHERE entity_id=$1 AND binding_kind='mention' AND state='confirmed' ORDER BY id LIMIT 21`,[entity.id])).rows;
        if(aliases.length<=20&&aliases.some(row=>corpus.includes(String(row.mention_key))))mentionedPeople.push(entity);
      }
    }
    const conversation=await conversationObject(this.stores.archive,source.id);
    return {speaker,project,mentioned_projects:mentionedProjects,mentioned_people:mentionedPeople,
      session_id:digest(canonical([protocol,'conversation',conversation??space??source.id]))};
  }
  async suggest(kind:'person'|'project'|'binding',name:string,source:SourceReference,reason:string,candidate?:string,sameAs?:string) {
    const clean=string(name,200).trim();if(!clean)throw new HttpError(400,'invalid_entity_name');
    // One question per name: later evidence for the same suggestion, pending or already
    // decided, never adds another card. The first evidence stays as its example.
    const id=digest(canonical([protocol,'suggestion',kind,clean.toLocaleLowerCase(),candidate??null]));
    if(kind==='binding') {
      await this.stores.control.query(`INSERT INTO memory_entity_suggestions(id,kind,name,candidate_entity_id,source_reference,reason)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,[id,kind,clean,candidate??null,source,reason]);
      return (await this.stores.control.query('SELECT * FROM memory_entity_suggestions WHERE id=$1',[id])).rows[0];
    }
    // Another name for a person or project already waiting joins that card, so one answer covers every name.
    // The card stays locked until the name is saved, so an answer or a fold cannot land in between.
    return this.transaction(async db=>{
      const known=(await db.query('SELECT * FROM memory_entity_suggestions WHERE id=$1',[id])).rows[0];if(known)return known;
      const into=await this.waitingCard(db,kind,clean,id,candidate??null,sameAs);
      const added=(await db.query(`INSERT INTO memory_entity_suggestions(id,kind,name,candidate_entity_id,source_reference,reason,merged_into)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING RETURNING merged_into`,[id,kind,clean,candidate??null,source,reason,into])).rows[0];
      if(added?.merged_into)await db.query('UPDATE memory_entity_suggestions SET revision=revision+1,updated_at=now() WHERE id=$1',[added.merged_into]);
      return (await db.query('SELECT * FROM memory_entity_suggestions WHERE id=$1',[id])).rows[0];
    });
  }
  /** The waiting card a new name joins, locked: the card learning named, else the oldest card with the same name
   * (nameMatch), else, for a person, the one card holding part of the name or all of it. Both must be the same kind and
   * point at the same known entity. A card answered or folded meanwhile is followed to where it went, or the name waits
   * as its own card. */
  private async waitingCard(db:import('pg').PoolClient,kind:'person'|'project',name:string,id:string,candidate:string|null,sameAs?:string):Promise<string|null> {
    for(let attempt=0;attempt<3;attempt++) {
      const named=sameAs?(await db.query(`SELECT coalesce(merged_into,id) AS card FROM memory_entity_suggestions
        WHERE id=$1 AND kind=$2 AND status='pending' AND candidate_entity_id IS NOT DISTINCT FROM $3`,[sameAs,kind,candidate])).rows[0]:undefined;
      // Every waiting name of the kind, folded ones too, stands for its card.
      const names=named?[]:(await db.query(`SELECT coalesce(merged_into,id) AS key,name FROM memory_entity_suggestions
        WHERE kind=$1 AND status='pending' AND id<>$2 AND candidate_entity_id IS NOT DISTINCT FROM $3 ORDER BY created_at,id`,[kind,id,candidate])).rows;
      const matched=named?.card??nameMatch(name,names,kind==='person'?'every':'none')?.key;
      if(!matched)return null;
      const card=(await db.query(`SELECT id FROM memory_entity_suggestions WHERE id=$1 AND kind=$2 AND status='pending' AND merged_into IS NULL
        AND candidate_entity_id IS NOT DISTINCT FROM $3 FOR UPDATE`,[matched,kind,candidate])).rows[0];
      if(card)return card.id;
    }
    return null;
  }
  private async transaction<T>(change:(db:import('pg').PoolClient)=>Promise<T>):Promise<T> {
    const db=await this.stores.control.connect();
    try{await db.query('BEGIN');const result=await change(db);await db.query('COMMIT');return result;}
    catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  /** The owner says a waiting card is the same person or project as another waiting card. Its names, and
   * any already folded into it, then wait on that card. Nothing is remembered or linked until the owner
   * answers that card, so this changes no memory and starts no memory refresh. */
  async fold(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['target_id','expected_revision','operation_id']),source=entityId(id),target=entityId(body.target_id),expected=revision(body.expected_revision);
    if(source===target)throw new HttpError(400,'entity_suggestion_fold_self');
    return this.transaction(async db=>{
      // Cards are locked before the names folded into them, as decide and split do, so these never deadlock.
      const rows=(await db.query('SELECT * FROM memory_entity_suggestions WHERE id=ANY($1::text[]) ORDER BY merged_into IS NOT NULL,id FOR UPDATE',[[source,target]])).rows;
      const from=rows.find(row=>row.id===source),to=rows.find(row=>row.id===target);
      if(!from||!to)throw new HttpError(404,'entity_suggestion_not_found');
      if(from.merged_into===target&&from.status==='pending')return {id:source,merged_into:target,revision:from.revision};
      if(from.revision!==expected)throw new HttpError(409,'entity_suggestion_conflict');
      if(from.status!=='pending'||to.status!=='pending'||from.merged_into||to.merged_into||from.kind!==to.kind||from.kind==='binding')
        throw new HttpError(409,'entity_suggestion_fold_invalid');
      await db.query("UPDATE memory_entity_suggestions SET merged_into=$2,revision=revision+1,updated_at=now() WHERE merged_into=$1 OR id=$1",[source,target]);
      await db.query('UPDATE memory_entity_suggestions SET revision=revision+1,updated_at=now() WHERE id=$1',[target]);
      return {id:source,merged_into:target,revision:expected+1};
    });
  }
  /** The owner takes a folded name back out: it waits as its own card again. */
  async split(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['expected_revision','operation_id']),source=entityId(id),expected=revision(body.expected_revision);
    return this.transaction(async db=>{
      const card=(await db.query('SELECT merged_into FROM memory_entity_suggestions WHERE id=$1',[source])).rows[0];
      if(!card)throw new HttpError(404,'entity_suggestion_not_found');
      // The card is locked before its folded name, as decide and fold do, so these never deadlock.
      if(card.merged_into)await db.query('SELECT 1 FROM memory_entity_suggestions WHERE id=$1 FOR UPDATE',[card.merged_into]);
      const row=(await db.query('SELECT * FROM memory_entity_suggestions WHERE id=$1 FOR UPDATE',[source])).rows[0];
      if(!row.merged_into&&row.status==='pending'&&row.revision===expected+1)return {id:source,merged_into:null,revision:row.revision};
      if(row.revision!==expected||row.merged_into!==card.merged_into)throw new HttpError(409,'entity_suggestion_conflict');
      if(!row.merged_into||row.status!=='pending')throw new HttpError(409,'entity_suggestion_split_invalid');
      await db.query('UPDATE memory_entity_suggestions SET revision=revision+1,updated_at=now() WHERE id=$1',[row.merged_into]);
      await db.query('UPDATE memory_entity_suggestions SET merged_into=NULL,revision=revision+1,updated_at=now() WHERE id=$1',[source]);
      return {id:source,merged_into:null,revision:expected+1};
    });
  }
  /** Names folded into each card, oldest first. */
  folded(ids:string[]){return foldedNames(this.stores.control,ids);}
  /** Person and project cards still waiting, newest first, with the names folded into them. A learning turn
   * sees only cards, and folded names, whose evidence its conversation may both read and learn from. Cards
   * are read page by page until `limit` such cards are found, so other chats' cards never crowd them out;
   * `partial` says only that this conversation has more. At most `scan` cards are checked per turn. */
  async waiting(principal:Reader,binding:GuardBinding,limit=20,scan=500):Promise<{waiting:WaitingSuggestion[];partial:boolean}> {
    // A card whose evidence is gone or changed is left out rather than stopping the turn's learning.
    const allowed=async(reference:SourceReference)=>{
      try{return await this.access.canLearn(reference,binding)&&await this.access.canRead(principal,reference,binding);}
      catch(error){if(error instanceof HttpError&&['source_not_found','source_reference_conflict','invalid_source_reference'].includes(error.code))return false;throw error;}
    };
    const cards:WaitingSuggestion[]=[];let after:{cursor_at:string;id:string}|null=null,checked=0;
    while(checked<scan) {
      const rows:{id:string;kind:'person'|'project';name:string;source_reference:SourceReference;cursor_at:string}[]=(await this.stores.control.query(`SELECT id,kind,name,source_reference,created_at::text AS cursor_at FROM memory_entity_suggestions
        WHERE status='pending' AND merged_into IS NULL AND kind IN ('person','project') AND ($1::timestamptz IS NULL OR (created_at,id)<($1,$2))
        ORDER BY created_at DESC,id DESC LIMIT 100`,[after?.cursor_at??null,after?.id??''])).rows;
      if(!rows.length)break;
      const folded=await this.folded(rows.map(row=>row.id));
      for(const row of rows) {
        checked++;after={cursor_at:row.cursor_at,id:row.id};
        if(!await allowed(row.source_reference))continue;
        if(cards.length===limit)return {waiting:cards,partial:true};
        const also=[];for(const name of folded.get(row.id)??[])if(await allowed(name.source_reference))also.push(name.name);
        cards.push({id:row.id,kind:row.kind,name:row.name,also_called:also.slice(0,10)});
      }
      if(rows.length<100)break;
    }
    return {waiting:cards,partial:false};
  }
  /** Names the owner confirmed for each project, so a message that uses only one of them still finds it. */
  async projectAliases(projectIds:string[]):Promise<Map<string,string[]>> {
    const aliases=new Map<string,string[]>();if(!projectIds.length)return aliases;
    for(const row of (await this.stores.control.query(`SELECT e.project_id,b.mention_key FROM memory_entity_bindings b JOIN memory_entities e ON e.id=b.entity_id
      WHERE e.kind='project' AND e.state='active' AND e.project_id=ANY($1::text[]) AND b.binding_kind='mention' AND b.state='confirmed' ORDER BY b.id LIMIT 1000`,[projectIds])).rows) {
      const list=aliases.get(row.project_id)??[];list.push(String(row.mention_key));aliases.set(row.project_id,list);
    }
    return aliases;
  }
  async decide(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['decision','entity_id','expected_revision','operation_id']),decision=String(body.decision);
    if(!['confirm','reject'].includes(decision))throw new HttpError(400,'invalid_entity_decision');
    const expected=revision(body.expected_revision),suggestionId=entityId(id),target=body.entity_id===undefined?null:entityId(body.entity_id);
    const operationId=string(body.operation_id,200),options:{notes:NotesKept;holdsMemory:false}={notes:'all',holdsMemory:false};
    return this.commands.run(principal,operationId,{kind:'entity_suggestion',suggestionId,decision,target,expected},async db=>{
      const suggestion=(await db.query('SELECT * FROM memory_entity_suggestions WHERE id=$1 FOR UPDATE',[suggestionId])).rows[0];
      if(!suggestion)throw new HttpError(404,'entity_suggestion_not_found');
      if(suggestion.revision!==expected)throw new HttpError(409,'entity_suggestion_conflict');
      // A folded name is answered on its card; the answer covers every name folded into it.
      if(suggestion.merged_into)throw new HttpError(409,'entity_suggestion_folded');
      const folded=(await db.query("SELECT * FROM memory_entity_suggestions WHERE merged_into=$1 AND status='pending' ORDER BY created_at,id FOR UPDATE",[suggestionId])).rows;
      let entity:MemoryEntity|null=null;
      if(decision==='confirm') {
        if(target) {
          entity=(await db.query('SELECT * FROM memory_entities WHERE id=$1',[target])).rows[0]??null;
          if(!entity||entity.state!=='active')throw new HttpError(409,'active_entity_required');
          if(suggestion.kind!=='binding'&&entity.kind!==suggestion.kind)throw new HttpError(409,'entity_kind_mismatch');
        }
        else {
          if(suggestion.kind==='binding')throw new HttpError(400,'entity_target_required');
          const kind=suggestion.kind as EntityKind,projectId=kind==='project'?digest(canonical([protocol,'suggested-project',suggestion.id])):null;
          // A project's entity has the same ID however it was made, so later learning reuses this one.
          const created=projectId?projectEntityId(projectId):digest(canonical([protocol,kind,'confirmed',suggestion.id]));
          if(projectId)await db.query(`INSERT INTO projects(id,name,description,state,revision) VALUES($1,$2,$3,'active',1) ON CONFLICT(id) DO NOTHING`,
            [projectId,suggestion.name,'Confirmed from a Nocheh entity suggestion.']);
          await db.query(`INSERT INTO memory_entities(id,kind,name,state,project_id) VALUES($1,$2,$3,'active',$4)`,
            [created,kind,suggestion.name,projectId]);
          entity=(await db.query('SELECT * FROM memory_entities WHERE id=$1',[created])).rows[0];
        }
        if(entity) {
          const authored=suggestion.kind==='binding'?(await this.stores.archive.query(`SELECT target_id FROM source_relations
            WHERE event_id=$1 AND kind='authored_by' ORDER BY target_id LIMIT 2`,[suggestion.source_reference.id])).rows:[];
          if(authored.length===1) {
            const binding=digest(canonical([protocol,'confirmed-source',authored[0].target_id]));
            // Moving a sender from one person to another can stop a group seeing the first: only the owner's chat keeps
            // its Hermes notes then (ADR-0292). `run` reads the options after this change.
            const before=(await db.query('SELECT entity_id FROM memory_entity_bindings WHERE id=$1',[binding])).rows[0];
            if(before&&before.entity_id!==entity.id)options.notes='owner';
            await db.query(`INSERT INTO memory_entity_bindings(id,entity_id,binding_kind,source_object_id,label,state)
              VALUES($1,$2,'source_identity',$3,$4,'confirmed') ON CONFLICT(id) DO UPDATE SET entity_id=$2,state='confirmed',revision=memory_entity_bindings.revision+1,updated_at=now()`,
              [binding,entity.id,authored[0].target_id,suggestion.name]);
          } else {
            // Every name shown on the card, exactly as shown, finds this entity later.
            const mentions=new Map<string,string>();
            for(const named of [suggestion,...folded]){const mention=String(named.name).trim().toLocaleLowerCase();if(mention&&!mentions.has(mention))mentions.set(mention,named.name);}
            for(const [mention,label] of mentions) {
              const binding=digest(canonical([protocol,'confirmed-mention',entity.id,mention]));
              await db.query(`INSERT INTO memory_entity_bindings(id,entity_id,binding_kind,mention_key,label,state)
                VALUES($1,$2,'mention',$3,$4,'confirmed') ON CONFLICT(id) DO UPDATE SET state='confirmed',revision=memory_entity_bindings.revision+1,updated_at=now()`,
                [binding,entity.id,mention,label]);
            }
          }
        }
      }
      const status=decision==='confirm'?'confirmed':'rejected';
      await db.query('UPDATE memory_entity_suggestions SET status=$2,revision=revision+1,updated_at=now() WHERE id=$1 OR merged_into=$1 AND status=\'pending\'',
        [suggestionId,status]);
      return {id:suggestionId,status,entity,...(folded.length?{folded:folded.map(row=>row.id)}:{})};
      // An answer only adds an active entity, project and bindings: no written receipt becomes invalid (ADR-0223).
    },options);
  }
  async merge(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['target_id','expected_revision','operation_id']),source=entityId(id),target=entityId(body.target_id),expected=revision(body.expected_revision);
    if(source===target)throw new HttpError(400,'entity_merge_self');
    return this.commands.run(principal,string(body.operation_id,200),{kind:'entity_merge',source,target,expected},async db=>{
      const from=(await db.query('SELECT * FROM memory_entities WHERE id=$1 FOR UPDATE',[source])).rows[0],to=(await db.query('SELECT * FROM memory_entities WHERE id=$1',[target])).rows[0];
      if(!from||!to)throw new HttpError(404,'entity_not_found');if(from.revision!==expected)throw new HttpError(409,'entity_revision_conflict');
      if(from.kind!==to.kind||from.state!=='active'||to.state!=='active')throw new HttpError(409,'entity_merge_invalid');
      await db.query(`INSERT INTO memory_entity_binding_moves(id,binding_id,from_entity_id,to_entity_id,merge_revision)
        SELECT encode(sha256(convert_to('nocheh-binding-move-v1:'||id||':'||$1||':'||$3::text,'UTF8')),'hex'),id,$1,$2,$3::int
        FROM memory_entity_bindings WHERE entity_id=$1`,[source,target,expected+1]);
      await db.query('UPDATE memory_entity_bindings SET entity_id=$2,revision=revision+1,updated_at=now() WHERE entity_id=$1',[source,target]);
      await db.query("UPDATE memory_entities SET state='merged',merged_into=$2,revision=revision+1,updated_at=now() WHERE id=$1",[source,target]);
      return {id:source,state:'merged',merged_into:target,revision:expected+1};
    },{notes:'all'});
  }
  async rename(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['name','expected_revision','operation_id']),target=entityId(id),expected=revision(body.expected_revision),name=string(body.name,200).trim();
    if(!name)throw new HttpError(400,'invalid_entity_name');
    return this.commands.run(principal,string(body.operation_id,200),{kind:'entity_rename',target,expected,name},async db=>{
      const row=(await db.query('SELECT * FROM memory_entities WHERE id=$1 FOR UPDATE',[target])).rows[0];
      if(!row)throw new HttpError(404,'entity_not_found');if(row.revision!==expected)throw new HttpError(409,'entity_revision_conflict');
      if(row.kind!=='person'||row.state!=='active')throw new HttpError(409,'entity_rename_invalid');
      await db.query('UPDATE memory_entities SET name=$2,revision=revision+1,updated_at=now() WHERE id=$1',[target,name]);
      return {id:target,name,revision:expected+1};
      // A new name keeps the entity active: no written receipt becomes invalid (ADR-0223).
    },{notes:'all',holdsMemory:false});
  }
  /**
   * The owner's private note about a person (ADR-0274): only the owner writes or reads it, and nothing sends it to the
   * memory engine, a group or a member. An empty note clears it. `expected_revision` is the note's, 0 before the first.
   */
  async note(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['note','expected_revision','operation_id']),target=entityId(id),expected=revision(body.expected_revision),note=string(body.note,4000).trim();
    return this.commands.run(principal,string(body.operation_id,200),{kind:'entity_note',target,expected,note:digest(note)},async db=>{
      const entity=(await db.query('SELECT kind,state FROM memory_entities WHERE id=$1 FOR UPDATE',[target])).rows[0];
      if(!entity)throw new HttpError(404,'entity_not_found');
      if(entity.kind!=='person'||entity.state!=='active')throw new HttpError(409,'entity_note_invalid');
      const current=Number((await db.query('SELECT revision FROM memory_entity_notes WHERE entity_id=$1 FOR UPDATE',[target])).rows[0]?.revision??0);
      if(current!==expected)throw new HttpError(409,'entity_note_conflict');
      await db.query(`INSERT INTO memory_entity_notes(entity_id,note) VALUES($1,$2)
        ON CONFLICT(entity_id) DO UPDATE SET note=$2,revision=memory_entity_notes.revision+1,updated_at=now()`,[target,note]);
      // The result is kept with the command, so it holds no note text.
      return {id:target,revision:expected+1};
      // Nothing the memory engine or any other reader holds changes, so the epoch stays and no refresh is asked.
    },{holdsMemory:false,epoch:false});
  }
  /**
   * The owner's private notes about these people, by entity id, for the owner only (ADR-0274): the dashboard, or the
   * owner's own chats and jobs (no scope, not bound to a member). A cleared note reads as empty.
   */
  async ownerNotes(principal:Reader,ids:readonly string[]):Promise<Map<string,{note:string;revision:number}>> {
    if(!principal.admin&&(principal.scope!==null||boundReader(principal)!==null))throw new HttpError(403,'owner_required');const found=new Map<string,{note:string;revision:number}>();
    if(!ids.length)return found;
    for(const row of (await this.stores.control.query("SELECT entity_id,note,revision FROM memory_entity_notes WHERE entity_id=ANY($1::text[])",[[...new Set(ids)]])).rows)
      found.set(row.entity_id,{note:row.note,revision:Number(row.revision)});
    return found;
  }
  async unmerge(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['expected_revision','operation_id']),source=entityId(id),expected=revision(body.expected_revision);
    return this.commands.run(principal,string(body.operation_id,200),{kind:'entity_unmerge',source,expected},async db=>{
      const row=(await db.query('SELECT * FROM memory_entities WHERE id=$1 FOR UPDATE',[source])).rows[0];
      if(!row)throw new HttpError(404,'entity_not_found');if(row.revision!==expected||row.state!=='merged')throw new HttpError(409,'entity_revision_conflict');
      await db.query(`UPDATE memory_entity_bindings b SET entity_id=m.from_entity_id,revision=b.revision+1,updated_at=now()
        FROM memory_entity_binding_moves m WHERE m.binding_id=b.id AND m.from_entity_id=$1 AND m.merge_revision=$2 AND NOT m.undone`,[source,expected]);
      await db.query('UPDATE memory_entity_binding_moves SET undone=true WHERE from_entity_id=$1 AND merge_revision=$2 AND NOT undone',[source,expected]);
      await db.query("UPDATE memory_entities SET state='active',merged_into=NULL,revision=revision+1,updated_at=now() WHERE id=$1",[source]);
      return {id:source,state:'active',revision:expected+1};
    // Bindings moving back can stop a group seeing the person it saw through them: only the owner's chat keeps its notes.
    },{notes:'owner'});
  }
  /** `target` names the claim to write when it is not the subject's one claim under this predicate (ADR-0366). */
  async publishClaim(input:EntityClaimInput,binding:unknown,operation:string,author:'honcho'|'owner'='honcho',target?:string) {
    const subject=await this.row(input.subject_id);if(subject.state!=='active')throw new HttpError(409,'entity_not_active');
    if(input.object_entity_id)await this.row(input.object_entity_id);if(input.speaker_entity_id)await this.row(input.speaker_entity_id);
    if(!input.evidence.length||input.evidence.length>30)throw new HttpError(422,'entity_claim_evidence_required');
    const predicate=string(input.predicate,100),content=string(input.content,8000).trim();if(!predicate||!content)throw new HttpError(422,'invalid_entity_claim');
    if(!!input.object_entity_id!==!!input.relationship_kind)throw new HttpError(422,'invalid_entity_relationship');
    const claim=target??digest(canonical([protocol,subject.id,predicate,input.object_entity_id??null])),db=await this.stores.derived.connect();
    try {await db.query('BEGIN');const current=(await db.query('SELECT active_revision FROM entity_claims WHERE id=$1 FOR UPDATE',[claim])).rows[0];
      if(current) {
        const prior=(await db.query('SELECT * FROM entity_claim_versions WHERE claim_id=$1 AND revision=$2',[claim,current.active_revision])).rows[0];
        if(prior?.author==='owner'&&author!=='owner') {
          await db.query('COMMIT');return {id:claim,revision:Number(current.active_revision)};
        }
        // The same words again, from another message of a chat that already reads the claim, are no new revision while what
        // the claim rests on is still there (ADR-0368, ADR-0379): a busy project's participation claim would otherwise gain
        // a revision with every message, or with every move between the project's groups.
        if(prior&&!prior.retired&&prior.content===content&&prior.relationship_kind===(input.relationship_kind??null)&&prior.attribution===input.attribution&&
          prior.speaker_entity_id===(input.speaker_entity_id??null)&&prior.uncertainty===input.uncertainty&&(canonical(prior.evidence)===canonical(input.evidence)||
          author!=='owner'&&await this.restsAlike(prior.evidence,input.evidence))) {
          await db.query('COMMIT');return {id:claim,revision:Number(current.active_revision)};
        }
      }
      const next=Number(current?.active_revision??0)+1,op=digest(canonical([operation,claim,next,input]));
      // A predicate is empty only when every message it was learned from was removed for good as off the record (ADR-0456).
      await db.query(`INSERT INTO entity_claims(id,subject_entity_id,predicate,object_entity_id) VALUES($1,$2,$3,$4)
        ON CONFLICT(id) DO UPDATE SET predicate=EXCLUDED.predicate WHERE entity_claims.predicate=''`,[claim,subject.id,predicate,input.object_entity_id??null]);
      await db.query(`INSERT INTO entity_claim_versions(operation_id,claim_id,revision,expected_revision,content,relationship_kind,attribution,speaker_entity_id,
        uncertainty,author,evidence,dependencies,input_binding) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'[]',$12)`,
        [op,claim,next,current?.active_revision??null,content,input.relationship_kind??null,input.attribution,input.speaker_entity_id??null,input.uncertainty,author,JSON.stringify(input.evidence),binding]);
      await db.query('UPDATE entity_claims SET active_revision=$2 WHERE id=$1',[claim,next]);await db.query('COMMIT');return {id:claim,revision:next};
    } catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
  }
  /**
   * How a direct claim reads once code has checked what it cites (ADR-0257), from the originals and never from the model:
   * direct only when the speaker typed every message it cites and sent no forward, file or quote in the batch (the
   * owner's quote of Nocheh's own learned message counts as typed); inferred when it cites anyone else's message;
   * otherwise reported by the speaker, as something the speaker passed on. The owner's pin of Nocheh's own learned
   * message passes nothing on, since Nocheh's message is learned as Nocheh's, but a claim citing it is never direct. Nor
   * does a pin or quote whose words were cut from everything learned (NoteSourceRepository.carried): Nocheh's card,
   * notice or reminder, or Nocheh's own account's message the archive does not hold as Nocheh's (not archived yet, or a
   * forward of one); a claim citing one is never direct. Another bot's message is someone else's, passed on.
   */
  private async spoken(context:PreparedLearningContext):Promise<(cited:readonly SourceReference[])=>'direct'|'reported'|'inferred'> {
    const batch=context.observations.map(item=>item.source.id),ids=[...new Set([context.source.id,...batch,...context.evidence.map(item=>item.reference.id)])];
    const [classes,authors,carried]=await Promise.all([this.sources.classesFor(ids),this.stores.archive.query(`SELECT event_id,array_agg(DISTINCT target_id) AS targets
      FROM source_relations WHERE event_id=ANY($1::text[]) AND kind='authored_by' GROUP BY event_id`,[ids]),this.sources.carried(batch)]);
    // The speaker is who the archive proved wrote the source, as the trusted speaker is; a message with no single author is no one's.
    const author=new Map<string,string|null>(authors.rows.map(row=>[String(row.event_id),row.targets.length===1?String(row.targets[0]):null]));
    const speaker=author.get(context.source.id)??null,theirs=(id:string)=>speaker!==null&&author.get(id)===speaker;
    const nochehOwn=(id:string)=>{
      const found=classes.get(id),cut=carried.get(id);
      return ['pinned_nocheh','quote_nocheh'].includes(found?.class??'')||!!found&&!!cut&&(found.facts.pinned!==null&&!!cut.pinned||found.class==='quote'&&(cut.quote||cut.pinned_quote));
    };
    const passedOn=batch.some(id=>theirs(id)&&!typed(classes.get(id))&&!nochehOwn(id));
    return cited=>!passedOn&&cited.every(ref=>theirs(ref.id)&&typed(classes.get(ref.id)))?'direct':cited.some(ref=>!theirs(ref.id))?'inferred':'reported';
  }
  /** Whether a suggested person's name is an account Nocheh already knows: any account's @username, which names one
   *  account only, or the display name of Nocheh's own account in a chat app or of the owner's. Compared as nameKey. An
   *  @username anywhere in the name, such as "Sam (@sam_k)", names that account too (ADR-0356). */
  private async knownAccount(name:string):Promise<boolean> {
    const key=nameKey(name),handles=mentionedUsernames(name);if(!key&&!handles.length)return false;
    const rows=(await this.stores.control.query(`SELECT a.display_name,a.username FROM chat_accounts a JOIN chat_connections n ON n.id=a.connection_id
      WHERE lower(a.username)=ANY($1::text[]) OR a.external_id=n.bot_user_id OR n.app||':'||a.external_id=ANY($2::text[])`,
      [[key,...handles],ownerAccounts(this.access.policy()).map(account=>account.app+':'+account.external)])).rows;
    return rows.some(row=>[row.display_name,row.username].some(value=>typeof value==='string'&&nameKey(value)===key)||
      typeof row.username==='string'&&handles.includes(row.username.toLowerCase()));
  }
  /** Every name of a person in People: the People name and each other name the owner confirmed for them. */
  private async peopleNames():Promise<{key:string;name:string}[]> {
    return (await this.stores.control.query(`SELECT id AS key,name FROM memory_entities WHERE kind='person' AND state='active'
      UNION ALL SELECT b.entity_id,b.label FROM memory_entity_bindings b JOIN memory_entities e ON e.id=b.entity_id
        WHERE e.kind='person' AND e.state='active' AND b.binding_kind='mention' AND b.state='confirmed'`)).rows;
  }
  async publishDiscoveries(context:PreparedLearningContext,input:unknown,operation:string) {
    // Contexts saved before known people were added carry neither field.
    const value=object(input),known:Pick<MemoryEntity,'id'|'kind'|'name'>[]=[context.entities.speaker,context.entities.project,...context.entities.mentioned_projects,
      ...context.entities.mentioned_people,context.entities.owner,...(context.entities.participants??[])].filter((item):item is MemoryEntity=>!!item);
    // People the message names by @username (ADR-0349); contexts saved before carry none.
    for(const person of context.entities.usernames??[])known.push({id:person.id,kind:'person',name:person.name});
    const knownNames={person:new Set(known.filter(item=>item.kind==='person').map(item=>nameKey(item.name))),
      project:new Set(known.filter(item=>item.kind==='project').map(item=>nameKey(item.name)))};
    // A card the turn was shown as waiting; contexts saved before waiting cards were added carry none.
    const waiting=new Map(((context.entities as WaitingCards).waiting??[]).map(card=>[card.id,card.kind]));
    const knownIds=new Set(known.map(item=>item.id)),evidence=new Map(context.evidence.map(item=>[item.reference.id,item.reference])),published=[],suggestions=[],rejected:LearningRejection[]=[];
    // One invalid model item is dropped and recorded; valid items from the same result are kept.
    const checked=<T>(section:LearningRejection['section'],check:()=>T):T|undefined=>{
      try{return check();}catch(error){if(!(error instanceof HttpError))throw error;rejected.push({section,code:error.code});return undefined;}
    };
    let people:{key:string;name:string}[]|undefined;
    for(const raw of resultItems(value.entity_suggestions,12,'entity_suggestions',rejected)) {
      const suggestion=checked('entity_suggestions',()=>{
        const row=exact(withoutNulls(raw),['kind','name','candidate_id','same_as','reason','evidence_ids']);
        if(!['person','project','binding'].includes(String(row.kind))||!Array.isArray(row.evidence_ids)||!row.evidence_ids.length||row.evidence_ids.length>30)
          throw new HttpError(422,'invalid_entity_suggestion');
        const references=row.evidence_ids.map(id=>{const ref=evidence.get(String(id));if(!ref)throw new HttpError(422,'entity_evidence_unavailable');return ref;});
        // A model may put a name or placeholder in candidate_id. Keep that
        // suggestion unbound; only an exact known entity ID may create a link.
        const candidate=typeof row.candidate_id==='string'&&/^[a-f0-9]{64}$/.test(row.candidate_id)?row.candidate_id:undefined;
        if(candidate&&!knownIds.has(candidate))throw new HttpError(422,'entity_candidate_unavailable');
        const name=string(row.name,200).trim();if(!name)throw new HttpError(422,'invalid_entity_name');
        if((row.kind==='person'||row.kind==='project')&&knownNames[row.kind].has(nameKey(name)))throw new HttpError(422,'entity_already_known');
        // same_as joins a waiting card of the same kind. Any other value, such as a name or an
        // unlisted card, is ignored and the suggestion stays as its own card.
        const sameAs=typeof row.same_as==='string'&&waiting.get(row.same_as)===row.kind?row.same_as:undefined;
        return {kind:row.kind as 'person'|'project'|'binding',name,source:references[0]!,reason:string(row.reason,1000),candidate,sameAs};
      });
      if(!suggestion)continue;
      // Nocheh itself, the owner, or anyone named by their @username is no new person to remember.
      if(suggestion.kind==='person'&&await this.knownAccount(suggestion.name)){rejected.push({section:'entity_suggestions',code:'entity_already_known'});continue;}
      if(suggestion.kind==='person') {
        // Nor is anyone in People by that name (ADR-0356). A name that is part of one person's name, or holds it, may
        // be them: its card asks the owner whether it is that person, unless learning joins it to a waiting card.
        people??=await this.peopleNames();
        const match=nameMatch(suggestion.name,people);
        if(match?.match==='same'){rejected.push({section:'entity_suggestions',code:'entity_already_known'});continue;}
        if(match&&!suggestion.candidate&&!suggestion.sameAs)suggestion.candidate=match.key;
      }
      suggestions.push(await this.suggest(suggestion.kind,suggestion.name,suggestion.source,suggestion.reason,suggestion.candidate,suggestion.sameAs));
    }
    if(context.entities.project&&context.entities.speaker)published.push(await this.publishClaim({subject_id:context.entities.project.id,predicate:'participates',
      content:`${context.entities.speaker.name} participated in ${context.entities.project.name}.`,object_entity_id:context.entities.speaker.id,
      relationship_kind:'participates',attribution:'inferred',speaker_entity_id:context.entities.speaker.id,uncertainty:'supported',evidence:[context.source]},context.binding,operation+':participation'));
    if(context.entities.project)for(const target of context.entities.mentioned_projects)published.push(await this.publishClaim({subject_id:context.entities.project.id,
      predicate:'contextual',content:`${target.name} was mentioned in ${context.entities.project.name} context.`,object_entity_id:target.id,relationship_kind:'contextual',
      attribution:'inferred',uncertainty:'supported',evidence:[context.source],
      ...(context.entities.speaker?{speaker_entity_id:context.entities.speaker.id}:{})},context.binding,operation+':contextual:'+target.id));
    if(context.entities.project)for(const target of context.entities.mentioned_people)published.push(await this.publishClaim({subject_id:context.entities.project.id,
      predicate:'contextual',content:`${target.name} was mentioned in ${context.entities.project.name} context.`,object_entity_id:target.id,relationship_kind:'contextual',
      attribution:'inferred',uncertainty:'supported',evidence:[context.source],
      ...(context.entities.speaker?{speaker_entity_id:context.entities.speaker.id}:{})},context.binding,operation+':contextual:'+target.id));
    let spoken:ReturnType<EntityRepository['spoken']>|undefined;
    for(const raw of resultItems(value.entity_claims,20,'entity_claims',rejected)) {
      const claim=checked('entity_claims',():EntityClaimInput=>{
        const row=exact(withoutNulls(raw),['subject_id','predicate','content','object_entity_id','relationship_kind','attribution','speaker_entity_id','uncertainty','evidence_ids']);
        const subject=entityId(row.subject_id),objectId=row.object_entity_id===undefined?undefined:entityId(row.object_entity_id),suppliedSpeaker=row.speaker_entity_id===undefined?undefined:entityId(row.speaker_entity_id);
        if(!knownIds.has(subject)||objectId&&!knownIds.has(objectId)||suppliedSpeaker&&!knownIds.has(suppliedSpeaker)||!['direct','reported','inferred'].includes(String(row.attribution))||
          !['uncertain','supported','explicit'].includes(String(row.uncertainty))||!Array.isArray(row.evidence_ids)||!row.evidence_ids.length||row.evidence_ids.length>30)
          throw new HttpError(422,'invalid_entity_claim');
        // A relationship kind describes the link to an object. Models also label claims
        // without an object; that label links nothing, so the claim stays and the label is ignored.
        if(objectId&&!relationshipKinds.includes(String(row.relationship_kind)))throw new HttpError(422,'invalid_entity_relationship');
        const content=string(row.content,8000).trim(),predicate=string(row.predicate,100);if(!predicate||!content)throw new HttpError(422,'invalid_entity_claim');
        const speaker=attributedSpeaker(row.attribution as EntityClaimInput['attribution'],subject,suppliedSpeaker,context.entities.speaker?.id);
        const references=row.evidence_ids.map(id=>{const ref=evidence.get(String(id));if(!ref)throw new HttpError(422,'entity_evidence_unavailable');return ref;});
        return {subject_id:subject,predicate,content,attribution:row.attribution as EntityClaimInput['attribution'],uncertainty:row.uncertainty as EntityClaimInput['uncertainty'],evidence:references,
          ...(objectId?{object_entity_id:objectId,relationship_kind:row.relationship_kind as RelationshipKind}:{}),...(speaker?{speaker_entity_id:speaker}:{})};
      });
      if(!claim)continue;
      // A claim saying word for word what a saved one says under another predicate is not saved again (ADR-0358).
      const same=await this.sameClaim(claim,context.space);
      if(same){published.push(same);continue;}
      // A claim this learning was never shown is never written over: it may rest on a chat this one cannot read, or say
      // something else. The new one is kept beside it, under its own words (ADR-0366).
      const slot=await this.claimTarget(claim,context);
      // A direct claim stands only on the speaker's own typed words; anything else is kept as reported or inferred.
      if(claim.attribution==='direct') {
        spoken??=this.spoken(context);
        const attribution=(await spoken)(claim.evidence),{speaker_entity_id:_speaker,...rest}=claim;
        if(attribution==='reported')Object.assign(claim,{attribution,speaker_entity_id:context.entities.speaker!.id});
        else if(attribution==='inferred'){published.push(await this.publishClaim({...rest,attribution},context.binding,operation+':claim:'+published.length,'honcho',slot));continue;}
      }
      published.push(await this.publishClaim(claim,context.binding,operation+':claim:'+published.length,'honcho',slot));
    }
    return {published,suggestions,rejected};
  }
  async correct(principal:Reader,id:string,input:unknown) {
    admin(principal);const body=exact(input,['content','relationship_kind','attribution','uncertainty','retired','expected_revision','operation_id']),claim=entityId(id),expected=revision(body.expected_revision);
    const attribution=String(body.attribution),uncertainty=String(body.uncertainty);
    if(!['direct','reported','inferred'].includes(attribution)||!['uncertain','supported','explicit'].includes(uncertainty)||typeof body.retired!=='boolean')
      throw new HttpError(400,'invalid_entity_correction');
    const ownerOperation=string(body.operation_id,200),operation=digest(canonical(['entity-owner-correction',ownerOperation,claim,expected+1]));
    return this.commands.run(principal,ownerOperation,{kind:'entity_claim_correction',claim,body},async()=>{
      const db=await this.stores.derived.connect();try{await db.query('BEGIN');
        const replay=(await db.query('SELECT revision,retired FROM entity_claim_versions WHERE operation_id=$1',[operation])).rows[0];
        if(replay){await db.query('COMMIT');return {id:claim,revision:replay.revision,retired:replay.retired};}
        const entry=(await db.query('SELECT * FROM entity_claims WHERE id=$1 FOR UPDATE',[claim])).rows[0];
        if(!entry)throw new HttpError(404,'entity_claim_not_found');if(entry.active_revision!==expected)throw new HttpError(409,'entity_claim_revision_conflict');
        const prior=(await db.query('SELECT * FROM entity_claim_versions WHERE claim_id=$1 AND revision=$2',[claim,expected])).rows[0],next=expected+1;
        const relationshipKind=body.relationship_kind===undefined?prior.relationship_kind:String(body.relationship_kind);
        if(entry.object_entity_id&&!relationshipKinds.includes(relationshipKind)||!entry.object_entity_id&&body.relationship_kind!==undefined)
          throw new HttpError(400,'invalid_entity_relationship');
        await db.query(`INSERT INTO entity_claim_versions(operation_id,claim_id,revision,expected_revision,content,relationship_kind,attribution,speaker_entity_id,
          uncertainty,author,retired,evidence,dependencies,input_binding) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'owner',$10,$11,$12,$13)`,
          [operation,claim,next,expected,string(body.content,8000),relationshipKind,attribution,prior.speaker_entity_id,uncertainty,body.retired,
            JSON.stringify(prior.evidence),JSON.stringify(prior.dependencies),JSON.stringify(prior.input_binding)]);
        await db.query('UPDATE entity_claims SET active_revision=$2 WHERE id=$1',[claim,next]);await db.query('COMMIT');return {id:claim,revision:next,retired:body.retired};
      }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
    // A claim is never written to Honcho and no message's learning rests on it, so its correction asks for no sweep (ADR-0370).
    },{notes:'all',refresh:false});
  }
  /**
   * Who can read a fact's current wording, the same way a group's turn reads people-facts: only when it can read every
   * piece of evidence. That is the whole group while its topics share memory, or the one exact chat or topic when each
   * topic keeps its own. Anything from a private chat or an unknown conversation, or from more than one group, is the
   * owner's alone. Sharing a fact with any private evidence needs the owner to confirm (ADR-0242).
   */
  async audience(principal:Reader,id:string):Promise<FactAudience> {
    admin(principal);const claim=entityId(id);
    const row=(await this.stores.derived.query(`SELECT e.active_revision AS revision,v.evidence FROM entity_claims e
      JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision WHERE e.id=$1`,[claim])).rows[0];
    if(!row)throw new HttpError(404,'entity_claim_not_found');
    const spaces=await this.access.evidenceSpaces(row.evidence as SourceReference[]);
    const sources=[...new Set(spaces)],owner=ownerChat(this.access.policy()),topicMemory=this.access.policy().topic_memory??'group';
    const private_sources=[...new Set(spaces.filter((space):space is string=>space!==null&&!groupSpace(space)))].sort();
    const owner_private=!!owner&&spaces.some(space=>space!==null&&(parentSpace(space)??space)===owner);
    const confirm_required=!spaces.length||spaces.some(space=>!groupSpace(space));
    const groups=new Set(spaces.map(space=>space&&(parentSpace(space)??space)));
    let readers:FactAudience['readers']=null;
    if(!confirm_required&&groups.size===1){
      const group=[...groups][0]!;
      if(topicMemory==='group')readers={space:group,group};
      else if(sources.length===1)readers={space:sources[0]!,group:null};
    }
    return {claim_id:claim,revision:Number(row.revision),sources,private_sources,owner_private,confirm_required,readers};
  }
  private async visible(principal:Reader,entity:MemoryEntity):Promise<boolean> {
    if(principal.admin||principal.scope===null)return true;
    // A bound reader sees its record's project (an answer's; a member's and an ask's reads name none) and the people of
    // its bound groups, never those of a private chat, its own or a member's (ADR-0249, step 4); without its binding,
    // only what it may read.
    const answer=boundReader(principal)!==null,reads=answer?principal.reads:undefined;
    if(entity.kind==='project'&&(answer?!!reads&&reads.project===entity.project_id&&
      (await this.stores.control.query("SELECT 1 FROM projects WHERE id=$1 AND state='active'",[entity.project_id])).rowCount===1:
      (await this.projects.effective(principal.space??principal.scope)).project?.id===entity.project_id))return true;
    const chats=answer?reads?readSetGroups(reads):[]:[principal.scope];
    const ids=(await this.stores.control.query("SELECT source_object_id FROM memory_entity_bindings WHERE entity_id=$1 AND state IN ('exact','confirmed') AND source_object_id IS NOT NULL",[entity.id])).rows.map(r=>r.source_object_id);
    if(ids.length&&chats.length&&(await this.stores.archive.query(`SELECT 1 FROM source_relations r JOIN events e ON e.id=r.event_id
      WHERE r.target_id=ANY($1::text[]) AND r.kind='authored_by' AND e.scope=ANY($2::text[]) LIMIT 1`,[ids,archiveScopes(chats)])).rowCount)return true;
    const claims=(await this.stores.derived.query(`SELECT v.evidence FROM entity_claims e JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision
      WHERE NOT v.retired AND (e.subject_entity_id=$1 OR e.object_entity_id=$1) ORDER BY e.id LIMIT 101`,[entity.id])).rows;
    const binding=await this.access.guards.state();
    for(const claim of claims.slice(0,100))if((claim.evidence as SourceReference[]).length&&
      (await Promise.all((claim.evidence as SourceReference[]).map(ref=>this.access.canRead(principal,ref,binding)))).every(Boolean))return true;
    return false;
  }
  /** Whether every piece of a claim's evidence is readable by `principal`. */
  private async readable(principal:Reader,evidence:SourceReference[],binding:GuardBinding):Promise<boolean> {
    for(const reference of evidence)if(!await this.access.canRead(principal,reference,binding))return false;
    return evidence.length>0;
  }
  /** The newest active People claims about these people and projects that `principal` reads, at most `limit` (ADR-0358). */
  async savedClaims(principal:Reader,subjects:string[],binding:GuardBinding,limit=30,first:string[]=[]):Promise<SavedClaim[]> {
    if(!subjects.length)return [];
    // Claims resting on the messages being learned, any revision of them, come first: those are the ones a message seen
    // again would repeat (ADR-0372).
    const rows=(await this.stores.derived.query(`SELECT e.subject_entity_id,e.predicate,e.object_entity_id,v.content,v.evidence FROM entity_claims e
      JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision WHERE NOT v.retired AND e.subject_entity_id=ANY($1::text[])
      ORDER BY EXISTS(SELECT 1 FROM jsonb_array_elements(v.evidence) x WHERE x->>'id'=ANY($2::text[])) DESC,v.created_at DESC,e.id LIMIT 100`,
      [[...new Set(subjects)],[...new Set(first)]])).rows,claims:SavedClaim[]=[];
    for(const row of rows) {
      if(claims.length>=limit)break;
      if(await this.readable(principal,row.evidence,binding))claims.push({subject_id:row.subject_entity_id,predicate:row.predicate,content:row.content,
        ...row.object_entity_id?{object_entity_id:row.object_entity_id}:{}});
    }
    return claims;
  }
  /** Which claim a model claim writes (ADR-0366): the saved one under its subject, predicate and object that its learning
   *  question listed, revised in place; else, when such claims are saved but none was listed, a claim of its own keyed by
   *  its words, beside them; else, undefined, the subject's one claim under this predicate, as before. */
  private async claimTarget(claim:EntityClaimInput,context:PreparedLearningContext):Promise<string|undefined> {
    const saved=(await this.stores.derived.query(`SELECT e.id,v.content FROM entity_claims e JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision
      WHERE e.subject_entity_id=$1 AND e.predicate=$2 AND e.object_entity_id IS NOT DISTINCT FROM $3 AND NOT v.retired ORDER BY e.id LIMIT 50`,
      [claim.subject_id,claim.predicate,claim.object_entity_id??null])).rows;
    if(!saved.length)return undefined;
    const listed=(context.entities.claims??[]).filter(item=>item.subject_id===claim.subject_id&&item.predicate===claim.predicate&&
      (item.object_entity_id??null)===(claim.object_entity_id??null)).map(item=>item.content);
    const shown=saved.find(row=>listed.includes(row.content));
    if(shown)return shown.id as string;
    return digest(canonical([protocol,claim.subject_id,claim.predicate,claim.object_entity_id??null,conventionWords(claim.content)]));
  }
  /** Whether a claim's saved evidence still stands, none of it hidden, and every chat the new evidence comes from already
   *  reads it: the same chats (ADR-0368), or a group of a project whose groups share memory (ADR-0379). Keeping the saved
   *  evidence then takes the claim from no chat that read it, and the chat that said it again reads it already. */
  private async restsAlike(saved:SourceReference[],evidence:SourceReference[]):Promise<boolean> {
    if(!saved.length||(await this.access.retirements?.retiredAmong(saved.map(ref=>ref.id))??new Set()).size)return false;
    const [before,after]=await Promise.all([this.access.evidenceSpaces(saved),this.access.evidenceSpaces(evidence)]);
    if(before.includes(null)||after.includes(null))return false;
    if(canonical([...new Set(before)].sort())===canonical([...new Set(after)].sort()))return true;
    const binding=await this.access.guards.state();
    for(const space of new Set(after as string[]))
      if(!await this.readable(await this.access.bindReads(this.access.principal(space)),saved,binding))return false;
    return true;
  }
  /** A saved claim under another predicate that says word for word what `claim` says about the same subject and object,
   *  readable in `space` (ADR-0358). */
  private async sameClaim(claim:EntityClaimInput,space:string):Promise<{id:string;revision:number}|null> {
    const principal=this.access.principal(space),binding=await this.access.guards.state();
    const id=digest(canonical([protocol,claim.subject_id,claim.predicate,claim.object_entity_id??null])),words=conventionWords(claim.content);
    const rows=(await this.stores.derived.query(`SELECT e.id,e.active_revision,v.content,v.evidence FROM entity_claims e
      JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision WHERE NOT v.retired AND e.id<>$3
      AND e.subject_entity_id=$1 AND e.object_entity_id IS NOT DISTINCT FROM $2 ORDER BY e.id LIMIT 200`,[claim.subject_id,claim.object_entity_id??null,id])).rows;
    for(const row of rows)if(conventionWords(row.content)===words&&await this.readable(principal,row.evidence,binding))return {id:row.id,revision:Number(row.active_revision)};
    return null;
  }
  private async readableClaims(principal:Reader,id:string) {
    const rows=(await this.stores.derived.query(`SELECT e.*,v.revision,v.content,v.relationship_kind,v.attribution,v.speaker_entity_id,v.uncertainty,v.author,v.retired,v.evidence,v.created_at
      FROM entity_claims e JOIN entity_claim_versions v ON v.claim_id=e.id AND v.revision=e.active_revision WHERE NOT v.retired
      AND (e.subject_entity_id=$1 OR e.object_entity_id=$1) ORDER BY CASE v.uncertainty WHEN 'explicit' THEN 0 WHEN 'supported' THEN 1 ELSE 2 END,e.id LIMIT 201`,[id])).rows;
    const visible=[];for(const row of rows.slice(0,200)){
      let allowed=true;for(const ref of row.evidence as SourceReference[])if(!await this.access.canRead(principal,ref,await this.access.guards.state())){allowed=false;break;}
      if(allowed)visible.push(row);
    }return {claims:visible,partial:rows.length>200};
  }
  async inspect(principal:Reader,id:string) {
    const entity=await this.row(id);if(!await this.visible(principal,entity))throw new HttpError(404,'entity_not_found');
    const memory=await this.readableClaims(principal,entity.id),bindings=principal.admin?(await this.stores.control.query('SELECT * FROM memory_entity_bindings WHERE entity_id=$1 ORDER BY id',[entity.id])).rows:[];
    // The owner's private note, only for the owner (ADR-0274).
    const note=principal.admin&&entity.kind==='person'?(await this.ownerNotes(principal,[entity.id])).get(entity.id)??{note:'',revision:0}:null;
    // The owner sees whether everyone reads this name and whether this person is themselves (ADR-0274, ADR-0318).
    const flags=principal.admin&&entity.kind==='person'?{...((await this.namedByOwner([entity])).has(entity.id)?{people_name:true as const}:{}),
      ...(entity.id===await ownerEntityId(this.stores.control,this.access.policy().owner_id)?{owner:true as const}:{})}:{};
    return {entity:{...entity,...flags},bindings,...memory,...(note?{note}:{})};
  }
  async history(principal:Reader,id:string,before?:number) {
    if(before!==undefined&&(!Number.isSafeInteger(before)||before<1||before>2147483647))throw new HttpError(400,'invalid_entity_revision');
    const claim=entityId(id),entry=(await this.stores.derived.query('SELECT * FROM entity_claims WHERE id=$1',[claim])).rows[0];
    if(!entry)throw new HttpError(404,'entity_claim_not_found');
    const subject=await this.row(entry.subject_entity_id);if(!await this.visible(principal,subject))throw new HttpError(404,'entity_claim_not_found');
    const rows=(await this.stores.derived.query(`SELECT * FROM entity_claim_versions WHERE claim_id=$1 AND revision<$2 ORDER BY revision DESC LIMIT 51`,
      [claim,before??2147483647])).rows,versions=[];
    const binding=await this.access.guards.state();
    for(const row of rows.slice(0,50))if((await Promise.all((row.evidence as SourceReference[]).map(ref=>this.access.canRead(principal,ref,binding)))).every(Boolean))versions.push(row);
    return {versions,next:rows.length>50?rows[49].revision:null};
  }
  async connected(principal:Reader,query:string,limit=12) {
    const corpus=query.trim().toLocaleLowerCase(),first=await this.listPage(principal),matches=first.entities
      .filter(entity=>corpus.includes(entity.name.trim().toLocaleLowerCase())).sort((a,b)=>b.name.length-a.name.length||a.id.localeCompare(b.id));
    const names=new Map<string,MemoryEntity[]>();for(const entity of matches){const name=entity.name.trim().toLocaleLowerCase(),group=names.get(name)??[];group.push(entity);names.set(name,group);}
    const ambiguities=[...names.entries()].filter(([,entities])=>entities.length>1).map(([name,entities])=>({name,entity_ids:entities.map(entity=>entity.id)}));
    const connected=await this.connectedFrom(principal,matches.slice(0,3).map(entity=>entity.id),limit);
    return {...connected,ambiguities,partial:connected.partial||!!first.next||matches.length>3};
  }
  async connectedFrom(principal:Reader,seedIds:string[],limit=12) {
    const seeds=[];for(const id of [...new Set(seedIds)].slice(0,3)){const entity=await this.row(id);if(await this.visible(principal,entity))seeds.push(entity);}
    const seen=new Set(seeds.map(entity=>entity.id));
    const queue=seeds.map(entity=>({entity,path:[entity.name],depth:0})),results:Array<{entity:MemoryEntity;path:string[]}>=[];let partial=false;
    while(queue.length&&results.length<limit) {
      const current=queue.shift()!;results.push({entity:current.entity,path:current.path});if(current.depth>=3)continue;
      const memory=await this.readableClaims(principal,current.entity.id);
      partial ||= memory.partial;
      for(const claim of memory.claims) {
        const other=claim.subject_entity_id===current.entity.id?claim.object_entity_id:claim.subject_entity_id;
        if(!other||seen.has(other))continue;
        const entity=await this.row(other);if(entity.state!=='active'||!await this.visible(principal,entity))continue;
        seen.add(other);queue.push({entity,path:[...current.path,`${claim.relationship_kind??claim.predicate}: ${entity.name}`],depth:current.depth+1});
      }
    }
    return {entities:results,partial:partial||queue.length>0};
  }
  /**
   * The active people among these whose name the owner chose (ownerChosenName) for an identity that writes messages: the
   * name every reader sees for that person (ADR-0274). Only the owner asks.
   */
  private async namedByOwner(entities:readonly MemoryEntity[]):Promise<Set<string>> {
    const named=new Set<string>(),people=new Map(entities.filter(entity=>entity.kind==='person'&&entity.state==='active').map(entity=>[entity.id,entity]));
    if(!people.size)return named;
    const bindings=(await this.stores.control.query(`SELECT entity_id,source_object_id,state FROM memory_entity_bindings WHERE entity_id=ANY($1::text[])
      AND binding_kind='source_identity' AND state IN ('exact','confirmed')`,[[...people.keys()]])).rows;
    if(!bindings.length)return named;
    const identities=new Map((await this.stores.archive.query('SELECT id,platform,kind,external_id FROM source_objects WHERE id=ANY($1::text[])',
      [[...new Set(bindings.map(row=>row.source_object_id as string))]])).rows.map(row=>[row.id as string,row]));
    for(const binding of bindings) {
      const entity=people.get(binding.entity_id),identity=identities.get(binding.source_object_id);
      if(entity&&identity&&ownerChosenName(entity,binding,identity))named.add(entity.id);
    }
    return named;
  }
  async list(principal:Reader,input:{query?:string;kind?:string;after?:string;state?:string}={}):Promise<{entities:(MemoryEntity&{people_name?:true;owner?:true})[];next:string|null}> {
    const page=await this.listPage(principal,input);
    if(!principal.admin)return page;
    // The owner sees which names everyone reads (ADR-0274), and which person is themselves (ADR-0318).
    const named=await this.namedByOwner(page.entities),self=await ownerEntityId(this.stores.control,this.access.policy().owner_id);
    return {...page,entities:page.entities.map(entity=>({...entity,...(named.has(entity.id)?{people_name:true as const}:{}),...(entity.id===self?{owner:true as const}:{})}))};
  }
  private async listPage(principal:Reader,input:{query?:string;kind?:string;after?:string;state?:string}={}) {
    const query=String(input.query??'').trim().toLocaleLowerCase(),kind=input.kind??'',after=input.after??'',state=input.state??'active';
    if(kind&&!['person','project'].includes(kind))throw new HttpError(400,'invalid_entity_kind');
    if(!['active','all'].includes(state)||state==='all'&&!principal.admin)throw new HttpError(400,'invalid_entity_state');
    const entities:MemoryEntity[]= [];let cursor=after;
    while(entities.length<100) {
      const rows=(await this.stores.control.query(`SELECT * FROM memory_entities WHERE id>$1 AND ($4='all' OR state='active') AND ($2='' OR kind=$2)
        AND ($3='' OR lower(name) LIKE '%'||$3||'%') ORDER BY id LIMIT 101`,[cursor,kind,query,state])).rows;
      const page=rows.slice(0,100);if(!page.length)return {entities,next:null};
      for(let index=0;index<page.length;index++) {
        const row=page[index] as MemoryEntity;cursor=row.id;
        if(await this.visible(principal,row))entities.push(row);
        if(entities.length===100)return {entities,next:index<page.length-1||rows.length>100?cursor:null};
      }
      if(rows.length<=100)return {entities,next:null};
    }
    return {entities,next:cursor};
  }
  /** Waiting cards, each with the names folded into it. */
  async suggestions(principal:Reader,after='') {
    admin(principal);const rows=(await this.stores.control.query("SELECT * FROM memory_entity_suggestions WHERE status='pending' AND merged_into IS NULL AND id>$1 ORDER BY id LIMIT 101",[after])).rows;
    const page=rows.slice(0,100),folded=await this.folded(page.map(row=>row.id));
    return {suggestions:page.map(row=>({...row,also_called:folded.get(row.id)??[]})),next:rows.length>100?rows[99].id:null};
  }
}
