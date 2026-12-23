import type {Reader} from '../access.js';
import {admin} from '../access.js';
import {HttpError,object,string} from '../http.js';
import type pg from 'pg';
import type {StorePools} from './connections.js';
import {canonical,digest} from '../archive.js';
import type {ArchiveRepository,SourceReference} from './archive.js';
import {factRecords} from './fact-sources.js';
import {OwnerCommands} from './owner-commands.js';
import {archiveReplyPreviews} from './archive-reply-links.js';
import {isTelegramChat} from '../chats-telegram.js';
import {telegramMessageObject} from '../observed-source.js';
import {members} from '../members.js';
import {telegramAccount} from '../assistant-policy.js';

/** Verbatim excerpts long enough to identify a reply that repeats a message. */
export function quotedExcerpts(text:string):string[] {
  const whole=text.trim(),parts=whole.split(/[\n.!?؟]+/).map(part=>part.trim()).filter(part=>part.length>=16);
  return [...new Set([...(whole.length>=12?[whole]:[]),...parts])].map(part=>part.slice(0,500)).sort((a,b)=>b.length-a.length).slice(0,10);
}

/**
 * Who hid a message: the owner, or Nocheh because Telegram said the message is gone when Nocheh replied to it, reacted
 * to it or edited it (ADR-0319), or because an edit marked it off the record with #OTR (ADR-0404).
 */
export const retirementAuthorities=['owner','telegram','off_record'] as const;
type NochehAuthority=Exclude<typeof retirementAuthorities[number],'owner'>;
/** A mark the Telegram service leaves when an edit puts #OTR on a message, or a reply that is only #OTR answers it: its chat
 *  and message id, and for a reply who sent it; no words (ADR-0404). */
const OFF_RECORD_KEY=/^telegram:[^:]+:off_record:(-?[0-9]{1,20}):([0-9]{1,20}):[0-9]{1,20}(?::([0-9]{1,20}))?$/;
/** A message the owner's one-time removal names by its chat and id, and who asked for it by a reply that is only a hashtag, with who wrote
 *  it when another saved message carries it (ADR-0457). */
type MarkedPlace={object:string;chat:string;id:string;by?:string;from?:string};
/** One archived event of a message or, with `message` false, of what is archived beside them; live, or from an export. */
type SavedEvent={id:string;kind:string;live:boolean;message:boolean};
/** The most messages one removal names. */
const MOST_MARKED=20000;
function markedPlaces(value:unknown):MarkedPlace[] {
  const invalid=()=>new HttpError(400,'invalid_off_record_removal'),id=(text:unknown)=>{if(typeof text!=='string'||!/^\d{1,20}$/.test(text))throw invalid();return text;};
  if(!Array.isArray(value)||value.length>MOST_MARKED)throw invalid();
  return value.map(item=>{
    const place=object(item),chat=place.chat,message=id(place.id);
    if(!isTelegramChat(chat)||Object.keys(place).some(key=>!['chat','id','by','from'].includes(key)))throw invalid();
    return {object:telegramMessageObject(chat,message),chat,id:message,...place.by===undefined?{}:{by:id(place.by)},...place.from===undefined?{}:{from:id(place.from)}};
  });
}
/** How long a mark waits for its message to reach the archive before it counts as never archived. */
const OFF_RECORD_WAIT='5 minutes';
const authorities=retirementAuthorities.map(value=>`'${value}'`).join(',');
/** How far back a failed send is checked for a gone message, and how long after hiding one its later replies are hidden too. */
const GONE_LOOKBACK='1 day',GONE_REPLIES='1 hour';

export const sourceRetirementSchema=`
CREATE TABLE IF NOT EXISTS source_retirements (
 object_id text PRIMARY KEY,retired boolean NOT NULL,revision integer NOT NULL CHECK(revision>0),
 event_id text NOT NULL,decision_authority text NOT NULL DEFAULT 'owner',
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS source_retirement_history (
 object_id text NOT NULL,revision integer NOT NULL,retired boolean NOT NULL,
 event_id text NOT NULL,operation_id text NOT NULL UNIQUE,
 decision_authority text NOT NULL DEFAULT 'owner',
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(object_id,revision)
);
ALTER TABLE source_retirements ADD COLUMN IF NOT EXISTS decision_authority text NOT NULL DEFAULT 'owner';
ALTER TABLE source_retirement_history ADD COLUMN IF NOT EXISTS decision_authority text NOT NULL DEFAULT 'owner';
ALTER TABLE source_retirements DROP CONSTRAINT IF EXISTS source_retirements_decision_authority_check;
ALTER TABLE source_retirements ADD CONSTRAINT source_retirements_decision_authority_check CHECK(decision_authority IN (${authorities}));
ALTER TABLE source_retirement_history DROP CONSTRAINT IF EXISTS source_retirement_history_decision_authority_check;
ALTER TABLE source_retirement_history ADD CONSTRAINT source_retirement_history_decision_authority_check CHECK(decision_authority IN (${authorities}));
-- ADR-0319: each failed send Telegram answered with message_not_found is checked once.
CREATE TABLE IF NOT EXISTS telegram_gone_checks (
 send_id bigint PRIMARY KEY,object_id text NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('hidden','not_archived','decided')),
 checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS telegram_gone_checks_hidden ON telegram_gone_checks(checked_at) WHERE outcome='hidden';
-- ADR-0404: each mark that an edit put #OTR on a message is checked once.
CREATE TABLE IF NOT EXISTS telegram_off_record_checks (
 operation_id text PRIMARY KEY,object_id text,
 outcome text NOT NULL CHECK(outcome IN ('hidden','not_archived','decided','invalid','not_allowed')),
 checked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE telegram_off_record_checks DROP CONSTRAINT IF EXISTS telegram_off_record_checks_outcome_check;
ALTER TABLE telegram_off_record_checks ADD CONSTRAINT telegram_off_record_checks_outcome_check CHECK(outcome IN ('hidden','not_archived','decided','invalid','not_allowed'));
CREATE INDEX IF NOT EXISTS telegram_off_record_checks_hidden ON telegram_off_record_checks(checked_at) WHERE outcome='hidden';
-- What the off-the-record worker removed for good (ADR-0405), how far that removal reached (OffRecordPurge REACH; one that
-- reached less is done again), and the event ids it removed.
CREATE TABLE IF NOT EXISTS off_record_purges (
 object_id text PRIMARY KEY,events integer NOT NULL,files integer NOT NULL,copies integer NOT NULL,records integer NOT NULL,
 purged_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE off_record_purges ADD COLUMN IF NOT EXISTS reach integer NOT NULL DEFAULT 1;
-- How far that worker read the archive for messages that carry a removed one again.
CREATE TABLE IF NOT EXISTS off_record_read (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),capture_sequence bigint NOT NULL);
CREATE TABLE IF NOT EXISTS off_record_purged_events (
 event_id text PRIMARY KEY,object_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
`;

/** An event `e` that observed an incoming Telegram message (`s`), live or exported. */
const INCOMING_MESSAGE=`e.channel='telegram' AND (e.kind='telegram_update' OR e.kind LIKE 'telegram\\_desktop\\_%') AND s.platform='telegram' AND s.kind='message'`;
/** Every captured revision of a message's revision rows `r`: its events `e`, and when an exported copy says it was edited. */
const REVISION_EVENTS=`JOIN source_observations o ON o.revision_id=r.id
        JOIN events e ON e.id=o.event_id,LATERAL (SELECT CASE WHEN e.kind='telegram_update' THEN NULL
          ELSE convert_from(e.payload,'UTF8')::jsonb->'message'->>'edited_unixtime' END AS edited) desktop
        WHERE e.channel='telegram' AND (e.kind IN ('telegram_update','telegram_delivered_message') OR e.kind LIKE 'telegram\\_desktop\\_%')`;
/** Those revisions oldest first: exported copies first, newest edit last, then live updates in Telegram's order. */
const REVISION_ORDER=`e.kind IN ('telegram_update','telegram_delivered_message'),CASE WHEN e.kind='telegram_update' AND e.revision ~ '^[0-9]{1,18}$' THEN e.revision::numeric END NULLS LAST,
        CASE WHEN desktop.edited ~ '^[0-9]{1,18}$' THEN desktop.edited::numeric END NULLS FIRST,e.received_at,e.id`;
/** A live Telegram message as memory reads it: its message, edited or not, without the edit time or file ids. */
function liveMessage(payload:string|null):string|null {
  if(!payload)return null;
  const body=JSON.parse(payload),message=body.message??body.edited_message;
  if(!message||typeof message!=='object')return null;
  const {edit_date:_,...rest}=message;return canonical(withoutFileIds(rest));
}
/** A file's `file_id` can change between two updates of the same file; its `file_unique_id` does not (ADR-0372). */
export function withoutFileIds(value:unknown):unknown {
  if(Array.isArray(value))return value.map(withoutFileIds);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='file_id').map(([key,item])=>[key,withoutFileIds(item)]));
}
/** A retirement is an owner control decision, or Nocheh's when Telegram says a message it touched is gone (ADR-0319). */
export class SourceRetirementRepository {
  /** `owner` is the owner's Telegram account, who may mark any message off the record by a reply (ADR-0404). */
  constructor(readonly stores:StorePools,readonly archive:ArchiveRepository,readonly owner:()=>string|null=()=>null){}
  /** Why memory never learns a message (SourceAccessRepository.notLearned), given once source access exists. Until then
   *  every message counts as one memory may have learned. */
  notLearned:(reference:SourceReference)=>Promise<string|null>=async()=>null;
  private async identity(eventId:string):Promise<string> {
    const row=(await this.archive.pool.query(`SELECT r.object_id FROM events e
      JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
      JOIN source_objects s ON s.id=r.object_id WHERE e.id=$1 AND e.channel='telegram' AND s.platform='telegram' AND s.kind='message'`,[eventId])).rows[0];
    if(!row)throw new HttpError(404,'telegram_message_not_found');return row.object_id;
  }
  async events(eventId:string):Promise<string[]> {
    const id=await this.identity(eventId);
    return (await this.archive.pool.query(`SELECT o.event_id FROM source_observations o
      JOIN source_revisions r ON r.id=o.revision_id WHERE r.object_id=$1`,[id])).rows.map(row=>row.event_id as string);
  }
  /**
   * Every captured revision of an incoming Telegram message, oldest first; empty for any other event.
   * Exported copies come first, newest edit last, so a live observation of the same message always wins,
   * including the bot's own delivered reply when an export repeats it.
   * A live edit that changes nothing but its edit time is left out, so memory neither forgets nor learns the message
   * again for it (ADR-0365).
   */
  async revisions(eventId:string):Promise<string[]> {
    const rows=(await this.archive.pool.query(`WITH target AS (SELECT r.object_id FROM events e
        JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id JOIN source_objects s ON s.id=r.object_id
        WHERE e.id=$1 AND ${INCOMING_MESSAGE})
      SELECT o.event_id,e.kind,CASE WHEN e.kind='telegram_update' THEN convert_from(e.payload,'UTF8') END AS payload,
        e.kind='telegram_update' AND convert_from(e.payload,'UTF8')::jsonb ? 'edited_message' AS is_edit
        FROM target JOIN source_revisions r ON r.object_id=target.object_id ${REVISION_EVENTS}
      ORDER BY ${REVISION_ORDER}`,[eventId])).rows;
    const kept:string[]=[];let previous:string|null=null;
    for(const row of rows) {
      const message=row.kind==='telegram_update'?liveMessage(row.payload):null;
      if(message!==null&&previous!==null&&message===previous&&row.is_edit)continue;
      kept.push(row.event_id as string);previous=message;
    }
    return kept;
  }
  /**
   * How the agent reads a message captured more than once (ADR-0451): for each of these events that observed one, `now`
   * is the message's last revision, in the order revisions() reads them, and `at` the revision that stands where the
   * message was sent: its first live one, else its first exported one, as liveCopies() leaves an exported copy out once
   * the message was captured live. A message captured once is not in the map. The owner keeps every revision.
   */
  async versions(eventIds:readonly string[]):Promise<Map<string,{at:string;now:string}>> {
    const wanted=[...new Set(eventIds)];
    if(!wanted.length)return new Map();
    const rows=(await this.archive.pool.query(`WITH asked AS (SELECT DISTINCT r.object_id FROM events e
        JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id JOIN source_objects s ON s.id=r.object_id
        WHERE e.id=ANY($1::text[]) AND ${INCOMING_MESSAGE}),
      revisions AS (SELECT o.event_id,count(*) OVER whole AS total,last_value(o.event_id) OVER whole AS now,
        first_value(o.event_id) OVER (PARTITION BY r.object_id ORDER BY e.kind IN ('telegram_update','telegram_delivered_message') DESC,${REVISION_ORDER}) AS at
        FROM asked JOIN source_revisions r ON r.object_id=asked.object_id ${REVISION_EVENTS}
        WINDOW whole AS (PARTITION BY r.object_id ORDER BY ${REVISION_ORDER} ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING))
      SELECT event_id,at,now FROM revisions WHERE total>1 AND event_id=ANY($1::text[])`,[wanted])).rows;
    return new Map(rows.map(row=>[row.event_id as string,{at:row.at as string,now:row.now as string}]));
  }
  /** Imported copies of messages the bot also captured live or sent itself; the live copy stands for them. */
  async liveCopies(eventIds:string[]):Promise<Set<string>> {
    if(!eventIds.length)return new Set();
    return new Set((await this.archive.pool.query(`SELECT DISTINCT o.event_id FROM source_observations o
      JOIN events e ON e.id=o.event_id JOIN source_revisions r ON r.id=o.revision_id JOIN source_objects s ON s.id=r.object_id
      WHERE o.event_id=ANY($1::text[]) AND e.origin='import' AND s.platform='telegram' AND s.kind='message' AND EXISTS (SELECT 1 FROM source_revisions lr
        JOIN source_observations lo ON lo.revision_id=lr.id JOIN events le ON le.id=lo.event_id
        WHERE lr.object_id=r.object_id AND le.kind IN ('telegram_update','telegram_delivered_message') AND le.origin='live')`,[eventIds])).rows.map(row=>row.event_id as string));
  }
  /** Of these ids, those of a message removed for good as off the record, which the archive no longer holds (ADR-0405). */
  async purged(eventIds:readonly string[]):Promise<Set<string>> {
    if(!eventIds.length)return new Set();
    return new Set((await this.stores.control.query('SELECT event_id FROM off_record_purged_events WHERE event_id=ANY($1::text[])',
      [[...new Set(eventIds)]])).rows.map(row=>row.event_id as string));
  }
  async retiredEvents(eventIds:string[]):Promise<Set<string>> {
    const purged=await this.purged(eventIds);
    return new Set([...await this.retiredKept(eventIds),...purged]);
  }
  private async retiredKept(eventIds:string[]):Promise<Set<string>> {
    if(!eventIds.length)return new Set();
    const identities=(await this.archive.pool.query(`SELECT o.event_id,r.object_id FROM source_observations o
      JOIN source_revisions r ON r.id=o.revision_id JOIN source_objects x ON x.id=r.object_id
      WHERE o.event_id=ANY($1::text[]) AND x.platform='telegram' AND x.kind='message'`,[eventIds])).rows;
    if(!identities.length)return new Set();
    const retired=(await this.stores.control.query('SELECT object_id FROM source_retirements WHERE retired=true AND object_id=ANY($1::text[])',
      [identities.map(row=>row.object_id)])).rows;
    const objects=new Set(retired.map(row=>row.object_id));
    return new Set(identities.filter(row=>objects.has(row.object_id)).map(row=>row.event_id));
  }
  /** isRetired() for many events in one pair of reads: those whose message is retired, or that react to a retired message. */
  async retiredAmong(eventIds:readonly string[]):Promise<Set<string>> {
    const purged=await this.purged(eventIds);
    return new Set([...await this.retiredAmongKept(eventIds),...purged]);
  }
  private async retiredAmongKept(eventIds:readonly string[]):Promise<Set<string>> {
    const wanted=[...new Set(eventIds)];
    if(!wanted.length)return new Set();
    const rows=(await this.archive.pool.query(`SELECT o.event_id,r.object_id FROM source_observations o
      JOIN source_revisions r ON r.id=o.revision_id WHERE o.event_id=ANY($1::text[])
      UNION SELECT event_id,target_id AS object_id FROM source_relations WHERE event_id=ANY($1::text[]) AND kind='reaction_to'`,[wanted])).rows;
    if(!rows.length)return new Set();
    const retired=new Set((await this.stores.control.query('SELECT object_id FROM source_retirements WHERE object_id=ANY($1::text[]) AND retired=true',
      [[...new Set(rows.map(row=>row.object_id))]])).rows.map(row=>row.object_id as string));
    return new Set(rows.filter(row=>retired.has(row.object_id)).map(row=>row.event_id as string));
  }
  /**
   * Of these memory sessions, those that hold a write of a retired message (or of a reaction to one), whether or not that
   * write has been retired since. A fact the engine learned in such a session from messages it did not all name (an
   * uncited fact names at most a few of its batch, ADR-0261) may rest on the retired one, so it counts as retired too.
   * Starts from the owner's retirements, which are few: their messages' events, then the sessions' writes of them. Each
   * session comes with when its first such write was made: a fact learned before that cannot rest on the message.
   */
  async retiredSessions(sessions:readonly string[]):Promise<Map<string,Date>> {
    const wanted=[...new Set(sessions)];
    if(!wanted.length)return new Map();
    const objects=(await this.stores.control.query('SELECT object_id FROM source_retirements WHERE retired=true')).rows.map(row=>row.object_id as string);
    if(!objects.length)return new Map();
    // A message removed for good as off the record has left the archive; its ids are kept for this (ADR-0405).
    const gone=(await this.stores.control.query('SELECT event_id FROM off_record_purged_events')).rows.map(row=>row.event_id as string);
    const events=[...(await this.archive.pool.query(`SELECT o.event_id FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id
      WHERE r.object_id=ANY($1::text[]) UNION SELECT event_id FROM source_relations WHERE kind='reaction_to' AND target_id=ANY($1::text[])`,[objects])).rows.map(row=>row.event_id as string),...gone];
    if(!events.length)return new Map();
    return new Map((await this.stores.control.query(`SELECT r.session_id,min(r.created_at) AS first FROM memory_ingestion_receipts r
      WHERE r.session_id=ANY($1::text[]) AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_array_length(r.source_references)>0
        THEN r.source_references ELSE jsonb_build_array(r.source_reference) END) evidence(value) WHERE evidence.value->>'id'=ANY($2::text[]))
      GROUP BY r.session_id`,[wanted,events])).rows.map(row=>[row.session_id as string,new Date(row.first)]));
  }
  /**
   * Of these ids, the records of long-term memory a turn read (a per-turn block or a recall's answer or facts, ADR-0261)
   * that rest on a retired message: any message their stored evidence names (`evidence[].id`, every source of every
   * fact), by retiredAmong, or for a fact that names only some of its messages, its session (retiredSessions) when the
   * retired message was written to it before the record was made: a later message cannot be what the record rests on,
   * so hiding one does not drop the notes of every turn that read the chat's memory earlier (ADR-0292). Retire means
   * forget, so a stored row that cites such a record is withheld as one that cites the message would be (B6.2).
   */
  async retiredRecords(ids:readonly string[]):Promise<Set<string>> {
    if(!ids.length)return new Set();
    const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
    // A recall's answer names its evidence itself; a record of facts keeps them on its unguarded parent (factRecords).
    const [rows,facts]=await Promise.all([this.stores.derived.query(`SELECT id,provenance,created_at FROM derived_artifacts WHERE id=ANY($1::text[])
      AND kind IN ('memory_context','memory_result')`,[[...new Set(ids)]]),factRecords(this.stores.derived,ids)]);
    const records=rows.rows.map(row=>{
      const provenance=row.provenance??{},stored=facts.get(row.id)?.facts??[];
      const evidence=[...Array.isArray(provenance.evidence)?provenance.evidence.map((item:any)=>item?.id):[],
        ...stored.flatMap((fact:any)=>Array.isArray(fact?.sources)?fact.sources:[])].filter(hex);
      const sessions=stored.filter((fact:any)=>fact?.complete!==true&&typeof fact?.session==='string').map((fact:any)=>fact.session as string);
      return {id:row.id as string,evidence,sessions,made:new Date(row.created_at)};
    }).filter(record=>record.evidence.length||record.sessions.length);
    if(!records.length)return new Set();
    const [retired,sessions]=await Promise.all([this.retiredAmong(records.flatMap(record=>record.evidence)),this.retiredSessions(records.flatMap(record=>record.sessions))]);
    const before=(record:{sessions:string[];made:Date})=>record.sessions.some(id=>{const first=sessions.get(id);return first!==undefined&&first<=record.made;});
    return new Set(records.filter(record=>record.evidence.some((id:string)=>retired.has(id))||before(record)).map(record=>record.id));
  }
  async isRetired(reference:SourceReference):Promise<boolean> {
    const rows=(await this.archive.pool.query(`SELECT r.object_id FROM source_observations o
      JOIN source_revisions r ON r.id=o.revision_id WHERE o.event_id=$1
      UNION SELECT target_id AS object_id FROM source_relations WHERE event_id=$1 AND kind='reaction_to'`,[reference.id])).rows;
    if(!rows.length)return (await this.purged([reference.id])).size>0;
    return (await this.stores.control.query('SELECT 1 FROM source_retirements WHERE object_id=ANY($1::text[]) AND retired=true LIMIT 1',
      [rows.map(row=>row.object_id)])).rowCount!==0;
  }
  /**
   * Native Hermes history keeps its own copy of each turn. For the incoming
   * events recorded there, report which are retired (directly or as a reaction
   * to a retired message) and, for each with a retired delivered reply, that
   * reply's event IDs. The revision changes with every retirement decision, so
   * an unchanged revision means nothing in native history needs rechecking.
   * Ids that name a record of long-term memory resting on a retired message
   * are reported as retired too, and listed in `retired_records`, so native
   * history names them as records (ADR-0261, B6.2).
   */
  async historyRetirements(eventIds:string[]) {
    const revision=String((await this.stores.control.query(`SELECT count(*)::text||':'||coalesce(max(created_at)::text,'') AS revision
      FROM source_retirement_history`)).rows[0].revision);
    if(!eventIds.length)return {revision,retired:[] as string[],answered:{} as Record<string,string[]>,retired_records:[] as string[],lapsed_grants:[] as string[]};
    const [retired,memory,reviews,grants]=await Promise.all([this.retiredEvents(eventIds),this.retiredRecords(eventIds),this.retiredReviews(eventIds),this.lapsedGrants(eventIds)]);
    const reactions=(await this.archive.pool.query(`SELECT event_id,target_id FROM source_relations
      WHERE event_id=ANY($1::text[]) AND kind='reaction_to'`,[eventIds])).rows;
    if(reactions.length) {
      const targets=new Set((await this.stores.control.query('SELECT object_id FROM source_retirements WHERE retired=true AND object_id=ANY($1::text[])',
        [reactions.map(row=>row.target_id)])).rows.map(row=>row.object_id));
      for(const row of reactions)if(targets.has(row.target_id))retired.add(row.event_id);
    }
    const records=(await this.archive.pool.query(`SELECT id,kind,scope FROM events WHERE id=ANY($1::text[]) AND kind='telegram_update'`,[eventIds])).rows;
    const replies=await archiveReplyPreviews(this.archive.pool,this.stores.control,records,Infinity);
    const retiredReplies=await this.retiredEvents([...replies.values()].flat().map(reply=>reply.id));
    const answered:Record<string,string[]>={};
    for(const [id,previews] of replies) {
      const ids=[...new Set(previews.map(reply=>reply.id).filter(reply=>retiredReplies.has(reply)))].sort();
      if(ids.length)answered[id]=ids;
    }
    // A message removed for good went with Nocheh's replies to it, which the archive can no longer name (ADR-0456).
    for(const id of await this.purged(eventIds))answered[id]??=[id];
    // A lapsed grant is not retired: only a group's carried notes leave with it, never stored history or the owner's notes.
    return {revision,retired:[...retired,...memory,...reviews].sort(),answered,retired_records:[...memory].sort(),lapsed_grants:[...grants].sort()};
  }
  /** Of these ids, the notes reviews that read a retired message: the one reviewed or any of its batch. A Hermes note a
   *  review wrote rests on them all, so it leaves with any of them (ADR-0292). */
  async retiredReviews(ids:readonly string[]):Promise<Set<string>> {
    const rows=(await this.stores.control.query('SELECT id,source_reference,provenance FROM native_review_jobs WHERE id=ANY($1::text[])',[[...new Set(ids)]])).rows;
    const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
    const read=new Map(rows.map(row=>[row.id as string,[row.source_reference?.id,...Array.isArray(row.provenance?.events)?row.provenance.events.map((event:any)=>event?.id):[]].filter(hex)]));
    const retired=await this.retiredAmong([...read.values()].flat());
    return new Set([...read].filter(([,events])=>events.some(id=>retired.has(id))).map(([id])=>id));
  }
  /** Of these ids, the owner's grants of a fact to a group that no longer hold: not active, or approved in an earlier guard
   *  epoch, which suspends them on their next read (memory-access.ts validateGrant). A group's note copied from one
   *  does not outlive it (ADR-0292). */
  async lapsedGrants(ids:readonly string[]):Promise<Set<string>> {
    return new Set((await this.stores.control.query(`SELECT f.id FROM memory_fact_grants f CROSS JOIN guard_state g CROSS JOIN installation i
      WHERE f.id=ANY($1::text[]) AND g.singleton AND i.singleton AND (f.state<>'active' OR f.binding->>'generation' IS DISTINCT FROM i.generation::text
        OR f.binding->>'epoch' IS DISTINCT FROM g.epoch::text)`,[[...new Set(ids)]])).rows.map(row=>row.id as string));
  }
  async get(principal:Reader,eventId:string) {
    admin(principal);const id=await this.identity(eventId);
    const state=(await this.stores.control.query('SELECT retired,revision,event_id,decision_authority,updated_at FROM source_retirements WHERE object_id=$1',[id])).rows[0];
    const history=(await this.stores.control.query('SELECT revision,retired,event_id,decision_authority,created_at FROM source_retirement_history WHERE object_id=$1 ORDER BY revision DESC',[id])).rows;
    return {event_id:eventId,source_object_id:id,retired:state?.retired??false,revision:state?.revision??0,
      authority:state?.decision_authority??'owner',observation:state?.decision_authority==='telegram'?'telegram_said_gone':
        state?.decision_authority==='off_record'?'marked_off_record':'not_observed',updated_at:state?.updated_at??null,history,
      related_replies:await this.relatedReplies(eventId)};
  }
  /**
   * Delivered assistant replies the owner may also want to retire: the direct
   * reply to any revision of this message, and later replies in the same
   * conversation that repeat a substantial verbatim excerpt of it. Offered
   * only; retiring a message never retires another implicitly.
   */
  async relatedReplies(eventId:string) {
    const events=await this.events(eventId);
    const rows=(await this.archive.pool.query(`SELECT id,kind,scope,received_at,original_text FROM events WHERE id=ANY($1::text[]) AND kind='telegram_update'`,[events])).rows;
    if(!rows.length)return [];
    const scope=rows[0].scope,since=rows.reduce((first,row)=>row.received_at<first?row.received_at:first,rows[0].received_at);
    const related=new Map<string,'reply'|'quote'>();
    for(const previews of (await archiveReplyPreviews(this.archive.pool,this.stores.control,rows,Infinity)).values())
      for(const preview of previews)related.set(preview.id,'reply');
    const excerpts=[...new Set(rows.flatMap(row=>quotedExcerpts(row.original_text?.toString()??'')))].slice(0,10);
    if(excerpts.length) {
      const quotes=(await this.archive.pool.query(`SELECT id FROM events WHERE scope=$1 AND kind='telegram_delivered_message' AND received_at>=$2
        AND EXISTS (SELECT 1 FROM unnest($3::text[]) AS excerpt WHERE strpos(search_text,excerpt)>0) ORDER BY received_at DESC LIMIT 50`,
        [scope,since,excerpts])).rows;
      for(const row of quotes)if(!related.has(row.id))related.set(row.id,'quote');
    }
    if(!related.size)return [];
    const replies=(await this.archive.pool.query(`SELECT id,original_text,received_at FROM events WHERE id=ANY($1::text[]) ORDER BY received_at,id`,[[...related.keys()]])).rows;
    const retired=await this.retiredEvents(replies.map(row=>row.id));
    const result=[];
    for(const reply of replies) {
      let revision=0;
      try{revision=(await this.stores.control.query('SELECT revision FROM source_retirements WHERE object_id=$1',[await this.identity(reply.id)])).rows[0]?.revision??0;}
      catch(error){if(error instanceof HttpError&&error.status===404)continue;throw error;}
      result.push({event_id:reply.id,relation:related.get(reply.id),text:reply.original_text?.toString().slice(0,300)??null,
        received_at:reply.received_at.toISOString(),retired:retired.has(reply.id),revision});
    }
    return result;
  }
  async set(principal:Reader,eventId:string,input:unknown) {
    admin(principal);const body=object(input);
    if(Object.keys(body).some(key=>!['retired','expected_revision','operation_id'].includes(key))||typeof body.retired!=='boolean'||
      !Number.isSafeInteger(body.expected_revision)||Number(body.expected_revision)<0)throw new HttpError(400,'invalid_source_retirement');
    const id=await this.identity(eventId),operationId=string(body.operation_id,200);
    const messageEvents=await this.events(eventId),beside=await this.about([id]);let touched:string[]=[];
    const result=await new OwnerCommands(this.stores.control).run(principal,operationId,
      {kind:'source_retirement',object_id:id,event_id:eventId,retired:body.retired,expected_revision:body.expected_revision},async db=>{
        const state=(await db.query('SELECT revision FROM source_retirements WHERE object_id=$1 FOR UPDATE',[id])).rows[0];
        if((state?.revision??0)!==body.expected_revision)throw new HttpError(409,'source_retirement_conflict');
        // One marked off the record is gone for good from when its removal starts (OffRecordPurge claim).
        if((await db.query('SELECT 1 FROM off_record_purges WHERE object_id=$1',[id])).rowCount)throw new HttpError(404,'source_not_found');
        const revision=Number(body.expected_revision)+1;
        // An owner decision is the owner's, also over one Nocheh made when Telegram said the message is gone.
        await db.query(`INSERT INTO source_retirements(object_id,retired,revision,event_id) VALUES($1,$2,$3,$4)
          ON CONFLICT(object_id) DO UPDATE SET retired=$2,revision=$3,event_id=$4,decision_authority='owner',updated_at=now()`,[id,body.retired,revision,eventId]);
        await db.query('INSERT INTO source_retirement_history(object_id,revision,retired,event_id,operation_id) VALUES($1,$2,$3,$4,$5)',
          [id,revision,body.retired,eventId,operationId]);
        if(body.retired)await db.query(`UPDATE dispatches SET state='cancelled',error_code='source_retired',revision=revision+1,updated_at=now()
          WHERE event_id=ANY($1::text[]) AND state IN ('pending','failed') AND attempts=0`,[messageEvents]);
        touched=[...messageEvents,...beside.reactions,...beside.answers,...await this.naming(db,[...messageEvents,...beside.reactions])];
        return {event_id:eventId,source_object_id:id,retired:body.retired,revision,authority:'owner',observation:'not_observed'};
      // Notes carry across a hide or restore; each carry removes the notes that rest on a hidden message (ADR-0292). Only what
      // is about the message is prepared and reviewed again, not the whole archive (ADR-0462).
      },{notes:'all',refresh:()=>touched});
    return result;
  }
  /**
   * Hide the messages Telegram said are gone (ADR-0319): a reply, reaction or edit Nocheh sent to a message failed with
   * message_not_found. Each such send is checked once. Its message is hidden as the owner's hide would, with Nocheh's own
   * direct replies to it, unless the owner already decided about it; the owner's Undo stands. Replies Nocheh delivers to a
   * hidden message within the next hour are hidden too. Returns each hidden message's events, for the caller to stop a
   * reply that is running for them as the owner's hide does.
   */
  async hideGone(limit=20):Promise<string[][]> {
    const hidden:string[][]=[];
    const sends=(await this.stores.control.query(`SELECT s.id,s.chat,s.message_id FROM chat_sends s
      WHERE s.state='failed' AND s.at>now()-interval '${GONE_LOOKBACK}' AND s.channel='telegram' AND s.error_code='message_not_found'
      AND s.chat IS NOT NULL AND s.message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM telegram_gone_checks c WHERE c.send_id=s.id)
      ORDER BY s.id LIMIT $1`,[limit])).rows;
    for(const send of sends) {
      const object=telegramMessageObject(send.chat,send.message_id),event=await this.liveEvent(object);
      const outcome=!event?'not_archived':await this.decided(object)?'decided':'hidden';
      const replies=outcome==='hidden'?await this.undecidedReplies(event!):[];
      const targets=[...(outcome==='hidden'?[{object,event:event!}]:[]),...replies];
      await this.hideAll(`telegram-gone:${send.id}`,'telegram',targets,async db=>{
        await db.query(`INSERT INTO telegram_gone_checks(send_id,object_id,outcome) VALUES($1,$2,$3) ON CONFLICT(send_id) DO NOTHING`,[send.id,object,outcome]);
      });
      if(targets.length)hidden.push((await Promise.all(targets.map(target=>this.events(target.event)))).flat());
    }
    hidden.push(...await this.hideLateReplies('telegram_gone_checks','telegram','telegram-gone-replies'));
    return hidden;
  }
  /**
   * Hide the messages an edit marked off the record with #OTR (ADR-0404). The Telegram service keeps no words of such an
   * edit, only a mark of its chat and message id; each mark is checked once. Its message is hidden as the owner's hide
   * would, with Nocheh's own direct replies to it, unless the owner already decided about it; the owner's Undo stands. A
   * reply's mark counts only when its sender wrote that message or is the owner. A mark whose message is not archived yet
   * waits a few minutes for it. Returns each hidden message's events, for the caller
   * to stop a reply running for them.
   */
  async hideOffRecord(limit=20):Promise<string[][]> {
    const hidden:string[][]=[];
    const marks=(await this.stores.control.query(`SELECT o.id,o.operation_key,o.created_at>now()-interval '${OFF_RECORD_WAIT}' AS young
      FROM content_operations o WHERE o.kind='telegram_off_record' AND NOT EXISTS (SELECT 1 FROM telegram_off_record_checks c WHERE c.operation_id=o.id)
      ORDER BY o.created_at,o.id LIMIT $1`,[limit])).rows;
    for(const mark of marks) {
      const found=OFF_RECORD_KEY.exec(String(mark.operation_key));
      const object=found?telegramMessageObject(found[1]!,found[2]!):null,event=object?await this.liveEvent(object):null;
      if(object&&!event&&mark.young)continue;
      const outcome=!object?'invalid':!event?'not_archived':found![3]&&!await this.mayMark(event,found![3])?'not_allowed':
        await this.decided(object)?'decided':'hidden';
      const replies=outcome==='hidden'?await this.undecidedReplies(event!):[];
      const targets=[...(outcome==='hidden'?[{object:object!,event:event!}]:[]),...replies];
      await this.hideAll(`telegram-off-record:${mark.id}`,'off_record',targets,async db=>{
        await db.query(`INSERT INTO telegram_off_record_checks(operation_id,object_id,outcome) VALUES($1,$2,$3) ON CONFLICT(operation_id) DO NOTHING`,
          [mark.id,object,outcome]);
      });
      if(targets.length)hidden.push((await Promise.all(targets.map(target=>this.events(target.event)))).flat());
    }
    hidden.push(...await this.hideLateReplies('telegram_off_record_checks','off_record','telegram-off-record-replies'));
    return hidden;
  }
  /**
   * Whether this Telegram account may mark this message off the record by a reply: the owner or an active member, any
   * message; anyone else, only their own.
   */
  private trusted(by:string):boolean {return by===this.owner()||members().memberOf(telegramAccount(by))?.state==='active';}
  private async mayMark(eventId:string,by:string):Promise<boolean> {
    if(this.trusted(by))return true;
    const row=(await this.archive.pool.query(`SELECT convert_from(payload,'UTF8')::jsonb AS payload FROM events WHERE id=$1`,[eventId])).rows[0];
    const message=row?.payload?.message??row?.payload?.edited_message??row?.payload?.channel_post;
    // An export names the account as `user123`.
    return String(message?.from?.id??'')===by||message?.from_id==='user'+by;
  }
  /** Nocheh's reply to a message it hid can land after the hide; it follows the message while that stays hidden by Nocheh. */
  private async hideLateReplies(checks:'telegram_gone_checks'|'telegram_off_record_checks',authority:NochehAuthority,operation:string):Promise<string[][]> {
    const hidden:string[][]=[];
    const recent=(await this.stores.control.query(`SELECT DISTINCT c.object_id FROM ${checks} c JOIN source_retirements r ON r.object_id=c.object_id
      WHERE c.outcome='hidden' AND c.checked_at>now()-interval '${GONE_REPLIES}' AND r.retired AND r.decision_authority=$1`,[authority])).rows;
    for(const row of recent) {
      const event=await this.liveEvent(row.object_id),replies=event?await this.undecidedReplies(event):[];
      if(!replies.length)continue;
      await this.hideAll(`${operation}:${digest(replies.map(reply=>reply.object).sort().join(','))}`,authority,replies);
      hidden.push((await Promise.all(replies.map(reply=>this.events(reply.event)))).flat());
    }
    return hidden;
  }
  /**
   * Nocheh's own notices sent under these ids (the `id` of telegram.notice), every message Telegram returned for them,
   * and these `named` events of Nocheh's own messages that memory never learns, to be removed for good (ADR-0434,
   * ADR-0442): each is hidden as off the record, and the off-record purge (ADR-0405) removes it a few minutes later. One
   * Nocheh hid because Telegram said it is gone, as when the owner deleted it there, is taken too; any other decision
   * stands, such as the owner's. A named event that is neither such a message nor removed already is refused. With
   * `apply` false nothing changes: it only counts. Returns how many messages it found, and how many it hid, or would hide.
   */
  async removeOwnNotices(operationId:string,ids:readonly string[],apply:boolean,named:readonly string[]=[]):Promise<{messages:number;hidden:number}> {
    const keys=[...new Set(ids)].filter(id=>/^[a-f0-9]{64}$/.test(id)).map(id=>`outbound:%:notice:${id}:%`);
    // What Telegram returned for each send is archived as Nocheh's delivered message; its receipt names those events.
    const receipts=keys.length?(await this.stores.control.query(`SELECT r.sources FROM content_operations o JOIN capture_effect_receipts r ON r.operation_id=o.id
      WHERE o.kind='outbound_result' AND r.state='delivered' AND o.operation_key LIKE ANY($1::text[])`,[keys])).rows:[];
    const events=[...new Set(receipts.flatMap(row=>Array.isArray(row.sources)?row.sources:[]).map((reference:any)=>reference?.id)
      .filter((id:unknown):id is string=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id)))];
    const objects=new Set<string>();
    for(const event of events){try{objects.add(await this.identity(event));}catch(error){if(!(error instanceof HttpError))throw error;}}
    const purged=new Set((await this.stores.control.query('SELECT event_id FROM off_record_purged_events WHERE event_id=ANY($1::text[])',[[...new Set(named)]]))
      .rows.map(row=>row.event_id as string));
    for(const event of new Set(named)) {
      if(purged.has(event))continue;
      try {
        if(await this.notLearned((await this.archive.captured(event)).reference)!=='nocheh_message')throw new HttpError(400,'not_own_notice');
        objects.add(await this.identity(event));
      } catch(error){if(error instanceof HttpError&&error.status===404)throw new HttpError(400,'not_own_notice');throw error;}
    }
    const targets:{object:string;event:string}[]=[];
    for(const object of objects){const event=await this.liveEvent(object);if(event&&await this.removable(object))targets.push({object,event});}
    if(apply&&targets.length)await this.hideAll(operationId,'off_record',targets,undefined,['telegram']);
    return {messages:objects.size,hidden:targets.length};
  }
  /**
   * The owner's one-time removal of what was saved before a hashtag kept it off the record (ADR-0457). The command that
   * asks (tools/operations/archive/off_record_cleanup.py) reads which messages are marked; this decides about each and
   * hides them all in one command, and the off-record purge removes them a few minutes later. `events` names one archived
   * event of each marked message, or of an import whose kept export holds one; `places` a message by its chat and id: with
   * `by`, one that a reply of nothing but a hashtag, sent by that account, asks to remove, and with `from`, its writer, also
   * when it is saved only inside another; without `by`, one that is marked and saved only inside another. What was captured live decides over an export's copy. Nocheh's direct replies go too, and a message the
   * owner or Telegram's answer hid before; one the owner brought back stays. With `apply` false nothing changes. `code`
   * names the exact list as it was decided then, and `apply` needs it, so what is removed is what was counted. `gone` names these
   * messages and those removed before, each by its own id and by its events', for the copies an export keeps or brings again (ADR-0469); `events` those of these.
   */
  async removeMarked(principal:Reader,input:unknown) {
    admin(principal);const body=object(input),places=markedPlaces(body.places);
    if(Object.keys(body).some(key=>!['apply','code','events','places'].includes(key))||typeof body.apply!=='boolean'||!Array.isArray(body.events)||
      body.events.length>MOST_MARKED||body.events.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))throw new HttpError(400,'invalid_off_record_removal');
    const named=(await this.archive.pool.query('SELECT o.event_id,r.object_id FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id WHERE o.event_id=ANY($1::text[])',
      [body.events])).rows as {event_id:string;object_id:string}[];
    const saved=await this.savedEvents([...named.map(row=>row.object_id),...places.map(place=>place.object)]);
    const found=new Map<string,string>(),inside=new Map<string,MarkedPlace>(),replies=new Map<string,string>();
    for(const row of named) {
      const events=saved.get(row.object_id)??[];
      if(events.some(event=>event.id===row.event_id&&(event.live||!events.some(other=>other.live))))found.set(row.object_id,row.event_id);
    }
    for(const place of places) {
      const events=saved.get(place.object),event=events?.find(event=>event.live)??events?.[0];
      if(event&&place.by!==undefined&&await this.mayMark(event.id,place.by))found.set(place.object,event.id);
      if(!event&&(place.by===undefined||place.from!==undefined&&(place.from===place.by||this.trusted(place.by)))){found.set(place.object,'');inside.set(place.object,place);}
    }
    const decided=new Map<string,string>(),revisions=new Map<string,number>();
    const decisions=async(objects:string[])=>{for(const row of (await this.stores.control.query('SELECT object_id,retired,decision_authority,revision FROM source_retirements WHERE object_id=ANY($1::text[])',
      [objects])).rows){decided.set(row.object_id,row.retired?row.decision_authority:'brought_back');revisions.set(row.object_id,Number(row.revision));}};
    await decisions([...found.keys()]);
    // Nocheh answers a live message only; an import's own record or a poll that was stopped is none.
    for(const [source,event] of found)if(decided.get(source)!=='brought_back')for(const reply of saved.get(source)?.some(row=>row.live&&row.message)?await this.relatedReplies(event):[])if(reply.relation==='reply') {
      const object=await this.identity(reply.event_id);
      if(!found.has(object))replies.set(object,reply.event_id);
    }
    await decisions([...replies.keys()]);
    const left=new Set(['brought_back','off_record']),targets=[...found,...replies].filter(([object])=>!left.has(decided.get(object)??'')).map(([object,event])=>({object,event}));
    const code=targets.length?digest(canonical(targets.map(target=>[target.object,revisions.get(target.object)??0]).sort())):null;
    const events=[...(await this.savedEvents(targets.map(target=>target.object))).values()].flat(),ids=events.map(event=>event.id);
    const importing=(await this.stores.control.query("SELECT 1 FROM workflow_imports WHERE state IN ('queued','running') LIMIT 1")).rowCount!==0;
    if(body.apply) {
      if(importing)throw new HttpError(409,'import_running');
      if(!code||body.code!==code)throw new HttpError(409,'off_record_list_changed');
      // A message saved only inside others has no record of its own, by which the purge finds those.
      for(const [object,place] of inside)await this.archive.pool.query(`INSERT INTO source_objects(id,platform,namespace,kind,external_id)
        VALUES($1,'telegram',$2,'message',$3) ON CONFLICT DO NOTHING`,[object,canonical(['bot-api','chat',place.chat]),place.id]);
      await this.hideAll('off-record-removal:'+code,'off_record',targets,undefined,['telegram','owner']);
    }
    const counted=(objects:ReadonlyMap<string,unknown>)=>targets.filter(target=>objects.has(target.object)).length,exports=events.filter(event=>event.kind==='import_manifest').length;
    const waiting=[...found.keys()].filter(object=>decided.get(object)==='off_record');
    const purged=(await this.stores.control.query(`SELECT event_id AS id FROM off_record_purged_events
      UNION SELECT object_id FROM source_retirements WHERE retired AND decision_authority='off_record'`)).rows.map(row=>row.id as string);
    return {applied:body.apply,code,importing,messages:counted(found)-counted(inside)-exports,only_inside_others:counted(inside),replies:counted(replies),exports,
      waiting:waiting.length,brought_back:[...found.keys()].filter(object=>decided.get(object)==='brought_back').length,
      tasks:Number((await this.stores.control.query('SELECT count(*) AS n FROM owner_tasks WHERE deleted_at IS NULL AND source_event=ANY($1::text[])',[ids])).rows[0].n),
      events:ids,gone:[...ids,...targets.map(target=>target.object),...waiting.flatMap(object=>(saved.get(object)??[]).map(event=>event.id)),...purged]};
  }
  /** Every archived event of these messages, or of an import's own record, live ones named as such. */
  private async savedEvents(objects:readonly string[]):Promise<Map<string,SavedEvent[]>> {
    const found=new Map<string,SavedEvent[]>();
    for(const row of (await this.archive.pool.query(`SELECT r.object_id,e.id,e.kind,e.kind IN ('telegram_update','telegram_delivered_message') AS live,x.kind='message' AS message FROM source_revisions r
      JOIN source_observations o ON o.revision_id=r.id JOIN events e ON e.id=o.event_id JOIN source_objects x ON x.id=r.object_id
      WHERE r.object_id=ANY($1::text[]) AND x.platform='telegram' AND x.kind IN ('message','event') ORDER BY e.received_at,e.id`,[[...new Set(objects)]])).rows)
      found.set(row.object_id,[...found.get(row.object_id)??[],{id:row.id,kind:row.kind,live:row.live,message:row.message}]);
    return found;
  }
  /** Nobody decided about this message yet, or only Nocheh did, when Telegram said it is gone (ADR-0442). */
  private async removable(object:string):Promise<boolean> {
    const state=(await this.stores.control.query('SELECT retired,decision_authority FROM source_retirements WHERE object_id=$1',[object])).rows[0];
    return !state||state.retired===true&&state.decision_authority==='telegram';
  }
  /** One live Telegram event of this message, a captured update or a delivered reply; null when the archive has none. */
  private async liveEvent(object:string):Promise<string|null> {
    return (await this.archive.pool.query(`SELECT e.id FROM source_revisions r JOIN source_observations o ON o.revision_id=r.id JOIN events e ON e.id=o.event_id
      WHERE r.object_id=$1 AND e.channel='telegram' AND e.kind IN ('telegram_update','telegram_delivered_message') ORDER BY e.received_at,e.id LIMIT 1`,[object])).rows[0]?.id??null;
  }
  private async decided(object:string):Promise<boolean> {
    return (await this.stores.control.query('SELECT 1 FROM source_retirements WHERE object_id=$1',[object])).rowCount!==0;
  }
  /** Nocheh's delivered direct replies to this message that nobody has hidden or brought back yet. Quotes are not followed. */
  private async undecidedReplies(eventId:string):Promise<{object:string;event:string}[]> {
    const replies=(await this.relatedReplies(eventId)).filter(reply=>reply.relation==='reply'&&!reply.retired&&reply.revision===0);
    const result:{object:string;event:string}[]=[];
    for(const reply of replies){const object=await this.identity(reply.event_id);if(!await this.decided(object))result.push({object,event:reply.event_id});}
    return result;
  }
  /** Hide these messages in one command, as the owner's hide does (set), under Nocheh's authority; a message decided
   *  meanwhile is left as it is, except one hidden under one of `over`, whose hide becomes this one (ADR-0442, ADR-0457). */
  private async hideAll(operationId:string,authority:NochehAuthority,targets:{object:string;event:string}[],also?:(db:pg.PoolClient)=>Promise<void>,
    over?:readonly (typeof retirementAuthorities[number])[]):Promise<void> {
    if(!targets.length&&also){
      const db=await this.stores.control.connect();
      try{await also(db);}finally{db.release();}
      return;
    }
    const events=[...(await this.savedEvents(targets.map(target=>target.object))).values()].flat().map(event=>event.id);
    // Nocheh's own message that memory never learns asks for no memory pass when nothing memory holds names it (ADR-0439).
    // Any other hide asks again only for what is about these messages, not for the whole archive (ADR-0462).
    const own=await this.neverLearned(events),beside=await this.about(targets.map(target=>target.object));
    let touched:string[]|false=false;
    await new OwnerCommands(this.stores.control).run({admin:true,scope:null},operationId,
      {kind:'source_retirement',authority,objects:targets.map(target=>target.object)},async db=>{
        const naming=await this.naming(db,[...events,...beside.reactions]);
        if(!own||naming.length)touched=[...events,...beside.reactions,...beside.answers,...naming];
        const take=over?` DO UPDATE SET decision_authority=EXCLUDED.decision_authority,revision=source_retirements.revision+1,updated_at=now()
          WHERE source_retirements.retired AND source_retirements.decision_authority=ANY($4::text[])`:' DO NOTHING';
        for(const target of targets) {
          const row=(await db.query(`INSERT INTO source_retirements(object_id,retired,revision,event_id,decision_authority) VALUES($1,true,1,$2,$3)
            ON CONFLICT(object_id)${take} RETURNING revision,event_id`,[target.object,target.event,authority,...over?[over]:[]])).rows[0];
          if(!row)continue;
          await db.query(`INSERT INTO source_retirement_history(object_id,revision,retired,event_id,operation_id,decision_authority) VALUES($1,$2,true,$3,$4,$5)`,
            [target.object,row.revision,row.event_id,`${operationId}:${target.object}`,authority]);
        }
        await db.query(`UPDATE dispatches SET state='cancelled',error_code='source_retired',revision=revision+1,updated_at=now()
          WHERE event_id=ANY($1::text[]) AND state IN ('pending','failed') AND attempts=0`,[events]);
        await also?.(db);
        return {authority,objects:targets.map(target=>target.object)};
      },{notes:'all',refresh:()=>touched});
  }
  /** Whether every one of these events is Nocheh's own message that memory never learns, such as its card or notice
   *  (ADR-0256): no Honcho write, learning or notes review is ever asked for it. */
  private async neverLearned(events:readonly string[]):Promise<boolean> {
    if(!events.length)return false;
    for(const id of new Set(events)) {
      let source;
      try{source=await this.archive.captured(id);}catch(error){if(error instanceof HttpError&&error.status===404)return false;throw error;}
      if(!await this.notLearned(source.reference))return false;
    }
    return true;
  }
  /** The events that react to these messages, which hiding a message retires too (retiredAmong), and those that answer them. */
  private async about(objects:readonly string[]):Promise<{reactions:string[];answers:string[]}> {
    const rows=(await this.archive.pool.query(`SELECT DISTINCT event_id,kind FROM source_relations WHERE kind IN ('reaction_to','reply_to') AND target_id=ANY($1::text[])`,
      [[...new Set(objects)]])).rows as {event_id:string;kind:string}[];
    const of=(kind:string)=>rows.filter(row=>row.kind===kind).map(row=>row.event_id);
    return {reactions:of('reaction_to'),answers:of('reply_to')};
  }
  /**
   * The sources of what long-term memory holds or works on that names one of these events: a Honcho write that is not retired
   * (as its message or as evidence, which the correction sweep checks), a learning job or a notes review. Read inside the
   * hide's own command, after it holds the guard state.
   */
  private async naming(db:pg.PoolClient,events:readonly string[]):Promise<string[]> {
    if(!events.length)return [];
    return (await db.query(`SELECT r.source_reference->>'id' AS id FROM memory_ingestion_receipts r WHERE r.retired_at IS NULL AND (r.source_reference->>'id'=ANY($1::text[])
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.source_references) evidence(value) WHERE evidence.value->>'id'=ANY($1::text[])))
      UNION SELECT source_reference->>'id' FROM interpretation_jobs WHERE source_reference->>'id'=ANY($1::text[])
      UNION SELECT source_reference->>'id' FROM native_review_jobs WHERE source_reference->>'id'=ANY($1::text[])`,[[...new Set(events)]])).rows.map(row=>row.id as string);
  }
}
