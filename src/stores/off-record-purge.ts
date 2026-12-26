import type pg from 'pg';
import {unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {secret} from '../config.js';
import {canonical,digest} from '../archive.js';
import {isTelegramChat} from '../chats-telegram.js';
import {telegramMessageObject} from '../observed-source.js';
import {emptied} from './derived.js';
import {textValues} from '../guarded.js';
import {messageText} from '../rich-message.js';
import {connectAdminStores,type StorePools} from './connections.js';
import {searchText} from './search-words.js';
import {removeReplacedWrites,requestIngest,retireWrites} from './memory-writes.js';

/** How long after its hide a message is removed: a reply that was running for it has stopped by then. */
const PURGE_AFTER='2 minutes';
/** What a removal reaches. One done when it reached less is done again; raise this when it reaches more. */
const REACH=2;
/** One search of a large installation's saved copies may take minutes. */
const SEARCH_TIME=900000;
/** The fields that hold a message itself, not one another message carries (services/telegram/capture.py OWN). */
const ITSELF=new Set(['message','edited_message','channel_post','edited_channel_post','result']);
/** The fields that only name a message by its chat and id. */
const NAMING=new Set(['message_reaction','message_reaction_count','forward_origin']);
/** What a notice about a to-do list or a poll says of it, beside the list or poll it carries. */
const NOTICED=['tasks','option_text','option_text_entities'];
/** What stays of a carried message that is cut. */
const STUB=['message_id','chat','date','message_thread_id'];
type Json=Record<string,any>;
/** Whether this field of an update or a message holds another message it carries. */
const carries=(key:string,item:unknown,pressed:boolean):item is Json=>!NAMING.has(key)&&(!ITSELF.has(key)||pressed&&key==='message')&&
  !!item&&typeof item==='object'&&!Array.isArray(item)&&(item as Json).message_id!==undefined&&(item as Json).chat?.id!==undefined;
/** The chat and id of every message that a payload carries, at any depth, with more than its id. */
function* carriedIn(value:unknown,pressed=false):Generator<[string,string]> {
  if(Array.isArray(value)){for(const item of value)yield* carriedIn(item);return;}
  if(!value||typeof value!=='object')return;
  for(const [key,item] of Object.entries(value)) {
    if(carries(key,item,pressed)&&Object.keys(item).some(field=>!STUB.includes(field)))yield [String(item.chat.id),String(item.message_id)];
    yield* carriedIn(item,key==='callback_query');
  }
}
/** The longest run of a text's words that a saved copy would hold as it is, to find copies that do not name its id. The
 *  secret check writes *** or a placeholder over what it finds, so a run ends there. */
export function wordsToFind(text:string|null):string|null {
  if(!text)return null;
  const runs=text.split(/[\n\r\t"\\☐☑]+|\*{3}|<(?:pass|key|phrase)_[a-km-np-z2-9]{6}>/).map(run=>run.trim()).filter(run=>run.length>=24).sort((a,b)=>b.length-a.length);
  return runs[0]?Array.from(runs[0]).slice(0,80).join(''):null;
}
/** The words of a Telegram message: its text or caption, and those of its rich message, to-do list or poll. */
function wordsOf(message:Json|null|undefined):string[] {
  if(!message||typeof message!=='object')return [];
  const list=(value:unknown)=>Array.isArray(value)?value.map(item=>item?.text):[];
  return [message.text,message.caption,messageText(null,{message}),message.checklist?.title,...list(message.checklist?.tasks),message.poll?.question,...list(message.poll?.options)]
    .filter((text):text is string=>typeof text==='string');
}
/**
 * An update, or a message, with every message it carries at any depth that is this message cut to its id, as the
 * Telegram service cuts one marked before it was saved (services/telegram/capture.py without_off_record): a quote of it
 * goes too, with what a notice about it says, and nothing stays of one from another chat. The message under a pressed
 * button is one it carries. `words` is what the cut copies said.
 */
export function withoutMessage(value:unknown,chat:string,messageId:string,pressed=false):{payload:unknown;changed:boolean;words:string[]} {
  let changed=false;const words:string[]=[];
  const inside=(item:unknown,press=false)=>{const cut=withoutMessage(item,chat,messageId,press);changed||=cut.changed;words.push(...cut.words);return cut.payload;};
  if(Array.isArray(value)){const payload=value.map(item=>inside(item));return {payload,changed,words};}
  if(!value||typeof value!=='object')return {payload:value,changed,words};
  const kept:Json={};let quoted=false,noticed=false;
  for(const [key,item] of Object.entries(value)) {
    if(carries(key,item,pressed)&&String(item.message_id)===messageId&&String(item.chat.id)===chat) {
      changed||=key==='external_reply'||Object.keys(item).some(field=>!STUB.includes(field));
      quoted||=key==='reply_to_message'||key==='external_reply';noticed||=key==='checklist_message'||key==='poll_message';
      words.push(...wordsOf(item));
      if(key!=='external_reply')kept[key]=Object.fromEntries(STUB.filter(field=>field in item).map(field=>[field,item[field]]));
    } else kept[key]=inside(item,key==='callback_query');
  }
  for(const field of [...quoted?['quote']:[],...noticed?NOTICED:[]])if(field in kept){delete kept[field];changed=true;}
  return {payload:kept,changed,words};
}
/** What long-term memory learns of a message or an update: a quote and a pin are in it, a message it answers is not
 *  (LearningContextRepository.prepare). */
const taught=(payload:unknown)=>JSON.stringify(payload,(key,value)=>key==='reply_to_message'||key==='external_reply'?undefined:value);
const hex=(id:string)=>/^[a-f0-9]{64}$/.test(id);
const parsed=(bytes:Buffer|null):any=>{try{return bytes?.length?JSON.parse(bytes.toString()):null;}catch{return null;}};
/** The messages that a saved update or message carries: their chat and number, by archive object. */
const carriedObjects=(payload:Buffer|null)=>new Map([...carriedIn(parsed(payload))].map(([chat,id])=>[telegramMessageObject(chat,id),{chat,id}]));
/** Whether any of the needles ($1) is in a column of bytes. */
const holds=(column:string)=>`EXISTS (SELECT 1 FROM unnest($1::bytea[]) needle WHERE position(needle IN ${column})>0)`;
/** Whether a list of sources or parents names one of these ids. */
const names=(column:string,ids:string,field='id')=>`(jsonb_typeof(${column})='array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(${column}) item WHERE item->>'${field}'=ANY(${ids}::text[])))`;
/** Records judged by the messages they rest on, never by the ids or words in them: a Fact also names what it was read
 *  beside, and a schedule is a standing order, as a task is. */
const STANDING=`d.kind IN ('learned_memory','schedule_definition','scheduled_prompt')`;
/** A record `d` made only of its own message's or file's words. The same words there are that message's own, so they stay,
 *  but not in the text of an import's file ($3), which holds everyone's. */
const OWN=`(d.kind='memory_input' OR d.artifact_id IS NOT NULL AND NOT coalesce(d.event_id=ANY($3::text[]),false))`;
type Carrier=Awaited<ReturnType<OffRecordPurge['carriers']>>[number];

/**
 * What a portable export asks before it reads and once more after (ADR-0531): whether any message was ever removed for
 * good, the ids of those, which it leaves out with everything made of them, and whether one is still to be removed, so
 * that copies of it are left in what the export reads: a message hidden for it, one that is back, or one carried again by
 * what was saved since the worker's last round. `held` says that the archive itself still has such a message, which an
 * import waits for. `memory_waiting` says it of long-term memory, which forgets after the rest. `revision` moves with
 * every removal.
 */
export async function removals({archive,control}:StorePools):Promise<{removed:boolean;waiting:boolean;held:boolean;memory_waiting:boolean;revision:string;events:string[]}> {
  const events=(await control.query('SELECT event_id FROM off_record_purged_events ORDER BY event_id')).rows.map(row=>row.event_id as string),known=new Set(events);
  const now=(await control.query(`SELECT (SELECT count(*)||':'||coalesce(max(purged_at)::text,'') FROM off_record_purges) AS revision,
    EXISTS (SELECT 1 FROM memory_write_deletions WHERE removed AND state<>'done') OR EXISTS (SELECT 1 FROM memory_ingestion_receipts r
      WHERE (r.source_reference->>'id'=ANY($1::text[]) OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.source_references) item WHERE item->>'id'=ANY($1::text[])))
      AND (r.retired_at IS NULL OR EXISTS (SELECT 1 FROM memory_session_deletions d WHERE d.session_id=r.session_id AND d.state<>'done'))) AS memory_waiting,
    (SELECT capture_sequence FROM off_record_read) AS read`,[events])).rows[0];
  const removed=new Set((await control.query('SELECT object_id FROM off_record_purges WHERE reach>=$1',[REACH])).rows.map(row=>row.object_id as string));
  const asked=(await control.query("SELECT object_id FROM source_retirements WHERE retired AND decision_authority='off_record'")).rows
    .map(row=>row.object_id as string).filter(object=>!removed.has(object)),objects=[...asked,...removed];
  const held=objects.length>0&&(await archive.query(`SELECT DISTINCT r.object_id,o.event_id FROM source_revisions r JOIN source_observations o ON o.revision_id=r.id
    WHERE r.object_id=ANY($1::text[])`,[objects])).rows.some(row=>!removed.has(row.object_id)||!known.has(row.event_id));
  const again=async()=>(await archive.query(`SELECT id,payload FROM events WHERE capture_sequence>$1 AND channel='telegram'
    AND kind IN ('telegram_update','telegram_delivered_message')`,[now.read])).rows.some(row=>!known.has(row.id)&&[...carriedObjects(row.payload).keys()].some(object=>removed.has(object)));
  return {removed:objects.length+events.length>0,waiting:asked.length>0||held||removed.size>0&&now.read!==null&&await again(),held,
    memory_waiting:now.memory_waiting,revision:now.revision+':'+events.length,events};
}

/**
 * Removing a message marked off the record for good (ADR-0405, ADR-0456). The message was hidden first (ADR-0404), so
 * nothing has used it since; a few minutes later its every copy is removed: its observations, files and wire batches from
 * the archive; its guarded copies, readings and transcripts, and every saved context, memory record or cache that holds
 * its id or words; Facts and People claims learned from it; and the copy of it inside other messages that reply to it
 * or pin it, which is cut to its id. What remains names it only by id: its hide, and the ids it had, so every check that
 * a message is hidden still holds for them. The app's own database roles cannot delete or rewrite archived rows, so
 * this runs as a local worker beside the database under the installation administrator, as retention does.
 */
export class OffRecordPurge {
  constructor(readonly stores:StorePools,readonly dataDir:string){}

  /**
   * Remove every message hidden as off the record a while ago that is not removed yet or was removed when a removal reached
   * less, and then those that are back in the archive: a replayed send journal or a new import saves one again. One that
   * fails is tried again next round and holds up no other. Returns how many it removed.
   */
  async run():Promise<number> {
    await this.carriedAgain();
    const hidden=(await this.stores.control.query(`SELECT r.object_id,EXISTS (SELECT 1 FROM off_record_purges p WHERE p.object_id=r.object_id AND p.reach>=${REACH}) AS removed
      FROM source_retirements r WHERE r.retired AND r.decision_authority='off_record' AND r.updated_at<now()-interval '${PURGE_AFTER}'
      ORDER BY removed,r.updated_at,r.object_id`)).rows as {object_id:string;removed:boolean}[];
    const removed=hidden.filter(row=>row.removed).map(row=>row.object_id);
    const back=new Set(!removed.length?[]:(await this.stores.archive.query(`SELECT DISTINCT r.object_id FROM source_revisions r
      JOIN source_observations o ON o.revision_id=r.id WHERE r.object_id=ANY($1::text[])`,[removed])).rows.map(row=>row.object_id as string));
    let count=0;
    for(const row of hidden) {
      if(row.removed&&!back.has(row.object_id))continue;
      try{if(await this.purge(row.object_id))count++;}
      catch(error){console.error(JSON.stringify({event:'off_record_purge',state:'failed',object:row.object_id,code:(error as {code?:unknown})?.code??null}));}
    }
    return count;
  }

  /**
   * A message saved after a removal can carry the removed one again: Telegram puts the whole message into every later reply
   * to it. What was saved since the last round is read, and a removed message found in it is removed once more.
   */
  private async carriedAgain():Promise<void> {
    const {archive,control}=this.stores;
    let read=(await control.query('SELECT capture_sequence FROM off_record_read')).rows[0]?.capture_sequence as string|undefined;
    if(read===undefined) {
      read=String((await archive.query('SELECT coalesce(max(capture_sequence),0) AS last FROM events')).rows[0].last);
      await control.query('INSERT INTO off_record_read(capture_sequence) VALUES($1) ON CONFLICT DO NOTHING',[read]);
    }
    for(;;) {
      // One still being saved a moment ago may take its number before one that is already there, so reading stops at the
      // first that is as new.
      const page=(await archive.query(`SELECT id,capture_sequence,received_at BETWEEN now()-interval '10 seconds' AND now()+interval '1 minute' AS fresh,
        CASE WHEN channel='telegram' AND kind IN ('telegram_update','telegram_delivered_message') THEN payload END AS payload
        FROM events WHERE capture_sequence>$1 ORDER BY capture_sequence LIMIT 500`,[read])).rows as {id:string;capture_sequence:string;fresh:boolean;payload:Buffer|null}[];
      const fresh=page.findIndex(row=>row.fresh),rows=fresh<0?page:page.slice(0,fresh);
      if(!rows.length)return;
      // A removed message that a journal saved again goes again by its ids, with what it carries.
      const again=new Set((await control.query('SELECT event_id FROM off_record_purged_events WHERE event_id=ANY($1::text[])',[rows.map(row=>row.id)])).rows.map(row=>row.event_id as string));
      const carried=new Map(rows.filter(row=>!again.has(row.id)).flatMap(row=>[...carriedObjects(row.payload)]));
      if(carried.size) {
        // What carries a message is found by its chat and number, which a portable package does not bring (ADR-0531).
        for(const {object_id:object} of (await control.query("SELECT object_id FROM source_retirements WHERE object_id=ANY($1::text[]) AND retired AND decision_authority='off_record'",
          [[...carried.keys()]])).rows)await archive.query(`INSERT INTO source_objects(id,platform,namespace,kind,external_id)
          VALUES($1,'telegram',$2,'message',$3) ON CONFLICT DO NOTHING`,[object,canonical(['bot-api','chat',carried.get(object)!.chat]),carried.get(object)!.id]);
        await control.query(`UPDATE off_record_purges SET reach=${REACH}-1 WHERE object_id=ANY($1::text[]) AND reach>=${REACH}`,[[...carried.keys()]]);
      }
      read=String(rows.at(-1)!.capture_sequence);
      await control.query('UPDATE off_record_read SET capture_sequence=$1',[read]);
    }
  }

  /**
   * Whether a reply or a run going on now was given this message, or its words, to work with. Its input must stay as it is
   * until it ends, or it never ends and its own message is never answered. One that began a day ago is not waited for.
   */
  private async inUse(events:string[],words:string[]):Promise<boolean> {
    const inputs=(await this.stores.control.query(`SELECT input_reference->>'id' AS id FROM dispatches WHERE state='running'
      UNION SELECT input_reference->>'id' FROM action_continuations WHERE state='running' UNION SELECT input_reference->>'id' FROM owner_member_asks WHERE state='running'
      UNION SELECT input_reference->>'id' FROM managed_runs WHERE state='running' UNION SELECT input_reference->>'id' FROM native_review_jobs WHERE state='running'
      UNION SELECT input_reference->>'id' FROM interpretation_jobs WHERE state='running'
      UNION SELECT proposal_reference->>'id' FROM background_jobs WHERE state IN ('running','reporting')`)).rows.map(row=>row.id as string|null).filter(id=>id!==null);
    if(!inputs.length)return false;
    return !!(await this.stores.derived.query(`SELECT 1 FROM derived_artifacts d WHERE d.id=ANY($2::text[]) AND d.created_at>now()-interval '1 day'
      AND NOT coalesce(d.event_id=ANY($3::text[]),false) AND (${holds("convert_to(d.provenance::text,'UTF8')")} OR ${holds('d.content')}) LIMIT 1`,
      [[...events.filter(hex),...words].map(needle=>Buffer.from(needle)),inputs,events])).rowCount;
  }

  /** Whether the removal of this message may start, which from then on the owner's Undo cannot stop (SourceRetirementRepository
   *  set). One they brought back since the round began stays. */
  private async claim(object:string):Promise<boolean> {
    return this.within(this.stores.control,async client=>{
      if(!(await client.query("SELECT 1 FROM source_retirements WHERE object_id=$1 AND retired AND decision_authority='off_record' FOR UPDATE",[object])).rowCount)return false;
      await client.query('INSERT INTO off_record_purges(object_id,events,files,copies,records,reach) VALUES($1,0,0,0,0,0) ON CONFLICT DO NOTHING',[object]);
      return true;
    });
  }

  /** Remove one message now; false when the owner brought it back, or while a reply that has it to work with goes on. */
  async purge(object:string):Promise<boolean> {
    const {archive,control,derived}=this.stores;
    const rows=(await archive.query(`SELECT e.id,e.kind,e.bot_id,e.received_at,e.original_text,e.payload,
        CASE WHEN e.kind='telegram_update' THEN convert_from(e.payload,'UTF8')::jsonb->>'update_id' END AS update_id
      FROM source_revisions r JOIN source_observations o ON o.revision_id=r.id JOIN events e ON e.id=o.event_id WHERE r.object_id=$1`,[object])).rows;
    const known=(await control.query('SELECT event_id FROM off_record_purged_events WHERE object_id=$1',[object])).rows.map(row=>row.event_id as string);
    const own=rows.map(row=>row.id as string),before=((await control.query('SELECT reach FROM off_record_purges WHERE object_id=$1',[object])).rows[0]?.reach??0) as number;
    // A send journal replayed at a start saves Nocheh's own message again as it was, under the ids it had. Nothing has used
    // it since, so only what names those ids goes, without another search for its words.
    if(before>=REACH&&own.every(id=>known.includes(id))) {
      if(!await this.claim(object))return false;
      await this.forgetAgain(own);await this.unarchive(object,known);
      return true;
    }
    const carriers=await this.carriers(object,own);
    // The poll batches that brought it, or a message that carries it, are transport records only; every other update in
    // them keeps its own record.
    const wires:string[]=[];
    for(const row of [...rows,...carriers].filter(row=>row.update_id!==null))
      wires.push(...(await archive.query(`SELECT id FROM events WHERE kind='telegram_wire' AND bot_id=$1
        AND received_at BETWEEN $2::timestamptz-interval '1 hour' AND $2::timestamptz+interval '1 hour'
        AND convert_from(payload,'UTF8')::jsonb->'update_ids' @> to_jsonb($3::bigint)`,[row.bot_id,row.received_at,row.update_id])).rows.map(r=>r.id as string));
    // Nothing is ever made from a batch, so no record is searched for one.
    const batches=new Set((await archive.query("SELECT id FROM events WHERE kind='telegram_wire' AND id=ANY($1::text[])",[known])).rows.map(row=>row.id as string));
    const gone=[...new Set([...own,...known.filter(id=>!batches.has(id))])];

    // Its words, as it said them, as its guarded copies and the readings of its files do, and as what carries it does. An
    // import's own record says none: its kept export holds everyone's.
    const said=rows.filter(row=>row.kind!=='import_manifest').map(row=>row.id as string);
    const guarded=(await derived.query('SELECT content FROM guard_revisions WHERE source_id=ANY($1::text[])',[said.map(id=>'events:'+id)])).rows.map(row=>parsed(row.content));
    const readings=(await derived.query("SELECT content FROM derived_artifacts WHERE event_id=ANY($1::text[]) AND kind IN ('transcript','extracted_text')",[said])).rows;
    const words=[...new Set([...rows.flatMap(row=>[row.original_text?.toString(),...Object.values(parsed(row.payload)??{}).flatMap(message=>wordsOf(message as Json))]),
      ...guarded.flatMap(value=>[value?.text,...Object.values(value?.payload??{}).flatMap(message=>wordsOf(message as Json))]),
      ...readings.map(row=>row.content.toString()),...carriers.flatMap(carrier=>carrier.words)]
      .map(text=>wordsToFind(typeof text==='string'?text:null)).filter((value):value is string=>value!==null))];
    if(await this.inUse(gone,words)||!await this.claim(object))return false;
    // The ids are kept first, so the message stays hidden for every check even if this stops halfway; a later run finishes.
    const events=[...new Set([...own,...wires])];
    if(events.length)await control.query(`INSERT INTO off_record_purged_events(event_id,object_id) SELECT unnest($1::text[]),$2 ON CONFLICT DO NOTHING`,[events,object]);

    // Long-term memory learned what a quote or a pin of it said with the message that has it, so that one is learned again
    // without. Every other message that carries it is learned as before.
    const quoting=carriers.filter(carrier=>carrier.taught).map(carrier=>carrier.id);
    // Other messages that carry it, such as a reply or a pin, keep it only as its id, first of all in the copies that are
    // read, so nothing saved while the search below runs has it again. Each is found by what it still carries, so its own
    // archived row is cut last.
    for(const carrier of carriers)await this.recut(carrier);
    const inputs=(await derived.query("SELECT id FROM derived_artifacts WHERE kind='memory_input' AND event_id=ANY($1::text[])",[quoting])).rows.map(row=>row.id as string);
    const records=await this.forget({events:gone,words,named:[...inputs,...await this.sent(gone,carriers.map(carrier=>carrier.id))],
      // A Fact of a message that carries it may hold its words, unless that message says them itself.
      carriers:carriers.filter(carrier=>!words.some(run=>carrier.text?.includes(run))).map(carrier=>carrier.id),quoting,
      imports:!words.length?[]:(await archive.query("SELECT id FROM events WHERE kind='import_manifest'")).rows.map(row=>row.id as string)});
    // From now on a text one of the emptied copies was kept for is checked and saved anew (PreparedContextRepository).
    await control.query('UPDATE off_record_purges SET purged_at=now() WHERE object_id=$1',[object]);
    await this.forgetControl(object,gone);

    await this.relearn(quoting,await this.beside(quoting,gone));
    for(const carrier of carriers)await archive.query('UPDATE events SET payload=$2,wire=$3 WHERE id=$1',[carrier.id,Buffer.from(canonical(carrier.payload)),
      carrier.wire===null?null:Buffer.from(canonical(carrier.wire))]);

    const all=[...new Set([...events,...known])],files=await this.unarchive(object,all);
    await control.query(`UPDATE off_record_purges SET events=greatest(events,$2),files=files+$3,copies=greatest(copies,$4),records=records+$5,reach=${REACH} WHERE object_id=$1`,
      [object,all.length,files,carriers.length,records]);
    return true;
  }

  /**
   * The archive, last: the message's files while their rows still name them, so a later run finds one that could not be
   * deleted; then its observations and the batches that carried it. Returns how many files went.
   */
  private async unarchive(object:string,events:string[]):Promise<number> {
    const {archive}=this.stores;let files=0;
    for(const {file_hash:hash} of (await archive.query(`SELECT DISTINCT a.file_hash FROM artifacts a WHERE a.event_id=ANY($1::text[]) AND a.file_hash IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM artifacts b WHERE b.file_hash=a.file_hash AND NOT (b.event_id=ANY($1::text[])))`,[events])).rows) {
      if(!hex(hash))continue;
      try {await unlink(join(this.dataDir,'files',hash));files++;}
      catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    }
    await this.within(archive,async client=>{
      await client.query('DELETE FROM source_relations WHERE event_id=ANY($1::text[])',[events]);
      await client.query('DELETE FROM source_observations WHERE event_id=ANY($1::text[])',[events]);
      await client.query('DELETE FROM source_revisions r WHERE r.object_id=$1 AND NOT EXISTS (SELECT 1 FROM source_observations o WHERE o.revision_id=r.id)',[object]);
      await client.query('DELETE FROM artifacts WHERE event_id=ANY($1::text[])',[events]);
      await client.query('DELETE FROM events WHERE id=ANY($1::text[])',[events]);
    });
    return files;
  }

  /**
   * The live updates and messages, other than its own, that carry this message, each with it cut out. Its chat and id are
   * its object's, so a message only an import brought is found too, where the export shares Telegram's own numbers
   * (observedSource); an export of a private chat or a basic group numbers its messages apart, so nothing is looked for.
   */
  async carriers(object:string,own:string[]) {
    const place=(await this.stores.archive.query("SELECT namespace,external_id FROM source_objects WHERE id=$1 AND platform='telegram' AND kind='message'",[object])).rows[0];
    let space:unknown;try{space=JSON.parse(place?.namespace??'null');}catch{space=null;}
    if(!Array.isArray(space)||space[0]!=='bot-api'||space[1]!=='chat'||!isTelegramChat(String(space[2]))||!/^\d{1,20}$/.test(place.external_id))return [];
    const chat=String(space[2]),message=place.external_id as string;
    const rows=(await this.stores.archive.query(`SELECT id,bot_id,received_at,payload,wire,original_text FROM events WHERE channel='telegram'
      AND kind IN ('telegram_update','telegram_delivered_message') AND NOT (id=ANY($1::text[]))
      AND convert_from(payload,'UTF8') ~ $2 AND convert_from(payload,'UTF8') ~ $3`,[own,`"message_id":"?${message}[^0-9]`,`"id":"?${chat}[^0-9]`])).rows;
    return rows.flatMap(row=>{
      const saved=JSON.parse(row.payload.toString()),cut=withoutMessage(saved,chat,message);
      if(!cut.changed)return [];
      // What Telegram answered to a send, which repeats the message in the payload.
      const wire=row.wire?withoutMessage(JSON.parse(row.wire.toString()),chat,message).payload:null,update=(cut.payload as {update_id?:unknown}).update_id;
      return [{id:row.id as string,bot_id:row.bot_id as string,received_at:row.received_at as Date,update_id:Number.isSafeInteger(update)?String(update):null,
        text:(row.original_text?.toString()??null) as string|null,payload:cut.payload,wire,words:cut.words,chat,message,taught:taught(saved)!==taught(cut.payload)}];
    });
  }

  /** The records of Nocheh's sends whose answer from Telegram, kept encoded, holds the message or one that carries it,
   *  and of what the sends of the message itself asked for. */
  private async sent(gone:string[],carriers:string[]):Promise<string[]> {
    const answers=(await this.stores.control.query(`SELECT r.derived_id,o.operation_key,${names('r.sources','$2')} AS own
      FROM capture_effect_receipts r JOIN content_operations o ON o.id=r.operation_id WHERE o.kind='outbound_result' AND ${names('r.sources','$1')}`,
      [[...gone,...carriers],gone])).rows;
    const asked=answers.filter(row=>row.own&&row.operation_key.endsWith(':result')).map(row=>row.operation_key.slice(0,-':result'.length)+':intent');
    return [...answers.map(row=>row.derived_id as string),...!asked.length?[]:(await this.stores.control.query(`SELECT r.derived_id FROM capture_effect_receipts r
      JOIN content_operations o ON o.id=r.operation_id WHERE o.operation_key=ANY($1::text[])`,[asked])).rows.map(row=>row.derived_id as string)];
  }

  /** The other messages that Facts and People claims retired with a quoting message (forget) rested on as well. */
  private async beside(quoting:string[],gone:string[]):Promise<string[]> {
    if(!quoting.length)return [];
    return (await this.stores.derived.query(`SELECT DISTINCT item->>'id' AS id FROM (
        SELECT v.evidence FROM learned_versions v JOIN derived_artifacts d ON d.id=v.derived_id WHERE v.retired AND v.author<>'owner' AND length(d.content)=0
        UNION ALL SELECT evidence FROM entity_claim_versions WHERE retired AND author<>'owner' AND content='') v,jsonb_array_elements(v.evidence) item
      WHERE ${names('v.evidence','$1')} AND NOT (item->>'id'=ANY($1::text[])) AND NOT (item->>'id'=ANY($2::text[]))`,[quoting,gone])).rows.map(row=>row.id as string);
  }

  /** Ask long-term memory to learn those of these messages that it holds again as they are now. What it wrote of the
   *  quoting ones holds the removed words, so it leaves memory as the removed message does (ADR-0461). */
  private async relearn(quoting:string[],beside:string[]):Promise<void> {
    if(!quoting.length&&!beside.length)return;
    await this.within(this.stores.control,async client=>{
      const written=(await client.query(`SELECT id,source_reference->>'id' AS event,retired_at IS NULL AS held FROM memory_ingestion_receipts
        WHERE source_reference->>'id'=ANY($1::text[])`,[[...quoting,...beside]])).rows;
      const quotes=written.filter(row=>quoting.includes(row.event)).map(row=>row.id as string);
      await retireWrites(client,quotes,true);await removeReplacedWrites(client,quotes);
      await requestIngest(client,written.filter(row=>row.held).map(row=>row.event as string));
    });
  }

  /**
   * A carrier's guarded copies follow its new payload: each holds the message it carries only as its id. What was learned
   * with the carrier beside it, or from it, is held to the carrier as it was then by a digest of its copy, so that digest
   * follows too: it still says the same, but for a quote or a pin, which memory learns again (relearn).
   */
  private async recut({id:event,text,payload,chat,message}:Carrier):Promise<void> {
    const id=`events:${event}`,input=canonical({text,payload}),hash=digest(input),digests:Record<string,string>={};
    const source=(await this.stores.derived.query('SELECT input FROM guard_sources WHERE id=$1',[id])).rows[0];
    if(!source)return;
    const moved=(before:unknown,after:unknown)=>{const old=digest(canonical(before)),next=digest(canonical(after));if(before&&old!==next)digests[old]=next;};
    moved(parsed(source.input),JSON.parse(input));
    const revisions=(await this.stores.derived.query('SELECT id,content FROM guard_revisions WHERE source_id=$1',[id])).rows.flatMap(row=>{
      const value=parsed(row.content);if(!value)return [];
      const content={...value,payload:withoutMessage(value.payload,chat,message).payload};
      moved(value,content);return [{id:row.id as string,content}];
    });
    const follow=(table:string)=>`UPDATE ${table} v SET dependencies=(SELECT jsonb_agg(CASE WHEN item->>'source_id'=$1 AND $2::jsonb ? (item->>'value_hash')
      THEN item||jsonb_build_object('value_hash',$2::jsonb->(item->>'value_hash')) ELSE item END ORDER BY n) FROM jsonb_array_elements(v.dependencies) WITH ORDINALITY x(item,n))
      WHERE ${names('v.dependencies','ARRAY[$1]','source_id')}`;
    // Memory's receipts first: the copies still show the old digest if this stops here, and a later run finishes.
    if(Object.keys(digests).length)await this.stores.control.query(follow('memory_ingestion_receipts'),[id,JSON.stringify(digests)]);
    await this.within(this.stores.derived,async client=>{
      if(Object.keys(digests).length)await client.query(follow('learned_versions'),[id,JSON.stringify(digests)]);
      await client.query('UPDATE guard_sources SET input=$2,input_hash=$3 WHERE id=$1',[id,Buffer.from(input),hash]);
      for(const revision of revisions)await client.query('UPDATE guard_revisions SET content=$2,search_text=$3,input_hash=$4 WHERE id=$1',
        [revision.id,Buffer.from(canonical(revision.content)),searchText(textValues(revision.content).join('\n')),hash]);
      await client.query('DELETE FROM guard_fragments WHERE source_id=$1',[id]);
      // What an import kept of these copies beside them holds the message as it came.
      await client.query('DELETE FROM portable_records WHERE record_key=ANY($1::text[])',[[id,...revisions.map(revision=>revision.id)]]);
    });
  }

  /**
   * Every saved record that holds one of these ids or the message's words, and the ones named by id (`named`), loses its
   * content; rows stay, so nothing pointing at them breaks, and a read of one finds nothing to use. Another message's own
   * copies that hold the same words stay. Facts and People claims are judged by the messages they rest on: one that rests
   * on this message, alone or with others, on one that quotes or pins it, which is learned again, or on another that
   * carries it and says its words, is retired and emptied; one the owner wrote goes only with those words or this message,
   * and one that was only read beside it stays, without it. Returns how many records it emptied.
   */
  private async forget({events,words,named,carriers,quoting,imports}:Record<'events'|'words'|'named'|'carriers'|'quoting'|'imports',string[]>):Promise<number> {
    const needles=[...events.filter(hex),...words];
    if(!needles.length&&!named.length)return 0;
    const bytes=needles.map(needle=>Buffer.from(needle)),empty=Buffer.from('');
    return this.within(this.stores.derived,async client=>{
      const ids=async(sql:string,args:unknown[],field='id')=>(await client.query(sql,args)).rows.map(row=>row[field] as string);
      const records=await ids(`UPDATE derived_artifacts d SET content=$2,search_text='' WHERE length(d.content)>0 AND (d.event_id=ANY($4::text[]) OR d.id=ANY($5::text[])
        OR NOT ${STANDING} AND (${holds("convert_to(d.provenance::text,'UTF8')")} OR ${holds('d.content')} AND NOT ${OWN})) RETURNING d.id`,[bytes,empty,imports,events,named]);
      // What the secret check found in an emptied text.
      records.push(...await ids(`UPDATE derived_artifacts d SET content=$2,search_text='' WHERE d.kind='guard_result' AND length(d.content)>0 AND ${names("d.provenance->'parents'",'$1')} RETURNING d.id`,[records,empty]));
      const rests=`(${names('v.evidence','$2')} OR v.author<>'owner' AND ${names('v.evidence','$4')})`;
      // A Fact keeps the words it was learned from beside its own. One already empty was emptied by an earlier worker.
      const facts=await ids(`UPDATE learned_versions v SET retired=true FROM derived_artifacts d WHERE d.id=v.derived_id
        AND (length(d.content)=0 OR ${rests} OR ${names('v.evidence','$3')} AND ${holds('d.content')}) RETURNING v.derived_id`,[bytes,events,carriers,quoting],'derived_id');
      await client.query(`UPDATE derived_artifacts SET content=$2,search_text='',provenance=CASE WHEN provenance ? 'learning' THEN jsonb_set(provenance #- '{learning,quote}','{learning,subject}','""') ELSE provenance END
        WHERE id=ANY($1::text[]) OR kind='learned_memory' AND event_id=ANY($3::text[])`,[facts,empty,events]);
      const bare=await ids(`UPDATE learned_entries e SET subject='' WHERE EXISTS (SELECT 1 FROM learned_versions v WHERE v.entry_id=e.id AND v.derived_id=ANY($1::text[]))
        AND NOT EXISTS (SELECT 1 FROM learned_versions v WHERE v.entry_id=e.id AND NOT (v.derived_id=ANY($1::text[]))) RETURNING e.id`,[facts]);
      const claims=await ids(`UPDATE entity_claim_versions v SET retired=true,content='' WHERE ${rests} OR ${names('v.evidence','$3')} AND ${holds("convert_to(v.content,'UTF8')")}
        RETURNING v.claim_id`,[bytes,events,carriers,quoting],'claim_id');
      bare.push(...await ids(`UPDATE entity_claims e SET predicate='' WHERE e.id=ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM entity_claim_versions v WHERE v.claim_id=e.id AND v.content<>'')
        RETURNING e.id`,[claims]));
      const read=[...events.map(id=>'events:'+id),...await ids("SELECT 'derived_artifacts:'||id AS id FROM derived_artifacts WHERE event_id=ANY($1::text[])",[events])];
      await client.query(`UPDATE learned_versions v SET dependencies=(SELECT coalesce(jsonb_agg(item ORDER BY n),'[]') FROM jsonb_array_elements(v.dependencies) WITH ORDINALITY x(item,n)
        WHERE NOT (item->>'source_id'=ANY($1::text[]))) WHERE ${names('v.dependencies','$1','source_id')} AND NOT v.retired`,[read]);
      records.push(...facts);
      // A guarded copy of an archived message or file is that message's own; one of a record goes with its record.
      const copy=(column:string)=>`(g.event_id=ANY($3::text[]) OR g.kind='derived_artifacts' AND (g.source_id=ANY($4::text[])
        OR ${holds(column)} AND NOT EXISTS (SELECT 1 FROM derived_artifacts d WHERE d.id=g.source_id AND length(d.content)>0)))`;
      const revisions=(await client.query(`UPDATE guard_revisions r SET content=$2,search_text='' FROM guard_sources g WHERE g.id=r.source_id AND length(r.content)>0
        AND ${copy('r.content')}`,[bytes,empty,events,records])).rowCount??0;
      const sources=(await client.query(`UPDATE guard_sources g SET input=$2 WHERE length(g.input)>0 AND ${copy('g.input')}`,[bytes,empty,events,records])).rowCount??0;
      // Parts of a check in progress and prepared values are caches, made again when needed. What an earlier installation's
      // export brought is kept as history only, its bytes encoded.
      const parts=(await client.query(`DELETE FROM guard_fragments WHERE source_id IN (SELECT id FROM guard_sources WHERE event_id=ANY($2::text[])) OR ${holds('content')}`,[bytes,events])).rowCount??0;
      const values=(await client.query(`DELETE FROM runtime_prepared_values WHERE ${holds('content')}`,[bytes])).rowCount??0;
      const history=(await client.query(`DELETE FROM portable_records WHERE ${holds('content')} OR record_key=ANY($2::text[])
        OR ${holds(`CASE WHEN record_type=ANY($3::text[]) THEN decode(convert_from(content,'UTF8')::json->'value'->>CASE record_type WHEN 'guard_sources' THEN 'input' ELSE 'content' END,'base64') END`)}`,
        [bytes,[...records,...records.map(id=>'derived_artifacts:'+id),...bare],['derived_artifacts','guard_sources','guard_revisions','guard_fragments','runtime_prepared_values']])).rowCount??0;
      return records.length+revisions+sources+parts+values+history;
    });
  }

  /** The copies made of a removed message that was saved again under the ids it had. */
  private async forgetAgain(events:string[]):Promise<void> {
    const empty=Buffer.from('');
    await this.within(this.stores.derived,async client=>{
      await client.query("UPDATE derived_artifacts SET content=$2,search_text='' WHERE event_id=ANY($1::text[]) AND length(content)>0",[events,empty]);
      const sources=(await client.query('SELECT id FROM guard_sources WHERE id=ANY($1::text[]) OR event_id=ANY($2::text[])',[events.map(id=>'events:'+id),events])).rows.map(row=>row.id as string);
      await client.query("UPDATE guard_revisions SET content=$2,search_text='' WHERE source_id=ANY($1::text[]) AND length(content)>0",[sources,empty]);
      await client.query('UPDATE guard_sources SET input=$2 WHERE id=ANY($1::text[]) AND length(input)>0',[sources,empty]);
      await client.query('DELETE FROM guard_fragments WHERE source_id=ANY($1::text[])',[sources]);
    });
  }

  /**
   * What the control database keeps of the message's words beside its id: what auto update read in it, and suggested in
   * it to later reads; a change to a task still waiting for the owner, or refused; a question about a member; and a
   * People card's reason. A card still waiting goes whole, so a later message may ask again. A task made from it, and an
   * answered card's person or project, stay the owner's. A request that lost its words with the message is closed: nobody
   * can read it to decide. Memory's space no longer starts at it.
   */
  private async forgetControl(object:string,events:string[]):Promise<void> {
    await this.within(this.stores.control,async client=>{
      // The reactions an export lists on it, and what auto update read in them (ADR-0464).
      await client.query('DELETE FROM exported_reactions WHERE target_id=$1',[object]);
      await client.query("DELETE FROM task_reads WHERE put->>'object'=$1",[object]);
      await client.query("UPDATE task_reads SET answer=NULL,applied='[]'::jsonb,unsure='[]'::jsonb WHERE event_id=ANY($1::text[])",[events]);
      const suggested=`jsonb_each(CASE WHEN jsonb_typeof(answer#>'{aliases,suggested}')='object' THEN answer#>'{aliases,suggested}' ELSE '{}' END) x(name,item)`;
      await client.query(`UPDATE task_reads SET answer=jsonb_set(answer,'{aliases,suggested}',(SELECT coalesce(jsonb_object_agg(name,item),'{}') FROM ${suggested} WHERE NOT (item->>'event'=ANY($1::text[]))))
        WHERE EXISTS (SELECT 1 FROM ${suggested} WHERE item->>'event'=ANY($1::text[]))`,[events]);
      await client.query("DELETE FROM owner_task_requests WHERE state<>'done' AND source_reference->>'id'=ANY($1::text[])",[events]);
      await client.query("UPDATE owner_member_asks SET question='[removed]' WHERE owner_event=ANY($1::text[])",[events]);
      const waiting="SELECT id FROM memory_entity_suggestions WHERE status='pending' AND source_reference->>'id'=ANY($1::text[])";
      await client.query(`UPDATE memory_entity_suggestions SET merged_into=NULL,revision=revision+1,updated_at=now() WHERE merged_into IN (${waiting})`,[events]);
      await client.query(`DELETE FROM memory_entity_suggestions WHERE id IN (${waiting})`,[events]);
      await client.query("UPDATE memory_entity_suggestions SET reason='' WHERE source_reference->>'id'=ANY($1::text[])",[events]);
      const close=async(table:string,open:string,change:string)=>{
        const rows=(await client.query(`SELECT id,proposal_reference->>'id' AS record FROM ${table} WHERE ${open}`)).rows as {id:string;record:string}[];
        const lost=await emptied(this.stores.derived,rows.map(row=>row.record)),ids=rows.filter(row=>lost.has(row.record)).map(row=>row.id);
        if(ids.length)await client.query(`UPDATE ${table} SET ${change},revision=revision+1 WHERE id=ANY($1::text[]) AND ${open}`,[ids]);
      };
      const closed="error_code='source_retired',updated_at=now()";
      await close('telegram_action_requests',"state IN ('proposed','approved')",`state='cancelled',${closed}`);
      await close('controlled_actions',"state IN ('proposed','approved')",`state='rejected',${closed}`);
      await close('background_jobs',"state='proposed'",`state='stopped',finished_at=now(),${closed}`);
      await close('knowledge_proposals',"state IN ('review','queued','waiting')",`state='cancelled',${closed}`);
      await close('action_permissions','revoked_at IS NULL','revoked_at=now()');
      for(const {id} of (await client.query("SELECT id FROM memory_generations WHERE root_reference->>'id'=ANY($1::text[]) FOR UPDATE",[events])).rows) {
        const sources=(await client.query(`SELECT source_reference FROM memory_ingestion_receipts WHERE generation=$1 AND NOT EXISTS (SELECT 1 FROM off_record_purged_events p
          WHERE p.event_id=source_reference->>'id') ORDER BY retired_at IS NOT NULL,created_at,id LIMIT 500`,[id])).rows.map(row=>row.source_reference as {id:string});
        const there=new Set((await this.stores.archive.query('SELECT id FROM events WHERE id=ANY($1::text[])',[sources.map(source=>source.id)])).rows.map(row=>row.id as string));
        const next=sources.find(source=>there.has(source.id));
        if(next)await client.query('UPDATE memory_generations SET root_reference=$2 WHERE id=$1',[id,JSON.stringify(next)]);
      }
    });
  }

  private async within<T>(pool:pg.Pool,change:(client:pg.PoolClient)=>Promise<T>):Promise<T> {
    const client=await pool.connect();
    try {await client.query('BEGIN');const result=await change(client);await client.query('COMMIT');return result;}
    catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>process.exit(0));
  const stores=connectAdminStores({host:'127.0.0.1',user:'nocheh',password:secret('POSTGRES_PASSWORD'),application_name:'nocheh-off-record-purge'},SEARCH_TIME);
  const purge=new OffRecordPurge(stores,process.env.NOCHEH_DATA_DIR??'/data');
  // A removal that fails is tried again on the next round; the message stays hidden meanwhile.
  for(;;) {
    try {const removed=await purge.run();if(removed)console.log(JSON.stringify({event:'off_record_purge',state:'removed',messages:removed}));}
    catch(error) {console.error(JSON.stringify({event:'off_record_purge',state:'failed',code:(error as {code?:unknown})?.code??null}));}
    await delay(60000);
  }
}
