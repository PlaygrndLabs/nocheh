import type pg from 'pg';
import {readFile,readdir,mkdir,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {digest,envelope} from '../archive.js';
import {syncDirectory} from '../storage.js';
import {HttpError} from '../http.js';
import {ArchiveRepository,type CapturedSource} from './archive.js';
import {captureEvidence,GeneratedCaptureRepository} from './generated-capture.js';
import type {Envelope} from '../archive.js';
import {chatFamily,requestWorkflow} from '../workflows/store.js';
import {isChatMessage} from '../chats.js';
import {ReactionStateRepository} from './reaction-state.js';
import {keepsChatRecord,reloadChats,type ChatRepository} from './chats.js';
import {requestTaskRead} from './task-reads.js';

export class CaptureCoordinator {
  readonly reactions:ReactionStateRepository;
  /** How often this process has come to the end of the archive (reconcile). */
  private sweeps=0;
  constructor(readonly archive:ArchiveRepository,readonly control:pg.Pool,readonly generated?:GeneratedCaptureRepository,readonly chats?:ChatRepository){
    this.reactions=new ReactionStateRepository(archive,control);
  }

  /** Returns whether a chat or chat id was recorded, so the directory reloads once the transaction commits. */
  private async request(client:pg.PoolClient,source:CapturedSource):Promise<boolean> {
    await client.query(`INSERT INTO source_intakes(event_id,source_revision,input_hash,transport,state) VALUES($1,$2,$3,$4,'ready') ON CONFLICT DO NOTHING`,
      [source.reference.id,source.reference.revision,source.reference.input_hash,source.origin==='import'?'import':'capture']);
    const intake=(await client.query('SELECT * FROM source_intakes WHERE event_id=$1',[source.reference.id])).rows[0];
    if(intake.source_revision!==source.reference.revision||intake.input_hash!==source.reference.input_hash)throw new HttpError(409,'source_intake_conflict');
    // A committed original is sufficient to repair an interrupted source import:
    // manifests commit with it in the same archive transaction. Import transport
    // stays recorded, so recovery cannot dispatch an old Telegram update.
    if(intake.state!=='ready')await client.query("UPDATE source_intakes SET state='ready' WHERE event_id=$1",[source.reference.id]);
    // An original can be handed off again (a repeated capture, reconcile); only its first hand-off finds no row here.
    const first=(await client.query(`INSERT INTO capture_handoffs(event_id,source_revision,payload_hash) VALUES($1,$2,$3)
      ON CONFLICT DO NOTHING`,[source.reference.id,source.reference.revision,source.reference.input_hash])).rowCount===1;
    const previous=(await client.query('SELECT source_revision,payload_hash FROM capture_handoffs WHERE event_id=$1',[source.reference.id])).rows[0];
    if(previous.source_revision!==source.reference.revision||previous.payload_hash!==source.reference.input_hash)
      throw new HttpError(409,'capture_handoff_conflict');
    if(intake.transport==='capture'&&source.origin==='live')await this.reactions.capture(client,source.reference);
    // The chats, chat ids, people and memberships the original shows (ADR-0252); a replay changes nothing. An imported
    // original is recorded as the owner's history, never as this installation's bot.
    const recorded=await this.chats?.capture(client,source,intake.transport==='import'?'import':'capture')??false;
    // Wire batches retain exact transport evidence; their individual updates
    // already enter preparation. Do not spend a detector call on every polling
    // envelope ahead of the actual conversation. Explicit owner preparation
    // remains available and unprepared sources still fail closed on retrieval.
    if(source.kind!=='telegram_wire')await requestWorkflow(client,'preparation',source.reference.id);
    if(intake.transport==='capture'&&source.origin==='live'&&source.kind!=='telegram_wire') {
      await requestWorkflow(client,'memory_review','source:'+source.reference.id);
      if(isChatMessage(source))await requestWorkflow(client,chatFamily,source.reference.id);
      // While auto update is on, a new message is read for what it says about its project's tasks (ADR-0395). Asked
      // only at its first hand-off: a message that came in before auto update existed, or while it was off, is never
      // read later, however often it is handed off again.
      if(first)await requestTaskRead(client,source);
    }
    for(const id of source.artifact_ids)await client.query(`INSERT INTO attachment_retrievals(artifact_id,event_id)
      VALUES($1,$2) ON CONFLICT DO NOTHING`,[id,source.reference.id]);
    return recorded;
  }

  async handoff(source:CapturedSource):Promise<void> {
    const client=await this.control.connect();let recorded=false;
    try {
      await client.query('BEGIN');
      recorded=await this.request(client,source);
      await client.query('COMMIT');
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
    if(recorded)await reloadChats();
  }

  async capture(value:unknown):Promise<{source:CapturedSource;duplicate:boolean}> {
    const captured=await this.archive.capture(value);
    await this.handoff(captured.source);return captured;
  }

  /** The originals among these whose hand-off is whole, so that another one would change nothing: the intake is ready, the
   * handoff names this original, the chat records are written (ChatRepository.capture can fail alone) and each file is
   * listed. The rest of a hand-off commits with its row. */
  private async settled(client:pg.PoolClient,sources:readonly CapturedSource[]):Promise<Set<string>> {
    const files=sources.flatMap(source=>source.artifact_ids.map(id=>[source.reference.id,id] as const));
    return new Set((await client.query(`SELECT s.id FROM unnest($1::text[],$2::text[],$3::text[],$4::boolean[]) AS s(id,revision,hash,chat)
      JOIN source_intakes i ON i.event_id=s.id AND i.source_revision=s.revision AND i.input_hash=s.hash AND i.state='ready'
      JOIN capture_handoffs h ON h.event_id=s.id AND h.source_revision=s.revision AND h.payload_hash=s.hash
      WHERE (NOT s.chat OR EXISTS (SELECT 1 FROM chat_recorded_events c WHERE c.event_id=s.id))
        AND NOT EXISTS (SELECT 1 FROM unnest($5::text[],$6::text[]) AS f(event_id,artifact_id) WHERE f.event_id=s.id
          AND NOT EXISTS (SELECT 1 FROM attachment_retrievals a WHERE a.artifact_id=f.artifact_id))`,
    [sources.map(source=>source.reference.id),sources.map(source=>source.reference.revision),sources.map(source=>source.reference.input_hash),
      sources.map(source=>!!this.chats&&keepsChatRecord(source)),files.map(file=>file[0]),files.map(file=>file[1])])).rows.map(row=>row.id as string));
  }

  /**
   * Walks the archive one page at a time and hands off the originals whose hand-off was lost. Repeated full sweeps handle
   * sequence allocation/commit reordering too. An original whose hand-off is whole is skipped (ADR-0482), but only
   * once a start has been followed by a full sweep: an update can bring work that older originals have not had. The rest
   * of the sweep under way skips none either, so restarts in a row still get through the archive.
   */
  async reconcile(limit=100):Promise<number> {
    const client=await this.control.connect();let recorded=false,count=0;
    try {
      await client.query('BEGIN');
      const cursor=(await client.query('SELECT after_sequence FROM capture_reconciliation WHERE singleton FOR UPDATE')).rows[0];
      const sources=await this.archive.page(String(cursor.after_sequence),limit);
      const settled=sources.length&&this.sweeps>1?await this.settled(client,sources):new Set<string>();
      for(const source of sources)if(!settled.has(source.reference.id))recorded=await this.request(client,source)||recorded;
      await client.query('UPDATE capture_reconciliation SET after_sequence=$1 WHERE singleton',[sources.at(-1)?.sequence??'0']);
      await client.query('COMMIT');count=sources.length;
      if(!count)this.sweeps++;
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
    if(recorded)await reloadChats();
    return count;
  }
}

const originalFile=/^[a-f0-9]{64}\.json$/;
/** Tells whether the front doors put an original in the spool since its last look. One that failed is not news: the drain's
 *  own interval tries it again. */
export function spoolNews(root:string):()=>Promise<boolean> {
  const directory=join(root,'spool','pending');let seen=new Set<string>();
  return async()=>{
    const names=(await readdir(directory).catch(()=>[])).filter(name=>originalFile.test(name)),news=names.some(name=>!seen.has(name));
    seen=new Set(names);return news;
  };
}

const cursors=new Map<string,string>();
/** Retire originals only after both commits; failed control writes do not stop capture. Returns how many files it took in. */
export async function drainSourceSpool(coordinator:CaptureCoordinator,root:string,only?:string):Promise<number> {
  if(only!==undefined&&!/^[a-f0-9]{64}$/.test(only))throw new HttpError(400,'invalid_source_id');
  const directory=join(root,'spool','pending');await mkdir(directory,{recursive:true,mode:0o700});
  const names=(await readdir(directory)).filter(n=>originalFile.test(n)&&(only===undefined||n===only+'.json')).sort();
  const start=Math.max(0,names.findIndex(n=>n>(cursors.get(root)??'')));
  const captured:{name:string;value:Envelope;sources:CapturedSource[];generated:boolean}[]=[];
  const failures:{name:string;code:string}[]=[];let taken=0;
  for(const name of [...names.slice(start),...names.slice(0,start)].slice(0,100)) {
    cursors.set(root,name);
    try {
      const bytes=await readFile(join(directory,name));
      if(bytes.length>16*1024*1024)throw new HttpError(413,'spool_too_large');
      const value=envelope(JSON.parse(bytes.toString()));
      if(`${digest(value.key)}.json`!==name)throw new HttpError(400,'spool_identity_mismatch');
      const classified=captureEvidence(value),sources:CapturedSource[]=[];
      for(const original of classified.originals)sources.push((await coordinator.archive.capture(original)).source);
      captured.push({name,value,sources,generated:classified.generated});
    } catch(error) {failures.push({name,code:error instanceof HttpError?error.code:'capture_commit_failed'});}
  }
  // Every chat app's updates are handed off in their update order, whatever order their files were read in: a group's
  // upgrade message is then recorded before the new supergroup's other messages, so it stays one chat (ADR-0252), and a
  // WhatsApp add before the messages after it. Each app counts its own updates, so only one app's are compared.
  const update=(item:typeof captured[number])=>{
    const source=item.sources.length===1?item.sources[0]!:null;
    const order=source&&isChatMessage(source)?Number(source.reference.revision):NaN;
    return Number.isSafeInteger(order)?order:null;
  };
  const positions=captured.flatMap((item,index)=>update(item)===null?[]:[index]);
  const ordered=positions.map(index=>captured[index]!).sort((a,b)=>a.sources[0]!.channel.localeCompare(b.sources[0]!.channel)||update(a)!-update(b)!);
  positions.forEach((index,at)=>{captured[index]=ordered[at]!;});
  // Commit the entire bounded archive batch before touching control. A control
  // outage cannot delay later originals in this batch behind failed handoffs.
  for(const {name,value,sources,generated} of captured) {
    try {
      for(const source of sources)await coordinator.handoff(source);
      if(generated) {
        if(!coordinator.generated)throw new HttpError(503,'generated_repository_required');
        await coordinator.generated.commit(value,sources);
      }
      taken++;
      await unlink(join(directory,name));await syncDirectory(directory);
      await coordinator.control.query('DELETE FROM spool_failures WHERE file_name=$1',[name]);
    } catch(error) {
      failures.push({name,code:error instanceof HttpError?error.code:'capture_commit_failed'});
      // Availability failures affect the rest of this control batch equally;
      // retry them on the next drain instead of spending one timeout per item.
      if(!(error instanceof HttpError))break;
    }
  }
  for(const {name,code} of failures) {
    try {await coordinator.control.query(`INSERT INTO spool_failures(file_name,error_code) VALUES($1,$2)
      ON CONFLICT(file_name) DO UPDATE SET attempts=spool_failures.attempts+1,error_code=$2,seen_at=now()`,[name,code]);}
    catch {break;}
  }
  return taken;
}
