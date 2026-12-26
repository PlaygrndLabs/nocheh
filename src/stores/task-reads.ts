import {randomBytes} from 'node:crypto';
import type pg from 'pg';
import {admin,type Reader} from '../access.js';
import {appAccount,telegramAccount} from '../assistant-policy.js';
import {chatHistorySql,chats as directory,isChatApp,isChatMessage} from '../chats.js';
import {attachmentRefs,canonical,digest} from '../archive.js';
import {HttpError,object} from '../http.js';
import {messageText} from '../rich-message.js';
import type {RuntimeCall} from '../runtime.js';
import {archiveScopes,groupSpace,parentSpace} from '../spaces.js';
import type {ArchiveRepository,CapturedSource} from './archive.js';
import {nochehTelegramAccounts} from './chats.js';
import type {SourceAccessRepository} from './access.js';
import type {GuardRepository} from './guards.js';
import type {LearningContextRepository,PreparedLearningContext} from './learning-context.js';
import {closeSubject} from './one-time-keys.js';
import type {PreparationRepository} from './preparation.js';
import type {PreparedContextRepository} from './prepared-context.js';
import type {ProjectRepository} from './projects.js';
import {withEdit} from './edited-words.js';
import {withoutFileIds} from './source-retirement.js';
import {isTaskCommand} from './task-commands.js';
import {modelCalls,type AutoView,type ScanPlan,type TaskActor,type TaskRepository} from './tasks.js';
import type {GuardBinding} from './guards.js';
import {isCopy,isQuote,joined,MESSAGE_TEXT,quoteOf,saying,type Copy,type Now,type Quote} from './task-words.js';
import {reactionWord,type EmojiNames} from './exported-messages.js';
import type {GithubPullRepository} from './github-pulls.js';
import {codeSource,newsWords,repoName,type CodeItem,type CodeSource} from './code-news.js';
import type {TaskMessage} from '../task-messages-wire.js';

/**
 * Auto update (ADR-0395): while the owner has it on, each message, edit and reaction a served group receives is read
 * once, with the chat before it (ADR-0438) and its project's tasks, and the project's tasks are kept current from it. One
 * row per message: waiting to be read, read (`done`, with what changed and what the reader was unsure of), left unread
 * with the reason (`skipped`), or given up on (`failed`). It needs no memory engine and sends no message. A row keeps the
 * names its question gave a stage, a person and a task, so the owner reads it later as it was read then.
 */
export const taskReadSchema=`
CREATE TABLE IF NOT EXISTS task_reads (
 event_id text PRIMARY KEY CHECK(event_id ~ '^[a-f0-9]{64}$'),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','skipped','failed')),
 reason text CHECK(reason IS NULL OR reason ~ '^[a-z][a-z0-9_]{0,59}$'),
 tries integer NOT NULL DEFAULT 0,next_at timestamptz NOT NULL DEFAULT now(),
 project_id text,group_id text,answer jsonb,
 applied jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(applied)='array'),
 unsure jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(unsure)='array'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_reads_pending ON task_reads(created_at,event_id) WHERE state='pending';
-- How many times a rebuild of its project's list (ADR-0437) sent the message to be read again: each round's changes are
-- new changes, never the earlier round's again.
ALTER TABLE task_reads ADD COLUMN IF NOT EXISTS round integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS task_reads_project ON task_reads(project_id,updated_at DESC) WHERE state='done';
-- A read of news of a project's code (ADR-0458; CodeItem in code-news.ts) holds the news in code and has no message of
-- its own; each group of the project has one. Its gathers names the group and the branch or pull request while later news
-- of it still joins the read, and is empty once the read began.
ALTER TABLE task_reads ADD COLUMN IF NOT EXISTS code jsonb CHECK(code IS NULL OR jsonb_typeof(code)='object');
ALTER TABLE task_reads ADD COLUMN IF NOT EXISTS gathers text;
CREATE UNIQUE INDEX IF NOT EXISTS task_reads_gathers ON task_reads(gathers) WHERE gathers IS NOT NULL;
CREATE INDEX IF NOT EXISTS task_reads_code ON task_reads(project_id,created_at) WHERE code IS NOT NULL;
-- The tasks a read was about: those it changed, and those it was plainly about with nothing of them to change.
ALTER TABLE task_reads ADD COLUMN IF NOT EXISTS tasks text[] NOT NULL DEFAULT '{}';
-- A read of a reaction that only an export lists (ADR-0464; ExportedPut) holds it in put and has no message of its own.
ALTER TABLE task_reads ADD COLUMN IF NOT EXISTS put jsonb CHECK(put IS NULL OR jsonb_typeof(put)='object');
-- Since when a read waits for its message to be ready, or for a model that answers (ADR-0483).
ALTER TABLE task_reads ADD COLUMN IF NOT EXISTS waits_since timestamptz;
-- A to-do list of a group that auto update has read (ADR-0406): per item, the task it stands for and a digest of its
-- words, so an edit of the list shows what was added, renamed or taken off. It keeps no words of the list.
-- How a group works, as a short note (ADR-0413): learned by Nocheh from the group's own messages, or written by the
-- owner, whose note Nocheh never replaces. Auto update reads it with every message of the group and its topics.
CREATE TABLE IF NOT EXISTS task_workflows (
 group_id text PRIMARY KEY,
 note text NOT NULL DEFAULT '' CHECK(length(note)<=2000),
 written_by text NOT NULL DEFAULT 'nocheh' CHECK(written_by IN ('nocheh','owner')),
 messages integer NOT NULL DEFAULT 0,tries integer NOT NULL DEFAULT 0,problem text CHECK(problem IS NULL OR problem ~ '^[a-z][a-z0-9_]{0,59}$'),
 next_at timestamptz NOT NULL DEFAULT now(),written_at timestamptz,revision integer NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now()
);
-- How a project works, in the owner's own words (ADR-0459): auto update reads it with every message of the project's
-- groups, beside each group's own note.
CREATE TABLE IF NOT EXISTS task_project_workflows (
 project_id text PRIMARY KEY,note text NOT NULL CHECK(length(note)<=2000),written_at timestamptz NOT NULL DEFAULT now(),revision integer NOT NULL DEFAULT 1
);
-- A scan of a project's past group messages (ADR-0414), approved on the owner's card (owner_task_requests, same id):
-- its groups read one after the other, each from the oldest message up to the moment of the approval, a window at a
-- time; spot is the group it is at and after_at, after_id the last message it read there. It keeps no words.
CREATE TABLE IF NOT EXISTS task_scans (
 id text PRIMARY KEY CHECK(id ~ '^[a-f0-9]{64}$'),project_id text NOT NULL,groups text[] NOT NULL,since timestamptz,until timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'running' CHECK(state IN ('running','done','stopped','failed')),
 spot integer NOT NULL DEFAULT 0,after_at bigint NOT NULL DEFAULT 0,after_id text NOT NULL DEFAULT '',
 messages integer NOT NULL DEFAULT 0,windows integer NOT NULL DEFAULT 0,added integer NOT NULL DEFAULT 0,changed integer NOT NULL DEFAULT 0,left_out integer NOT NULL DEFAULT 0,
 tries integer NOT NULL DEFAULT 0,problem text CHECK(problem IS NULL OR problem ~ '^[a-z][a-z0-9_]{0,59}$'),next_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),finished_at timestamptz,updated_at timestamptz NOT NULL DEFAULT now()
);
-- A rebuild's scan (ADR-0437) reads only the messages no read holds, dates what it writes by them without keeping it off
-- the current list, and holds every read until it ends.
ALTER TABLE task_scans ADD COLUMN IF NOT EXISTS fresh boolean NOT NULL DEFAULT false;
-- Since when a scan's next window waits for a model that answers (ADR-0483).
ALTER TABLE task_scans ADD COLUMN IF NOT EXISTS waits_since timestamptz;
-- How often in a row a scan's next window failed, each time asked again with half as much (ADR-0486), at most SCAN_HALVES.
ALTER TABLE task_scans ADD COLUMN IF NOT EXISTS halved integer NOT NULL DEFAULT 0;
-- Whether a scan looks once more at each task that is still open (ADR-0498), which it does once it has read the messages: after_at
-- and after_id then hold the last news of the task it looked at last, and that task.
ALTER TABLE task_scans ADD COLUMN IF NOT EXISTS looks boolean NOT NULL DEFAULT false;
-- The task a scan found a message to be about while it changed nothing (ADR-0465), by the message's event. What it changed
-- from a message, the task's history knows.
CREATE TABLE IF NOT EXISTS task_scan_links (
 event_id text NOT NULL,task_id text NOT NULL REFERENCES owner_tasks(id) ON DELETE CASCADE,PRIMARY KEY(event_id,task_id)
);
CREATE TABLE IF NOT EXISTS task_checklists (
 group_id text NOT NULL,message_id text NOT NULL CHECK(message_id ~ '^[0-9]{1,20}$'),version bigint NOT NULL DEFAULT 0,
 items jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(items)='object'),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(group_id,message_id)
);
`;

/** A live chat message asks for a read in the transaction that first hands it off, while auto update is on: it is on
 * until the owner turns it off. The caller asks once per message, so turning auto update on reads no earlier message. */
export async function requestTaskRead(client:Pick<pg.PoolClient,'query'>,source:CapturedSource):Promise<void> {
  if(source.origin!=='live'||!isChatMessage(source))return;
  await client.query(`INSERT INTO task_reads(event_id) SELECT $1 WHERE coalesce((SELECT (settings->>'auto_update')::boolean FROM owner_task_settings WHERE singleton),true)
    ON CONFLICT DO NOTHING`,[source.reference.id]);
}

/** A workflow note (ADR-0413) is learned from up to this many of a group's newest messages with words, each cut to
 *  WORKFLOW_TEXT characters, within WORKFLOW_ROOM characters in all; a group with fewer than WORKFLOW_FEWEST has none
 *  yet. Nocheh learns its own note again after WORKFLOW_DAYS days. */
export const WORKFLOW_MESSAGES=400,WORKFLOW_TEXT=300,WORKFLOW_ROOM=45000,WORKFLOW_FEWEST=30,WORKFLOW_DAYS=7,WORKFLOW_NOTE=2000;
/** A history scan (ADR-0414) asks about up to SCAN_WINDOW messages at once, each cut to SCAN_TEXT characters, within
 *  SCAN_ROOM characters, and shows the SCAN_BEFORE messages right before them (ADR-0477); it may make up to SCAN_CHANGES
 *  changes, of which SCAN_NEW new tasks (ADR-0476). A window that fails is asked again at once with half as many messages and
 *  characters, up to SCAN_HALVES times in a row, and after that with a pause (ADR-0486). The scan stops as failed after
 *  SCAN_TRIES tries of a window, or once it has waited SCAN_WAIT_HOURS for a model that answers (ADR-0483). */
export const SCAN_WINDOW=40,SCAN_BEFORE=15,SCAN_TEXT=500,SCAN_ROOM=24000,SCAN_CHANGES=40,SCAN_NEW=20,SCAN_HALVES=3,SCAN_TRIES=5,SCAN_WAIT_HOURS=24;
/** Once a scan has read the messages it looks once more at each task that is still open (ADR-0498): at up to LOOK_TASKS at once, each
 *  with the talk from LOOK_BEFORE messages before its stage was last set to LOOK_AFTER messages after that, the same around its last
 *  news, and up to LOOK_BESIDE messages after each message about it in between (ADR-0500), while the question holds less than
 *  LOOK_ROOM messages, and with at most as many reactions. In a group with topics, where that talk is one topic's, it goes on for
 *  LOOK_TOPIC messages in place of LOOK_AFTER (ADR-0516). */
export const LOOK_TASKS=5,LOOK_BEFORE=5,LOOK_AFTER=30,LOOK_TOPIC=60,LOOK_BESIDE=8,LOOK_ROOM=150;
/** A rebuild (ADR-0437) reads the messages of this many last days one by one, unless it is asked for another number (ADR-0510),
 *  and older ones in its scan's windows, which takes a small part of the time (ADR-0473). */
export const REBUILD_DAYS=7;
/** What one person sent in a row within this time is one post (ADR-0494). */
export const POST_SECONDS=180;
/** A message waits this long for its conversation, its files, its secret check and a model that answers before it is left
 *  unread: as long as the chat before it that a read is shown (ADR-0483). */
export const READ_WAIT_DAYS=7;
/** A read that fails in any other way, such as one whose answer cannot be used, is tried this many times, a little later each
 *  time. */
export const READ_TRIES=5;
/** At most this many changes are taken from one message, whether they are new work or not (ADR-0503). */
export const READ_CHANGES=5;
/** What comes back for a question holds the changes of up to five answers to it (ADR-0476), the ones most of them make first and
 *  then the guesses: at most this many in all. */
const ANSWERED_CHANGES=250;
/** A read is shown the chat before its message (ADR-0438): what people sent in the message's own chat or topic in the
 *  CHAT_HOURS before it, and at least the last CHAT_LEAST messages of the CHAT_LEAST_DAYS before it whatever their age,
 *  oldest first, each cut to CHAT_TEXT characters; the newest that fit in CHAT_ROOM characters are kept, which leaves room for
 *  the rest of a question, 200,000 in all. */
export const CHAT_HOURS=168,CHAT_LEAST=30,CHAT_LEAST_DAYS=30,CHAT_TEXT=500,CHAT_ROOM=90000;
/** With a chat, a scan's window or a workflow note's messages go at most this many of the reactions on them, the newest
 *  (ADR-0460). A reaction comes with this much of the words of the message it is on, and a reply with as much of the one it
 *  answers (ADR-0465). */
export const REACTIONS=60,EARLIER_TEXT=200;
/** How much chat a read is shown: the hours before its message, at least `least` messages, and at most `most`. */
export type ChatWindow={hours:number;least:number;most?:number};
/** At most this many of a chat's messages are looked at for one read; what each one shows a read is kept for the next. */
const CHAT_ROWS=1500,CHAT_KEPT=6000;
/** The newest version of each message that `which` names, each with the second it was sent and its topic when it has one. */
const newestOf=(which:string)=>`SELECT DISTINCT ON (r.object_id) e.id,r.object_id,e.scope,e.revision,e.payload_hash,e.payload,e.received_at,e.occurred_at::bigint AS at,o.metadata->'audience'->>'topic_id' AS topic
  FROM events e JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
  WHERE ${which} AND ${chatHistorySql('e')} AND e.origin<>'generated' AND e.occurred_at ~ '^[0-9]{1,12}$'
  ORDER BY r.object_id,e.received_at DESC,e.id DESC`;
/** Each message in the archive scopes $1. */
const LATEST=newestOf('e.scope=ANY($1::text[])');
/** A to-do list is read up to this many items, and may change one task per item (Telegram lets a list hold 30). */
export const LIST_ITEMS=30;
const FIELDS=['title','stage','priority','waits_on','blocked_by','due','words'] as const;
type Field=typeof FIELDS[number];
/** At most this many commits' first lines go to a read of a push, the newest. */
const CODE_TITLES=30;
/** One change as the model answered it, read strictly: anything else in an answer refuses the whole answer. `due` is a
 *  day as YYYY-MM-DD, or '' (ADR-0411); `words` what the messages say the task's work is, copied out of them, and once those were looked
 *  up the places where they stand (ADR-0530); `title` what was made of these, or '' when the task keeps its own; `item`, in a to-do list
 *  read, the item ("n1") a listed task stands for, and in a history scan the message ("m1") that shows the change, the last one named
 *  (ADR-0465). An answer kept from before a field was asked for reads it as ''. */
type Asked={task:string;set:Field[];title:string;stage:string;priority:number;waits_on:string[];blocked_by:string[];due:string;words:(Copy|Quote)[];item:string;sure:boolean;why:string};
/** At most this many characters of a task's notes go to a read. */
const NOTES_SHOWN=400;
/** Of what was said of a task's work a read is shown the message it began with and this many of the newest, each with at most SAID_TEXT
 *  characters of its words. */
const SAID_NEWEST=2,SAID_TEXT=300;
/** Of the messages that a task's words are looked up in, those that belong to it are shown with at most TIED_TEXT characters each, and
 *  TIED_ROOM in all. */
const TIED_TEXT=2000,TIED_ROOM=60000;
/** What a read changed or was unsure of, as its row keeps it for the owner. `fields` holds only what the change sets. */
export type ReadChange={task:string|null;title:string;created:boolean;fields:Partial<{title:string;stage:string;priority:number;waits_on:string[];blocked_by:string[];due:string;said:Quote[]}>;why:string;problem?:string;
  /** The names of what `fields` holds by id, as the question gave them. */
  shown?:Partial<{stage:string;waits_on:string[];blocked_by:string[]}>;
  /** What the task said before, by name, for each field the change sets, so its card shows from what to what (ADR-0426). */
  was?:Partial<{title:string;stage:string;priority:number;waits_on:string[];blocked_by:string[];due:string}>;
  /** What the owner did with a change that waited for them, and when; 'superseded' when a later message read about
   *  the same task replaced it (ADR-0415). */
  resolved?:'applied'|'dismissed'|'superseded';resolved_at?:string};
/** One read as the owner's list shows it (GET /v1/tasks/updates). */
export type ReadRow={event:string;at:string;project_id:string|null;group_id:string|null;applied:ReadChange[];unsure:(ReadChange&{index:number})[];
  /** The push or pull request it read, when it read no message (ADR-0458). */
  code?:CodeSource;
  /** The message the reaction it read is on, when only an export lists that reaction (ADR-0464). */
  message?:string};
/** `suggested`: a new task an earlier read suggested that still waits for the owner, by its short name ("s1"): where
 *  the suggestion is kept, its title and what was said of it (ADR-0428). */
type Suggested={event:string;index:number;title:string;said:Quote[]};
type Aliases={tasks:Record<string,string>;people:Record<string,string>;suggested?:Record<string,Suggested>};
/** How many waiting new-task suggestions a read is shown at most, newest first. */
const SUGGESTED_SHOWN=10;
type ListItem={id:string;text:string;done:boolean;by:{id:string;name:string}|null};
/**
 * A Telegram to-do list as one update shows it (ADR-0406): posted, edited, or carried by the notice that someone
 * ticked, unticked or added items. `version` is when the update happened, so an older one never overwrites a newer.
 */
export type ListEvent={what:'posted'|'edited'|'ticks'|'added';message:string;version:number;title:string;items:ListItem[];ticked:string[];unticked:string[];added:string[]};
/** What is kept of a list between reads: per item id, a digest of its words, the task it stands for and its place in
 *  the list, counted from 0 (ADR-0412). */
type ListState={version:number;items:Record<string,{h:string;task:string|null;n?:number}>};
/** A list read's own part of the kept answer: the state to keep once the answer is applied, and each item that has no
 *  task yet under the short name the question gave it ("n1"), with the words its task would be titled with. */
type ListKept=ListState&{message:string;fresh:Record<string,{item:string;title:string}>};
export type Sender={actor:TaskActor;account:string|null;readOnly?:true};
/** A message of a scan's window, or the one a reaction there is on, as a change that names it is kept with it (ADR-0465): its
 *  event, its conversation, and who wrote it, or put the reaction, and when. */
type Said={event:string;space:string;account:string|null;name:string;at:number};
/** `touched`: the tasks the read was plainly about with nothing of them to change (ADR-0411). A scan's change has when what it comes
 *  from was said, `at`, in epoch milliseconds. */
type Outcome={state:'done';applied:(ReadChange&{at?:number})[];unsure:ReadChange[];touched?:string[]}|{state:'skipped';reason:string}|{state:'waiting'};
/** A reaction on a message, as a read is shown it (ADR-0460): when it was put, by whom, and its emoji. */
export type Put={at:number;account:string|null;name:string;reaction:string[]};
/** One that only an export lists (ADR-0464): the archive's `object` it is on, the number of the `user` who put it, and the
 *  `read` it has of its own once a rebuild asked for one. */
type ExportedPut=Put&{object:string;user:string|null;read:string};
/** What the row of such a read keeps of it. */
type StoredPut=Pick<ExportedPut,'object'|'at'|'name'|'reaction'>&{user:string};
/** A reaction with the message it is on, `object`, whose event is `row`. */
type ReactedOn={row:string;space:string;object:string;message:ShownMessage;put:Put};
/** An open task that messages of a group brought (ADR-0498): the second of its last news, the one at which its stage or who it waits on
 *  was last set, and those messages. */
type OpenWork={id:string;at:number;set:number;from:ReadonlySet<string>};
/** One message of a chat as a read may be shown it (ADR-0438): its sender, words and send time. `worded` when some of the words
 *  are the sender's, typed or spoken, and not only what Nocheh reads in a picture or a file. `whole` has the words that `text` leaves out,
 *  and `of` the events whose words these are. */
type ShownMessage={at:number;account:string|null;name:string;text:string;whole?:string;worded:boolean;list:ListEvent|null;edited:boolean;of:readonly string[]};
/** A message as a read of one conversation looked at it: the message's own conversation; no `message` when only a read of
 *  another conversation looked at it, and null when a read is not to be shown it. */
type Shown={space:string|null;message?:ShownMessage|null;seen:string[]};
/** A message as it stands now, with all its words (ADR-0530), and the conversation it was sent in. */
type Standing=Now&Pick<ShownMessage,'at'|'account'|'name'|'list'>&{space:string};
/** Whose chat a read is shown: the conversation `space`, with all its topics when `whole`, as that chat itself may read it. */
type Audience={space:string;whole:boolean;principal:Reader;binding:GuardBinding;bots:ReadonlySet<string>};
/** Whether what was said in the conversation `where` is of the one that a read is shown. */
const saidIn=(where:string|null,{space,whole}:Audience):where is string=>where===space||whole&&where!==null&&parentSpace(where)===space;
/** The message that a reaction is put on, or that another answers, as the read of that one is shown it. */
type Spoken={object:string;space:string;message:ShownMessage;seen:string[]};
/** Where a message stands: the archive scope of its chat, the second it was sent, and its topic when it has one. */
export type Placed={object:string;scope:string;at:number;topic:string|null};
/** One message of a chat: who sent it and what it answers are `by`. */
export type Part={object:string;at:number;by:string[]|null};
/** The version of an edited message before the edit: as its app sent it, and its words. */
type Earlier={message:Record<string,unknown>;words:string};
/** What a trial read answered, with the question it was asked, applying nothing (ADR-0438). */
export type TrialRead={state:'trial';changes:Asked[];question:Record<string,unknown>;chat:number;characters:number;seconds:number;usage:unknown};

const cut=(text:unknown,limit:number):string=>{const chars=Array.from(typeof text==='string'?text.replace(/\s+/g,' ').trim():'');return chars.length<=limit?chars.join(''):chars.slice(0,limit-1).join('')+'…';};
/** Who sent a group message, as its app or an export names them (ADR-0447): a received update's `from`, or an export's
 *  name and `from_id`, whose user number is the account the app sees. `own` marks an export's message of Nocheh's own bot
 *  account (`bots`), which is left out as Nocheh's live messages are. */
export function sender(message:any,bots:ReadonlySet<string>):{name:string;account:string|null;own:boolean} {
  if(typeof message?.from_id==='string') {
    const user=/^user([1-9][0-9]{0,15})$/.exec(message.from_id)?.[1]??null;
    return {name:cut(message.from,100),account:user?appAccount('telegram',user):null,own:!!user&&bots.has(user)};
  }
  const id=message?.from?.id;
  return {name:cut([message?.from?.first_name,message?.from?.last_name].filter((part:unknown)=>typeof part==='string').join(' '),100),
    account:id===undefined||id===null?null:appAccount('telegram',String(id)),own:false};
}
/** A picture as one whose caption is the words it was sent with: they stand before what Nocheh reads in it. */
function captioned(words:Spoken,picture:Spoken|null):Spoken {
  if(!picture||words.message.list)return words;
  const text=cut(words.message.text+'\n'+picture.message.text,CHAT_TEXT);
  return {...words,message:{...words.message,text,of:[...words.message.of,...picture.message.of]},seen:[...words.seen,text]};
}
/** Whether a message carries a picture or another file: a received one, or one an export brought. */
export const carriesFile=(payload:any):boolean=>attachmentRefs(payload).length>0||['photo','file'].some(name=>typeof payload?.message?.[name]==='string');
/** Whether what a message carries is a picture: a photo, or an image sent as a file. */
const carriesPicture=(message:any):boolean=>!!message?.photo||/^image\//i.test(message?.document?.mime_type??message?.mime_type??'');
/** What Nocheh reads in a picture, for a read, which is shown how a text starts (ADR-0495): `images.read` ends with what the picture
 *  shows, in a paragraph of its own, so that comes first here, and the text in the picture after it. */
function pictured(read:string):string {
  const parts=read.trim().split(/\n\s*\n/);
  return [parts.pop(),...parts].join('\n');
}
/** What the same person sent in a row with the message `own` of `row`, in answer to the same message or to none: before it and
 *  after it, the nearest first. */
export function inARow(row:readonly Part[],own:string):Part[][] {
  const place=row.findIndex(part=>part.object===own),by=row[place]?.by,same=(part:Part)=>!!by?.[0]?.startsWith('authored_by ')&&part.by?.join()===by.join();
  return [row.slice(0,Math.max(place,0)).reverse(),row.slice(place+1)].map(side=>{const end=side.findIndex(part=>!same(part));return end<0?side:side.slice(0,end);});
}
const reactionWords=(list:unknown,names:EmojiNames):string[]=>(Array.isArray(list)?list:[]).map(value=>reactionWord(value,names)).filter(Boolean).slice(0,5);
const fold=(text:string):string=>text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g,' ').trim();
/** A day with its weekday, as a spoken day ("tomorrow", "by Friday") is worked out from. */
const dayWords=(day:string):string=>day+' ('+['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][new Date(day+'T00:00:00Z').getUTCDay()]+')';
const clocks=new Map<string,Intl.DateTimeFormat>();
/** When a message was sent, as a read is told it (ADR-0438): YYYY-MM-DD HH:MM in the owner's time zone. */
function localMinute(seconds:number,zone:string):string {
  try {
    let clock=clocks.get(zone);
    if(!clock){clock=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});clocks.set(zone,clock);}
    const part=Object.fromEntries(clock.formatToParts(new Date(seconds*1000)).map(item=>[item.type,item.value]));
    return `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`;
  } catch {return new Date(seconds*1000).toISOString().slice(0,16).replace('T',' ');}
}
/** One entry of a question's messages: a message with its words, or a reaction (ADR-0460), which came at its own time and
 *  says which message it is on. */
function entryOf(at:string,topic:string|null,who:{name:string;account:string|null},byAccount:ReadonlyMap<string,string>,says:Record<string,unknown>):Record<string,unknown> {
  const person=who.account?byAccount.get(who.account):undefined;
  return {at,...(topic?{topic}:{}),...(who.name?{from:who.name}:{}),...(person?{person}:{}),...says};
}
/** A ticked item of a to-do list, with its tick as the sign it is (ADR-0475), so what a team says of a tick is read of it as of one
 *  on a message. */
const tickOf=(item:Pick<ListItem,'done'>)=>item.done?{tick:'✅'}:{};
/** The events whose words an entry of a question shows (ADR-0530), beside them under a key that the question as JSON leaves out. */
const OF=Symbol('of');
/** The events of the entry at a path of a question, such as "chat.3.replies_to"; none for news of the code. */
const eventsAt=(question:unknown,path:string):readonly string[]=>path.split('.').reduce((entry:any,part)=>entry?.[part],question)?.[OF]??[];
const wordsOf=({text,list,of}:Pick<ShownMessage,'text'|'list'|'of'>)=>({[OF]:of,...list?{checklist:{...(list.title?{title:list.title}:{}),items:list.items.slice(0,LIST_ITEMS).map(item=>({text:item.text,...tickOf(item)}))}}:{text}});
/** The message a reaction is on, or a reply answers (ADR-0465): when it was sent, by whom, and how it starts; and those words,
 *  which the secret check read with it. */
function earlierOne(on:Pick<ShownMessage,'at'|'name'|'account'|'text'|'list'|'of'>,when:(seconds:number)=>string,byAccount:ReadonlyMap<string,string>):{says:Record<string,unknown>;seen:string[]} {
  const text=cut(on.list?[on.list.title,...on.list.items.map(item=>item.text)].filter(Boolean).join(', '):on.text,EARLIER_TEXT);
  return {says:entryOf(when(on.at),null,on,byAccount,{text,[OF]:on.of}),seen:[on.name,text].filter(Boolean)};
}
/** The same message as the read of that reaction or reply alone is shown it: in full, with the listed `tasks` it was about when
 *  it was read. */
const wholeOne=(on:ShownMessage,when:(seconds:number)=>string,byAccount:ReadonlyMap<string,string>,tasks:readonly string[]=[])=>
  ({...entryOf(when(on.at),null,on,byAccount,wordsOf(on)),...(on.edited?{edited:true}:{}),...(tasks.length?{tasks}:{})});
/** A project's tasks and people under short names (t1, p1), as each question names them. */
function named(view:AutoView) {
  const aliases:Aliases={tasks:{},people:{}},taskName=new Map<string,string>(),personName=new Map<string,string>(),byAccount=new Map<string,string>();
  view.people.forEach((person,index)=>{const name='p'+(index+1);aliases.people[name]=person.id;personName.set(person.id,name);for(const account of person.accounts)byAccount.set(account,name);});
  view.tasks.forEach((task,index)=>{const name='t'+(index+1);aliases.tasks[name]=task.id;taskName.set(task.id,name);});
  return {aliases,taskName,personName,byAccount};
}
/** A message as a read compares two of its versions (ADR-0436): without its edit time, its files' ids or the message it
 *  quotes. */
function ownMessage(message:Record<string,unknown>):string {
  const {edit_date:_edited,reply_to_message:_reply,quote:_quote,external_reply:_external,...rest}=message;
  return canonical(withoutFileIds(rest));
}
/** The topic a message of `group` was sent in, by its name, or by its number while Telegram has not given the name; null
 *  for the group itself. */
function topicName(space:string,group:string):string|null {
  const topic=space!==group?directory().get(space):undefined;
  return topic?topic.title??(topic.topic_key?'Topic '+topic.topic_key:null):null;
}
/** How a team works, as a question tells it: the words, each moment the owner wrote some of them, and, apart from the owner's
 *  words, for they win over it, what the group's own messages showed. */
type HowItWorks={words:string|null;moments:{at:string;workflow_written:string}[];habits?:string};
const EVERY_GROUP='every group of this project',THIS_GROUP='this group';
/** What a note Nocheh learned says the team changed after the owner wrote the project's text: its last paragraph, which a read is
 *  told after that text, for it wins over it (ADR-0459). */
const CHANGED='Changed since the project\'s text: ',WORKFLOW_CHANGED=500;
const partsOf=(note:string|null)=>{const [held='',changed='']=(note??'').split(CHANGED);return {held:held.trim(),changed:changed.trim()};};
/** The owner's own words on how work goes in `where`, with when the owner wrote them, and that moment, as an entry among the
 *  messages. `part` of the question holds the words. */
const ownersWords=(where:string,at:string,words:string,wins='')=>`In ${where}, in the owner's own words of ${at}${wins}: ${words}`;
const ownerWrote=(where:string,at:string,part='workflow')=>({at,workflow_written:`The owner wrote the words for ${where} in "${part}" at this moment. `
  +'What the messages above say on how the team works is older than them, what the messages below say on it is newer.'});
/** A question's messages with those moments in their place among them, so a read sees what was said before the owner's words
 *  and what since, with no dates to compare. */
const withMoments=(messages:Record<string,unknown>[],{moments}:Pick<HowItWorks,'moments'>)=>!messages.length?messages:moments.reduce((all,moment)=>{
  const later=all.findIndex(entry=>String(entry.at)>moment.at),place=later<0?all.length:later;
  return [...all.slice(0,place),moment,...all.slice(place)];
},messages);
/** The part of a question that holds the project's list: stages, priority names, people, the day, its tasks in full and its
 *  other tasks by title; and how the team works, last, right before the messages it is for. `space` is the group or topic
 *  the question is about; with `whole`, it is about a group with all its topics (ADR-0458), so a task of one of them is
 *  here too, and another group's topic goes by its group's name as well. Each task in full says since when it stands as it
 *  does (ADR-0468), told by `when`, as the question's messages are, why when `reasons` has it (ADR-0508), and what was `said` of its
 *  work (ADR-0530). The titles leave out the `unshown`. */
function listPart(view:AutoView,space:string,today:string,workflow:HowItWorks,when:(seconds:number)=>string,said:ReadonlyMap<string,Record<string,unknown>[]>,
  {whole=false,unshown=new Set(),reasons=new Map()}:{whole?:boolean;unshown?:ReadonlySet<string>;reasons?:ReadonlyMap<string,string>}={}) {
  const chats=directory(),{taskName,personName}=named(view);
  const here=(chat:string)=>chat===space||whole&&parentSpace(chat)===space;
  const place=(chat:string):string|null=>{
    const title=chats.get(chat)?.title??null,above=whole&&!here(chat)?parentSpace(chat):null;
    return above?[chats.get(above)?.title,title].filter(Boolean).join(' › ')||null:title;
  };
  const titled=view.tasks.filter(task=>task.brief&&!unshown.has(task.id)).map(task=>({id:taskName.get(task.id),title:cut(task.title,80),...(task.state==='open'?{}:{closed:true})}));
  return {
    stages:view.stages.map(stage=>({id:stage.id,name:stage.name,kind:stage.category})),
    priorities:view.priorities.map(priority=>({level:priority.level,name:priority.name})),
    people:view.people.map(person=>({id:personName.get(person.id),name:person.name})),
    // The day a spoken day is worked out from, in the owner's time zone.
    today:dayWords(today),
    // The language the owner wants titles in, when they chose one (ADR-0427).
    ...(view.title_language?{title_language:view.title_language}:{}),
    tasks:view.tasks.filter(task=>!task.brief).map(task=>({id:taskName.get(task.id),title:task.title,...(said.has(task.id)?{said:said.get(task.id)}:{}),stage:task.status,priority:task.priority,
      waits_on:task.assignees.map(person=>personName.get(person)).filter(Boolean),blocked_by:task.blocked_by.map(other=>taskName.get(other)).filter(Boolean),since:when(task.since),...(reasons.has(task.id)?{because:reasons.get(task.id)}:{}),
      ...(task.due?{due:task.due}:{}),...(task.notes.trim()?{notes:cut(task.notes,NOTES_SHOWN)}:{}),
      ...(task.group&&here(task.group)?{here:true}:{}),...(task.group&&task.group!==space?{place:place(task.group)}:{}),...(task.group&&task.tracks_topic&&task.group===space?{tracks_this_topic:true}:{})})),
    // The project's other tasks, by title alone: enough to find one a message is about before a new one is added.
    ...(titled.length?{other_tasks:titled}:{}),
    ...(workflow.habits?{group_habits:workflow.habits}:{}),...(workflow.words?{workflow:workflow.words}:{}),
  };
}
const itemHash=(text:string):string=>digest(canonical(['task-list-item-v1',text])).slice(0,16);
/** The to-do list a Telegram update holds, read from its payload; null when it holds none, or none with a readable item. */
export function checklistOf(payload:any):ListEvent|null {
  const message=payload?.message,edited=payload?.edited_message,record=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value);
  const notice=record(message?.checklist_tasks_done)?message.checklist_tasks_done:record(message?.checklist_tasks_added)?message.checklist_tasks_added:null;
  const carrier=record(edited?.checklist)?edited:record(message?.checklist)?message:record(notice?.checklist_message?.checklist)?notice.checklist_message:null;
  if(!carrier||!Number.isSafeInteger(carrier.message_id)||carrier.message_id<0)return null;
  const list=carrier.checklist,items:ListItem[]=[];
  for(const task of Array.isArray(list.tasks)?list.tasks.slice(0,LIST_ITEMS):[]) {
    const text=cut(task?.text,300),by=task?.completed_by_user;
    if(!Number.isSafeInteger(task?.id)||!text)continue;
    const name=cut([by?.first_name,by?.last_name].filter(part=>typeof part==='string').join(' '),100);
    items.push({id:String(task.id),text,done:!!(task.completion_date||by||task.completed_by_chat),by:by?.id===undefined||by?.id===null?null:{id:String(by.id),name}});
  }
  if(!items.length)return null;
  const ids=(value:unknown):string[]=>Array.isArray(value)?value.filter(id=>Number.isSafeInteger(id)).map(String):[];
  const what=carrier===edited?'edited':carrier===message?'posted':message.checklist_tasks_done?'ticks':'added';
  return {what,message:String(carrier.message_id),version:Number(edited?.edit_date??message?.date??0)||0,title:cut(list.title,300),items,
    ticked:what==='ticks'?ids(notice.marked_as_done_task_ids):[],unticked:what==='ticks'?ids(notice.marked_as_not_done_task_ids):[],
    added:what==='added'?(Array.isArray(notice.tasks)?notice.tasks:[]).map((task:any)=>task?.id).filter((id:unknown)=>Number.isSafeInteger(id)).map(String):[]};
}
/** At most this many copied parts of messages in one change. */
const COPIES=20;
const strings=(value:unknown,limit:number):string[]|null=>Array.isArray(value)&&value.length<=limit&&value.every(item=>typeof item==='string'&&item.length<=40)?[...new Set(value as string[])]:null;
/** A day a read may set: a real calendar day, written YYYY-MM-DD. */
const isDay=(value:string):boolean=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
/** The model's answer, checked in full (TASK_READ contract): {"changes":[{task,set,title,words,stage,priority,waits_on,blocked_by,due,sure,why}]}.
 *  `task` is a listed task ("t1"), "new", or a to-do list item that has no task yet ("n1"). A look (ADR-0498) gives no title and no words.
 *  One change out of shape refuses the answer to a read, and is left out of a `scan`'s, which holds the changes of many messages. */
export function readAnswer(value:unknown,scan=false):Asked[] {
  const body=object(value),changes=body.changes;
  if(!Array.isArray(changes)||changes.length>ANSWERED_CHANGES)throw new HttpError(502,'task_read_answer_rejected');
  return changes.flatMap(item=>{
    const row=item&&typeof item==='object'&&!Array.isArray(item)?item as Record<string,unknown>:null;
    const set=row?strings(row.set,FIELDS.length):null,waits=row?strings(row.waits_on,20):null,blocked=row?strings(row.blocked_by,20):null;
    if(!row||typeof row.task!=='string'||!/^(new|t[1-9]\d{0,3}|[ns][1-9]\d?)$/.test(row.task)||!set||set.some(field=>!(FIELDS as readonly string[]).includes(field))||!waits||!blocked
      ||row.title!==undefined&&typeof row.title!=='string'||typeof row.stage!=='string'||!Number.isSafeInteger(row.priority)||typeof row.sure!=='boolean'||typeof row.why!=='string'
      ||row.due!==undefined&&(typeof row.due!=='string'||row.due.length>40)||row.words!==undefined&&(!Array.isArray(row.words)||row.words.length>COPIES||!row.words.every(one=>isCopy(one)||isQuote(one)))
      ||row.item!==undefined&&typeof row.item!=='string') {
      if(scan)return [];
      throw new HttpError(502,'task_read_answer_rejected');
    }
    return [{task:row.task,set:set as Field[],title:row.title??'',stage:row.stage,priority:Number(row.priority),waits_on:waits,blocked_by:blocked,due:typeof row.due==='string'?row.due:'',
      words:(row.words??[]) as (Copy|Quote)[],item:(typeof row.item==='string'?row.item.match(/\b[nm][1-9]\d{0,2}\b/g):null)?.at(-1)??'',sure:row.sure,why:cut(row.why,200)}];
  });
}

/** The first part of an id, enough to find it by in a log. */
const short=(id:string)=>id.slice(0,12);
/** What each answer to a look (ADR-0498) said of one of its tasks, for the log, so that a task which stays as it is can be explained
 *  without a word of the chat (ADR-0500): the stage it sets, whether it changes who the task waits on, whether it is sure, the message
 *  it goes by, and the ones it names as what was told of the work. */
export function heard(response:unknown,task:string,said:ReadonlyMap<string,{event:string}>):unknown[] {
  const answers=object(response).heard,named=(id:unknown)=>typeof id==='string'&&said.has(id)?[short(said.get(id)!.event)]:[];
  return (Array.isArray(answers)?answers:[]).map(answer=>{
    const one=answer?.[task];
    if(!one||typeof one!=='object')return null;
    return {...(typeof one.stage==='string'?{stage:cut(one.stage,40)}:{}),...(one.waits===true?{waits:true}:{}),sure:one.sure===true,by:named(one.item)[0]??null,
      told:(Array.isArray(one.told)?one.told:[]).slice(0,40).flatMap(named)};
  });
}

/** `gone` holds the tasks that are in the trash or deleted: a change that waits for one of them is left out (ADR-0412). */
const shownRow=(row:any,gone?:ReadonlySet<string>):ReadRow=>({event:row.event_id,at:new Date(row.updated_at).toISOString(),project_id:row.project_id??null,group_id:row.group_id??null,
  applied:row.applied as ReadChange[],unsure:(row.unsure as ReadChange[]).map((entry,index)=>({...entry,index})).filter(entry=>entry.resolved||!entry.task||!gone?.has(entry.task)),
  ...(row.code?{code:codeSource(row.code as CodeItem)}:{}),...(row.put?.event?{message:row.put.event}:{})});
/** A waiting change of a read `r`, as SQL over its entry `u`: not answered yet, and its task, when it names one, is still on a list. */
const WAITS=`NOT u ? 'resolved' AND (u->>'task' IS NULL OR EXISTS (SELECT 1 FROM owner_tasks t WHERE t.id=u->>'task' AND t.deleted_at IS NULL))`;

/** What a model answers. When its provider refuses the call, such as with no credit left, or it is out of reach, that is a 503;
 *  an answer that cannot be used stays its question's own failure. */
const answered=async<T>(asked:Promise<T>):Promise<T>=>asked.catch(error=>{
  const code=error instanceof HttpError?error.code:'runtime_unavailable';
  throw new HttpError(code==='detector_contract_rejected'||error instanceof HttpError&&error.status===400?502:503,code);
});
/** Whether nothing answered, which says nothing of what was asked. */
export const unanswered=(error:unknown)=>error instanceof HttpError&&error.status===503;

type Deps={control:pg.Pool;archive:ArchiveRepository;access:SourceAccessRepository;guards:GuardRepository;contexts:LearningContextRepository;
  prepared:PreparedContextRepository;preparation:PreparationRepository;projects:ProjectRepository;tasks:TaskRepository;call:RuntimeCall;
  detect:(text:string,background?:boolean)=>Promise<unknown>;serviceToken:string;
  /** Who wrote a message of a group, as a task turn names them: the owner or an active member, whether or not the member may
   *  talk to Nocheh there (ADR-0403); 403 member_access_changed for anyone else. */
  sender:(event:string,chat:string)=>Promise<Sender>;
  /** The same for who put a reaction that only an export lists (ADR-0464), by their Telegram account's number. */
  reactor:(user:string,name:string,chat:string)=>Promise<Sender>;
  /** The pull requests of the repositories linked to a project, as they stood when a message was sent (ADR-0450), or
   *  when one of them changed (ADR-0458). */
  pulls?:Pick<GithubPullRepository,'pullsAt'|'newsAt'>};

export class TaskReadRepository {
  constructor(private readonly s:Deps){}

  /**
   * What auto update changed, and what it was unsure of, newest first (GET /v1/tasks/updates). `show` 'needs' (the
   * default) lists only the reads that hold a change still waiting for the owner; 'all' lists every read that changed
   * or held something. `needs` counts the waiting changes of the list asked for, whatever `show` is. A waiting change
   * whose task went to the trash is neither shown nor counted.
   */
  async list(principal:Reader,input:{show?:string|null;scope?:string|null}={}):Promise<{updates:ReadRow[];needs:number}> {
    admin(principal);
    const show=input.show||'needs',scope=input.scope||'all';
    if(show!=='needs'&&show!=='all')throw new HttpError(400,'invalid_task_update_filter');
    // The personal list has no group, so nothing is read for it.
    if(scope!=='all'&&scope!=='personal'&&!/^[a-f0-9]{64}$/.test(scope))throw new HttpError(400,'invalid_task_scope');
    const waiting=`EXISTS (SELECT 1 FROM jsonb_array_elements(r.unsure) u WHERE ${WAITS})`,within=`($1='all' OR r.project_id=$1)`;
    const rows=(await this.s.control.query(`SELECT r.event_id,r.project_id,r.group_id,r.applied,r.unsure,r.updated_at,r.code,r.put FROM task_reads r WHERE r.state='done' AND ${within}
      AND ${show==='needs'?waiting:`(jsonb_array_length(r.applied)>0 OR jsonb_array_length(r.unsure)>0)`} ORDER BY r.updated_at DESC,r.event_id LIMIT 100`,[scope])).rows;
    const needs=Number((await this.s.control.query(`SELECT count(*) FROM task_reads r,jsonb_array_elements(r.unsure) u WHERE r.state='done' AND ${within} AND ${WAITS}`,[scope])).rows[0].count);
    // A change that waits for a task someone put in the trash since has nothing left to change: it is not shown.
    const named=[...new Set(rows.flatMap(row=>(row.unsure as ReadChange[]).map(entry=>entry.task).filter((task):task is string=>!!task)))];
    const gone=new Set<string>(named.length?(await this.s.control.query(`SELECT wanted.id FROM unnest($1::text[]) wanted(id) WHERE NOT EXISTS (SELECT 1 FROM owner_tasks t WHERE t.id=wanted.id AND t.deleted_at IS NULL)`,
      [named])).rows.map(row=>row.id as string):[]);
    return {updates:rows.map(row=>shownRow(row,gone)).filter(row=>show==='all'||row.unsure.some(entry=>!entry.resolved)),needs};
  }
  /** The messages auto update read in a project between two times (GET /v1/tasks/reads/trial), oldest first, to try
   *  again with another amount of chat (ADR-0438). */
  async trialEvents(principal:Reader,input:{scope?:string|null;since?:string|null;until?:string|null;limit?:number}):Promise<{events:{event:string;at:string;group:string|null;applied:number;unsure:number}[]}> {
    admin(principal);
    const time=(value:string|null|undefined)=>typeof value==='string'&&!Number.isNaN(Date.parse(value))?new Date(value).toISOString():null;
    const since=time(input.since),until=time(input.until),limit=input.limit??100;
    if(typeof input.scope!=='string'||!/^[a-f0-9]{64}$/.test(input.scope)||!since||!until||!Number.isSafeInteger(limit)||limit<1||limit>500)throw new HttpError(400,'invalid_task_read_trial');
    const rows=(await this.s.control.query(`SELECT event_id,group_id,created_at,jsonb_array_length(applied) AS applied,jsonb_array_length(unsure) AS unsure FROM task_reads
      WHERE project_id=$1 AND state='done' AND code IS NULL AND put IS NULL AND created_at>=$2 AND created_at<$3 ORDER BY created_at,event_id LIMIT $4`,[input.scope,since,until,limit])).rows;
    return {events:rows.map(row=>({event:row.event_id as string,at:new Date(row.created_at).toISOString(),group:row.group_id as string|null,applied:Number(row.applied),unsure:Number(row.unsure)}))};
  }
  /** A trial read of one message (POST /v1/tasks/reads/trial, ADR-0438): its question with `hours` of chat, at least
   *  `least` messages and at most `most`, and what the reader answers. Nothing is kept or applied; the model call counts
   *  in Usage as any read does. */
  async trial(principal:Reader,input:unknown):Promise<TrialRead|{state:'skipped';reason:string}|{state:'waiting'}> {
    admin(principal);
    const body=input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:{};
    const whole=(value:unknown,high:number)=>Number.isSafeInteger(value)&&(value as number)>=0&&(value as number)<=high;
    if(Object.keys(body).some(key=>!['event','hours','least','most'].includes(key))||typeof body.event!=='string'||!/^[a-f0-9]{64}$/.test(body.event)||!whole(body.hours,24*14)
      ||body.least!==undefined&&!whole(body.least,500)||body.most!==undefined&&!whole(body.most,2000))throw new HttpError(400,'invalid_task_read_trial');
    const outcome=await this.read(body.event,null,0,{hours:body.hours as number,least:body.least===undefined?CHAT_LEAST:body.least as number,
      ...(body.most===undefined?{}:{most:body.most as number})});
    if(outcome.state==='done')throw new HttpError(500,'task_read_trial_applied');
    return outcome;
  }

  /**
   * The owner's answer to one change that waited for them (POST /v1/tasks/updates/:event): `apply` makes it, as the
   * owner's own change from the dashboard; `dismiss` leaves the task as it is. Either way it stops waiting.
   */
  async resolve(principal:Reader,event:string,input:unknown):Promise<ReadRow> {
    admin(principal);
    const body=object(input),index=body.index,action=body.action;
    if(Object.keys(body).some(key=>!['index','action','operation_id'].includes(key))||!Number.isSafeInteger(index)||Number(index)<0||action!=='apply'&&action!=='dismiss')throw new HttpError(400,'invalid_task_update_answer');
    const found=(await this.s.control.query(`SELECT project_id,group_id,unsure FROM task_reads WHERE event_id=$1 AND state='done'`,[event])).rows[0];
    const entry=(found?.unsure as ReadChange[]|undefined)?.[Number(index)];
    if(!entry)throw new HttpError(404,'task_update_not_found');
    if(entry.resolved)throw new HttpError(409,'task_update_already_answered');
    let task=entry.task;
    if(action==='apply') {
      const fields=entry.fields,change={...(fields.title!==undefined?{title:fields.title}:{}),...(fields.stage!==undefined?{status:fields.stage}:{}),...(fields.priority!==undefined?{priority:fields.priority}:{}),
        ...(fields.waits_on?{assignees:fields.waits_on}:{}),...(fields.blocked_by?{blocked_by:fields.blocked_by}:{}),...(fields.due!==undefined?{due_on:fields.due}:{}),
        ...(fields.said?{said:await this.withWords(entry.task,fields.said)}:{})};
      // The same press again finds the same operation, so a change is never made twice.
      const operation_id='update:'+digest(canonical(['task-update-answer-v1',event,index]));
      if(entry.task===null)task=((await this.s.tasks.create(principal,{operation_id,...change,scope:found.project_id,group:found.group_id})) as {id:string}).id;
      else {
        const current=await this.s.tasks.get(principal,entry.task) as {revision:number};
        await this.s.tasks.update(principal,entry.task,{operation_id,expected_revision:current.revision,...change});
      }
    }
    // Only a change that still waits is marked, so two answers at once leave one.
    const marked=(await this.s.control.query(`UPDATE task_reads SET unsure=jsonb_set(unsure,ARRAY[$2::text],(unsure->$2::int)||$3::jsonb),updated_at=now()
      WHERE event_id=$1 AND state='done' AND NOT (unsure->$2::int) ? 'resolved' RETURNING event_id,project_id,group_id,applied,unsure,updated_at,code,put`,
      [event,String(index),JSON.stringify({resolved:action==='apply'?'applied':'dismissed',resolved_at:new Date().toISOString(),...(task?{task}:{})})])).rows[0];
    if(!marked)throw new HttpError(409,'task_update_already_answered');
    return shownRow(marked);
  }

  /**
   * A group's workflow note as the owner sees it (GET /v1/tasks/workflows?group=): what it says, whether Nocheh learned
   * it or the owner wrote it, from how many messages, when, and why the last try failed. A group or topic of no project
   * has none; a topic shows its group's.
   */
  async workflow(principal:Reader,group:unknown):Promise<{group:string;note:string;written_by:'nocheh'|'owner';messages:number;written_at:string|null;problem:string|null;learning:boolean;revision:number}> {
    admin(principal);
    const chat=typeof group==='string'&&groupSpace(group)?parentSpace(group)??group:null;
    if(!chat)throw new HttpError(400,'invalid_task_workflow');
    // Only a group assigned to an active project has one, as only those are learned.
    if(!(await this.s.control.query(`SELECT 1 FROM project_assignments a JOIN projects p ON p.id=a.project_id AND p.state='active' WHERE a.space_id=$1 AND a.mode='assigned'`,[chat])).rowCount)
      throw new HttpError(404,'task_workflow_not_found');
    const row=(await this.s.control.query('SELECT note,written_by,messages,written_at,problem,next_at<=now() AS due,revision FROM task_workflows WHERE group_id=$1',[chat])).rows[0];
    return {group:chat,note:row?.note??'',written_by:row?.written_by??'nocheh',messages:Number(row?.messages??0),written_at:row?.written_at?new Date(row.written_at).toISOString():null,
      problem:row?.problem??null,learning:!row||row.due===true&&row.written_by==='nocheh'&&!row.written_at,revision:Number(row?.revision??0)};
  }
  /** How a project works, in the owner's own words (GET /v1/tasks/workflows?project=, ADR-0459): '' until the owner writes it. */
  async projectWorkflow(principal:Reader,project:unknown):Promise<{project:string;note:string;written_at:string|null;revision:number}> {
    admin(principal);
    if(typeof project!=='string'||!/^[a-f0-9]{64}$/.test(project))throw new HttpError(400,'invalid_task_workflow');
    const row=(await this.s.control.query(`SELECT w.note,w.written_at,w.revision FROM projects p LEFT JOIN task_project_workflows w ON w.project_id=p.id
      WHERE p.id=$1 AND p.state='active'`,[project])).rows[0];
    if(!row)throw new HttpError(404,'task_workflow_not_found');
    return {project,note:row.note??'',written_at:row.written_at?new Date(row.written_at).toISOString():null,revision:Number(row.revision??0)};
  }
  /** The owner writes how a project works (POST /v1/tasks/workflows {project, expected_revision, note}); '' takes it away. */
  async saveProjectWorkflow(principal:Reader,input:unknown) {
    admin(principal);
    const body=object(input),note=body.note;
    if(Object.keys(body).some(key=>!['project','expected_revision','note','operation_id'].includes(key))||!Number.isSafeInteger(body.expected_revision)
      ||typeof note!=='string'||note.length>WORKFLOW_NOTE)throw new HttpError(400,'invalid_task_workflow');
    const {project,revision}=await this.projectWorkflow(principal,body.project);
    const saved=revision!==body.expected_revision?0:(await this.s.control.query(`INSERT INTO task_project_workflows(project_id,note) VALUES($1,$2)
      ON CONFLICT(project_id) DO UPDATE SET note=$2,written_at=now(),revision=task_project_workflows.revision+1 WHERE task_project_workflows.revision=$3`,[project,note.trim(),revision])).rowCount;
    if(!saved)throw new HttpError(409,'task_workflow_changed');
    return this.projectWorkflow(principal,project);
  }
  /**
   * The owner's word on a group's workflow note (POST /v1/tasks/workflows {group, expected_revision, note} or
   * {group, expected_revision, learn:true}): a note of their own, which Nocheh then never replaces, or Nocheh to learn it
   * again from the group's messages now, which also hands an owner's note back to Nocheh.
   */
  async saveWorkflow(principal:Reader,input:unknown) {
    admin(principal);
    const body=object(input),keys=Object.keys(body);
    if(keys.some(key=>!['group','expected_revision','note','learn','operation_id'].includes(key))||!Number.isSafeInteger(body.expected_revision)||(body.note===undefined)===(body.learn===undefined)
      ||body.learn!==undefined&&body.learn!==true||body.note!==undefined&&(typeof body.note!=='string'||body.note.length>WORKFLOW_NOTE))throw new HttpError(400,'invalid_task_workflow');
    const shown=await this.workflow(principal,body.group);
    if(shown.revision!==body.expected_revision)throw new HttpError(409,'task_workflow_changed');
    const note=typeof body.note==='string'?body.note.trim():null;
    // An emptied note is gone and Nocheh's to learn again; Learn again keeps the note there is until the new one is written.
    const owner=note!==null&&note!=='',replace=note!==null;
    await this.s.control.query(`INSERT INTO task_workflows(group_id,note,written_by,written_at,next_at,revision) VALUES($1,$2,$3,CASE WHEN $3='owner' THEN now() END,now(),1)
      ON CONFLICT(group_id) DO UPDATE SET note=CASE WHEN $4 THEN $2 ELSE task_workflows.note END,written_by=$3,written_at=CASE WHEN $3='owner' THEN now() END,
        next_at=now(),tries=0,problem=NULL,revision=task_workflows.revision+1,updated_at=now()`,[shown.group,owner?note:'',owner?'owner':'nocheh',replace]);
    return this.workflow(principal,shown.group);
  }
  /**
   * Learns the workflow notes that are due (ADR-0413), at most `limit` in one pass: a group of an active project, with
   * auto update on, that has no note yet, or a note of Nocheh's older than WORKFLOW_DAYS or than what the owner wrote for
   * the project. An owner's note is never replaced. A failed try is tried again later, a little later each time. Returns
   * how many it wrote.
   */
  async learnWorkflows(limit=1):Promise<number> {
    if(!(await this.s.tasks.settings({admin:true,scope:null})).auto_update)return 0;
    const assigned=(await this.s.control.query(`SELECT a.space_id AS group_id,p.id AS project,p.name FROM project_assignments a JOIN projects p ON p.id=a.project_id AND p.state='active'
      LEFT JOIN task_workflows w ON w.group_id=a.space_id LEFT JOIN task_project_workflows t ON t.project_id=p.id
      WHERE a.mode='assigned' AND (w.group_id IS NULL OR w.next_at<=now() AND w.written_by='nocheh' AND (w.written_at IS NULL OR w.written_at<now()-make_interval(days=>$1) OR w.written_at<t.written_at))
      ORDER BY w.next_at NULLS FIRST,a.space_id LIMIT 50`,[WORKFLOW_DAYS])).rows.filter(row=>groupSpace(row.group_id)&&!parentSpace(row.group_id));
    let written=0;
    for(const row of assigned.slice(0,limit)) {
      try {
        const done=await this.learnWorkflow(row.group_id,row.name);
        if(done)written++;
      } catch(error) {
        const code=error instanceof HttpError&&/^[a-z][a-z0-9_]{0,59}$/.test(error.code)?error.code:'task_workflow_failed';
        await this.s.control.query(`INSERT INTO task_workflows(group_id,tries,problem,next_at) VALUES($1,1,$2,now()+interval '10 minutes')
          ON CONFLICT(group_id) DO UPDATE SET tries=task_workflows.tries+1,problem=$2,next_at=now()+least(interval '10 minutes'*power(2,task_workflows.tries),interval '1 day'),updated_at=now()`,[row.group_id,code]);
      }
    }
    return written;
  }
  /** One group's note, from its newest messages and those of its topics as the group reads them, secret-checked, beside
   *  what the owner wrote for its project (ADR-0459), so it says only what that leaves open. A group with too few messages
   *  is looked at again a day later. Returns whether a note was written. */
  private async learnWorkflow(group:string,project:string):Promise<boolean> {
    const s=this.s,binding=await s.guards.state(),principal=s.access.principal(group),chats=directory(),minute=(at:number)=>new Date(at*1000).toISOString().slice(0,16).replace('T',' ');
    const rows=(await s.archive.pool.query(`SELECT id,object_id,revision,payload_hash,at FROM (${LATEST}) latest
      WHERE convert_from(payload,'UTF8')::jsonb ?| $2::text[] ORDER BY at DESC,id DESC LIMIT $3`,[archiveScopes([group]),['message','edited_message'],WORKFLOW_MESSAGES*3])).rows;
    const messages:(Record<string,unknown>&{at?:string})[]=[],seen:string[]=[],topics=new Set<string>(),lists=new Set<string>();
    const on=new Map<string,Pick<ShownMessage,'at'|'name'|'text'|'list'|'of'>&{topic:string|null}>();
    let room=WORKFLOW_ROOM,newest:{id:string;space:string}|null=null;
    const bots=new Set(await nochehTelegramAccounts(s.control));
    for(const row of rows) {
      if(messages.length>=WORKFLOW_MESSAGES||room<=0)break;
      const reference={store:'archive' as const,kind:'event' as const,id:row.id as string,revision:row.revision,input_hash:row.payload_hash};
      const space=await s.access.space(reference);
      if(!space||(parentSpace(space)??space)!==group)continue;
      if(!await s.access.canRead(principal,reference,binding)||await s.access.notLearned(reference))continue;
      const guarded=await s.guards.read('events:'+row.id,binding as GuardBinding).catch(error=>{if(error instanceof HttpError&&error.status===409)return null;throw error;});
      if(!guarded)continue;
      const value=guarded.value as any,payload=value?.payload??{},message=payload.message??payload.edited_message??{};
      const {name,own}=sender(message,bots);
      if(own)continue;
      const list=checklistOf(payload);
      const words=list?cut([list.title,...list.items.slice(0,12).map(item=>(item.done?'[x] ':'[ ] ')+item.text)].join(' | '),WORKFLOW_TEXT*2):cut(messageText(value?.text,payload),WORKFLOW_TEXT);
      if(!words)continue;
      const topic=topicName(space,group);
      const entry={at:minute(Number(row.at)),...(topic?{topic}:{}),...(name?{from:name}:{}),...(list?{checklist:true}:{}),text:words};
      room-=JSON.stringify(entry).length;if(room<0)break;
      messages.push(entry);seen.push(words);if(name)seen.push(name);if(topic){seen.push(topic);topics.add(topic);}if(list?.title)lists.add(list.title);
      newest??={id:row.id,space};on.set(row.object_id,{at:Number(row.at),name,text:words,list:null,of:[row.id],topic});
    }
    const read=messages.length;
    if(read<WORKFLOW_FEWEST||!newest) {
      await s.control.query(`INSERT INTO task_workflows(group_id,next_at) VALUES($1,now()+interval '1 day') ON CONFLICT(group_id) DO UPDATE SET next_at=now()+interval '1 day',updated_at=now()`,[group]);
      return false;
    }
    const own=(await s.projects.effective(group)).project!,place=chats.get(group),view=await s.tasks.autoView(own.id,group);
    if(!view)return false;
    // The note is as old as this look at the owner's text: a text written while the model answers makes it due again.
    const {at,kept,before,text,text_at}=(await s.control.query(`SELECT now()::text AS at,nullif(w.note,'') AS kept,w.written_at<t.written_at AS before,nullif(t.note,'') AS text,
        extract(epoch FROM t.written_at) AS text_at FROM (SELECT 1) one
      LEFT JOIN task_workflows w ON w.group_id=$1 AND w.written_by='nocheh' LEFT JOIN task_project_workflows t ON t.project_id=$2`,[group,own.id])).rows[0] as
      {at:string;kept:string|null;before:boolean|null;text:string|null;text_at:string};
    messages.reverse();
    // What a tick or another reaction means to the team shows only beside the messages they are on (ADR-0460).
    for(const {object,put} of (await this.reactionsOn([...on.keys()],{principal,binding,bots})).slice(-REACTIONS)) {
      const message=on.get(object)!,{says,seen:words}=earlierOne({...message,account:null},minute,new Map());
      messages.push(entryOf(minute(put.at),message.topic,put,new Map(),{reaction:put.reaction,about:says}));seen.push(...words);
    }
    messages.sort((a,b)=>a.at===b.at?0:a.at!<b.at!?-1:1);
    // What the owner wrote is older than what the messages say since, which the note holds apart, with its day (ADR-0459). What it
    // held so beside an earlier text of the owner's has had its time; with no text left, it is a part of the note like any other.
    const wrote=minute(Number(text_at)),was=partsOf(kept),earlier=text?was.held:[was.held,was.changed].filter(Boolean).join(' ');
    // The owner's text comes last, beside the sentences the answer holds against it.
    const payload={project,group:place?.title??null,topics:[...topics],stages:view.stages.map(stage=>stage.name),...(earlier?{earlier_note:earlier}:{}),
      ...(text&&was.changed&&!before?{changed_before:was.changed}:{}),messages:withMoments(messages,{moments:text?[ownerWrote(EVERY_GROUP,wrote,'project_text')]:[]}),
      ...(text?{project_text:ownersWords(EVERY_GROUP,wrote,text)}:{})};
    if(place?.title)seen.push(place.title);seen.push(project,...view.stages.map(stage=>stage.name));
    const response=await this.call(newest.id,newest.space,binding,payload,seen,{mode:'workflow'});
    const told=(part:'note'|'changed',most:number)=>{const words=(response as any)?.[part];return cut(typeof words==='string'?words:'',most);};
    // Only a message sent after the owner's words can show such a change.
    const changed=text&&messages.some(entry=>entry.at!>wrote)?told('changed',WORKFLOW_CHANGED):'',held=told('note',WORKFLOW_NOTE-(changed?2+CHANGED.length+changed.length:0));
    // Beside the owner's text a note may have nothing to add.
    if(!held&&!text)throw new HttpError(502,'task_workflow_answer_rejected');
    const note=[held,changed&&CHANGED+changed].filter(Boolean).join('\n\n');
    // An owner's note written while this one was learned stays.
    await s.control.query(`INSERT INTO task_workflows(group_id,note,written_by,messages,written_at,revision) VALUES($1,$2,'nocheh',$3,$4,1)
      ON CONFLICT(group_id) DO UPDATE SET note=$2,messages=$3,written_at=$4,tries=0,problem=NULL,next_at=now(),revision=task_workflows.revision+1,updated_at=now()
      WHERE task_workflows.written_by='nocheh'`,[group,note,read,at]);
    return true;
  }

  /**
   * What a history scan of `project` would read (ADR-0414): its top-level groups, and about how many of their messages
   * with words, from `since` (YYYY-MM-DD) or the first, and so in how many windows, each one question. A message auto update already
   * read is counted too; the scan skips it. The looks at what is still open after them (ADR-0498) come on top, one question for
   * LOOK_TASKS tasks: how many those will be, nobody knows before.
   */
  async scanPlan(project:string,since:string|null):Promise<ScanPlan> {
    const groups=(await this.s.control.query(`SELECT a.space_id FROM project_assignments a WHERE a.project_id=$1 AND a.mode='assigned' ORDER BY a.space_id`,[project])).rows
      .map(row=>row.space_id as string).filter(group=>groupSpace(group)&&!parentSpace(group));
    if(!groups.length)return {groups,messages:0,windows:0};
    const after=since?Math.floor(Date.parse(since+'T00:00:00Z')/1000):0;
    const messages=Number((await this.s.archive.pool.query(`SELECT count(DISTINCT r.object_id) AS n FROM events e JOIN source_observations o ON o.event_id=e.id
      JOIN source_revisions r ON r.id=o.revision_id WHERE e.scope=ANY($1::text[]) AND ${chatHistorySql('e')} AND e.origin<>'generated' AND e.occurred_at ~ '^[0-9]{1,12}$'
        AND e.occurred_at::bigint>=$2 AND convert_from(e.payload,'UTF8')::jsonb ?| $3::text[]`,[archiveScopes(groups),after,['message','edited_message']])).rows[0]?.n??0);
    return {groups,messages,windows:Math.ceil(messages/SCAN_WINDOW)};
  }
  /** The history scans of one project, or of all, newest first, with how far each got (GET /v1/tasks/scans). */
  async scans(principal:Reader,scope:unknown) {
    admin(principal);
    const project=typeof scope==='string'&&scope&&scope!=='all'?scope:null;
    const rows=(await this.s.control.query(`SELECT s.*,p.name AS project_name FROM task_scans s LEFT JOIN projects p ON p.id=s.project_id
      WHERE $1::text IS NULL OR s.project_id=$1 ORDER BY s.created_at DESC LIMIT 20`,[project])).rows;
    return {scans:rows.map(row=>({id:row.id as string,project:row.project_id as string,project_name:row.project_name as string|null,state:row.state as string,
      groups:(row.groups as string[]).length,group_at:Math.min(Number(row.spot)+1,(row.groups as string[]).length),messages:Number(row.messages),windows:Number(row.windows),
      added:Number(row.added),changed:Number(row.changed),left_out:Number(row.left_out),problem:row.problem as string|null,
      since:row.since?new Date(row.since).toISOString():null,until:new Date(row.until).toISOString(),rebuild:row.fresh===true,looks:row.looks===true,
      created_at:new Date(row.created_at).toISOString(),finished_at:row.finished_at?new Date(row.finished_at).toISOString():null}))};
  }
  /** The owner stops a running scan (POST /v1/tasks/scans/<id>/stop); what it wrote stays, each change with Undo. */
  async stopScan(principal:Reader,id:string) {
    admin(principal);
    const row=(await this.s.control.query(`UPDATE task_scans SET state='stopped',finished_at=now(),updated_at=now() WHERE id=$1 AND state='running' RETURNING id`,[id])).rows[0];
    if(!row&&!(await this.s.control.query('SELECT 1 FROM task_scans WHERE id=$1',[id])).rowCount)throw new HttpError(404,'task_scan_not_found');
    return {id,state:row?'stopped':(await this.s.control.query('SELECT state FROM task_scans WHERE id=$1',[id])).rows[0].state};
  }
  /**
   * One window of the oldest running scan that is due (ADR-0414): its next messages, oldest first, asked about together,
   * and what the answer is sure of written to the project's list, dated by those messages. A message auto update
   * already read, one Nocheh may not read, and one without words are passed over. Once every message is read, a window is
   * the next few open tasks, looked at once more (ADR-0498). Returns whether it did a window.
   */
  async scanNext():Promise<boolean> {
    const s=this.s,scan=(await s.control.query(`SELECT * FROM task_scans WHERE state='running' AND next_at<=now() ORDER BY created_at,id LIMIT 1`)).rows[0];
    if(!scan)return false;
    const project=(await s.control.query(`SELECT name,state FROM projects WHERE id=$1`,[scan.project_id])).rows[0];
    const finish=async(state:'done'|'failed'|'stopped',problem:string|null=null)=>{await s.control.query(`UPDATE task_scans SET state=$2,problem=$3,finished_at=now(),updated_at=now() WHERE id=$1 AND state='running'`,[scan.id,state,problem]);return true;};
    if(project?.state!=='active')return finish('stopped','project_not_active');
    const groups=scan.groups as string[],spot=Number(scan.spot);
    if(spot>=groups.length)return finish('done');
    const group=groups[spot]!;
    // The list as of where this window begins, so work finished shortly before it is still there to be found (ADR-0472).
    const listWith=(tied:string[]=[],at=Number(scan.after_at))=>s.tasks.autoView(scan.project_id,group,new Date(at*1000),tied,true),now=await listWith();
    if(!now)return finish('stopped','turned_off');
    try {
      const {view,...window}=await this.scanWindow(scan,group,now,listWith);
      if(!window.rows) {
        // Every message of this group is read, so it is the next one's turn. After the last one the scan goes through its groups again,
        // and looks once more at each task that is still open (ADR-0498).
        await s.control.query(`UPDATE task_scans SET spot=CASE WHEN looks OR spot+1<cardinality(groups) THEN spot+1 ELSE 0 END,looks=looks OR spot+1>=cardinality(groups),after_at=0,after_id='',tries=0,
          waits_since=NULL,halved=0,problem=NULL,updated_at=now() WHERE id=$1 AND state='running'`,[scan.id]);
        return true;
      }
      let outcome:Outcome={state:'done',applied:[],unsure:[]};
      if(window.question) {
        const {payload,aliases,seen,about}=window.question,sender:Sender={actor:{kind:'nocheh'},account:null};
        const response=await this.call(window.last.id,window.last.space,window.binding,payload,seen,{mode:scan.looks?'look':'scan'});
        const asked=(await this.quoted(readAnswer(response,true),payload,window.binding)).filter(change=>!about||about.includes(change.task));
        for(const task of about??[])if(task)console.log(JSON.stringify({event:'task_look',scan:short(scan.id),task:short(aliases.tasks[task]!),answers:heard(response,task,window.said)}));
        outcome=await this.apply(window.last.id,scan.project_id,group,sender,view,aliases,asked,window.last.at/1000,null,{before:scan.looks?null:window.last.at,said:window.said},
          'scan:'+scan.id+(scan.looks?`:${window.cursor.at}:${window.cursor.id}`:''));
        if(outcome.state==='done')await s.tasks.scanned(scan.project_id,outcome.applied.map(entry=>({id:entry.task!,at:entry.at??window.last.at,
          before:entry.created?null:view.tasks.find(task=>task.id===entry.task)?.touched??0})),!scan.fresh);
      }
      const applied=outcome.state==='done'?outcome.applied:[],unsure=outcome.state==='done'?outcome.unsure:[];
      await s.control.query(`UPDATE task_scans SET after_at=$2,after_id=$3,messages=messages+$4,windows=windows+$5,added=added+$6,changed=changed+$7,left_out=left_out+$8,
        tries=0,waits_since=NULL,halved=0,problem=NULL,updated_at=now() WHERE id=$1 AND state='running'`,
        [scan.id,window.cursor.at,window.cursor.id,window.messages,window.question?1:0,applied.filter(entry=>entry.created).length,applied.filter(entry=>!entry.created).length,unsure.length]);
      return true;
    } catch(error) {
      const code=error instanceof HttpError&&/^[a-z][a-z0-9_]{0,59}$/.test(error.code)?error.code:'task_scan_failed';
      const waits=unanswered(error),given=waits?scan.waits_since&&Date.now()-new Date(scan.waits_since).getTime()>SCAN_WAIT_HOURS*3600000:Number(scan.tries)+1>=SCAN_TRIES;
      if(given)return finish('failed',code);
      const pause=Number(scan.halved)<SCAN_HALVES?`interval '0'`:waits?`greatest(interval '5 minutes',(now()-waits_since)/20)`:'make_interval(mins=>5*power(2,tries)::int)';
      await s.control.query(`UPDATE task_scans SET ${waits?'waits_since=coalesce(waits_since,now())':'tries=tries+1'},halved=least(halved+1,$3),problem=$2,next_at=now()+${pause},updated_at=now()
        WHERE id=$1`,[scan.id,code,SCAN_HALVES]);
      return true;
    }
  }
  /** The next messages of one group for a scan, after its last one and up to its end, with the reactions put meanwhile, or the
   *  next of its open tasks with the talk to look at them in (ADR-0498), and the question about them. It is asked with the list as
   *  `now`, or `listWith` the tasks that these messages are tied to (ADR-0491); `about` are the ones a look asks about. */
  private async scanWindow(scan:Record<string,any>,group:string,now:AutoView,listWith:(tied:string[],at?:number)=>Promise<AutoView|null>) {
    const s=this.s,binding=await s.guards.state(),chats=directory();
    const to:Audience={space:group,whole:true,principal:s.access.principal(group),binding:binding as GuardBinding,bots:new Set(await nochehTelegramAccounts(s.control))};
    const since=scan.since?Math.floor(new Date(scan.since).getTime()/1000):0,until=Math.floor(new Date(scan.until).getTime()/1000);
    const work=scan.looks?await this.nextWork(scan.project_id,{at:Number(scan.after_at),id:scan.after_id},since,until,LOOK_TASKS>>Number(scan.halved)||1,LOOK_ROOM>>Number(scan.halved),to):null;
    const rows=work?.rows??(await s.archive.pool.query(`SELECT id,object_id,revision,payload_hash,at FROM (${LATEST}) latest
      WHERE convert_from(payload,'UTF8')::jsonb ?| $2::text[] AND at>=$3 AND at<=$4 AND (at>$5 OR at=$5 AND id>$6) ORDER BY at,id LIMIT $7`,
      [archiveScopes([group]),['message','edited_message'],since,until,Number(scan.after_at),scan.after_id,SCAN_WINDOW*3])).rows;
    // What auto update read already is not read again. A rebuild's scan leaves to its read every message that a read
    // holds in any of its versions: that read is read again once the scan ends (ADR-0437). A look is shown all the talk.
    const read=work?new Set<string>():scan.fresh?await this.held(rows.map(row=>row.object_id as string)).then(objects=>new Set(rows.filter(row=>objects.has(row.object_id)).map(row=>row.id as string)))
      :new Set((await s.control.query(`SELECT event_id FROM task_reads WHERE event_id=ANY($1::text[]) AND state='done'`,[rows.map(row=>row.id)])).rows.map(row=>row.event_id as string));
    const {byAccount}=named(now),minute=(at:number)=>new Date(at*1000).toISOString().slice(0,16).replace('T',' ');
    const listed:{at:number;entry:Record<string,unknown>;said:Said}[]=[],seen:string[]=[],earlier:{object:string;says:Record<string,unknown>}[]=[];
    const answers=await this.answered(rows,to,minute,byAccount,true);
    const most=work?rows.length:SCAN_WINDOW>>Number(scan.halved);
    let room=work?Infinity:SCAN_ROOM>>Number(scan.halved),ended=rows.length<SCAN_WINDOW*3,cursor={at:Number(scan.after_at),id:scan.after_id as string},last:{id:string;space:string;at:number}|null=null;
    for(const row of rows) {
      const at=Number(row.at),found=listed.length<most&&!read.has(row.id)?await this.look(row,to):null;
      if(listed.length>=most){ended=false;break;}
      if(found) {
        const {message,space}=found,topic=topicName(space,group),answer=await answers(row.id);
        const entry=entryOf(minute(at),topic,message,byAccount,{...(answer?{replies_to:answer.says}:{}),...wordsOf(message)}),size=JSON.stringify(entry).length;
        if(size>room&&listed.length){ended=false;break;}
        room-=size;listed.push({at,entry,said:{event:row.id,space,account:message.account,name:message.name,at}});seen.push(...found.seen,...answer?.seen??[],...(topic?[topic]:[]));
        if(answer)earlier.push(answer);
        if(work)earlier.push({object:row.object_id,says:entry});
        last={id:row.id,space,at};
      }
      cursor={at,id:row.id};
    }
    const messages=work?0:listed.length,count=work?.left??rows.length;
    if(work)cursor=work.cursor;
    // The reactions put since the last window, on any message however old: a tick may come days after its message (ADR-0460).
    for(const {row,space,object,message,put} of work?.puts??(rows.length?await this.reactedBetween(Math.max(Number(scan.after_at),since-1),ended?until:cursor.at,to):[])) {
      const topic=topicName(space,group),{says,seen:words}=earlierOne(message,minute,byAccount);
      listed.push({at:put.at,entry:entryOf(minute(put.at),topic,put,byAccount,{reaction:put.reaction,about:says}),said:{event:row,space,account:put.account,name:put.name,at:put.at}});seen.push(...words,...(topic?[topic]:[]));
      earlier.push({object,says});
      if(!last||put.at>last.at)last={id:last?.id??row,space:last?.space??space,at:put.at};
    }
    // A run of messages that are all passed over still moves the scan on.
    if(!last)return {view:now,rows:count,messages,cursor,question:null,said:new Map<string,Said>(),last:{id:'',space:group,at:0},binding};
    listed.sort((a,b)=>a.at-b.at);
    // What an earlier window, or a read, found the message to be about that one of these answers or is put on (ADR-0465).
    const on=earlier.map(item=>item.object),tied=work?.tasks.map(task=>task.id)??await this.tasksOn(on);
    // The first window begins at its first message.
    const from=work?.cursor.at??(Number(scan.after_at)||listed[0]!.at),view=tied.length||from!==Number(scan.after_at)?await listWith(tied,from)??now:now;
    const {aliases,taskName}=named(view),tasks=await this.tasksNamed(on,taskName);
    for(const {object,says} of earlier)if(tasks.has(object))says.tasks=tasks.get(object);
    // The talk goes on from the messages right before the window, so a short "done" at its start is read by what it answers.
    const before=work?null:await this.chat({at:listed[0]!.at-1},group,view,binding,{hours:CHAT_HOURS,least:SCAN_BEFORE,most:SCAN_BEFORE},{when:minute,taskName});
    seen.push(...before?.seen??[]);
    const workflow=await this.howItWorks(group,scan.project_id,minute);
    const place=chats.get(group),day=new Date(last.at*1000).toISOString().slice(0,10);
    if(place?.title)seen.push(place.title);
    // The pull requests as they stood at the window's last message, timed like its messages (ADR-0450).
    const pulls=s.pulls?await s.pulls.pullsAt(scan.project_id,last.at*1000,minute):[];
    // The tasks a look is about stand apart from the others, right before the messages.
    const {said,seen:told}=await this.told(view,binding,minute);seen.push(...told);
    const list=listPart(view,group,day,workflow,minute,said),looked=work?.tasks.flatMap(({id})=>list.tasks.find(task=>task.id===taskName.get(id))??[]);
    const payload={project:scan.project_name??(await s.control.query('SELECT name FROM projects WHERE id=$1',[scan.project_id])).rows[0]?.name,group:place?.title??null,
      ...list,...(looked?{tasks:list.tasks.filter(task=>!looked.includes(task))}:{}),history:{from:listed[0]!.entry.at,to:listed.at(-1)!.entry.at},...(pulls.length?{pull_requests:pulls}:{}),
      ...(before?.messages.length?{before:before.messages}:{}),...(looked?{look_at:looked}:{}),messages:withMoments(listed.map((item,index)=>({id:'m'+(index+1),...item.entry})),workflow)};
    return {view,rows:count,messages,cursor,question:{payload,aliases,seen,about:looked?.map(task=>task.id)},said:new Map(listed.map((item,index)=>['m'+(index+1),item.said])),last:{...last,at:last.at*1000},binding};
  }
  /** The open work of `project` that messages of `group` brought, the one with the oldest last news first: news is what its history has
   *  (ADR-0468), and each message a read or a scan found to be about it, also where that changed nothing. Its stage may have been set
   *  long before that. The task that stands for a topic is not among it. */
  private async openWork(project:string,group:string):Promise<OpenWork[]> {
    const s=this.s,scopes=archiveScopes([group]),work=new Map((await s.control.query(`SELECT id,max(at) AS at,coalesce(max(at) FILTER (WHERE changes ?| ARRAY['created','repeated_from','status_id','assignees']),max(at)) AS set
        FROM (SELECT t.id,a.changes,coalesce((a.source->>'at')::bigint,floor(extract(epoch FROM a.at))::bigint) AS at FROM owner_tasks t JOIN owner_task_activity a ON a.task_id=t.id
          WHERE t.project_id=$1 AND t.state='open' AND t.deleted_at IS NULL AND t.archived_at IS NULL AND NOT t.tracks_topic) told GROUP BY 1`,[project])).rows
      .map(row=>[row.id as string,{id:row.id as string,at:Number(row.at),set:Number(row.set),from:new Set<string>()}]));
    const links=await this.links([...work.keys()]);
    const sent=new Map((await s.archive.pool.query(`SELECT o.event_id AS event,r.object_id AS object,e.scope,e.occurred_at::bigint AS at FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id
      JOIN events e ON e.id=o.event_id WHERE o.event_id=ANY($1::text[]) AND e.occurred_at ~ '^[0-9]{1,12}$'`,[[...new Set(links.map(link=>link.event))]])).rows.map(row=>[row.event as string,row]));
    for(const {task,event} of links) {
      const one=work.get(task)!,row=sent.get(event);
      if(!row)continue;
      one.at=Math.max(one.at,Number(row.at));
      if(scopes.includes(row.scope))one.from.add(row.object);
    }
    return [...work.values()].filter(({from})=>from.size).sort((a,b)=>a.at-b.at||(a.id<b.id?-1:1));
  }
  /** The messages, and the reactions to them, that each of these tasks comes from, by their events: the ones it was added or changed from,
   *  the ones whose words tell its work (ADR-0530), and the ones a read or a scan found to be about it. A reaction that only an export
   *  lists has no event of its own in the archive: `on` is the message it is on (ADR-0464). */
  async links(tasks:readonly string[]):Promise<{task:string;event:string;on:string|null}[]> {
    return (await this.s.control.query(`SELECT link.task,link.event,p.put->>'object' AS on FROM (
        SELECT task_id AS task,source->>'event' AS event FROM owner_task_activity WHERE task_id=ANY($1::text[]) AND source ? 'event'
        UNION SELECT t.id,quote->>'event' FROM owner_tasks t,jsonb_array_elements(t.said) quote WHERE t.id=ANY($1::text[])
        UNION SELECT task_id,event_id FROM task_scan_links WHERE task_id=ANY($1::text[])
        UNION SELECT task,event_id FROM (SELECT unnest(tasks) AS task,event_id FROM task_reads WHERE state='done' AND tasks&&$1::text[]) r WHERE task=ANY($1::text[])) link
      LEFT JOIN task_reads p ON p.event_id=link.event AND p.put IS NOT NULL`,[tasks])).rows;
  }
  /** The next tasks of that work for a scan to look at (ADR-0498), at most `most`, after the one that `after` names, whose last news came
   *  from the second `since` up to `until`, and how many are `left`; and the talk to look at them in, which is what was said of each since
   *  its stage was last set (ADR-0500): the messages of the group around that moment and around its last news, and, while there are less
   *  than `room`, around each one since that is about it or answers one that is, the newest first; with the reactions on all of these,
   *  also a late one on a message that brought it. In a group with topics each stretch is the talk of one topic (ADR-0511). Another task
   *  joins while its last news lies in the talk after that of each one before. */
  private async nextWork(project:string,after:{at:number;id:string},since:number,until:number,most:number,room:number,to:Audience):
    Promise<{left:number;tasks:OpenWork[];rows:Record<string,any>[];puts:ReactedOn[];cursor:{at:number;id:string}}> {
    const s=this.s,left=(await this.openWork(project,to.space)).filter(({id,at})=>at>=since&&at<=until&&(at>after.at||at===after.at&&id>after.id)),tasks:OpenWork[]=[],near=new Set<string>(),own=new Set<string>();
    if(!left.length)return {left:0,tasks,rows:[],puts:[],cursor:after};
    const sent=(await s.archive.pool.query(`SELECT id,object_id,revision,payload_hash,at,topic FROM (${LATEST}) latest WHERE convert_from(payload,'UTF8')::jsonb ?| $2::text[] AND at<=$3 ORDER BY at,id`,
      [archiveScopes([to.space]),['message','edited_message'],until])).rows;
    const replies=new Map<string,string[]>(),object=new Map(sent.map(row=>[row.id as string,row.object_id as string]));
    for(const row of (await s.archive.pool.query(`SELECT event_id,target_id FROM source_relations WHERE kind='reply_to' AND event_id=ANY($1::text[])`,[[...object.keys()]])).rows)
      replies.set(row.target_id,[...replies.get(row.target_id)??[],object.get(row.event_id)!]);
    // Takes the first `count` of these messages that say something, and tells when the last of them was sent. It goes past at most ten
    // times as many, so a long run of messages that nobody can read yet costs no more than that, and costs it once. What is put on a picture
    // among those is shown with the words it was sent with (ADR-0513).
    const says=new Map<string,boolean>(),bare=new Set<string>();
    const take=async(rows:typeof sent,count:number)=>{
      let at=0;
      for(const row of rows.slice(0,count*10)) {
        if(!count)break;
        if(!says.has(row.id))says.set(row.id,!!await this.look(row,to));
        if(says.get(row.id)){near.add(row.object_id);at=Number(row.at);count--;}
        else bare.add(row.object_id);
      }
      return at;
    };
    // The talk around a moment is that of the topic of `said`, the message that tells of the work then; without one, the whole group's.
    const around=async(at:number,said:typeof sent[number]|undefined,later:number)=>{
      const talk=said?sent.filter(row=>row.topic===said.topic):sent,next=talk.findIndex(row=>Number(row.at)>at),spot=next<0?talk.length:next;
      await take(talk.slice(0,spot).reverse(),LOOK_BEFORE+1);
      return await take(talk.slice(spot),later)||at;
    };
    // How far the talk is shown after the last news in each topic.
    const ends=new Map<string|null|undefined,number>(),later=sent.some(row=>row.topic)?LOOK_TOPIC:LOOK_AFTER;
    for(const task of left.slice(0,most)) {
      if(tasks.length&&(task.at>Math.min(...ends.values())||near.size>=room))break;
      const about=new Set(task.from);
      // An answer to a message about it is about it too, and so is an answer to that one.
      for(const one of about)for(const answer of replies.get(one)??[])about.add(answer);
      const told=sent.filter(row=>about.has(row.object_id)),by=(at:number)=>told.filter(row=>Number(row.at)<=at).at(-1)??told[0],last=by(task.at);
      if(task.set<task.at)await around(task.set,by(task.set),later);
      ends.set(last?.topic,await around(task.at,last,later));
      for(const row of told.filter(row=>Number(row.at)>task.set).reverse())if(near.size<room)await around(Number(row.at),row,LOOK_BESIDE);
      for(const one of about)own.add(one);
      tasks.push(task);
    }
    const first=Math.min(...tasks.map(task=>task.set)),{at,id}=tasks.at(-1)!,on=new Map<string,Omit<ReactedOn,'put'>>();
    for(const row of await this.newest(sent.map(row=>row.object_id as string).filter(id=>near.has(id)||own.has(id)||bare.has(id)))) {
      const shown=await this.spoken(row,to);
      if(shown)on.set(row.object_id,{row:row.id,space:shown.space,object:shown.object,message:shown.message});
    }
    const puts=(await this.reactionsOn([...on.keys()],to)).filter(({object,put})=>put.at<=until&&(near.has(object)||bare.has(object)||put.at>=first)).slice(-LOOK_ROOM);
    return {left:left.length,tasks,rows:sent.filter(row=>near.has(row.object_id)),puts:puts.map(({object,put})=>({...on.get(object)!,put})),cursor:{at,id}};
  }

  /** The reactions exports list (ADR-0464), as `where` picks them, oldest first: none of Nocheh's own (`bots`), nor of a person
   *  whose reaction to the same message Nocheh has received itself, which stands for them. */
  private async exportedPuts(where:string,values:unknown[],bots:ReadonlySet<string>):Promise<ExportedPut[]> {
    const rows=(await this.s.control.query(`SELECT p.* FROM exported_reactions p WHERE ${where} AND NOT EXISTS (SELECT 1 FROM reaction_states r
      WHERE r.target_id=p.target_id AND r.actor_id=p.actor_id AND r.mode='individual') ORDER BY p.put_at,p.target_id,p.actor_id`,values)).rows;
    return rows.flatMap(row=>{
      const {name,account,own}=sender({from:row.name,from_id:row.actor},bots);
      return own?[]:[{at:Number(row.put_at),account,name,reaction:(row.reaction as string[]).slice(0,5),object:row.target_id as string,
        user:account&&(row.actor as string).replace(/^user/,''),read:digest(canonical(['task-read-put-v1',row.target_id,row.actor_id]))}];
    });
  }
  /** The reactions exports list as put after the second `after` and up to `until`, at most REACTIONS, the newest, each with the
   *  message it is on, whenever that was sent (ADR-0460). One that has a read of its own is left to that read, as a
   *  received one is (ADR-0464). */
  private async reactedBetween(after:number,until:number,to:Audience):Promise<ReactedOn[]> {
    const puts=await this.exportedPuts('p.scope=ANY($1::text[]) AND p.put_at>$2 AND p.put_at<=$3',[archiveScopes([to.space]),after,until],to.bots);
    const read=new Set((await this.s.control.query('SELECT event_id FROM task_reads WHERE event_id=ANY($1::text[])',[puts.map(put=>put.read)])).rows.map(row=>row.event_id as string));
    const own=puts.filter(put=>!read.has(put.read)),on=new Map<string,Omit<ReactedOn,'put'>>();
    for(const row of await this.newest(own.map(put=>put.object))) {
      const shown=await this.spoken(row,to);
      if(shown)on.set(row.object_id,{row:row.id,space:shown.space,object:shown.object,message:shown.message});
    }
    return own.flatMap(put=>on.has(put.object)?[{...on.get(put.object)!,put}]:[]).slice(-REACTIONS);
  }
  /** The newest version of each of these messages. */
  async newest(objects:readonly string[]):Promise<Record<string,any>[]> {
    return objects.length?(await this.s.archive.pool.query(newestOf('r.object_id=ANY($1::text[])'),[[...new Set(objects)]])).rows:[];
  }

  /** The message that each of these answers, by the answering one's own event, as a read of `to` may be shown it (ADR-0465): its
   *  newest version. A topic's opening, which every message in a topic answers, has no words and is none. A `scan` shows a picture without
   *  a word with the words it was sent with (ADR-0513). */
  private async answered(rows:readonly {id?:string}[],to:Audience,when:(seconds:number)=>string,byAccount:ReadonlyMap<string,string>,scan:boolean):
    Promise<(event:string)=>Promise<{object:string;says:Record<string,unknown>;seen:string[]}|null>> {
    const links=rows.length?(await this.s.archive.pool.query(`SELECT event_id,target_id FROM source_relations WHERE kind='reply_to' AND event_id=ANY($1::text[])`,[rows.map(row=>row.id)])).rows:[];
    const on=new Map(links.map(link=>[link.event_id as string,link.target_id as string])),newest=new Map((await this.newest([...on.values()])).map(row=>[row.object_id as string,row]));
    return async event=>{
      const row=newest.get(on.get(event)??''),own=row&&!scan?await this.look(row,to):null,shown=scan?await this.spoken(row,to):own&&{object:row!.object_id as string,...own};
      return shown?{object:shown.object,...earlierOne(shown.message,when,byAccount)}:null;
    };
  }
  /** The newest version `row` of a message as the read of what answers it, or is put on it, is shown it. A picture or another file that was
   *  sent without a word is shown with the words that the same person sent right with it, when those stand on one side of it alone
   *  (ADR-0494): `object` is then the message of those words. One that Nocheh read something in and that is tied to a task stands for
   *  itself. Null for one with nothing to read, and for one the chat may not show. */
  private async spoken(row:Record<string,any>|undefined,to:Audience):Promise<Spoken|null> {
    const shown=row?await this.look(row,to):null,own=shown&&{object:row!.object_id as string,...shown};
    if(!row||(own?own.message.worded||(await this.tasksOn([row.object_id])).length:!await this.wordless(row,to)))return own;
    const beside:Spoken[]=[];
    for(const side of inARow((await this.around([{object:row.object_id,scope:row.scope,at:Number(row.at),topic:row.topic}])).get(row.object_id)??[],row.object_id))for(const part of side) {
      const [next]=await this.newest([part.object]),words=next?await this.look(next,to):null;
      if(words?.message.worded){beside.push({object:part.object,...words});break;}
    }
    return beside.length===1?captioned(beside[0]!,own):own;
  }
  /** Whether a message that shows a read nothing is a picture or a file in which there is nothing to read: not one that the chat may
   *  not show, and not one that is still being read or heard. */
  private async wordless(row:Record<string,any>,to:Audience):Promise<boolean> {
    const s=this.s,{principal,binding}=to,reference={store:'archive' as const,kind:'event' as const,id:row.id as string,revision:row.revision,input_hash:row.payload_hash};
    return carriesFile(JSON.parse(row.payload.toString()))&&saidIn(await s.access.space(reference),to)&&await s.access.canRead(principal,reference,binding)
      &&!await s.access.notLearned(reference)&&(await s.preparation.status(row.id)).state==='completed';
  }
  /** The same as its entry in a question, with the listed tasks it was about when it was read (ADR-0460). */
  private async under(on:Spoken,view:AutoView):Promise<{entry:Record<string,unknown>;seen:string[]}> {
    const {taskName,byAccount}=named(view),tasks=(await this.tasksNamed([on.object],taskName)).get(on.object);
    return {entry:wholeOne(on.message,seconds=>localMinute(seconds,view.zone),byAccount,tasks),seen:on.seen};
  }
  /** What stood around each of these messages in its chat, or in its topic (ADR-0513), within POST_SECONDS, itself among it, in the order
   *  it was sent. */
  async around(messages:readonly Placed[]):Promise<Map<string,Part[]>> {
    const found=new Map<string,Part[]>();
    for(const row of messages.length?(await this.s.archive.pool.query(`SELECT near.own,part.* FROM unnest($1::text[],$2::text[],$3::bigint[],$4::text[]) AS near(own,scope,at,topic)
      CROSS JOIN LATERAL (SELECT DISTINCT ON (r.object_id) r.object_id AS object,e.occurred_at::bigint AS at,
          (SELECT array_agg(a.kind||' '||a.target_id ORDER BY a.kind,a.target_id) FROM source_relations a WHERE a.event_id=e.id AND a.kind IN ('authored_by','reply_to')) AS by
        FROM events e JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
        WHERE e.scope=near.scope AND e.occurred_at BETWEEN (near.at-$5::bigint)::text AND (near.at+$5::bigint)::text AND e.occurred_at ~ '^[0-9]{10}$' AND ${chatHistorySql('e')}
          AND o.metadata->'audience'->>'topic_id' IS NOT DISTINCT FROM near.topic AND convert_from(e.payload,'UTF8')::jsonb ?| ARRAY['message','edited_message']
        ORDER BY r.object_id,e.received_at DESC,e.id DESC) part ORDER BY near.own,part.at,part.object`,
      [messages.map(one=>one.object),messages.map(one=>one.scope),messages.map(one=>one.at),messages.map(one=>one.topic),POST_SECONDS])).rows:[])
      found.set(row.own,[...found.get(row.own)??[],{object:row.object,at:Number(row.at),by:row.by}]);
    return found;
  }
  /** The tasks each of these messages was about when it was read, by its event: the ones its own read changed or was plainly
   *  about (ADR-0460), the ones a history scan changed from it or found it to be about (ADR-0465), and the ones whose work its words
   *  tell (ADR-0530). Not one that a rebuild put in the trash, whose work the list has anew. */
  private async tasksOf(events:readonly string[]):Promise<Map<string,string[]>> {
    const found=new Map<string,string[]>();
    for(const row of events.length?(await this.s.control.query(`SELECT event,task FROM (SELECT event_id AS event,unnest(tasks) AS task FROM task_reads WHERE event_id=ANY($1::text[]) AND state='done'
      UNION SELECT source->>'event',task_id FROM owner_task_activity WHERE source->>'event'=ANY($1::text[])
      UNION SELECT quote->>'event',t.id FROM owner_tasks t,jsonb_array_elements(t.said) quote WHERE quote->>'event'=ANY($1::text[])
      UNION SELECT event_id,task_id FROM task_scan_links WHERE event_id=ANY($1::text[])) told
      WHERE NOT EXISTS (SELECT 1 FROM owner_tasks t JOIN owner_task_operations o ON o.task_id=t.id AND o.operation_id LIKE 'rebuild:%' WHERE t.id=told.task AND t.deleted_at IS NOT NULL) ORDER BY 1,2`,[events])).rows:[])found.set(row.event,[...found.get(row.event)??[],row.task]);
    return found;
  }
  /** The same by message, in any of its versions. */
  async tasksBy(objects:readonly string[]):Promise<Map<string,string[]>> {
    const versions=await this.versions(objects),told=await this.tasksOf(versions.map(item=>item.event_id)),found=new Map<string,string[]>();
    for(const {object_id,event_id} of versions)if(told.has(event_id))found.set(object_id,[...new Set([...found.get(object_id)??[],...told.get(event_id)!])]);
    return found;
  }
  /** The same by the names (`taskName`) that a question gives the listed tasks, at most ten for a message. */
  private async tasksNamed(objects:readonly string[],taskName:ReadonlyMap<string,string>):Promise<Map<string,string[]>> {
    const names=[...await this.tasksBy(objects)].map(([object,tasks])=>[object,tasks.flatMap(task=>taskName.get(task)??[]).slice(0,10)] as const);
    return new Map(names.filter(([,tasks])=>tasks.length));
  }
  /** The tasks that any of these messages was about, in any of its versions. */
  private async tasksOn(objects:readonly string[]):Promise<string[]> {
    return [...new Set([...(await this.tasksBy(objects)).values()].flat())];
  }
  /** The message that the one of `event` answers, or is put on. */
  private async target(event:string):Promise<string|null> {
    return (await this.s.archive.pool.query(`SELECT target_id AS id FROM source_relations WHERE event_id=$1 AND kind IN ('reply_to','reaction_to') LIMIT 1`,[event])).rows[0]?.id??null;
  }
  /** The tasks that the message of `event` is tied to before it is read (ADR-0491): what its earlier versions, the message it answers
   *  or is put on (`target`), and the one that says what that one is about (`on`) were about. */
  private async tied(event:string,target:string|null,on:Spoken|null):Promise<string[]> {
    return this.tasksOn([...(await this.messagesOf([event])).values(),...(target?[target]:[]),...(on?[on.object]:[])]);
  }
  /** The message that each of these events is a version of. */
  private async messagesOf(events:readonly string[]):Promise<Map<string,string>> {
    return new Map(events.length?(await this.s.archive.pool.query(`SELECT o.event_id AS event,r.object_id AS object FROM source_observations o JOIN source_revisions r ON r.id=o.revision_id
      WHERE o.event_id=ANY($1::text[])`,[[...new Set(events)]])).rows.map(row=>[row.event as string,row.object as string]):[]);
  }
  /** These messages as they stand now, each as the chat of its group may be shown it, with all its words (ADR-0530); with a `reader`, only
   *  those that they may read themselves. */
  private async standing(objects:readonly string[],binding:GuardBinding,reader?:Reader):Promise<Map<string,Standing>> {
    const s=this.s,all=await this.newest(objects),found=new Map<string,Standing>();
    const may=reader&&await s.access.readable(reader,all.map(row=>({store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash})),binding),rows=may?all.filter(row=>may.get(row.id)):all;
    const places=await s.access.relationships.describeMany(rows.map(row=>row.id as string)),bots=new Set(await nochehTelegramAccounts(s.control));
    for(const row of rows) {
      const chat=places.get(row.id)?.chat,space=chat&&(parentSpace(chat)??chat),shown=space?await this.look(row,{space,whole:true,principal:s.access.principal(space),binding,bots}):null;
      if(!shown)continue;
      const {at,account,name,list,text,whole}=shown.message;
      found.set(row.object_id,{object:row.object_id,space:shown.space,at,account,name,list,words:list?[list.title,...list.items.map(item=>item.text)].filter(Boolean).join('\n'):whole??text});
    }
    return found;
  }
  /** The same by the events that quotes name. */
  private async standingAt(events:readonly string[],binding:GuardBinding):Promise<Map<string,Standing>> {
    const of=await this.messagesOf(events),now=await this.standing([...of.values()],binding);
    return new Map([...of].flatMap(([event,object])=>now.has(object)?[[event,now.get(object)!] as const]:[]));
  }
  /** An answer with the places where the words it copied stand, oldest first, in the messages that its `question` showed them of (ADR-0530).
   *  Words of the code's news, and of a message that can no longer be read, have none. */
  private async quoted(asked:Asked[],question:unknown,binding:GuardBinding):Promise<Asked[]> {
    const copies=asked.flatMap(({words})=>words.filter(isCopy)),now=await this.standingAt(copies.flatMap(copy=>eventsAt(question,copy.in)),binding);
    const sent=({event}:Quote)=>now.get(event)?.at??0;
    return asked.map(change=>({...change,words:change.words.flatMap(copy=>{
      if(!isCopy(copy))return [copy];
      // A picture stands with the words that were sent beside it, each a message of its own.
      const places=eventsAt(question,copy.in).flatMap(event=>now.has(event)?[quoteOf(event,now.get(event)!.words,copy.says)]:[]);
      return places.find(quote=>quote.hash)??places[0]??[];
    }).sort((a,b)=>sent(a)-sent(b))}));
  }
  /** What was said of the work of these tasks, by their ids, the oldest first (ADR-0530): the words of each message as they are now. */
  private async saidOf(tasks:readonly {id:string;said:readonly Quote[]}[],binding:GuardBinding,reader?:Reader):Promise<Map<string,(Pick<Standing,'at'|'account'|'name'>&{says:string})[]>> {
    const of=await this.messagesOf(tasks.flatMap(({said})=>said.map(({event})=>event))),parts=tasks.map(({id,said})=>{
      const by=new Map<string,Quote[]>();
      for(const quote of said){const object=of.get(quote.event);if(object)by.set(object,[...by.get(object)??[],quote]);}
      const all=[...by];
      return {id,all:all.length>1+SAID_NEWEST?[all[0]!,...all.slice(-SAID_NEWEST)]:all};
    });
    const now=await this.standing(parts.flatMap(({all})=>all.map(([object])=>object)),binding,reader);
    return new Map(parts.map(({id,all})=>[id,all.flatMap(([object,quotes])=>{
      const message=now.get(object),says=message?cut(saying(message.words,quotes)??(message.list?'':message.words),SAID_TEXT):'';
      return says?[{at:message!.at,account:message!.account,name:message!.name,says}]:[];
    }).sort((a,b)=>a.at-b.at)]));
  }
  /** The same of the tasks that `view` shows in full, and of the `more`, as a question tells it; and all the words, which the secret check
   *  read. */
  private async told(view:AutoView,binding:GuardBinding,when:(seconds:number)=>string,more:readonly {id:string;said:readonly Quote[]}[]=[]):Promise<{said:Map<string,Record<string,unknown>[]>;seen:string[]}> {
    const told=[...await this.saidOf([...view.tasks.filter(task=>!task.brief),...more],binding)].filter(([,all])=>all.length);
    return {said:new Map(told.map(([id,all])=>[id,all.map(({at,name,says})=>({at:when(at),...(name?{from:name}:{}),says}))])),seen:told.flatMap(([,all])=>all.flatMap(({name,says})=>name?[says,name]:[says]))};
  }
  /** A task as the agent reads it in the chat of `reader`, with what was said of its work, as far as that chat may read those messages. Words
   *  that the owner did not write are marked, as the rest of a task is (ADR-0300). */
  async withSaid(reader:Reader,id:string,task:Record<string,unknown>):Promise<Record<string,unknown>> {
    const s=this.s,held=(await s.control.query('SELECT said FROM owner_tasks WHERE id=$1',[id])).rows[0]?.said??[],all=(await this.saidOf([{id,said:held}],await s.guards.state(),reader)).get(id)!;
    if(!all.length)return task;
    const owner=telegramAccount(s.access.policy().owner_id),others=all.some(({account})=>account!==owner);
    return {...task,said:all.map(({at,name,says})=>({at:new Date(at*1000).toISOString(),...(name?{from:name}:{}),says})),
      ...(others?{written_by_others:[...(task.written_by_others??[]) as string[],'said'],others_wrote:true}:{})};
  }
  /** The words in its chat that say what the work of a task is, and a title made of them, for a task that keeps none (ADR-0530): `chat` is
   *  what its page shows of that chat, where the messages that are `near` only stand beside its own. `from` wrote some of these words, and is
   *  the owner only when nobody else did. Null when most answers find no words for it, or not the same; no title when none will do. */
  async findWords(task:{id:string;title:string;notes:string},chat:readonly Pick<TaskMessage,'id'|'event'|'answers'|'near'>[],{zone,title_language}:{zone:string;title_language?:string|undefined}):
    Promise<{said:Quote[];title:string|null;from:{owner:boolean;account:string|null;name:string|null;space:string}}|null> {
    const s=this.s,binding=await s.guards.state(),now=await this.standingAt(chat.flatMap(({event})=>event??[]),binding),when=(seconds:number)=>localMinute(seconds,zone),nobody=new Map<string,string>();
    const read=chat.flatMap(one=>{const event=one.event??'',message=now.get(event);return message?[{...one,event,message}]:[];}),own=read.filter(({near})=>!near),newest=own.at(-1);
    if(!newest)return null;
    const shown=({event,message}:typeof newest,most:number)=>({...message,text:cut(message.words,most),of:[event]}),long=Math.min(TIED_TEXT,Math.floor(TIED_ROOM/own.length)),seen:string[]=[];
    const messages=read.map(one=>{
      const message=shown(one,one.near?CHAT_TEXT:long),{list,name,space}=message,topic=topicName(space,parentSpace(space)??space),to=read.find(({id})=>id===one.answers);
      const answer=to?earlierOne(shown(to,EARLIER_TEXT),when,nobody):null;
      seen.push(...list?[list.title,...list.items.slice(0,LIST_ITEMS).map(item=>item.text)].filter(Boolean):[message.text],...(name?[name]:[]),...(topic?[topic]:[]),...answer?.seen??[]);
      return {id:one.id,...entryOf(when(message.at),topic,message,nobody,{...(answer?{replies_to:answer.says}:{}),...wordsOf(message)}),...(one.near?{}:{tied:true})};
    });
    const payload={task:{title:task.title,...(task.notes?{notes:cut(task.notes,NOTES_SHOWN)}:{})},...(title_language?{title_language}:{}),messages};
    const [found]=await this.quoted(readAnswer(await this.call(newest.event,newest.message.space,binding,payload,seen,{mode:'words'},task.id)),payload,binding),said=joined([],found?.words.filter(isQuote)??[],now);
    if(!found||!said.length)return null;
    const writers=said.map(({event})=>now.get(event)!),owner=telegramAccount(s.access.policy().owner_id),by=writers.find(({account})=>account!==owner)??writers[0]!;
    return {said,title:cut(found.title,300)||null,from:{owner:by.account===owner,account:by.account,name:by.name||null,space:by.space}};
  }
  /** The words that a task has by now, or none for new work, with the ones that a change brings. */
  private async withWords(task:string|null,brought:readonly Quote[]):Promise<Quote[]> {
    const held=task?((await this.s.control.query('SELECT said FROM owner_tasks WHERE id=$1',[task])).rows[0]?.said??[]) as Quote[]:[];
    return joined(held,brought,await this.standingAt([...held,...brought].map(({event})=>event),await this.s.guards.state()));
  }
  /** Every version of these messages. */
  private async versions(objects:readonly string[]):Promise<{object_id:string;event_id:string}[]> {
    return objects.length?(await this.s.archive.pool.query(`SELECT r.object_id,o.event_id FROM source_revisions r JOIN source_observations o ON o.revision_id=r.id
      WHERE r.object_id=ANY($1::text[])`,[[...objects]])).rows:[];
  }
  /** The messages, of `objects`, that a read holds in any of their versions. */
  private async held(objects:readonly string[]):Promise<Set<string>> {
    const versions=await this.versions(objects);
    const reads=new Set((await this.s.control.query(`SELECT event_id FROM task_reads WHERE event_id=ANY($1::text[])`,[versions.map(row=>row.event_id)])).rows.map(row=>row.event_id as string));
    return new Set(versions.filter(row=>reads.has(row.event_id)).map(row=>row.object_id));
  }

  /**
   * The owner rebuilds a project's list from its groups' messages (POST /v1/tasks/rebuild, ADR-0437). With `apply`
   * false it changes nothing and counts: the project's tasks that would go to the trash, the reads that would be read
   * again, and the messages a scan would read, with its windows, and the model calls all this takes, without the looks at what is
   * open after the scan (scanPlan). With `apply` true, once per
   * `operation_id`: a scan starts and holds every read until it ends; every task of the project goes
   * to the trash, each with Undo, but a task that stands for a topic;
   * what reads kept of the groups' to-do lists is forgotten; and the reads of the groups' messages wait to be read
   * again, oldest first, as new changes. The scan reads the messages no read holds, and in place of their reads, which go,
   * the ones older than `days`, or REBUILD_DAYS without it (ADR-0473, ADR-0510). Asked again, the same rebuild does nothing
   * twice and says how it stands.
   * With `group`, one of the project's groups, all of it holds for that group and its topics alone (ADR-0448): the
   * project's other groups, and a task in no group, keep their tasks, lists and reads. A group's reads of the project's
   * code (ADR-0458) count with the ones of its messages.
   */
  async rebuild(principal:Reader,input:unknown) {
    admin(principal);
    const body=object(input),s=this.s;
    const {days=REBUILD_DAYS}=body;
    if(Object.keys(body).some(key=>!['project','group','days','apply','operation_id'].includes(key))||typeof body.project!=='string'||!/^[a-f0-9]{64}$/.test(body.project)
      ||body.group!==undefined&&(typeof body.group!=='string'||!body.group||body.group.length>256)
      ||typeof days!=='number'||!Number.isInteger(days)||days<1||days>3650
      ||typeof body.apply!=='boolean'
      ||body.apply&&(typeof body.operation_id!=='string'||!body.operation_id.trim()||body.operation_id.length>200))throw new HttpError(400,'invalid_task_rebuild');
    const project=body.project,one=typeof body.group==='string'?body.group:null;
    if((await s.control.query(`SELECT state FROM projects WHERE id=$1`,[project])).rows[0]?.state!=='active')throw new HttpError(404,'task_scope_not_found');
    const all=(await this.scanPlan(project,null)).groups;
    if(!all.length)throw new HttpError(409,'task_scan_no_groups');
    if(one!==null&&!all.includes(one))throw new HttpError(404,'task_group_not_found');
    const groups=one===null?all:[one];
    // Every update of the groups and their topics, with the message it belongs to, and the ones a read holds.
    const events=(await s.archive.pool.query(`SELECT e.id,r.object_id,e.occurred_at::bigint AS at,p.payload ?| $2::text[] AS message,
          coalesce(p.payload->'message' ?| $3::text[],false) OR coalesce(p.payload->'edited_message' ? 'checklist',false) AS list
        FROM events e JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id CROSS JOIN LATERAL (SELECT convert_from(e.payload,'UTF8')::jsonb AS payload) p
        WHERE e.scope=ANY($1::text[]) AND ${chatHistorySql('e')} AND e.origin<>'generated' AND e.occurred_at ~ '^[0-9]{1,12}$'`,
      [archiveScopes(groups),['message','edited_message'],['checklist','checklist_tasks_done','checklist_tasks_added']])).rows;
    const reads=new Map((await s.control.query('SELECT event_id,reason FROM task_reads WHERE event_id=ANY($1::text[])',[events.map(row=>row.id)])).rows.map(row=>[row.event_id as string,row.reason as string|null]));
    const versions=new Map<string,typeof events>(),lately=Math.floor(Date.now()/1000)-days*86400;
    for(const row of events)if(reads.has(row.id))versions.set(row.object_id,[...versions.get(row.object_id)??[],row]);
    // An older message goes to the scan and its reads go. A to-do list and a reaction keep theirs, which know more of them than
    // a window shows, and so does a message of someone who may not move tasks, which its read leaves out.
    const old=(rows:typeof events)=>rows.every(row=>row.message===true&&row.list!==true&&Number(row.at)<lately&&reads.get(row.id)!=='sender_not_allowed');
    const gone=new Set([...versions.values()].filter(old).flat().map(row=>row.id as string)),again=events.filter(row=>reads.has(row.id)&&!gone.has(row.id));
    const held=new Set(again.map(row=>row.object_id as string));
    const scanned=new Set(events.filter(row=>row.message===true&&!held.has(row.object_id)).map(row=>row.object_id as string)).size;
    // The tasks it counts: the project's, or with `group` those of that group and its topics.
    const rows=(await s.control.query(`SELECT state,archived_at IS NOT NULL AS archived,created_by->>'kind' AS made_by,tracks_topic,group_id
      FROM owner_tasks WHERE project_id=$1 AND deleted_at IS NULL`,[project])).rows.filter(row=>one===null||row.group_id!==null&&(parentSpace(row.group_id)??row.group_id)===one);
    const tasks={total:rows.length,open:rows.filter(row=>row.state==='open'&&!row.archived).length,closed:rows.filter(row=>row.state!=='open'&&!row.archived).length,
      archived:rows.filter(row=>row.archived).length,by_hand:rows.filter(row=>row.made_by!==null&&row.made_by!=='nocheh').length,topics:rows.filter(row=>row.tracks_topic).length};
    const code=Number((await s.control.query('SELECT count(*) FROM task_reads WHERE project_id=$1 AND group_id=ANY($2::text[]) AND code IS NOT NULL',[project,groups])).rows[0].count);
    // From the oldest message that a read holds on, but in those last days alone, each reaction that only an export lists is read
    // in its turn among the reads (ADR-0464); the scan shows its windows the ones put before.
    const oldest=events.reduce((first,row)=>reads.has(row.id)?Math.min(first,Number(row.at)):first,Infinity),from=Math.max(oldest,lately);
    const listed=await this.exportedPuts('p.scope=ANY($1::text[])',[archiveScopes(groups)],new Set(await nochehTelegramAccounts(s.control)));
    const puts=listed.filter(put=>put.at>=from&&put.user);
    const counts={...(one===null?{}:{group:one}),groups:groups.length,tasks,reads:again.length+code+puts.length,scan:{messages:scanned,windows:Math.ceil(scanned/SCAN_WINDOW)}};
    if(!body.apply)return {apply:false,...counts,model_calls:modelCalls(counts.reads,counts.scan.windows)};
    const id=digest(canonical(['task-rebuild-v1',project,body.operation_id]));
    // The scan is written first, held back until the rest is done: from now on no read runs. It reads up to the newest
    // message, also one dated a little ahead of this machine's clock.
    const newest=events.reduce((most,row)=>Math.max(most,Number(row.at)),0);
    await s.control.query(`INSERT INTO task_scans(id,project_id,groups,since,until,fresh,next_at) VALUES($1,$2,$3,NULL,greatest(now(),to_timestamp($4)),true,'infinity')
      ON CONFLICT(id) DO NOTHING`,[id,project,groups,newest]);
    const scan=(await s.control.query(`SELECT state,project_id,groups,next_at='infinity' AS held FROM task_scans WHERE id=$1`,[id])).rows[0];
    // The same operation asked for another project or other groups.
    if(scan.project_id!==project||[...scan.groups].sort().join('\n')!==[...groups].sort().join('\n'))throw new HttpError(409,'task_rebuild_conflict');
    if(!scan.held)return {apply:true,scan_id:id,state:scan.state as string,...counts};
    const trashed=await s.tasks.trashProject(project,id,one===null?null:groups);
    // What reads kept of the groups' to-do lists, so a list is read whole again and its items find the new tasks.
    const lists=(await s.control.query(`SELECT DISTINCT group_id FROM task_checklists`)).rows.map(row=>row.group_id as string).filter(space=>groups.includes(parentSpace(space)??space));
    if(lists.length)await s.control.query(`DELETE FROM task_checklists WHERE group_id=ANY($1::text[])`,[lists]);
    // The scan reads what no read holds, so the reads of what it reads in their place go.
    await s.control.query('DELETE FROM task_reads WHERE event_id=ANY($1::text[])',[[...gone,...listed.filter(put=>put.at<from).map(put=>put.read)]]);
    // Each other read waits again, dated by its message so the oldest is read first; its next round's changes are new ones.
    if(again.length)await s.control.query(`UPDATE task_reads r SET state='pending',reason=NULL,answer=NULL,applied='[]'::jsonb,unsure='[]'::jsonb,tries=0,waits_since=NULL,next_at=now(),
        round=r.round+1,created_at=to_timestamp(v.at),updated_at=now() FROM unnest($1::text[],$2::bigint[]) v(id,at) WHERE r.event_id=v.id`,
      [again.map(row=>row.id),again.map(row=>Number(row.at))]);
    // The news of the code too, dated by its newest piece; news that still gathers is read anyway.
    if(code)await s.control.query(`UPDATE task_reads SET state='pending',reason=NULL,answer=NULL,applied='[]'::jsonb,unsure='[]'::jsonb,tries=0,waits_since=NULL,next_at=now(),
        round=round+1,created_at=(code->'news'->-1->>'at')::timestamptz,updated_at=now() WHERE project_id=$1 AND group_id=ANY($2::text[]) AND code IS NOT NULL AND gathers IS NULL`,[project,groups]);
    // And each of those reactions, dated by when it was put.
    if(puts.length)await s.control.query(`INSERT INTO task_reads(event_id,put,created_at) SELECT v.id,v.put,to_timestamp((v.put->>'at')::bigint) FROM unnest($1::text[],$2::jsonb[]) v(id,put)
      ON CONFLICT(event_id) DO UPDATE SET put=excluded.put,state='pending',reason=NULL,answer=NULL,applied='[]'::jsonb,unsure='[]'::jsonb,tries=0,waits_since=NULL,next_at=now(),
        round=task_reads.round+1,created_at=excluded.created_at,updated_at=now()`,
      [puts.map(put=>put.read),puts.map(({object,user,name,at,reaction})=>JSON.stringify({object,user,name,at,reaction}))]);
    await s.control.query(`UPDATE task_scans SET next_at=now(),updated_at=now() WHERE id=$1 AND next_at='infinity'`,[id]);
    return {apply:true,scan_id:id,state:'started',...counts,trashed};
  }

  /** Reads the messages, and the news of the code, that wait, oldest first, at most `limit` in one pass; returns how many it
   *  settled. */
  async run(limit=5):Promise<number> {
    let settled=0;
    // While a rebuild's scan runs, every read waits for it, so each reads the list the scan wrote (ADR-0437).
    if((await this.s.control.query(`SELECT 1 FROM task_scans WHERE state='running' AND fresh LIMIT 1`)).rowCount)return 0;
    for(let count=0;count<limit;count++) {
      // The claim is a three-minute lease: a pass that dies leaves the message to the next one. News of the code that comes
      // from now on starts a read of its own.
      const row=(await this.s.control.query(`UPDATE task_reads SET next_at=now()+interval '3 minutes',gathers=NULL,updated_at=now() WHERE event_id=(SELECT event_id FROM task_reads
        WHERE state='pending' AND next_at<=now() ORDER BY created_at,event_id LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING event_id,tries,answer,round,project_id,group_id,code,put,coalesce(waits_since<now()-make_interval(days=>$1),false) AS late`,[READ_WAIT_DAYS])).rows[0];
      if(!row)break;
      // A rebuild that sends the message to be read again while this read runs starts a new round (ADR-0437): what this
      // read finds is then written nowhere, and the new round reads it again.
      const id=row.event_id as string,round=Number(row.round);
      try {
        const outcome=row.code?await this.readCode(id,row.project_id,row.group_id,row.code,row.answer,round):row.put?await this.readPut(id,row.put,row.answer,round)
          :await this.read(id,row.answer,round);
        if(outcome.state==='waiting') {
          if(row.late===true)await this.settle(id,'skipped','not_ready',round);
          // Looked at again after a twentieth of the time it has waited: soon at first, and seldom once it waits for days.
          else await this.s.control.query(`UPDATE task_reads SET waits_since=coalesce(waits_since,now()),next_at=now()+greatest(interval '5 seconds',(now()-waits_since)/20)
            WHERE event_id=$1 AND state='pending'`,[id]);
          continue;
        }
        if(outcome.state==='skipped')await this.settle(id,'skipped',outcome.reason,round);
        else if((await this.s.control.query(`UPDATE task_reads SET state='done',reason=NULL,applied=$2,unsure=$3,tasks=$5,updated_at=now() WHERE event_id=$1 AND round=$4`,
            [id,JSON.stringify(outcome.applied),JSON.stringify(outcome.unsure),round,[...new Set([...outcome.applied.map(entry=>entry.task),...outcome.touched??[]])]])).rowCount)
          await this.supersede(id,[...outcome.applied,...outcome.unsure].map(entry=>entry.task).filter((task):task is string=>!!task));
        settled++;
      } catch(error) {
        const code=error instanceof HttpError&&/^[a-z][a-z0-9_]{0,59}$/.test(error.code)?error.code:'task_read_failed',tries=Number(row.tries)+1;
        if(unanswered(error)&&row.late!==true){await this.hold(id,code);break;}
        // Tried again later, a little later each time, then given up on.
        if(unanswered(error)||tries>=READ_TRIES){await this.settle(id,'failed',code,round);settled++;}
        else await this.s.control.query(`UPDATE task_reads SET tries=$2,reason=$3,next_at=now()+make_interval(secs=>30*power(2,$2-1)),updated_at=now() WHERE event_id=$1 AND round=$4`,[id,tries,code,round]);
      }
    }
    return settled;
  }
  /** No model answered, which says nothing of the message (ADR-0483): every read waits, a twentieth of the time it has waited
   *  so far and at least half a minute, so the oldest still goes first. The one that met it waits twice as long: should the
   *  provider refuse that message alone, the others go on. */
  private async hold(id:string,code:string):Promise<void> {
    await this.s.control.query(`UPDATE task_reads SET waits_since=coalesce(waits_since,now()),reason=CASE WHEN event_id=$1 THEN $2 ELSE reason END,updated_at=now(),
        next_at=CASE WHEN event_id=$1 THEN now()+2*pause ELSE greatest(next_at,now()+pause) END
      FROM (SELECT event_id AS held,greatest(interval '30 seconds',(now()-waits_since)/20) AS pause FROM task_reads WHERE state='pending') w WHERE event_id=held`,[id,code]);
  }
  /**
   * A later message about a task says where it stands now (ADR-0415): a change that still waits for the owner from an
   * earlier message about the same task is put aside as replaced, so only the newest one per task waits. It stays in
   * All changes.
   */
  private async supersede(id:string,tasks:string[]):Promise<void> {
    if(!tasks.length)return;
    await this.s.control.query(`UPDATE task_reads r SET unsure=(SELECT jsonb_agg(CASE WHEN NOT u ? 'resolved' AND u->>'task'=ANY($2::text[])
        THEN u||jsonb_build_object('resolved','superseded','resolved_at',now()) ELSE u END ORDER BY n) FROM jsonb_array_elements(r.unsure) WITH ORDINALITY x(u,n))
      WHERE r.state='done' AND r.event_id<>$1 AND r.created_at<=(SELECT created_at FROM task_reads WHERE event_id=$1)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.unsure) u WHERE NOT u ? 'resolved' AND u->>'task'=ANY($2::text[]))`,[id,[...new Set(tasks)]]);
  }
  private async settle(id:string,state:'skipped'|'failed',reason:string,round:number):Promise<void> {
    await this.s.control.query('UPDATE task_reads SET state=$2,reason=$3,updated_at=now() WHERE event_id=$1 AND round=$4',[id,state,reason,round]);
  }

  /** The version of a message before the edit `id`, or null when Nocheh has none. */
  private async versionBefore(id:string):Promise<Earlier&{id:string}|null> {
    const before=(await this.s.archive.pool.query(`SELECT e.id,convert_from(e.payload,'UTF8') AS payload,e.original_text FROM events e
        JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
      WHERE r.object_id=(SELECT r2.object_id FROM source_observations o2 JOIN source_revisions r2 ON r2.id=o2.revision_id WHERE o2.event_id=$1 LIMIT 1)
        AND e.id<>$1 AND e.kind='telegram_update' AND e.revision ~ '^[0-9]{1,18}$'
        AND e.revision::numeric<(SELECT revision::numeric FROM events WHERE id=$1 AND revision ~ '^[0-9]{1,18}$')
      ORDER BY e.revision::numeric DESC,e.id DESC LIMIT 1`,[id])).rows[0];
    if(!before)return null;
    let payload:any;try{payload=JSON.parse(before.payload);}catch{return null;}
    const message=payload?.edited_message??payload?.message;
    return message&&typeof message==='object'?{id:before.id,message,words:messageText(before.original_text?.toString(),payload)??''}:null;
  }

  /** Whether nothing of this message reached the list: its read still waits, or was given up. */
  private async unread(id:string):Promise<boolean> {
    return !!(await this.s.control.query(`SELECT 1 FROM task_reads WHERE event_id=$1 AND (state IN ('pending','failed') OR reason IN ('not_ready','not_prepared'))`,[id])).rowCount;
  }

  /** Reads one message. A `trial` read builds its question with that much chat, asks it, and returns the answer and the
   *  question, keeping and applying nothing (ADR-0438). */
  private async read(id:string,saved:unknown,round?:number):Promise<Outcome>;
  private async read(id:string,saved:unknown,round:number,trial:ChatWindow):Promise<Outcome|TrialRead>;
  private async read(id:string,saved:unknown,round=0,trial?:ChatWindow):Promise<Outcome|TrialRead> {
    const s=this.s,source=await s.archive.captured(id),binding=await s.guards.state();
    const space=await s.access.space(source.reference);
    // A reaction finds its conversation once its message is seen; anything else without one never will.
    if(!space)return (await s.access.relationships.describe(source.reference)).reaction?{state:'waiting'}:{state:'skipped',reason:'no_conversation'};
    if(!groupSpace(space))return {state:'skipped',reason:'not_a_group'};
    const project=(await s.projects.effective(space)).project;
    if(!project||project.state!=='active')return {state:'skipped',reason:'no_project'};
    const row=(await s.archive.pool.query('SELECT payload,occurred_at FROM events WHERE id=$1',[id])).rows[0];
    let words:string|null=null,raw:ListEvent|null=null,edited:unknown=null,reactions:unknown=null;
    try{const payload=JSON.parse(row.payload.toString());words=messageText(payload?.message?.text,{message:payload?.message});raw=checklistOf(payload);edited=payload?.edited_message;reactions=payload?.message_reaction?.new_reaction;}catch{}
    // What an earlier read kept of this to-do list, when the message is one or reports on one.
    const found=raw?(await s.control.query('SELECT version,items FROM task_checklists WHERE group_id=$1 AND message_id=$2',[space,raw.message])).rows[0]:null;
    // The message it answers or is put on. It is shown as the chat shows it, for memory learns from none that only an export brought.
    const to:Audience={space,whole:false,principal:s.access.principal(space),binding,bots:new Set(await nochehTelegramAccounts(s.control))},target=await this.target(id),on=target?await this.spoken((await this.newest([target]))[0],to):null;
    const tied=[...await this.tied(id,target,on),...Object.values((found?.items??{}) as ListState['items']).flatMap(item=>item.task??[])];
    // A day the message names ("tomorrow") counts from when it was sent, also when it is read later (ADR-0421).
    const at=/^[0-9]{1,12}$/.test(row?.occurred_at??'')?Number(row.occurred_at):null,view=await s.tasks.autoView(project.id,space,at===null?undefined:new Date(at*1000),tied);
    if(!view)return {state:'skipped',reason:'turned_off'};
    await s.control.query('UPDATE task_reads SET project_id=$2,group_id=$3 WHERE event_id=$1',[id,project.id,space]);
    // What Nocheh may not learn from it does not read here either: a hidden message, a superseded reaction, Nocheh's own
    // cards and notices, a bare bot command.
    if(!await s.access.canLearn(source.reference,binding)||await s.access.notLearned(source.reference))return {state:'skipped',reason:'not_read'};
    // Telegram can send an edit of an old message that changes nothing in it (ADR-0436): read again, it would pass for
    // a new message.
    const before=edited&&typeof edited==='object'?await this.versionBefore(id):null;
    if(before&&ownMessage(before.message)===ownMessage(edited as Record<string,unknown>))return {state:'skipped',reason:'edit_unchanged'};
    // A /status or /track message already did what it asks (ADR-0399): read here too, a /track would add its task twice.
    // A rebuild put the task a /track added in the trash (ADR-0437): its next round reads the message like any other, so
    // the task comes back with the rest of the list.
    if(isTaskCommand(words)&&!(round>0&&(await s.control.query(`SELECT 1 FROM owner_tasks WHERE source_event=$1 AND deleted_at IS NOT NULL AND NOT tracks_topic`,[id])).rowCount))
      return {state:'skipped',reason:'task_command'};
    const ready=await s.preparation.status(id);
    if(ready.state==='failed')return {state:'skipped',reason:'not_prepared'};
    if(ready.state!=='completed')return {state:'waiting'};
    // Only the owner and the members who may use Nocheh in this group move its tasks.
    let sender:Sender;
    try{sender=await s.sender(id,space);}
    catch(error){if(error instanceof HttpError&&error.status===403)return {state:'skipped',reason:'sender_not_allowed'};throw error;}
    let asked:Asked[],aliases:Aliases,list:ListKept|null;
    const kept=!trial&&saved&&typeof saved==='object'?saved as {changes?:unknown;aliases?:Aliases;list?:ListKept|null}:null;
    if(kept?.aliases){asked=readAnswer({changes:kept.changes});aliases=kept.aliases;list=kept.list??null;}
    else {
      let context:PreparedLearningContext;
      try{context=await s.contexts.prepare(source.reference,binding,{earlier:true});}
      catch(error) {
        if(error instanceof HttpError&&['derivative_selection_pending','learning_context_pending'].includes(error.code))return {state:'waiting'};
        if(error instanceof HttpError&&error.status===403)return {state:'skipped',reason:'not_read'};
        throw error;
      }
      // How this group works (ADR-0413): a topic reads its group's note.
      const workflow=await this.howItWorks(parentSpace(space)??space,project.id,seconds=>localMinute(seconds,view.zone));
      // New tasks earlier reads suggested that still wait for the owner (ADR-0428): this message may be about one of them.
      const suggested=(await s.control.query(`SELECT r.event_id,(x.n-1)::int AS index,x.u->>'title' AS title,coalesce(x.u->'fields'->'said','[]') AS said FROM task_reads r,jsonb_array_elements(r.unsure) WITH ORDINALITY x(u,n)
        WHERE r.state='done' AND r.project_id=$1 AND r.event_id<>$2 AND x.u->'task'='null'::jsonb AND NOT x.u ? 'resolved' AND coalesce(x.u->>'title','')<>''
        ORDER BY r.updated_at DESC,r.event_id,x.n LIMIT ${SUGGESTED_SHOWN}`,[project.id,id])).rows.map(row=>({event:row.event_id as string,index:Number(row.index),title:row.title as string,said:row.said as Quote[]}));
      const when=(seconds:number)=>localMinute(seconds,view.zone),told=await this.told(view,binding,when,suggested.map(({said},index)=>({id:'s'+(index+1),said})));
      // The chat before the message, to read it by (ADR-0438).
      const chat=await this.chat({event:id},space,view,binding,trial??{hours:CHAT_HOURS,least:CHAT_LEAST});
      // The pull requests of the project's linked repositories, as they stood when the message was sent (ADR-0450).
      const pulls=s.pulls?await s.pulls.pullsAt(project.id,(at??Math.floor(Date.now()/1000))*1000,seconds=>localMinute(seconds,view.zone)):[];
      // A read of a custom emoji that Telegram cannot be asked about now waits: which one it is, is what it says.
      const names=await this.emojiNames(reactions).catch(error=>{if(unanswered(error))return null;throw error;});
      if(!names)return {state:'waiting'};
      // The message it answers or is put on comes with the tasks that one was about when it was read: the words of a branch's post
      // need not be the task's. What a chat leaves out, such as Nocheh's own message, comes from what memory reads with this one.
      const about=await this.tasksOf(context.observations.map(item=>item.source.id));
      const built=this.question(source,space,project.name,view,context,found?{version:Number(found.version),items:found.items}:null,workflow,suggested,told,chat,at,pulls,names,about,await this.reasons(view,at??Math.floor(Date.now()/1000)),on&&await this.under(on,view),before&&!await this.unread(before.id)?before:null);
      if('skip' in built)return {state:'skipped',reason:built.skip};
      aliases=built.aliases;list=built.list;
      const started=Date.now(),response=await this.call(id,space,binding,built.payload,built.seen);
      asked=readAnswer(response);
      if(trial)return {state:'trial',changes:asked,question:built.payload,chat:chat.messages.length,characters:JSON.stringify(built.payload).length,
        seconds:(Date.now()-started)/1000,usage:object(response).usage??null};
      asked=await this.quoted(asked,built.payload,binding);
      // The answer is kept before anything changes, so a pass that dies here applies this answer, not another.
      await s.control.query('UPDATE task_reads SET answer=$2 WHERE event_id=$1 AND round=$3',[id,JSON.stringify({changes:asked,aliases,...(list?{list}:{})}),round]);
    }
    const outcome=await this.apply(id,project.id,space,sender,view,aliases,asked,at,list,null,round?'round:'+round:'');
    // The list as this read left it; an older update of the list never replaces what a newer one kept.
    if(list)await s.control.query(`INSERT INTO task_checklists(group_id,message_id,version,items) VALUES($1,$2,$3,$4)
      ON CONFLICT (group_id,message_id) DO UPDATE SET items=CASE WHEN excluded.version>=task_checklists.version THEN excluded.items ELSE task_checklists.items END,
        version=greatest(task_checklists.version,excluded.version),updated_at=now()`,[space,list.message,list.version,JSON.stringify(list.items)]);
    return outcome;
  }

  /**
   * Reads one piece of news of a project's code for one of its groups (ADR-0458): a push, or what happened to a merge or
   * pull request. It is read as a message of the group is, beside what a teammate would know: the project's list, how the
   * group works, its chat with all its topics, and the other pull requests. The reader judges what it changes, if
   * anything; nothing here ties a push or a merge to a stage.
   */
  private async readCode(id:string,project:string,group:string,item:CodeItem,saved:unknown,round:number):Promise<Outcome> {
    const s=this.s,own=groupSpace(group)?(await s.projects.effective(group)).project:null;
    if(own?.id!==project||own.state!=='active')return {state:'skipped',reason:'no_project'};
    // The chat and the code as they stand now; read again by a rebuild, as they stood at the news (ADR-0437).
    const last=item.news.at(-1)!,at=round?Date.parse(last.at):Date.now();
    // The tasks that name the branch, and those earlier news of it was about: a push may say no more than "fix tests".
    const tied=item.main||!item.branch?[]:(await s.control.query(`SELECT id FROM owner_tasks t WHERE t.project_id=$1 AND t.deleted_at IS NULL AND ($2=ANY(t.branches)
      OR t.id IN (SELECT unnest(r.tasks) FROM task_reads r WHERE r.project_id=$1 AND r.code->>'branch'=$2 AND r.state='done')) ORDER BY t.updated_at DESC,t.id`,[project,item.branch])).rows.map(task=>task.id as string);
    const view=await s.tasks.autoView(project,group,new Date(at),tied);
    if(!view)return {state:'skipped',reason:'turned_off'};
    const shown=(seconds:number)=>localMinute(seconds,view.zone),pulls=s.pulls?await s.pulls.newsAt(project,at,shown,item):{news:null,others:[]};
    // Its repository was unlinked meanwhile.
    if(item.kind==='pull_request'&&!pulls.news)return {state:'skipped',reason:'code_not_connected'};
    const kept=saved&&typeof saved==='object'?saved as {changes?:unknown;aliases?:Aliases}:null;let {aliases,taskName}=named(view),asked:Asked[];
    if(kept?.aliases){asked=readAnswer({changes:kept.changes});aliases=kept.aliases;}
    else {
      const binding=await s.guards.state(),chat=await this.chat({at:Math.floor(at/1000)},group,view,binding,{hours:CHAT_HOURS,least:CHAT_LEAST});
      // The model is asked under a one-time key of a message Nocheh may read, the chat's newest: a group where nobody
      // wrote lately has none, and no chat to judge by.
      if(!chat.newest)return {state:'skipped',reason:'no_chat'};
      const same=tied.map(task=>taskName.get(task)).filter((task):task is string=>!!task);
      const titles=[...new Set(item.news.flatMap(news=>news.titles??[]))].slice(-CODE_TITLES),by=[...new Set(item.news.map(news=>news.by).filter((who):who is string=>!!who))];
      const commits=item.news.reduce((sum,news)=>sum+Math.max(news.commits??0,news.titles?.length??0),0),when=(iso:string)=>shown(Math.floor(Date.parse(iso)/1000));
      const news={at:when(last.at),...(item.kind==='push'
        ?{push:{repo:repoName(item.repo),branch:item.branch,...(item.main?{main_branch:true}:{}),...(item.news.some(news=>news.created)?{new_branch:true}:{}),...(by.length?{by:by.join(', ')}:{}),commits,messages:titles}}
        :{pull_request:pulls.news??{repo:repoName(item.repo),number:item.number,...(item.title?{title:item.title}:{}),branch:item.branch,state:item.state,
          new:item.news.map(({what,by,at})=>({what:newsWords(what),...(by?{by}:{}),at:when(at)}))}}),...(same.length?{same_branch:same.slice(0,10)}:{})};
      const workflow=await this.howItWorks(group,project,shown);
      const {said,seen}=await this.told(view,binding,shown);
      const payload={project:own.name,group:directory().get(group)?.title??null,...listPart(view,group,view.today,workflow,shown,said,{whole:true}),
        ...(pulls.others.length?{pull_requests:pulls.others}:{}),chat:withMoments(chat.messages,workflow),news};
      asked=await this.quoted(readAnswer(await this.call(chat.newest.id,chat.newest.space,binding,payload,[...chat.seen,...seen],{mode:'code'},id)),payload,binding);
      await s.control.query('UPDATE task_reads SET answer=$2 WHERE event_id=$1 AND round=$3',[id,JSON.stringify({changes:asked,aliases}),round]);
    }
    const who=pulls.by??last.by,sender:Sender={actor:{kind:'member',...(who?{name:who}:{})},account:null};
    return this.apply(id,project,group,sender,view,aliases,asked,Math.floor(Date.parse(last.at)/1000),null,null,round?'round:'+round:'',codeSource(item));
  }
  /**
   * Reads one reaction that only an export lists, in a rebuild (ADR-0464): as of the second it was put, with the message it is
   * on, whether Nocheh received that or an export brought it, and with the chat before it, as a received reaction is read.
   */
  private async readPut(id:string,{object:target,user,name,at,reaction}:StoredPut,saved:unknown,round:number):Promise<Outcome> {
    const s=this.s,row=(await this.newest([target]))[0],binding=await s.guards.state();
    const space=row?await s.access.space({store:'archive',kind:'event',id:row.id,revision:row.revision,input_hash:row.payload_hash}):null;
    const project=space&&groupSpace(space)?(await s.projects.effective(space)).project:null;
    if(!space||!project||project.state!=='active')return {state:'skipped',reason:'no_project'};
    const on=await this.spoken(row,{space,whole:false,principal:s.access.principal(space),binding,bots:new Set(await nochehTelegramAccounts(s.control))});
    const view=await s.tasks.autoView(project.id,space,new Date(at*1000),await this.tasksOn([target,...(on?[on.object]:[])]));
    if(!view)return {state:'skipped',reason:'turned_off'};
    await s.control.query(`UPDATE task_reads SET project_id=$2,group_id=$3,put=put||jsonb_build_object('event',$4::text) WHERE event_id=$1`,[id,project.id,space,row!.id]);
    if(!on)return {state:'skipped',reason:'not_read'};
    let sender:Sender;
    try{sender=await s.reactor(user,name,space);}
    catch(error){if(error instanceof HttpError&&error.status===403)return {state:'skipped',reason:'sender_not_allowed'};throw error;}
    const kept=saved&&typeof saved==='object'?saved as {changes?:unknown;aliases?:Aliases}:null;let {aliases,byAccount}=named(view),asked:Asked[];
    if(kept?.aliases){asked=readAnswer({changes:kept.changes});aliases=kept.aliases;}
    else {
      const when=(seconds:number)=>localMinute(seconds,view.zone),chat=await this.chat({at,put:id},space,view,binding,{hours:CHAT_HOURS,least:CHAT_LEAST});
      const place=directory().get(space),group=parentSpace(space)??space,pulls=s.pulls?await s.pulls.pullsAt(project.id,at*1000,when):[];
      const {entry,seen}=await this.under(on,view),workflow=await this.howItWorks(group,project.id,when),told=await this.told(view,binding,when);
      const payload={project:project.name,group:directory().get(group)?.title??null,topic:place?.kind==='topic'?place.title??null:null,
        ...listPart(view,space,view.today,workflow,when,told.said,{reasons:await this.reasons(view,at)}),...(pulls.length?{pull_requests:pulls}:{}),chat:withMoments(chat.messages,workflow),
        about:[entry],message:entryOf(when(at),null,{name,account:appAccount('telegram',user)},byAccount,{reaction})};
      asked=await this.quoted(readAnswer(await this.call(row!.id,space,binding,payload,[...chat.seen,...seen,...told.seen],{},id)),payload,binding);
      await s.control.query('UPDATE task_reads SET answer=$2 WHERE event_id=$1 AND round=$3',[id,JSON.stringify({changes:asked,aliases}),round]);
    }
    return this.apply(id,project.id,space,sender,view,aliases,asked,at,null,null,'put:'+id+':'+round,null,row!.id);
  }

  /** The owner has each open task of a project, or of one of its groups, `group`, looked at once more (POST /v1/tasks/look-again,
   *  ADR-0498), for a list that a scan built before; with `days`, only those that had news in that many last days (ADR-0500). With
   *  `apply` false it changes nothing and counts them as the list is now, and the model calls that takes: the fewest when each question
   *  holds LOOK_TASKS tasks, the most when their news lie so far apart, or hold so much talk, that each needs its own. A task whose
   *  newer news a look finds while it stays open is looked at again, which comes on top. Like a rebuild's scan it holds every read
   *  until it ends, so none is refused for a task that a look just changed, and it dates what it writes by the messages. */
  async lookAgain(principal:Reader,input:unknown) {
    admin(principal);
    const s=this.s,{project,group,days,apply,...rest}=object(input);
    if(Object.keys(rest).length||typeof project!=='string'||!/^[a-f0-9]{64}$/.test(project)||group!==undefined&&typeof group!=='string'||typeof apply!=='boolean'
      ||days!==undefined&&(typeof days!=='number'||!Number.isInteger(days)||days<1||days>3650))throw new HttpError(400,'invalid_task_look');
    if((await s.control.query(`SELECT state FROM projects WHERE id=$1`,[project])).rows[0]?.state!=='active')throw new HttpError(404,'task_scope_not_found');
    const groups=(await this.scanPlan(project,null)).groups.filter(one=>group===undefined||one===group);
    if(!groups.length)throw new HttpError(404,'task_group_not_found');
    if(apply&&(await s.control.query(`SELECT 1 FROM task_scans WHERE project_id=$1 AND state='running'`,[project])).rowCount)throw new HttpError(409,'task_scan_running');
    const since=days===undefined?0:Math.floor(Date.now()/1000)-days*86400;
    const open=await Promise.all(groups.map(async one=>(await this.openWork(project,one)).filter(({at})=>at>=since).length)),tasks=open.reduce((all,count)=>all+count,0);
    const least=modelCalls(0,open.reduce((all,count)=>all+Math.ceil(count/LOOK_TASKS),0)),most=modelCalls(0,tasks);
    if(apply)await s.control.query(`INSERT INTO task_scans(id,project_id,groups,since,until,fresh,looks) VALUES($1,$2,$3,to_timestamp($4),now(),true,true)`,
      [digest(canonical(['task-look-v1',project,randomBytes(16).toString('hex')])),project,groups,since||null]);
    return {apply,groups:groups.length,tasks,model_calls:least===most?least:`${least} to ${most}`};
  }
  /** How work moves in `group`, as a read is told it: what the owner wrote for its project (ADR-0459), and the group's own
   *  note (ADR-0413). What the owner wrote for the group wins over what they wrote for the project, so it comes last and says
   *  so. Both win over what Nocheh learned from the group's messages, which stands apart from them. A note Nocheh learned
   *  before the owner wrote the project's text may say something else, so it waits until it is learned again. The owner's words
   *  say when they wrote them, as `when` tells the messages' times: what the chat said before is older, and what it says later
   *  may have changed them. What a learned note says changed since then comes after them. No words when there is neither. */
  private async howItWorks(group:string,project:string,when:(seconds:number)=>string):Promise<HowItWorks> {
    const {all,all_at,note,note_at,learned}=(await this.s.control.query(`SELECT t.note AS all,extract(epoch FROM t.written_at) AS all_at,w.note,w.written_by='nocheh' AS learned,
        extract(epoch FROM coalesce(w.written_at,w.updated_at)) AS note_at
      FROM (SELECT 1) one LEFT JOIN task_project_workflows t ON t.project_id=$2 AND t.note<>''
        LEFT JOIN task_workflows w ON w.group_id=$1 AND (w.written_by='owner' OR t.note IS NULL OR w.written_at>=t.written_at)`,[group,project])).rows[0] as
      {all:string|null;all_at:string;note:string|null;note_at:string;learned:boolean|null};
    const every=all&&ownersWords(EVERY_GROUP,when(Number(all_at)),all),here=(wins='')=>ownersWords(THIS_GROUP,when(Number(note_at)),note!,wins);
    const {held,changed}=partsOf(note),since=changed&&`\n\nSince then the team changed this, which goes first: ${changed}`;
    const words=!note?every:!every?learned?note:here():learned?every+since:every+'\n\n'+here(', which go first where the two differ');
    return {words,...(every&&learned&&held?{habits:held}:{}),
      moments:[...(every?[ownerWrote(EVERY_GROUP,when(Number(all_at)))]:[]),...(note&&!learned?[ownerWrote(THIS_GROUP,when(Number(note_at)))]:[])]};
  }

  /** What one message of a chat shows a read (ADR-0438), kept for the next reads, whose chats are mostly the same: its
   *  conversation, and, when a read may be shown it, its sender, words and when it was sent. */
  private shown=new Map<string,Shown>();

  /** One archived message as a read of a chat is shown it (ADR-0438). Null for one of another conversation, one the chat
   *  may not read, and one with no words. */
  private async look(row:Record<string,any>,to:Audience):Promise<{space:string;message:ShownMessage;seen:string[]}|null> {
    const s=this.s,{principal,binding,bots}=to;
    const answer=({space,message,seen}:Shown)=>message&&saidIn(space,to)?{space,message,seen}:null;
    // What the whole group may read of a topic is not what the topic itself may, so the two are kept apart.
    const key=(to.whole?'whole:':'')+row.id+':'+binding.generation+':'+binding.epoch,held=this.shown.get(key);
    // What a read of another conversation of the group kept of it says only where it is.
    if(held&&(!saidIn(held.space,to)||held.message!==undefined)){this.shown.delete(key);this.shown.set(key,held);return answer(held);}
    const reference={store:'archive' as const,kind:'event' as const,id:row.id as string,revision:row.revision,input_hash:row.payload_hash};
    const where=await s.access.space(reference);
    let found:Shown;
    if(!saidIn(where,to))found={space:where,seen:[]};
    // What the group may read, as a history scan reads it (ADR-0441): its imported history (ADR-0447) and a message kept
    // out of memory are chat too; a hidden message, and one memory never learns as Nocheh's own or a bare command, are not.
    else if(!await s.access.canRead(principal,reference,binding)||await s.access.notLearned(reference))found={space:where,message:null,seen:[]};
    else {
      // Not prepared yet, or not readable now: left out, and looked at again by the next read. One such message never
      // stops the read of the message after it.
      const guarded=await s.guards.read('events:'+row.id,binding).catch(error=>{if(error instanceof HttpError)return null;throw error;});
      if(!guarded)return null;
      const value=guarded.value as any,payload=value?.payload??{},edited=payload.edited_message&&typeof payload.edited_message==='object',message=edited?payload.edited_message:payload.message??{};
      // An export names its sender by name and account id alone, and brings Nocheh's own messages too, which are left out (ADR-0447).
      const {name,account,own}=sender(message,bots);
      const list=own?null:checklistOf(payload),words=[messageText(value?.text,payload)??''];let worded=!!list||!!words[0]!.trim();
      // A voice note is read by what it says, a file by its text, which starts with its summary (ADR-0425), and a picture by what it
      // shows and the text in it.
      const selected=own||list?[]:(await s.access.stores.derived.query(`SELECT artifact_id,kind FROM derivative_selections WHERE event_id=$1
        AND kind IN ('transcript','extracted_text') AND active_revision IS NOT NULL ORDER BY id LIMIT 3`,[row.id])).rows;
      for(const selection of selected) {
        const current=await s.contexts.selections.current(row.id,selection.artifact_id,selection.kind,binding).catch(error=>{if(error instanceof HttpError)return null;throw error;});
        const read=(current?.value as any)?.text;
        if(typeof read!=='string')continue;
        words.push(selection.kind==='extracted_text'&&carriesPicture(message)?pictured(read):read);worded||=selection.kind==='transcript'&&!!read.trim();
      }
      const all=list?'':words.filter(word=>word.trim()).join('\n'),text=cut(all,CHAT_TEXT),whole=cut(all,MESSAGE_TEXT);
      // A message with no words yet, such as a voice note still being heard, is looked at again by the next read.
      if(!own&&!text&&!list)return null;
      const seen=[...(text?[text]:[]),...(name?[name]:[]),...(list?[...(list.title?[list.title]:[]),...list.items.slice(0,LIST_ITEMS).map(item=>item.text)]:[])];
      const at=Number.isSafeInteger(message.date)?message.date:Number(row.at);
      found=own?{space:where,message:null,seen:[]}:{space:where,message:{at,account,name,text,...(whole===text?{}:{whole}),worded,list,edited:!!edited,of:[row.id]},seen};
    }
    this.shown.set(key,found);
    while(this.shown.size>CHAT_KEPT)this.shown.delete(this.shown.keys().next().value!);
    return answer(found);
  }

  /** What each custom emoji Telegram was asked about stands for, by its id; '' for one it does not know. */
  private emojis=new Map<string,string>();
  /** The plain emoji the custom emojis of `reactions` stand for (ADR-0460), asked of Telegram the first time each is seen. */
  private async emojiNames(reactions:unknown):Promise<EmojiNames> {
    const ids=(Array.isArray(reactions)?reactions:[]).map(value=>value?.type==='custom_emoji'?value.custom_emoji_id:null);
    const asked=[...new Set(ids)].filter(id=>typeof id==='string'&&/^[0-9]{1,20}$/.test(id)&&!this.emojis.has(id)).slice(0,200) as string[];
    if(asked.length) {
      const found=object((await this.s.call('telegram.custom_emoji',{ids:asked},10000)).emoji);
      for(const id of asked)this.emojis.set(id,typeof found[id]==='string'?cut(found[id],16):'');
    }
    return this.emojis;
  }

  /** The reactions on messages a read is shown (ADR-0460), as they stand, oldest first: those received, and those only an
   *  export lists (ADR-0464). A read of a reaction is not shown that one, `but`, again. */
  async reactionsOn(objects:readonly string[],to:Omit<Audience,'space'|'whole'>,but=''):Promise<{object:string;put:Put}[]> {
    const s=this.s,puts:{object:string;put:Put}[]=(await this.exportedPuts('p.target_id=ANY($1::text[])',[objects],to.bots)).filter(put=>put.read!==but).map(put=>({object:put.object,put}));
    const live=(await s.control.query(`SELECT target_id,event_id FROM reaction_states WHERE mode='individual' AND target_id=ANY($1::text[]) ORDER BY updated_at DESC,event_id LIMIT $2`,
      [objects,REACTIONS*5])).rows.filter(row=>row.event_id!==but);
    const captured=[...(await s.archive.capturedMany(live.map(row=>row.event_id as string))).values()].map(source=>source.reference);
    const open=await s.access.readable(to.principal,captured,to.binding),copies=await s.guards.readMany(captured.filter(({id})=>open.get(id)).map(({id})=>'events:'+id),to.binding);
    const changes:{object:string;change:any}[]=[];
    for(const row of live) {
      const change=(copies.get('events:'+row.event_id) as any)?.payload?.message_reaction;
      if(change&&Number.isSafeInteger(change.date))changes.push({object:row.target_id,change});
    }
    // Without an answer from Telegram the chat is still read, with a custom emoji it never told of as just that.
    const names=await this.emojiNames(changes.flatMap(({change})=>change.new_reaction)).catch(():EmojiNames=>this.emojis);
    for(const {object,change} of changes) {
      const {name,account}=sender({from:change.user},to.bots),reaction=reactionWords(change.new_reaction,names);
      if(reaction.length)puts.push({object,put:{at:change.date,account,name,reaction}});
    }
    return puts.sort((a,b)=>a.put.at-b.put.at);
  }

  /** The chat a read is shown (ADR-0438), oldest first, the words in it, which the secret check read, and its newest message:
   *  what was sent in `space` before the message `until.event`, or up to the second `until.at`: for a reaction that only an
   *  export lists, the read `until.put`, in its own chat or topic (ADR-0464), and for a read of the code (ADR-0458) in the group
   *  `space` with all its topics, each message under its topic's name; and the reactions put on those messages by then, each at
   *  its own time. A history scan's window is shown the messages before it this way too, `told` in its own clock and with the
   *  listed tasks each was about (ADR-0477). */
  private async chat(until:{event:string}|{at:number;put?:string},space:string,view:AutoView,binding:GuardBinding,window:ChatWindow,
    told:{when:(seconds:number)=>string;taskName:ReadonlyMap<string,string>}|null=null):Promise<{messages:Record<string,unknown>[];seen:string[];newest:{id:string;space:string}|null}> {
    const s=this.s,{byAccount}=named(view),when=told?.when??((seconds:number)=>localMinute(seconds,view.zone)),whole='at' in until&&!until.put,to:Audience={space,whole,principal:s.access.principal(space),binding,bots:new Set(await nochehTelegramAccounts(s.control))};
    const own='at' in until?`SELECT $1::bigint AS at,'infinity'::timestamptz AS received_at,'' AS object_id`:`SELECT e.occurred_at::bigint AS at,e.received_at,r.object_id FROM events e
        JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id WHERE e.id=$1 AND e.occurred_at ~ '^[0-9]{1,12}$' LIMIT 1`;
    // The newest version of each message sent before then, newest first, as far back as `seconds`.
    const rows=async(seconds:number)=>(await s.archive.pool.query(`WITH own AS (${own})
      SELECT id,object_id,revision,payload_hash,at,own_at FROM (SELECT DISTINCT ON (r.object_id) e.id,r.object_id,e.revision,e.payload_hash,e.payload,e.received_at,e.occurred_at::bigint AS at,own.at AS own_at
        FROM own,events e JOIN source_observations o ON o.event_id=e.id JOIN source_revisions r ON r.id=o.revision_id
        WHERE e.scope=ANY($2::text[]) AND ${chatHistorySql('e')} AND e.origin<>'generated' AND e.occurred_at ~ '^[0-9]{1,12}$' AND r.object_id<>own.object_id
          AND e.occurred_at::bigint>own.at-$3 AND (e.occurred_at::bigint<own.at OR e.occurred_at::bigint=own.at AND e.received_at<own.received_at)
        ORDER BY r.object_id,e.received_at DESC,e.id DESC) latest
      WHERE convert_from(payload,'UTF8')::jsonb ?| $4::text[] ORDER BY at DESC,received_at DESC,id DESC LIMIT $5`,
      ['at' in until?until.at:until.event,archiveScopes([space]),seconds,['message','edited_message'],told?SCAN_BEFORE*10:CHAT_ROWS])).rows;
    const kept:{at:number;entry:Record<string,unknown>;object?:string}[]=[],on=new Map<string,ShownMessage&{topic:string|null}>(),seen:string[]=[],looked=new Set<string>();
    let room=CHAT_ROOM,full=false,limit=0,newest:{id:string;space:string}|null=null;
    const take=async(list:Record<string,any>[],enough:()=>boolean)=>{
      const answers=await this.answered(list,to,when,byAccount,!!told);
      for(const row of list) {
        if(full||enough())return;
        if(looked.has(row.id))continue;
        looked.add(row.id);
        const found=await this.look(row,to);
        if(!found)continue;
        const {message}=found,topic=whole?topicName(found.space,space):null,answer=await answers(row.id);
        const entry=entryOf(when(message.at),topic,message,byAccount,{...(answer?{replies_to:answer.says}:{}),...wordsOf(message),...(message.edited?{edited:true}:{})});
        const size=JSON.stringify(entry).length;
        if(size>room){full=true;return;}
        room-=size;kept.push({at:message.at,entry,object:row.object_id});seen.push(...found.seen,...answer?.seen??[],...(topic?[topic]:[]));
        on.set(row.object_id,{...message,topic});limit=Number(row.own_at);
        newest??={id:row.id,space:found.space};
      }
    };
    const most=window.most??Infinity;
    await take(await rows(window.hours*3600),()=>kept.length>=most);
    // A quiet chat still shows its last messages, whatever their age.
    if(kept.length<Math.min(window.least,most)&&!full)await take(await rows(CHAT_LEAST_DAYS*86400),()=>kept.length>=Math.min(window.least,most));
    kept.reverse();
    const about=told?await this.tasksNamed([...on.keys()],told.taskName):null;
    for(const {object,entry} of kept)if(about?.has(object!))entry.tasks=about.get(object!);
    for(const {object,put} of (await this.reactionsOn([...on.keys()],to,'event' in until?until.event:until.put)).filter(({put})=>put.at<=limit).slice(-REACTIONS)) {
      const message=on.get(object)!,{says,seen:words}=earlierOne(message,when,byAccount);
      kept.push({at:put.at,entry:entryOf(when(put.at),message.topic,put,byAccount,{reaction:put.reaction,about:says})});seen.push(...words);
    }
    return {messages:kept.sort((a,b)=>a.at-b.at).map(item=>item.entry),seen,newest};
  }

  /**
   * The question for one message: the project's tasks and people under short names, the messages before it, and the
   * message. A to-do list goes as its title and items (ADR-0406): each item with the task it stands for, or a short
   * name to add its task by, and what the sender just did to it. `state` is what an earlier read kept of the list. In an edited
   * message, what is new since `before`, the version that was read before it, is marked.
   */
  private question(source:CapturedSource,space:string,project:string,view:AutoView,context:PreparedLearningContext,state:ListState|null,workflow:HowItWorks,
    suggested:readonly Suggested[],{said,seen:words}:{said:ReadonlyMap<string,Record<string,unknown>[]>;seen:string[]},chat:{messages:Record<string,unknown>[];seen:string[]},sent:number|null,
    pulls:readonly Record<string,unknown>[],names:EmojiNames,told:ReadonlyMap<string,string[]>,reasons:ReadonlyMap<string,string>,under:{entry:Record<string,unknown>;seen:string[]}|null,before:Earlier|null=null):{payload:Record<string,unknown>;aliases:Aliases;seen:string[];list:ListKept|null}|{skip:string} {
    const app=isChatApp(source.channel)?source.channel:'telegram',chats=directory();
    const {aliases,taskName,byAccount}=named(view);
    const seen:string[]=[...chat.seen,...words,...under?.seen??[]];
    const brief=(item:PreparedLearningContext['observations'][number],limit:number,was:string|null=null)=>{
      const value=item.value as any,payload=value?.payload??{};
      const kind=['message','edited_message','channel_post','edited_channel_post','message_reaction'].find(name=>payload[name]&&typeof payload[name]==='object');
      const message=kind?payload[kind]:null,from=message?.from??message?.user??null;
      const name=cut([from?.first_name,from?.last_name].filter(part=>typeof part==='string').join(' '),100);
      const known=from?.id===undefined||from?.id===null?undefined:byAccount.get(appAccount(app,String(from.id))??'');
      const now=messageText(value?.text,payload),said=was!==null&&now!==null?withEdit(was,now):now;
      const words=[said,...item.derivatives.map(derivative=>(derivative.value as any)?.text)].filter(text=>typeof text==='string'&&text.trim()).join('\n');
      const text=cut(words,limit);if(text)seen.push(text);if(name)seen.push(name);
      const reaction=kind==='message_reaction'?reactionWords(message.new_reaction,names):[];seen.push(...reaction);
      return {...(name?{from:name}:{}),...(known?{person:known}:{}),...(text?{text}:{}),...(kind==='edited_message'||kind==='edited_channel_post'?{edited:true}:{}),...(reaction.length?{reaction}:{}),[OF]:[item.source.id]};
    };
    const own=context.observations.find(item=>item.source.id===source.reference.id);
    if(!own)return {skip:'no_words'};
    // The message an update is about, by the app's own id: an edited message comes as each of its versions, and the newest is read.
    const messageOf=(item:PreparedLearningContext['observations'][number])=>{
      const payload=(item.value as any)?.payload??{},message=payload.message??payload.edited_message??payload.channel_post??payload.edited_channel_post??payload.message_reaction;
      return message?.message_id===undefined||message?.message_id===null?null:String(message.message_id);
    };
    const editedAt=(item:PreparedLearningContext['observations'][number])=>{const payload=(item.value as any)?.payload??{};return Number((payload.edited_message??payload.edited_channel_post)?.edit_date??0)||0;};
    const newest=(items:PreparedLearningContext['observations'])=>{
      const kept=new Map<string,PreparedLearningContext['observations'][number]>();
      for(const item of items){const key=messageOf(item)??item.source.id,held=kept.get(key);if(!held||editedAt(item)>=editedAt(held))kept.set(key,item);}
      return [...kept.values()];
    };
    const replied=new Set(context.replied_to??[]);
    let message:Record<string,unknown>=brief(own,4000,before?.words),list:ListKept|null=null;
    const event=checklistOf((own.value as any)?.payload),again=new Set<string>();
    if(event) {
      // An update of the list older than one already read says nothing new.
      if(state&&(event.what==='posted'||event.what==='edited')&&state.version>event.version)return {skip:'list_read_newer'};
      const known=state?.items??{},byTitle=new Map<string,AutoView['tasks']>();
      // An item with the title of work finished a while ago is that work once more, not the finished task, which is not shown
      // beside it (ADR-0472).
      for(const task of view.tasks)if(!task.past){const key=fold(task.title);byTitle.set(key,[...byTitle.get(key)??[],task]);}
      // The task an item stands for: the one an earlier read kept, else the only task, or the only open one, titled with the item's own words.
      const taskOf=(item:ListItem):string|null=>{
        const held=known[item.id]?.task;if(held&&taskName.has(held))return held;
        const same=byTitle.get(fold(item.text))??[],open=same.filter(task=>task.state==='open');
        return same.length===1?same[0]!.id:open.length===1?open[0]!.id:null;
      };
      // A list never read before is read whole, whichever update shows it first; a notice still says what was just done.
      const whole=event.what==='posted'||!state;
      const ticked=new Set(event.ticked),unticked=new Set(event.unticked),added=new Set(event.added);
      const now=(item:ListItem):string|null=>event.what==='ticks'?ticked.has(item.id)?'ticked':unticked.has(item.id)?'unticked':null
        :event.what==='added'?added.has(item.id)&&!known[item.id]?'added':null
        :whole?null:!known[item.id]?'added':known[item.id]!.h!==itemHash(item.text)?'renamed':null;
      const kept:ListKept={message:event.message,version:Math.max(event.version,state?.version??0),items:{},fresh:{}};
      const items=event.items.map((item,spot)=>{
        const task=taskOf(item),did=now(item),who=item.by?byAccount.get(appAccount(app,item.by.id)??''):undefined;
        kept.items[item.id]={h:itemHash(item.text),task,n:spot};
        // Only an item this read is about can get its task: every item of a list read whole, else the ones just touched.
        let fresh:string|undefined;
        if(!task&&(whole||did)){fresh='n'+(Object.keys(kept.fresh).length+1);kept.fresh[fresh]={item:item.id,title:item.text};}
        seen.push(item.text);if(item.by?.name)seen.push(item.by.name);
        return {text:item.text,...tickOf(item),...(item.done&&item.by?.name?{ticked_by:item.by.name}:{}),...(item.done&&who?{ticked_by_person:who}:{}),
          ...(task?{task:taskName.get(task)}:fresh?{new:fresh}:{}),...(did?{now:did}:{})};
      });
      const anew=new Set(Object.values(kept.fresh).map(item=>fold(item.title)));
      for(const task of view.tasks)if(task.past&&anew.has(fold(task.title)))again.add(task.id);
      // Items an edit took off the list, by the task each stood for.
      const present=new Set(event.items.map(item=>item.id));
      const removed=event.what==='edited'&&state?Object.entries(known).filter(([item,held])=>!present.has(item)&&held.task&&taskName.has(held.task)).map(([,held])=>({task:taskName.get(held.task!)})):[];
      // An edit that changed no item's words, such as a tick, which its own notice tells, leaves nothing to read.
      if(!whole&&!removed.length&&!items.some(item=>'now' in item))return {skip:'list_unchanged'};
      if(event.title)seen.push(event.title);
      const {text:_text,...rest}=message as {text?:unknown};
      message={...rest,checklist:{...(event.title?{title:event.title}:{}),...(whole?{posted:true}:{}),items,...(removed.length?{removed}:{})}};
      list=kept;
    }
    // An earlier message comes with when it was sent, and the listed tasks it was about when it was read, in any of its versions.
    const others=context.observations.filter(item=>item.source.id!==source.reference.id&&!('message_reaction' in ((item.value as any)?.payload??{})));
    const earlier=(items:PreparedLearningContext['observations'])=>newest(items).map(item=>{
      const payload=(item.value as any)?.payload??{},date=(payload.edited_message??payload.message)?.date,key=messageOf(item);
      const tasks=[...new Set(items.filter(other=>other===item||key!==null&&messageOf(other)===key).flatMap(other=>told.get(other.source.id)??[]))].map(task=>taskName.get(task)).filter(name=>!!name);
      return {...(Number.isSafeInteger(date)?{at:localMinute(date,view.zone)}:{}),...brief(item,600),...(tasks.length?{tasks:tasks.slice(0,10)}:{})};
    });
    const answers=under&&!('reaction' in message)?[under.entry]:earlier(others.filter(item=>replied.has(item.source.id)));
    // A reaction is read with the message it is on.
    const on='reaction' in message?messageOf(own):null,about=on===null?[]:under?[under.entry]:earlier(others.filter(item=>messageOf(item)===on)).filter(item=>'text' in item);
    // A message with no words, and a reaction on nothing Nocheh can read, say nothing about a task.
    if(!('text' in message)&&!('checklist' in message)&&!('reaction' in message&&about.length))return {skip:'no_words'};
    const place=chats.get(space),group=place?.kind==='topic'?chats.get(chats.parentOf(space)??''):place;
    // An edited message also says when it was first sent (ADR-0506): all but what the edit brought was said then, and the work may
    // have gone on since. The items of a to-do list say themselves what was just done to them.
    const first=before&&!event&&Number.isSafeInteger(before.message.date)?before.message.date as number:null;
    // Waiting new-task suggestions go by short names, so the reader can say a message is about one instead of adding it twice.
    if(suggested.length)aliases.suggested=Object.fromEntries(suggested.map((entry,index)=>['s'+(index+1),entry]));
    const payload={
      project,group:group?.title??null,topic:place?.kind==='topic'?place.title??null:null,...listPart(view,space,view.today,workflow,seconds=>localMinute(seconds,view.zone),said,{unshown:again,reasons}),
      ...(suggested.length?{suggested:suggested.map((entry,index)=>({id:'s'+(index+1),title:cut(entry.title,120),...(said.has('s'+(index+1))?{said:said.get('s'+(index+1))}:{})}))}:{}),
      ...(pulls.length?{pull_requests:pulls}:{}),chat:withMoments(chat.messages,workflow),...(answers.length?{replies_to:answers}:{}),...(about.length?{about}:{}),message:{...(sent?{at:localMinute(sent,view.zone)}:{}),...(first?{first_sent:localMinute(first,view.zone)}:{}),...message},
    };
    return {payload,aliases,seen,list};
  }

  /** Why the tasks a read at the second `at` is shown in full stand as they do, by task (ADR-0508): the reason a read gave for the
   *  change that `since` tells of, when that was no longer ago than the chat it is shown goes back. Not one from a message that was
   *  hidden or removed since. */
  private async reasons(view:AutoView,at:number):Promise<Map<string,string>> {
    const moved=view.tasks.flatMap(({id,brief,since,because})=>because&&!brief&&since>=at-CHAT_HOURS*3600?[{id,...because}]:[]);
    const gone=await this.s.access.retirements?.retiredAmong(moved.flatMap(({event})=>event??[]))??new Set<string>();
    return new Map(moved.filter(({event})=>event===null||!gone.has(event)).map(({id,why})=>[id,why]));
  }

  /** One question to the model, with no tools, under the filter's kind of one-time key, the owner's (ADR-0305), closed when
   *  the call returns. `extra` goes beside it, such as the workflow note's mode (ADR-0413); `own` is the read it is for,
   *  when that is not a read of the message `id`. */
  private async call(id:string,space:string,binding:{generation:string;epoch:number},payload:Record<string,unknown>,seen:string[],extra:Record<string,unknown>={},own=id):Promise<unknown> {
    const s=this.s;
    if(s.serviceToken.length<24)throw new HttpError(503,'runtime_signing_unavailable');
    const actor:Reader={admin:false,scope:null,space,turnEvent:id,purpose:'filter',generation:binding.generation,guard_epoch:binding.epoch};
    // The messages' words were read through the secret check already; everything else in the question is checked here.
    await s.prepared.allow(actor,seen);
    const checked=await s.prepared.prepare(actor,payload,(text,background)=>answered(s.detect(text,background))) as Record<string,unknown>,subject=(extra.mode==='workflow'?'task-workflow:':'task-read:')+own;
    // Nobody waits for the answer to a scan's window, or to a look, and it holds many messages, so it has more time (ADR-0488), a window
    // some more for the titles of what it adds, and so has the search for a task's words (ADR-0530).
    const limit=extra.mode==='scan'?240000:extra.mode==='look'||extra.mode==='words'?180000:120000;
    const credential=await s.prepared.audience.turn(s.serviceToken,actor,id,Date.now()+limit+60000,{kind:'filter',subject,attempt:randomBytes(8).toString('hex'),person:'owner'});
    let response:Record<string,unknown>;
    try{response=await answered(s.call('tasks.read',{...extra,question:checked,archive_credential:credential},limit));}
    finally{await closeSubject(s.control,'filter',subject,'filter_finished');}
    return response;
  }

  /** Each change the reader is sure of is written as Nocheh's; the others, and any the list refuses, are left out: kept in
   *  the Updates tab, where the owner may still apply one, and asked of nobody (ADR-0433). `at` is when what it read happened
   *  (ADR-0468). `code` is the news of the code it read, when it read no message (ADR-0458), and `event` the message, when that
   *  is not the read's own `id`. A `scan` reads many messages, so each change names the one it comes from, by the ids of `said`
   *  (ADR-0465); `before` is when the last of them was sent, or null for a look, whose changes are each as old as the message they
   *  name (ADR-0498). */
  private async apply(id:string,project:string,space:string,sender:Sender,view:AutoView,aliases:Aliases,asked:Asked[],at:number|null,list:ListKept|null=null,
    scan:{before:number|null;said:ReadonlyMap<string,Said>}|null=null,round='',code:CodeSource|null=null,event=id):Promise<Outcome> {
    const applied:ReadChange[]=[],unsure:ReadChange[]=[],tasks=new Map(view.tasks.map(task=>[task.id,task]));
    const people=new Map(view.people.map(person=>[person.id,person.name])),titles=new Map(view.tasks.map(task=>[task.id,task.title]));
    const writer=sender.actor.kind==='owner'?{owner:true as const}:{account:sender.account,name:sender.actor.kind==='member'?sender.actor.name??null:null};
    const now=await this.standingAt(asked.flatMap(({task,words})=>words.length?[...words.filter(isQuote),...tasks.get(aliases.tasks[task]??'')?.said??[],...aliases.suggested?.[task]?.said??[]].map(({event})=>event):[]),
      await this.s.guards.state());
    let added=0;const made=new Set<string>(),touched=new Map<string,number|null>(),about:{event:string;task:string}[]=[],replaced:{event:string;index:number}[]=[];
    // A to-do list may change one task per item; any other message at most READ_CHANGES.
    for(const [index,answered] of asked.slice(0,list?LIST_ITEMS:scan?SCAN_CHANGES:READ_CHANGES).entries()) {
      // The task's short name means nothing outside this one question, so the words that people and later reads see call it by its title.
      const title=titles.get(aliases.tasks[answered.task]??''),inWords=(words:string)=>title?words.replace(new RegExp(`\\b${answered.task}\\b`,'g'),()=>`"${title}"`):words;
      const given={...answered,why:cut(inWords(answered.why),200)};
      // Outside a list read there are no item ids: a new task named like one ("n1") is a plain new task, not lost (ADR-0419).
      const named=!list&&given.task.startsWith('n')&&given.task!=='new'&&!Object.hasOwn(aliases.tasks,given.task)?{...given,task:'new'}:given;
      // A waiting suggestion the message is about (ADR-0428) is added as a new task, with its words and by its title unless the change
      // sets one, and the suggestion is replaced: it is not added a second time when the owner presses Apply.
      const from=!list&&aliases.suggested&&Object.hasOwn(aliases.suggested,named.task)?aliases.suggested[named.task]!:null;
      const change:Asked=from?{...named,task:'new',words:[...from.said,...named.words],...(named.set.includes('title')&&named.title.trim()?{}:{title:from.title,set:[...named.set.filter(field=>field!=='title'),'title']})}:named;
      // A list item with no task yet: its task is new, titled with the item's own words, and added once. A "new" that
      // names such an item in "item", or is titled with its words, is that item's task under another name.
      const fresh=!list?undefined:change.task!=='new'?list.fresh[change.task]:change.item&&Object.hasOwn(list.fresh,change.item)?list.fresh[change.item]
        :Object.values(list.fresh).find(entry=>fold(entry.title)===fold(change.title));
      const target=change.task==='new'||fresh?null:aliases.tasks[change.task],task=target?tasks.get(target):undefined;
      // A task or an item the question did not hold, or a field that names nothing it held, is the model's mistake: dropped.
      // So is a task of the model's own in a list read: a list brings no new work but its items.
      if(change.task!=='new'&&!fresh&&!task||fresh&&made.has(fresh.item)||list&&change.task==='new'&&!fresh)continue;
      const said=scan?.said.get(change.item),told=scan&&(scan.before??(said?.at??0)*1000);
      // A history scan never changes a task that something happened to after what it read (ADR-0414). A look is shown all that was said
      // since, so it is `late` only with what is older than the task's stage and who it waits on, by the minute, as a question tells
      // times (ADR-0500).
      const late=told!==null&&!!task&&(scan!.before===null?(task.since-task.since%60)*1000:task.touched??0)>told;
      if(late&&scan!.before!==null)continue;
      // A message or a reaction can be read after a newer one, as when it waited for its file. One from before the task came to stand as it
      // does, by the minute too, moves neither its stage nor who it waits on (ADR-0501), and one from before its title was written, such as
      // by a person, leaves that as it is (ADR-0530). News of the code is not timed so: it is read with the chat and the pull requests as
      // they stand now.
      const setSince=(moment:number)=>!scan&&!code&&at!==null&&moment-moment%60>at,older=!!task&&setSince(task.since);
      if(fresh)made.add(fresh.item);
      // An answer may change one task more than once, as a window that shows it built and then finished does: each is a change of its own.
      const nth=task?asked.slice(0,index).filter(other=>aliases.tasks[other.task]===task.id).length:0;
      // An item with no task yet whose work a listed task covers, in any language, stands for that task from now on (ADR-0435).
      const covered=list&&task&&change.item&&change.sure&&!sender.readOnly?list.fresh[change.item]:undefined;
      if(covered&&!made.has(covered.item)){made.add(covered.item);if(list!.items[covered.item])list!.items[covered.item]!.task=task!.id;}
      const fields:ReadChange['fields']={},body:Record<string,unknown>={};
      let wrong=false;
      if(fresh){fields.title=fresh.title;body.title=fresh.title;}
      // A new task has nothing to keep, so each field the reader filled describes it, whether "set" lists it or not (ADR-0435).
      // Such a field that names nothing is left out and costs the change nothing.
      const implied=task?[]:FIELDS.filter(field=>!change.set.includes(field)&&(field==='title'?!!change.title.trim():field==='stage'?!!change.stage
        :field==='priority'?change.priority!==0:field==='due'?!!change.due:change[field].length>0));
      for(const [spot,field] of [...change.set,...implied].entries()) {
        const before:boolean=wrong;
        // A list item's task is titled with the item's words, or with them in the owner's title language (ADR-0427).
        if(fresh&&field==='title'){const title=view.title_language?cut(change.title,300):'';if(title){fields.title=title;body.title=title;}continue;}
        if(field==='title'){const title=cut(change.title,300);if(!title)wrong=true;else{fields.title=title;body.title=title;}}
        else if(field==='stage'){if(!view.stages.some(stage=>stage.id===change.stage))wrong=true;else{fields.stage=change.stage;body.status=change.stage;}}
        else if(field==='priority'){if(change.priority<0||change.priority>4)wrong=true;else{fields.priority=change.priority;body.priority=change.priority;}}
        else if(field==='waits_on'){const people=change.waits_on.map(name=>aliases.people[name]);if(people.some(person=>!person))wrong=true;else{fields.waits_on=people as string[];body.assignees=people;}}
        else if(field==='due'){if(!isDay(change.due))wrong=true;else{fields.due=change.due;body.due_on=change.due;}}
        // What was said of its work is added to what the task has of that (ADR-0530); no words change nothing.
        else if(field==='words'){const said=joined(task?.said??[],change.words.filter(isQuote),now);if(said.length){fields.said=said;body.said=said;}}
        else {const others=change.blocked_by.map(name=>aliases.tasks[name]);if(others.some(other=>!other||other===target))wrong=true;else{fields.blocked_by=others as string[];body.blocked_by=others;}}
        if(spot>=change.set.length)wrong=before;
      }
      if(wrong||!task&&!fields.title)continue;
      const entryOf=(fields:ReadChange['fields']):ReadChange=>{
        const shown:NonNullable<ReadChange['shown']>={...(fields.stage?{stage:view.stages.find(stage=>stage.id===fields.stage)?.name??fields.stage}:{}),
          ...(fields.waits_on?{waits_on:fields.waits_on.map(person=>people.get(person)??'Someone')}:{}),...(fields.blocked_by?{blocked_by:fields.blocked_by.map(other=>titles.get(other)??'A task')}:{})};
        const was:NonNullable<ReadChange['was']>=!task?{}:{...(fields.title!==undefined?{title:task.title}:{}),
          ...(fields.stage!==undefined?{stage:view.stages.find(stage=>stage.id===task.status)?.name??task.status}:{}),
          ...(fields.priority!==undefined?{priority:task.priority}:{}),...(fields.due!==undefined?{due:task.due??''}:{}),
          ...(fields.waits_on?{waits_on:task.assignees.map(person=>people.get(person)??'Someone')}:{}),
          ...(fields.blocked_by?{blocked_by:task.blocked_by.map(other=>titles.get(other)??'A task')}:{})};
        return {task:target??null,title:task?.title??fields.title!,created:!task,fields,why:change.why,...(Object.keys(shown).length?{shown}:{}),...(Object.keys(was).length?{was}:{})};
      };
      // What the task already says is no change.
      if(task) {
        if(fields.title===task.title||setSince(task.titled)){delete fields.title;delete body.title;}
        if(fields.stage===task.status){delete fields.stage;delete body.status;}
        if(fields.priority===task.priority){delete fields.priority;delete body.priority;}
        if(fields.waits_on&&[...fields.waits_on].sort().join()===[...task.assignees].sort().join()){delete fields.waits_on;delete body.assignees;}
        if(fields.blocked_by&&[...fields.blocked_by].sort().join()===[...task.blocked_by].sort().join()){delete fields.blocked_by;delete body.blocked_by;}
        if(fields.due===task.due){delete fields.due;delete body.due_on;}
        if(fields.said&&canonical(fields.said)===canonical(task.said)){delete fields.said;delete body.said;}
        // The rest of what such a message says of the task is made.
        if(older&&change.sure&&!sender.readOnly&&(fields.stage!==undefined||fields.waits_on)) {
          const {stage,waits_on}=fields;
          unsure.push({...entryOf({...(stage!==undefined?{stage}:{}),...(waits_on?{waits_on}:{})}),problem:'task_moved_on'});
          delete fields.stage;delete body.status;delete fields.waits_on;delete body.assignees;
        }
        // A message the reader is sure is about a task, with nothing of it to change, still shows the task is alive (ADR-0411).
        if(!Object.keys(body).length){if(change.sure&&!late&&!sender.readOnly){touched.set(task.id,told&&Math.max(told,touched.get(task.id)??0));if(said)about.push({event:said.event,task:task.id});}continue;}
      }
      const entry=entryOf(fields);
      if(from)replaced.push(from);
      // Someone who may only read tasks changes none: what their message says is left out.
      if(!change.sure||late||sender.readOnly){unsure.push(sender.readOnly&&change.sure?{...entry,problem:'sender_reads_only'}:entry);continue;}
      if(scan&&!task&&++added>SCAN_NEW){unsure.push({...entry,problem:'too_many_new_tasks'});continue;}
      try {
        const written=await this.s.tasks.autoApply({event,project,group:said?.space??space,writer:said?{account:said.account,name:said.name||null}:writer,
          ...(said?{source:said.event,at:said.at}:at===null?{}:{at}),...(round?{round}:{}),...(code?{code}:{})},{key:task?task.id+(nth?':'+nth:''):fresh?'item:'+fresh.item:'new:'+index,task:task?.id??null,...(task?{revision:task.revision}:{}),body,why:change.why});
        applied.push({...entry,task:written.id,...(told?{at:told}:{})});
        // The item stands for its new task from now on, whatever either is renamed to.
        if(fresh&&list!.items[fresh.item])list!.items[fresh.item]!.task=written.id;
        // A later change of the same answer to the same task builds on this one.
        if(task){const {stage,waits_on,...same}=fields;tasks.set(task.id,{...task,...same,...(stage?{status:stage}:{}),...(waits_on?{assignees:waits_on}:{}),revision:written.revision});}
      } catch(error) {
        if(!(error instanceof HttpError)||error.status>=500)throw error;
        // The same change again after a pass that died is already in the list; anything else the list refused is left out.
        if(error.code==='task_operation_conflict')continue;
        unsure.push({...entry,problem:/^[a-z][a-z0-9_]{0,59}$/.test(error.code)?error.code:'refused'});
      }
    }
    const alive=[...touched.keys()].filter(task=>!applied.some(entry=>entry.task===task));
    await this.s.tasks.autoTouch(project,alive.map(id=>({id,at:touched.get(id)!})));
    if(about.length)await this.s.control.query('INSERT INTO task_scan_links(event_id,task_id) SELECT * FROM unnest($1::text[],$2::text[]) ON CONFLICT DO NOTHING',[about.map(one=>one.event),about.map(one=>one.task)]);
    // Each suggestion this read took up is replaced, as a later message about a listed task replaces its (ADR-0415).
    for(const entry of replaced)await this.s.control.query(`UPDATE task_reads SET unsure=jsonb_set(unsure,ARRAY[$2::text],(unsure->$2::int)||jsonb_build_object('resolved','superseded','resolved_at',now()))
      WHERE event_id=$1 AND state='done' AND event_id<>$3 AND NOT (unsure->$2::int) ? 'resolved'`,[entry.event,entry.index,id]);
    return {state:'done',applied,unsure,touched:alive};
  }
}
