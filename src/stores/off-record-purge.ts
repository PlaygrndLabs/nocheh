import {unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {secret} from '../config.js';
import {canonical,digest} from '../archive.js';
import {textValues} from '../guarded.js';
import {connectAdminStores,type StorePools} from './connections.js';
import {searchText} from './search-words.js';

/** How long after its hide a message is removed: a reply that was running for it has stopped by then. */
const PURGE_AFTER='2 minutes';
const MESSAGE_KINDS=['message','edited_message','channel_post','edited_channel_post'];
const NESTED=['reply_to_message','pinned_message'];
/** The longest run of a message's words that a saved copy would hold as it is, to find copies that do not name its id. */
export function wordsToFind(text:string|null):string|null {
  if(!text)return null;
  const runs=text.split(/[\n\r\t"\\]+/).map(run=>run.trim()).filter(run=>run.length>=24).sort((a,b)=>b.length-a.length);
  return runs[0]?.slice(0,80)??null;
}
/** A payload with every message it carries that is this message cut to its id, and a reply's quote of it dropped. */
export function withoutMessage(payload:unknown,chat:string,messageId:string):{payload:unknown;changed:boolean} {
  if(!payload||typeof payload!=='object'||Array.isArray(payload))return {payload,changed:false};
  let changed=false;const value={...payload as Record<string,unknown>};
  for(const kind of MESSAGE_KINDS) {
    const message=value[kind];
    if(!message||typeof message!=='object'||Array.isArray(message))continue;
    const copy={...message as Record<string,unknown>};
    for(const key of NESTED) {
      const nested=copy[key] as Record<string,unknown>|undefined;
      if(!nested||typeof nested!=='object'||String(nested.message_id)!==messageId)continue;
      const where=nested.chat as Record<string,unknown>|undefined;
      if(where&&String(where.id)!==chat)continue;
      copy[key]=Object.fromEntries(['message_id','chat','date','message_thread_id'].filter(field=>field in nested).map(field=>[field,nested[field]]));
      if(key==='reply_to_message')delete copy.quote;
      changed=true;
    }
    value[kind]=copy;
  }
  return {payload:value,changed};
}
const hex=(id:string)=>/^[a-f0-9]{64}$/.test(id);

/**
 * Removing a message marked off the record for good (ADR-0405). The message was hidden first (ADR-0404), so nothing has
 * used it since; a few minutes later its every copy is removed: its observations, files and wire batches from the
 * archive; its guarded copies, readings and transcripts, and every saved context, memory record or cache that holds its
 * id or words; Facts and People claims learned from it; and the copy of it inside other messages that reply to it
 * or pin it, which is cut to its id. What remains names it only by id: its hide, and the ids it had, so every check that
 * a message is hidden still holds for them. The app's own database roles cannot delete or rewrite archived rows, so
 * this runs as a local worker beside the database under the installation administrator, as retention does.
 */
export class OffRecordPurge {
  constructor(readonly stores:StorePools,readonly dataDir:string){}

  /** Remove the messages hidden as off the record a while ago that are not removed yet. Returns how many it removed. */
  async run(limit=5):Promise<number> {
    const due=(await this.stores.control.query(`SELECT r.object_id FROM source_retirements r WHERE r.retired AND r.decision_authority='off_record'
      AND r.updated_at<now()-interval '${PURGE_AFTER}' AND NOT EXISTS (SELECT 1 FROM off_record_purges p WHERE p.object_id=r.object_id)
      ORDER BY r.updated_at LIMIT $1`,[limit])).rows;
    for(const row of due)await this.purge(row.object_id);
    return due.length;
  }

  async purge(object:string):Promise<void> {
    const archive=this.stores.archive,control=this.stores.control;
    const rows=(await archive.query(`SELECT e.id,e.kind,e.scope,e.source_id,e.bot_id,e.received_at,e.original_text,
        CASE WHEN e.kind='telegram_update' THEN convert_from(e.payload,'UTF8')::jsonb->>'update_id' END AS update_id
      FROM source_revisions r JOIN source_observations o ON o.revision_id=r.id JOIN events e ON e.id=o.event_id WHERE r.object_id=$1`,[object])).rows;
    // The ids are kept first, so the message stays hidden for every check even if this stops halfway; a later run finishes.
    const known=(await control.query('SELECT event_id FROM off_record_purged_events WHERE object_id=$1',[object])).rows.map(row=>row.event_id as string);
    const live=rows.find(row=>row.kind==='telegram_update'||row.kind==='telegram_delivered_message');
    const chat=live?.scope as string|undefined,messageId=live?.source_id as string|undefined;
    const since=rows.reduce((first:Date|null,row)=>!first||row.received_at<first?row.received_at:first,null);
    // The poll batches that carried it are transport records only; every other update in them keeps its own record.
    const wires:string[]=[];
    for(const row of rows.filter(row=>row.update_id!==null))
      wires.push(...(await archive.query(`SELECT id FROM events WHERE kind='telegram_wire' AND bot_id=$1
        AND received_at BETWEEN $2::timestamptz-interval '1 hour' AND $2::timestamptz+interval '1 hour'
        AND convert_from(payload,'UTF8')::jsonb->'update_ids' @> to_jsonb($3::bigint)`,[row.bot_id,row.received_at,row.update_id])).rows.map(r=>r.id as string));
    const events=[...new Set([...rows.map(row=>row.id as string),...wires])];
    if(events.length)await control.query(`INSERT INTO off_record_purged_events(event_id,object_id) SELECT unnest($1::text[]),$2 ON CONFLICT DO NOTHING`,[events,object]);
    const gone=[...new Set([...events,...known])];
    const words=[...new Set(rows.map(row=>wordsToFind(row.original_text?.toString()??null)).filter((value):value is string=>value!==null))];

    // Other messages that carry it, a reply or a pin, keep it only as its id.
    let copies=0;
    if(chat&&messageId&&since) {
      const carriers=(await archive.query(`SELECT id,payload,original_text FROM events WHERE scope=$1 AND channel='telegram'
        AND kind IN ('telegram_update','telegram_delivered_message') AND NOT (id=ANY($2::text[])) AND received_at>=$3
        AND EXISTS (SELECT 1 FROM jsonb_each(convert_from(payload,'UTF8')::jsonb) m(key,value) WHERE m.key=ANY($5::text[])
          AND jsonb_typeof(m.value)='object' AND (m.value->'reply_to_message'->>'message_id'=$4 OR m.value->'pinned_message'->>'message_id'=$4))`,
        [chat,gone,since,messageId,MESSAGE_KINDS])).rows;
      for(const carrier of carriers) {
        const cut=withoutMessage(JSON.parse(carrier.payload.toString()),chat,messageId);
        if(!cut.changed)continue;
        await archive.query('UPDATE events SET payload=$2 WHERE id=$1',[carrier.id,Buffer.from(canonical(cut.payload))]);
        await this.recut(carrier.id,carrier.original_text?.toString()??null,cut.payload,chat,messageId);
        copies++;
      }
    }

    // Its saved copies outside the archive: guarded copies, readings, contexts, memory records, caches.
    const records=await this.forget(gone,words);
    // Facts and People claims learned from it.
    await this.forgetLearned(gone);

    // The archive, last: its observations, files and the batches that carried it.
    const client=await archive.connect();let hashes:string[]=[];
    try {
      await client.query('BEGIN');
      hashes=(await client.query('SELECT DISTINCT file_hash FROM artifacts WHERE event_id=ANY($1::text[]) AND file_hash IS NOT NULL',[gone])).rows.map(row=>row.file_hash as string);
      await client.query('DELETE FROM source_relations WHERE event_id=ANY($1::text[])',[gone]);
      await client.query('DELETE FROM source_observations WHERE event_id=ANY($1::text[])',[gone]);
      await client.query('DELETE FROM source_revisions r WHERE r.object_id=$1 AND NOT EXISTS (SELECT 1 FROM source_observations o WHERE o.revision_id=r.id)',[object]);
      await client.query('DELETE FROM artifacts WHERE event_id=ANY($1::text[])',[gone]);
      await client.query('DELETE FROM events WHERE id=ANY($1::text[])',[gone]);
      await client.query('COMMIT');
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
    let files=0;
    for(const hash of hashes) {
      if(!hex(hash)||(await archive.query('SELECT 1 FROM artifacts WHERE file_hash=$1 LIMIT 1',[hash])).rowCount)continue;
      try {await unlink(join(this.dataDir,'files',hash));files++;}
      catch(error) {if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    }
    await control.query(`INSERT INTO off_record_purges(object_id,events,files,copies,records) VALUES($1,$2,$3,$4,$5) ON CONFLICT(object_id) DO NOTHING`,
      [object,gone.length,files,copies,records]);
  }

  /** A carrier's guarded copies follow its new payload: each holds the message it carries only as its id. */
  private async recut(eventId:string,text:string|null,payload:unknown,chat:string,messageId:string):Promise<void> {
    const derived=this.stores.derived,id=`events:${eventId}`;
    const input=Buffer.from(canonical({text,payload})),hash=digest(input);
    const source=(await derived.query('SELECT 1 FROM guard_sources WHERE id=$1',[id])).rowCount;
    if(!source)return;
    await derived.query('UPDATE guard_sources SET input=$2,input_hash=$3 WHERE id=$1',[id,input,hash]);
    for(const revision of (await derived.query('SELECT id,content FROM guard_revisions WHERE source_id=$1',[id])).rows) {
      let value:any;try{value=JSON.parse(revision.content.toString());}catch{continue;}
      const cut=withoutMessage(value?.payload,chat,messageId);
      const content={...value,payload:cut.payload};
      await derived.query('UPDATE guard_revisions SET content=$2,search_text=$3,input_hash=$4 WHERE id=$1',
        [revision.id,Buffer.from(canonical(content)),searchText(textValues(content).join('\n')),hash]);
    }
    await derived.query('DELETE FROM guard_fragments WHERE source_id=$1',[id]);
  }

  /**
   * Every saved record that holds one of these ids or the message's words loses its content; rows stay, so nothing
   * pointing at them breaks, and a read of one finds nothing to use. Returns how many it emptied.
   */
  private async forget(events:string[],words:string[]):Promise<number> {
    const derived=this.stores.derived,needles=[...events.filter(hex),...words];
    if(!needles.length)return 0;
    const bytes=needles.map(needle=>Buffer.from(needle));
    const holds=(column:string)=>`EXISTS (SELECT 1 FROM unnest($1::bytea[]) needle WHERE position(needle IN ${column})>0)`;
    const empty=Buffer.from('');let count=0;
    count+=(await derived.query(`UPDATE derived_artifacts SET content=$2,search_text='' WHERE (event_id=ANY($3::text[]) OR ${holds('content')}
      OR ${holds("convert_to(provenance::text,'UTF8')")}) AND length(content)>0`,[bytes,empty,events])).rowCount??0;
    count+=(await derived.query(`UPDATE guard_sources SET input=$2 WHERE (event_id=ANY($3::text[]) OR ${holds('input')}) AND length(input)>0`,[bytes,empty,events])).rowCount??0;
    count+=(await derived.query(`UPDATE guard_revisions SET content=$2,search_text='' WHERE (source_id IN (SELECT id FROM guard_sources WHERE event_id=ANY($3::text[]))
      OR ${holds('content')}) AND length(content)>0`,[bytes,empty,events])).rowCount??0;
    count+=(await derived.query(`DELETE FROM guard_fragments WHERE source_id IN (SELECT id FROM guard_sources WHERE event_id=ANY($2::text[])) OR ${holds('content')}`,[bytes,events])).rowCount??0;
    count+=(await derived.query(`DELETE FROM runtime_prepared_values WHERE ${holds('content')}`,[bytes])).rowCount??0;
    return count;
  }

  /** Facts and People claims learned from it, alone or with other messages, are retired and their words emptied. */
  private async forgetLearned(events:string[]):Promise<void> {
    const derived=this.stores.derived;
    const rests=`jsonb_typeof(evidence)='array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(evidence) item WHERE item->>'id'=ANY($1::text[]))`;
    const facts=(await derived.query(`UPDATE learned_versions SET retired=true WHERE ${rests} RETURNING derived_id`,[events])).rows;
    if(facts.length)await derived.query(`UPDATE derived_artifacts SET content=$2,search_text='' WHERE id=ANY($1::text[])`,[facts.map(row=>row.derived_id),Buffer.from('')]);
    await derived.query(`UPDATE entity_claim_versions SET retired=true,content='' WHERE ${rests}`,[events]);
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  for(const signal of ['SIGTERM','SIGINT'] as const)process.on(signal,()=>process.exit(0));
  const stores=connectAdminStores({host:'127.0.0.1',user:'nocheh',password:secret('POSTGRES_PASSWORD'),application_name:'nocheh-off-record-purge'});
  const purge=new OffRecordPurge(stores,process.env.NOCHEH_DATA_DIR??'/data');
  // A removal that fails is tried again on the next round; the message stays hidden meanwhile.
  for(;;) {
    try {const removed=await purge.run();if(removed)console.log(JSON.stringify({event:'off_record_purge',state:'removed',messages:removed}));}
    catch(error) {console.error(JSON.stringify({event:'off_record_purge',state:'failed',code:(error as {code?:unknown})?.code??null}));}
    await delay(60000);
  }
}
