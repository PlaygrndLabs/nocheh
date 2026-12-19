import { createHash } from 'node:crypto';
import type pg from 'pg';
import { HttpError, object, string } from './http.js';
import { eventSpace } from './spaces.js';
import {chatFamily,requestWorkflow} from './workflows/store.js';
import {chatUpdateSql,isChatMessage} from './chats.js';
import {isDoorApp} from './chat-wire.js';
import {projectSource, sourceDescriptor, sourceLabel, type SourceDescriptor} from './source-model.js';
import {searchText} from './stores/search-words.js';

export const digest = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export const schema = `
CREATE TABLE IF NOT EXISTS events (
  id text PRIMARY KEY, source_key text UNIQUE NOT NULL, channel text NOT NULL, bot_id text NOT NULL,
  scope text NOT NULL, source_id text NOT NULL, revision text NOT NULL,
  origin text NOT NULL CHECK(origin IN ('live','import','generated')),
  kind text NOT NULL, occurred_at text, received_at timestamptz NOT NULL DEFAULT now(),
  payload bytea NOT NULL, payload_hash text NOT NULL, original_text bytea,
  search_text text NOT NULL DEFAULT '', wire bytea
);
ALTER TABLE events ADD COLUMN IF NOT EXISTS bot_id text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS events_scope_time ON events(scope, received_at);
CREATE INDEX IF NOT EXISTS events_lexical ON events USING gin(to_tsvector('simple',search_text));
CREATE TABLE IF NOT EXISTS artifacts (
  id text PRIMARY KEY, event_id text NOT NULL REFERENCES events(id), kind text NOT NULL,
  source_ref text NOT NULL, metadata jsonb NOT NULL DEFAULT '{}',
  state text NOT NULL CHECK(state IN ('pending','ready','failed')) DEFAULT 'pending',
  file_hash text, byte_size bigint, attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(), error_code text,
  UNIQUE(event_id, source_ref)
);
CREATE TABLE IF NOT EXISTS derived_artifacts (
  id text PRIMARY KEY, event_id text NOT NULL REFERENCES events(id), artifact_id text REFERENCES artifacts(id),
  kind text NOT NULL, content bytea NOT NULL, provenance jsonb NOT NULL,
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE derived_artifacts ADD COLUMN IF NOT EXISTS search_text text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS derived_lexical ON derived_artifacts USING gin(to_tsvector('simple',search_text));
CREATE TABLE IF NOT EXISTS dispatches (
  event_id text PRIMARY KEY REFERENCES events(id),
  state text NOT NULL CHECK(state IN ('pending','running','done','failed','ambiguous','suppressed')),
  attempts integer NOT NULL DEFAULT 0, next_attempt timestamptz NOT NULL DEFAULT now(),
  error_code text, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS spool_failures (
  file_name text PRIMARY KEY, attempts integer NOT NULL DEFAULT 1, error_code text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE dispatches DROP CONSTRAINT IF EXISTS dispatches_state_check;
ALTER TABLE dispatches ADD CONSTRAINT dispatches_state_check CHECK(state IN ('pending','running','done','failed','ambiguous','suppressed','cancelled'));
ALTER TABLE dispatches ADD COLUMN IF NOT EXISTS runtime_stage text NOT NULL DEFAULT 'admission';
CREATE TABLE IF NOT EXISTS guarded_cache (
  cache_key text PRIMARY KEY, payload bytea NOT NULL, spans integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS transcription_jobs (
  artifact_id text PRIMARY KEY REFERENCES artifacts(id),
  state text NOT NULL CHECK(state IN ('pending','running','done','failed')) DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0, next_attempt timestamptz NOT NULL DEFAULT now(), error_code text
);
CREATE TABLE IF NOT EXISTS action_requests (
  id text PRIMARY KEY, event_id text NOT NULL REFERENCES events(id), scope text NOT NULL,
  destination text NOT NULL, original_text bytea NOT NULL,
  state text NOT NULL CHECK(state IN ('proposed','approved','rejected','running','done','ambiguous')) DEFAULT 'proposed',
  decision_event_id text REFERENCES events(id), error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
`;

export interface Envelope {
  readonly version: 1; readonly key: string; readonly origin: 'live'|'import'|'generated';
  readonly channel?: string;
  readonly source?: SourceDescriptor;
  readonly bot_id: string; readonly kind: string; readonly scope: string;
  readonly source_id: string; readonly revision: string; readonly occurred_at: string|null;
  readonly payload: Record<string, unknown>; readonly text: string|null; readonly wire_base64?: string;
}
function validateEnvelopeSource(value:{channel?:unknown;source?:unknown;source_id?:unknown}):void {
  const channel=value.channel===undefined?'telegram':sourceLabel(value.channel);
  if(!isDoorApp(channel)&&!['browser','scheduler'].includes(channel)&&value.source===undefined)throw new HttpError(400,'source_descriptor_required');
  if(value.source!==undefined)sourceDescriptor(value.source,channel,String(value.source_id));
}
export function envelope(value: unknown): Envelope {
  const v = object(value);
  if (Object.keys(v).some(k=>!['version','channel','key','origin','bot_id','kind','scope','source_id','revision','occurred_at','payload','text','wire_base64','source'].includes(k))) throw new HttpError(400,'unknown_envelope_field');
  validateEnvelopeSource(v);
  if (v.version !== 1 || !['live','import','generated'].includes(String(v.origin))) throw new HttpError(400, 'invalid_envelope');
  for (const key of ['key','kind','scope','source_id','revision']) if (!string(v[key],1024)) throw new HttpError(400,'empty_identity');
  if (!string(v.bot_id,1024) && (v.channel === undefined || isDoorApp(v.channel))) throw new HttpError(400,'empty_identity');
  if (v.text !== null) string(v.text, 2000000);
  if (v.occurred_at !== null) string(v.occurred_at, 100);
  object(v.payload);
  if (v.wire_base64 !== undefined && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(string(v.wire_base64, 16000000))) throw new HttpError(400,'invalid_wire');
  return v as unknown as Envelope;
}
/** Another message quoted inside an update: its files belong to that message, not to this one. */
const nestedMessages = new Set(['reply_to_message','external_reply','pinned_message']);
/** The fields of Telegram's PhotoSize. A list whose items carry only these is one picture in several sizes. */
const photoSizeFields = new Set(['file_id','file_unique_id','width','height','file_size']);
const photoSize = (value: unknown): value is Record<string,unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  typeof (value as Record<string,unknown>).file_id === 'string' && Object.keys(value).every(key => photoSizeFields.has(key));
const dimension = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
/** The largest size of one picture: the biggest area, then the biggest file; on a tie the later size (ADR-0251). */
function largestSize(sizes: Record<string,unknown>[]): Record<string,unknown> {
  return sizes.reduce((best, size) => {
    const area = dimension(size.width)*dimension(size.height), bestArea = dimension(best.width)*dimension(best.height);
    return area > bestArea || area === bestArea && dimension(size.file_size) >= dimension(best.file_size) ? size : best;
  });
}
/** The files an update carries. A picture Telegram sends in several sizes (a photo, a new group photo, a paid photo or a
 * video's cover) is one file at its largest size; the other sizes stay listed in the archived update. */
export function attachmentRefs(payload: Record<string, unknown>): {kind:string; ref:string; metadata:Record<string,unknown>}[] {
  const refs = new Map<string, {kind:string; ref:string; metadata:Record<string,unknown>}>();
  function visit(value: unknown, kind: string, depth: number): void {
    if (depth > 25 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      if (value.length > 0 && value.every(photoSize)) { visit(largestSize(value), kind, depth+1); return; }
      for (const v of value) visit(v, kind, depth+1); return;
    }
    const item = value as Record<string,unknown>;
    if (typeof item.file_id === 'string') refs.set(item.file_id, {kind, ref:item.file_id, metadata:item});
    for (const [key,v] of Object.entries(item)) if (!nestedMessages.has(key)) visit(v, key, depth+1);
  }
  visit(payload, 'file', 0); return [...refs.values()];
}

export async function ingest(pool: pg.Pool, value: Envelope, dispatch=true): Promise<{id:string; duplicate:boolean}> {
  // Internal legacy producers retain their original envelopes and stable hashes.
  // Enforce the new source contract here as well as at the external boundary.
  validateEnvelopeSource(value);
  const id = digest(value.key), payload = Buffer.from(canonical(value.payload));
  // Identity metadata is included: reuse of a key cannot silently move a source to another scope.
  const {channel, ...identity} = value;
  const contentHash = digest(canonical({...identity, ...(channel && channel !== 'telegram' ? {channel} : {}), wire_base64: undefined}));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // No conflict target: id and source_key are both unique, and a target names only one of them. Two
    // saves of one message at once would then fail on the other one instead of reading as a duplicate.
    const added = await client.query(`INSERT INTO events(id,source_key,channel,scope,source_id,revision,origin,kind,occurred_at,payload,payload_hash,original_text,search_text,wire,bot_id)
      VALUES($1,$2,$15,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING RETURNING id`,
    [id,value.key,value.scope,value.source_id,value.revision,value.origin,value.kind,value.occurred_at,payload,contentHash,
      value.text === null ? null : Buffer.from(value.text), searchText(value.text ?? ''),
      value.wire_base64 === undefined ? null : Buffer.from(value.wire_base64,'base64'),value.bot_id,value.channel ?? 'telegram']);
    if (!added.rowCount) {
      const previous = await client.query<{payload_hash:string}>('SELECT payload_hash FROM events WHERE id=$1',[id]);
      if (previous.rows[0]?.payload_hash !== contentHash) throw new HttpError(409,'source_identity_conflict');
    } else {
      if(value.source)await client.query('UPDATE events SET source_descriptor=$2 WHERE id=$1',[id,Buffer.from(canonical(value.source))]);
      await projectSource(client,id,value);
      await client.query('INSERT INTO event_spaces(event_id,space_id) VALUES($1,$2)',[id,eventSpace(value.scope,value.payload,value.channel)]);
      // Every front door writes the one chat message shape, files included (chatUpdateKind).
      for (const ref of value.channel === undefined || isDoorApp(value.channel) ? attachmentRefs(value.payload) : []) {
        await client.query('INSERT INTO artifacts(id,event_id,kind,source_ref,metadata) VALUES($1,$2,$3,$4,$5)',
          [digest(`${id}:${ref.ref}`),id,ref.kind,ref.ref,JSON.stringify(ref.metadata)]);
      }
      // A live message any chat app received may get a reply. Replies of every app run in the chat workflow family.
      const replies=dispatch&&value.origin==='live'&&isChatMessage(value);
      await client.query('INSERT INTO dispatches(event_id,state) VALUES($1,$2)',[id, replies ? 'pending' : 'suppressed']);
      await requestWorkflow(client,'preparation',id);
      if(replies)await requestWorkflow(client,chatFamily,id);
    }
    await client.query('COMMIT'); return {id, duplicate: !added.rowCount};
  } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}

export async function archiveStatus(pool:pg.Pool) {
  const events = await pool.query<{count:string}>('SELECT count(*) FROM events');
  const artifacts = await pool.query('SELECT state,count(*)::integer AS count FROM artifacts GROUP BY state');
  const dispatches = await pool.query('SELECT state,count(*)::integer AS count FROM dispatches GROUP BY state');
  const transcriptions = await pool.query('SELECT state,count(*)::integer AS count FROM transcription_jobs GROUP BY state');
  const actions = await pool.query('SELECT state,count(*)::integer AS count FROM action_requests GROUP BY state');
  const dispatchFailures = await pool.query("SELECT event_id,state,error_code,attempts FROM dispatches WHERE error_code IS NOT NULL ORDER BY updated_at DESC LIMIT 50");
  const failures = await pool.query('SELECT file_name, attempts, error_code, seen_at FROM spool_failures ORDER BY seen_at DESC LIMIT 100');
  const runs = await pool.query(`SELECT r.event_id,r.state,r.error_code,r.created_at,r.updated_at,e.scope,e.channel,r.job_id,
    e.payload FROM managed_runs r JOIN events e ON e.id=r.event_id ORDER BY r.created_at DESC LIMIT 50`);
  const managedRuns=runs.rows.map(({payload,...row})=>({...row,profile:JSON.parse((payload as Buffer).toString()).profile,job_name:JSON.parse((payload as Buffer).toString()).definition?.name}));
  const workflows=await pool.query(`SELECT e.id AS event_id,e.received_at,d.state,d.error_code,d.attempts,d.next_attempt,d.updated_at,
    (SELECT count(*)::integer FROM artifacts a WHERE a.event_id=e.id) AS files,
    (SELECT count(*)::integer FROM artifacts a WHERE a.event_id=e.id AND a.state<>'ready') AS files_waiting,
    (SELECT count(*)::integer FROM guard_sources g WHERE g.event_id=e.id AND g.state<>'ready') AS guard_waiting,
    (SELECT g.error_code FROM guard_sources g WHERE g.event_id=e.id AND g.error_code IS NOT NULL ORDER BY g.created_at DESC LIMIT 1) AS guard_error,
    (SELECT t.error_code FROM transcription_jobs t JOIN artifacts a ON a.id=t.artifact_id WHERE a.event_id=e.id AND t.error_code IS NOT NULL LIMIT 1) AS transcription_error
    FROM events e JOIN dispatches d ON d.event_id=e.id WHERE e.origin='live' AND ${chatUpdateSql('e')}
    ORDER BY e.received_at DESC,e.id DESC LIMIT 50`);
  const preparation=await pool.query('SELECT state,count(*)::integer AS count FROM guard_sources GROUP BY state');
  const telegram=await pool.query(`SELECT d.state,count(*)::integer AS count FROM dispatches d JOIN events e ON e.id=d.event_id
    WHERE e.origin='live' AND ${chatUpdateSql('e')} GROUP BY d.state`);
  return {events:Number(events.rows[0]?.count),artifacts:artifacts.rows,dispatches:dispatches.rows,transcriptions:transcriptions.rows,actions:actions.rows,dispatch_failures:dispatchFailures.rows,spool_failures:failures.rows,managed_runs:managedRuns,
    workflows:workflows.rows,preparation:preparation.rows,telegram:telegram.rows};
}
