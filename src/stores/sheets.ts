import type pg from 'pg';
import {admin,boundReader,type Reader} from '../access.js';
import {HttpError,object} from '../http.js';
import {parentSpace} from '../spaces.js';
import {chats} from '../chats.js';
import type {OwnerIds} from '../assistant-policy.js';
import {SHEET_ID,sheetLimits,sheetOf,sheetsChange} from '../sheets-arguments.js';
import {activeChatProject} from './projects.js';
import {memberChatProjects} from './member-reads.js';
import {scheduleRunning} from './scheduled-lookups.js';
import {askingMessageReads,type TurnRead} from './turn-reads.js';

/**
 * Google Sheets (ADR-0332): the owner's own connection ('own') and one per project (its id). Each has its own Google
 * sign-in, kept by the management service with the other keys; this store never sees it. A connection opens the sheets
 * on its list ('picked', the default) or any sheet its Google account can open ('all'). Reads run with no card; a change
 * asks on a card, unless a chat rule the owner gave for that person, that sheet and that chat covers it.
 */
export const sheetsSchema=`
CREATE TABLE IF NOT EXISTS sheet_connections (
 id text PRIMARY KEY CHECK(id='own' OR id ~ '^[a-f0-9]{64}$'),
 project_id text REFERENCES projects(id) CHECK(CASE WHEN project_id IS NULL THEN id='own' ELSE id=project_id END),
 access text NOT NULL DEFAULT 'picked' CHECK(access IN ('picked','all')),
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sheet_links (
 connection text NOT NULL CHECK(connection='own' OR connection ~ '^[a-f0-9]{64}$'),
 sheet text NOT NULL CHECK(sheet ~ '^[A-Za-z0-9_-]{20,100}$'),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND ${sheetLimits.name}),
 added_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(connection,sheet)
);
`;

/** Which connection a call or a setting names: the owner's own (null), or a project's by its id. */
export type SheetsTarget=string|null;
const projectId=/^[a-f0-9]{64}$/;
export const sheetsConnectionId=(target:SheetsTarget)=>target??'own';
export function sheetsTarget(value:unknown):SheetsTarget {
  if(value===undefined||value===null||value===''||value==='own')return null;
  if(typeof value!=='string'||!projectId.test(value))throw new HttpError(400,'invalid_sheets_connection');
  return value;
}
type Turn={owner?:boolean;job?:string|null;scheduled?:boolean};
type Db=Pick<pg.PoolClient,'query'>;
const refused=()=>new HttpError(403,'sheets_not_here');
const active=async(db:Db,project:string)=>!!(await db.query("SELECT 1 FROM projects WHERE id=$1 AND state='active'",[project])).rowCount;

/**
 * Where a connection may be used: the owner's own only in the owner's private chat; a project's in the owner's private
 * chat, in that active project's groups and topics, and in a member's own private chat while a group it reads is in that
 * project, to read only. A schedule's run uses it where its chat may; a background job never does (403 `sheets_not_here`).
 */
export async function assertSheetsHere(db:Db,principal:Reader,turn:Turn,target:SheetsTarget,change:boolean) {
  if(principal.admin||turn.job&&!turn.scheduled||(principal.purpose??'assistant')!=='assistant')throw refused();
  if(target===null){if(principal.scope!==null||!turn.owner)throw refused();return;}
  if(boundReader(principal)==='member') {
    const own=principal.scope===null||(principal.space??principal.scope)!==principal.scope?null:await memberChatProjects(db,principal.scope);
    if(change||!own||own.member!==principal.member||!own.projects.includes(target))throw refused();
    return;
  }
  if(principal.scope===null&&turn.owner){if(!await active(db,target))throw refused();return;}
  if(principal.scope===null||!['group','topic'].includes(chats().kind(principal.space??principal.scope)??'')||
    await activeChatProject(db,principal.space??principal.scope)!==target)throw refused();
}

/** Whether a connection opens a sheet: any sheet with "All sheets", else one on its list (403 `sheet_not_on_list`). */
async function assertSheetOpen(db:Db,target:SheetsTarget,sheet:string,lock=false) {
  const id=sheetsConnectionId(target),share=lock?' FOR SHARE':'';
  const access=(await db.query(`SELECT access FROM sheet_connections WHERE id=$1${share}`,[id])).rows[0]?.access??'picked';
  if(access==='all')return;
  if(!(await db.query(`SELECT 1 FROM sheet_links WHERE connection=$1 AND sheet=$2${share}`,[id,sheet])).rowCount)throw new HttpError(403,'sheet_not_on_list');
}

/** The name a sheet has on its connection's list, which its card shows, or null for one opened under "All sheets". */
export async function sheetName(db:Db,target:SheetsTarget,sheet:string):Promise<string|null> {
  return (await db.query('SELECT name FROM sheet_links WHERE connection=$1 AND sheet=$2',[sheetsConnectionId(target),sheet])).rows[0]?.name??null;
}

/**
 * Why a call may run without a card: a read asked where its connection may be used, of a sheet it opens, in a live turn
 * or a schedule's run. A change gets null: it asks, unless a chat rule covers it. Throws when it may not be asked here.
 */
export async function sheetsAuthority(db:Db,principal:Reader,turn:Turn,args:{project?:unknown;tool?:unknown;input?:unknown},live:boolean,lock=false):Promise<string|null> {
  const target=sheetsTarget(args.project),change=sheetsChange(args.tool),sheet=String((args.input as Record<string,unknown>|undefined)?.sheet??'');
  await assertSheetsHere(db,principal,turn,target,change);
  await assertSheetOpen(db,target,sheet,lock);
  return live&&!change?'sheets_read:'+sheetsConnectionId(target):null;
}

/** Why a saved call may not run, checked again right before it runs: from a background job or an ended schedule's run, no
 *  longer from where its connection may be used, a change from a member's private chat, or a sheet its connection no
 *  longer opens. Null when it may run. */
export async function sheetsRunRefusal(db:Db,row:any,ownerIds:OwnerIds|string|null,args:{project?:unknown;tool?:unknown;input?:unknown}):Promise<string|null> {
  if(row.job_id&&!await scheduleRunning(db,row.job_id))return 'sheets_not_here';
  let target:SheetsTarget;try{target=sheetsTarget(args.project);}catch{return 'sheets_not_here';}
  const sheet=String((args.input as Record<string,unknown>|undefined)?.sheet??'');
  if(!SHEET_ID.test(sheet))return 'sheets_not_here';
  const {chat:owner}=typeof ownerIds==='string'||!ownerIds?{chat:ownerIds}:ownerIds;
  const ownChat=!!owner&&row.scope===owner&&(parentSpace(row.space_id)??row.space_id)===owner;
  let here=false;
  // The owner's own sheets are only ever for the owner's key (ADR-0305).
  if(target===null)here=ownChat&&(!row.person||row.person==='owner');
  else if(!await active(db,target))here=false;
  else if(ownChat)here=true;
  else if(row.scope!==owner&&await activeChatProject(db,row.space_id)===target)here=true;
  else {
    // A member's own private chat: still reading a group of that active project, and only a read.
    const member=!!owner&&typeof row.scope==='string'&&row.space_id===row.scope?await memberChatProjects(db,row.scope,owner):null;
    here=!!member?.projects.includes(target)&&!sheetsChange(args.tool);
  }
  if(!here)return 'sheets_not_here';
  try{await assertSheetOpen(db,target,sheet);}catch{return 'sheet_not_on_list';}
  return null;
}

/** The connections a turn may use and the sheets each opens, named for the agent: in the owner's private chat the owner's
 *  own and every active project's; in a project's group its project's; in a member's private chat each project holding a
 *  group it reads, to read only. A connection is listed once its list has a sheet or it opens all sheets. */
export async function sheetsHere(db:Db,principal:Reader,turn:Turn) {
  const rows=(await db.query(`SELECT k.id,k.project_id,coalesce(c.access,'picked') AS access,p.name FROM
    (SELECT id,project_id FROM sheet_connections UNION SELECT DISTINCT connection,CASE WHEN connection='own' THEN NULL ELSE connection END FROM sheet_links) k
    LEFT JOIN sheet_connections c ON c.id=k.id LEFT JOIN projects p ON p.id=k.project_id
    WHERE k.project_id IS NULL OR p.state='active' ORDER BY k.project_id IS NOT NULL,p.name,k.id`)).rows;
  const usable=[];
  for(const row of rows) {
    const target=(row.project_id??null) as SheetsTarget;
    try{await assertSheetsHere(db,principal,turn,target,false);}catch(error){if(error instanceof HttpError&&error.status===403)continue;throw error;}
    const sheets=(await db.query('SELECT sheet,name FROM sheet_links WHERE connection=$1 ORDER BY name,sheet',[row.id])).rows;
    if(!sheets.length&&row.access!=='all')continue;
    usable.push({connection:sheetsConnectionId(target),name:target===null?'The owner\'s own Google Sheets':'Google Sheets of the project '+String(row.name),
      access:row.access,sheets:sheets.map(sheet=>({sheet:sheet.sheet as string,name:sheet.name as string})),
      ...(boundReader(principal)==='member'?{read_only:true}:{})});
  }
  return {connections:usable};
}

/** What the turn took in from outside that stops a chat rule from covering a sheet change, so it asks (ADR-0332): a
 *  forward or a file in the asking message, or a tool result this turn that read a web page, Notion, another service, a
 *  command's output, or anything else Nocheh cannot name. Group talk, archived messages, tasks and sheets read in the turn
 *  do not count: they are the chat's own people's words. */
const outside=new Set<TurnRead>(['forward','file','web','notion','tools','other']);
export async function sheetChangeReads(db:Db,archive:pg.Pool,event:string,owner:string|null):Promise<TurnRead[]> {
  const reads=new Set((await askingMessageReads(archive,event,owner)).filter(read=>read==='forward'||read==='file'));
  for(const row of (await db.query(`SELECT read FROM turn_reads WHERE event_id=$1 AND origin='turn'`,[event])).rows)
    if(outside.has(row.read))reads.add(row.read);
  return [...reads].sort();
}

/** The owner's settings for one connection, and for all of them for the Connections page. */
export class SheetsRepository {
  constructor(readonly control:pg.Pool){}
  private async project(target:SheetsTarget) {
    if(target!==null&&!(await this.control.query('SELECT 1 FROM projects WHERE id=$1',[target])).rowCount)throw new HttpError(404,'project_not_found');
  }
  async get(principal:Reader,target:SheetsTarget) {
    admin(principal);await this.project(target);const id=sheetsConnectionId(target);
    const row=(await this.control.query('SELECT access,revision FROM sheet_connections WHERE id=$1',[id])).rows[0];
    const sheets=(await this.control.query('SELECT sheet,name,added_at FROM sheet_links WHERE connection=$1 ORDER BY name,sheet',[id])).rows;
    return {connection:id,access:(row?.access??'picked') as 'picked'|'all',revision:Number(row?.revision??0),sheets};
  }
  /** Every connection's list, for the Connections page's table. */
  async all(principal:Reader) {
    admin(principal);
    const access=(await this.control.query('SELECT id,access FROM sheet_connections')).rows;
    const links=(await this.control.query('SELECT connection,sheet,name FROM sheet_links ORDER BY name,sheet')).rows;
    return {connections:access,sheets:links};
  }
  /** Picked sheets or All sheets; `expected_revision` from the last read. */
  async save(principal:Reader,input:unknown) {
    admin(principal);const body=object(input);
    if(Object.keys(body).some(key=>!['connection','access','expected_revision'].includes(key))||!['picked','all'].includes(String(body.access))||
      !Number.isSafeInteger(body.expected_revision))throw new HttpError(400,'invalid_sheets_settings');
    const target=sheetsTarget(body.connection),id=sheetsConnectionId(target);await this.project(target);
    await this.control.query('INSERT INTO sheet_connections(id,project_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,target]);
    const row=(await this.control.query(`UPDATE sheet_connections SET access=$1,revision=revision+1,updated_at=now() WHERE id=$2 AND revision=$3 RETURNING revision`,
      [body.access,id,body.expected_revision])).rows[0];
    if(!row)throw new HttpError(409,'sheets_settings_changed');
    return this.get(principal,target);
  }
  /** Put a sheet on a connection's list with the name Google gave it (`name`), or take it off (`name` null). */
  async link(principal:Reader,input:unknown) {
    admin(principal);const body=object(input);
    if(Object.keys(body).some(key=>!['connection','sheet','name'].includes(key)))throw new HttpError(400,'invalid_sheet_link');
    const target=sheetsTarget(body.connection),id=sheetsConnectionId(target),sheet=sheetOf(body.sheet);await this.project(target);
    if(!sheet)throw new HttpError(400,'invalid_sheet_link');
    if(body.name===null)await this.control.query('DELETE FROM sheet_links WHERE connection=$1 AND sheet=$2',[id,sheet]);
    else {
      const name=typeof body.name==='string'?body.name.replace(/[\0-\x1f\x7f]/g,' ').trim().slice(0,sheetLimits.name):'';
      if(!name)throw new HttpError(400,'invalid_sheet_link');
      await this.control.query(`INSERT INTO sheet_links(connection,sheet,name) VALUES($1,$2,$3) ON CONFLICT(connection,sheet) DO UPDATE SET name=$3`,[id,sheet,name]);
    }
    return this.get(principal,target);
  }
}
