import type pg from 'pg';
import {cardName} from '../action-text.js';
import {ownerChat,type AssistantPolicy} from '../assistant-policy.js';
import {chats} from '../chats.js';
import {digest} from '../archive.js';
import {telegramAddress} from '../frontdoor/telegram.js';
import {admin,type Reader} from '../access.js';
import {HttpError} from '../http.js';
import {approvalLines,fillTemplate,ownerPrompts,type ApprovalText} from '../prompts.js';
import type {RuntimeCall} from '../runtime.js';
import {parentSpace} from '../spaces.js';
import type {SourceRetirementRepository} from './source-retirement.js';
import type {ReadChange,TaskReadRepository} from './task-reads.js';
import type {TaskRepository} from './tasks.js';

/*
 * A change auto update was not sure of went to the owner's private chat with Apply and Dismiss (ADR-0416, ADR-0426).
 * Since ADR-0433 auto update asks nobody: a guess is left out and no new message is made. Messages sent before it keep
 * working: a press answers the change as the Updates tab does, and once the change is answered there, or replaced by a
 * later message about the same task (ADR-0415), the message says so and loses its buttons. One never sent is dropped.
 */

/** A message per waiting change: `waiting` to be sent, `sent`, `settled` once it says how the change ended, `skipped`
 *  when the change was answered before it went, `failed` when it could not be sent. `shown_as` is the card whose
 *  message shows this one, when it took over an earlier change's message (ADR-0426). */
export const taskUpdateCardSchema=`
CREATE TABLE IF NOT EXISTS task_update_cards (
 id text PRIMARY KEY CHECK(id ~ '^[a-f0-9]{64}$'),
 event_id text NOT NULL CHECK(event_id ~ '^[a-f0-9]{64}$'),n integer NOT NULL CHECK(n>=0),
 state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','sent','settled','skipped','failed')),
 tries integer NOT NULL DEFAULT 0,next_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(event_id,n)
);
CREATE INDEX IF NOT EXISTS task_update_cards_open ON task_update_cards(state,next_at) WHERE state IN ('waiting','sent');
ALTER TABLE task_update_cards ADD COLUMN IF NOT EXISTS shown_as text CHECK(shown_as ~ '^[a-f0-9]{64}$');`;

/** A press: `nu`, a (apply) or d (dismiss), and the first 40 hex of the message's id. */
export const updateButton=/^nu([ad])([a-f0-9]{40})$/;
/** A reason longer than this is cut, so the card stays short. */
const WHY_SIZE=200;

export const updateCardId=(event:string,index:number)=>digest('task-update-card:'+event+':'+index);

type Card={id:string;event_id:string;n:number;state:string;tries:number;shown:string;project_id:string|null;group_id:string|null;entry:ReadChange|null;gone:boolean};
type Ending='applied'|'dismissed'|'superseded'|'gone';

export class TaskUpdateCards {
  constructor(readonly control:pg.Pool,readonly policy:()=>Pick<AssistantPolicy,'owner_id'|'owner_chat'>,readonly call:RuntimeCall,
    readonly reads:Pick<TaskReadRepository,'resolve'>,readonly tasks:Pick<TaskRepository,'settings'>,
    readonly retirements?:Pick<SourceRetirementRepository,'removeOwnNotices'>){}

  /**
   * Removes every message this asked the owner with, for good, and the changes they asked about (POST
   * /v1/tasks/update-cards/remove, ADR-0434). With `apply` false it only counts: the messages Telegram returned for the
   * cards, the cards, and the changes kept with them. With `apply` true each message is hidden as off the record, so the
   * off-record purge removes it from the archive and every copy, the changes those reads kept are cleared, so no later
   * read is shown them, and the cards are deleted. Messages in Telegram stay: the owner deletes them there. `events`
   * names more of Nocheh's own messages that memory never learns, such as a card whose row is gone (ADR-0442).
   */
  async remove(principal:Reader,input:unknown):Promise<{apply:boolean;cards:number;messages:number;hidden:number;changes:number}> {
    admin(principal);
    const body=input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:{};
    const named=body.events??[];
    if(Object.keys(body).some(key=>!['apply','operation_id','events'].includes(key))||typeof body.apply!=='boolean'||body.apply&&(typeof body.operation_id!=='string'||!body.operation_id.trim()||body.operation_id.length>200)
      ||!Array.isArray(named)||named.length>100||named.some(id=>typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)))
      throw new HttpError(400,'invalid_task_card_removal');
    if(!this.retirements)throw new HttpError(503,'task_card_removal_unavailable');
    const cards=(await this.control.query('SELECT id,shown_as,event_id FROM task_update_cards')).rows;
    const ids=cards.flatMap(card=>[card.id as string,...(card.shown_as?[card.shown_as as string]:[])]);
    const events=[...new Set(cards.map(card=>card.event_id as string))];
    const changes=Number((await this.control.query('SELECT coalesce(sum(jsonb_array_length(unsure)),0) AS n FROM task_reads WHERE event_id=ANY($1::text[])',[events])).rows[0].n);
    const found=await this.retirements.removeOwnNotices('task-card-removal:'+digest(String(body.operation_id??'')),ids,body.apply,named as string[]);
    if(body.apply) {
      await this.control.query(`UPDATE task_reads SET unsure='[]'::jsonb WHERE event_id=ANY($1::text[]) AND jsonb_array_length(unsure)>0`,[events]);
      await this.control.query('DELETE FROM task_update_cards WHERE id=ANY($1::text[])',[cards.map(card=>card.id as string)]);
    }
    return {apply:body.apply,cards:cards.length,messages:found.messages,hidden:found.hidden,changes};
  }

  private async lines():Promise<Record<ApprovalText,string>> {
    return approvalLines((await ownerPrompts(this.control))['telegram.approval_texts']);
  }
  private async rows(where:string,values:unknown[]):Promise<Card[]> {
    return (await this.control.query(`SELECT c.id,c.event_id,c.n,c.state,c.tries,coalesce(c.shown_as,c.id) AS shown,r.project_id,r.group_id,r.unsure->c.n AS entry,
        (r.unsure->c.n->>'task' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM owner_tasks t WHERE t.id=r.unsure->c.n->>'task' AND t.deleted_at IS NULL)) AS gone
      FROM task_update_cards c JOIN task_reads r ON r.event_id=c.event_id AND r.state='done' WHERE ${where}`,values)).rows.map(row=>({...row,n:Number(row.n),tries:Number(row.tries)}));
  }
  /** How a change ended, or null while it waits. */
  private static ending(card:Card):Ending|null {
    const resolved=card.entry?.resolved;
    return resolved==='applied'||resolved==='dismissed'||resolved==='superseded'?resolved:card.gone||!card.entry?'gone':null;
  }

  /** The message's text from the change's fields: which project and group, the task or the new one, each field from what
   *  it was to what it would be, and one short reason. */
  private async text(card:Card,lines:Record<ApprovalText,string>):Promise<string> {
    const entry=card.entry!,fields=entry.fields??{},shown=entry.shown??{},was=entry.was??{};
    const project=card.project_id?(await this.control.query('SELECT name FROM projects WHERE id=$1',[card.project_id])).rows[0]?.name:null;
    const group=card.group_id?chats().get(parentSpace(card.group_id)??card.group_id)?.title:null;
    const priorities=(await this.tasks.settings({admin:true,scope:null})).priorities as {level:number;name:string}[];
    const name=(value:unknown,size=80)=>cardName(value,size)??'';
    const list=(names:readonly unknown[]|undefined,count:number)=>count?(names??[]).slice(0,count).map(item=>name(item,60)).filter(Boolean).join(', ')||String(count):lines.update_none;
    const level=(value:number)=>value?name(priorities.find(item=>item.level===value)?.name)||String(value):lines.update_none;
    // A field the task held before shows as "before → after"; a new task's fields show only what they would be.
    const moved=(before:string|undefined,after:string)=>before===undefined||before===after?after:`${before} → ${after}`;
    const out=[fillTemplate(lines.update_card,{project:`“${name(project)||lines.unnamed_group}”`,place:name(group)||lines.unnamed_group}),
      fillTemplate(entry.task===null?lines.update_new:lines.update_task,{title:`“${name(fields.title??entry.title,200)}”`})];
    if(fields.title!==undefined&&entry.task!==null)out.push(fillTemplate(lines.update_title,{value:moved(was.title!==undefined?`“${name(was.title,200)}”`:undefined,`“${name(fields.title,200)}”`)}));
    if(fields.stage!==undefined)out.push(fillTemplate(lines.update_stage,{value:moved(was.stage!==undefined?name(was.stage):undefined,name(shown.stage??fields.stage))}));
    if(fields.priority!==undefined)out.push(fillTemplate(lines.update_priority,{value:moved(was.priority!==undefined?level(was.priority):undefined,level(fields.priority))}));
    if(fields.waits_on)out.push(fillTemplate(lines.update_waits,{value:moved(was.waits_on?list(was.waits_on,was.waits_on.length):undefined,list(shown.waits_on,fields.waits_on.length))}));
    if(fields.blocked_by)out.push(fillTemplate(lines.update_blocked,{value:moved(was.blocked_by?list(was.blocked_by,was.blocked_by.length):undefined,list(shown.blocked_by,fields.blocked_by.length))}));
    if(fields.due!==undefined)out.push(fillTemplate(lines.update_due,{value:moved(was.due!==undefined?was.due||lines.update_none:undefined,fields.due||lines.update_none)}));
    const why=cardName(entry.why,WHY_SIZE);if(why)out.push('',fillTemplate(lines.update_why,{why}));
    return out.join('\n');
  }
  private owner():{chat:string;target:NonNullable<ReturnType<typeof telegramAddress>>}|null {
    const chat=ownerChat(this.policy()),target=chat?telegramAddress(chat):null;
    return chat&&target?{chat,target}:null;
  }

  /**
   * One pass of the worker stage: a message never sent is dropped, and a sent one whose change ended since says how
   * and loses its buttons. Returns how many it ended.
   */
  async run():Promise<number> {
    if(!this.owner())return 0;
    const lines=await this.lines();
    let done=(await this.control.query(`UPDATE task_update_cards SET state='skipped',updated_at=now() WHERE state='waiting'`)).rowCount??0;
    for(const card of await this.rows(`c.state='sent' ORDER BY c.created_at,c.n LIMIT 100`,[])) {
      const ending=TaskUpdateCards.ending(card);if(!ending)continue;
      await this.settle(card,ending,lines);done++;
    }
    return done;
  }
  private async mark(id:string,state:string):Promise<void> {
    await this.control.query('UPDATE task_update_cards SET state=$2,updated_at=now() WHERE id=$1',[id,state]);
  }
  /** The message keeps its text, says how the change ended and loses its buttons; an edit that fails changes nothing else. */
  private async settle(card:Card,ending:Ending,lines:Record<ApprovalText,string>):Promise<void> {
    const owner=this.owner();if(!owner)return;
    const said={applied:lines.update_applied,dismissed:lines.update_dismissed,superseded:lines.update_replaced,gone:lines.update_gone}[ending];
    const text=card.entry?await this.text(card,lines):'';
    await this.call('telegram.notice',{id:card.shown,...owner.target,text:(text?text+'\n\n':'')+said,edit:true,send_class:'notice'},30000).catch(()=>{});
    await this.mark(card.id,'settled');
  }

  /**
   * A press on Apply or Dismiss, already checked to be the owner's own in their private chat: the change is answered as
   * from the Updates tab, and the message then says how it ended. Returns the answer to the press.
   */
  async press(choice:'a'|'d',key:string,press:string):Promise<string> {
    const lines=await this.lines();
    const card=(await this.rows('left(c.id,40)=$1',[key]))[0];
    if(!card)return lines.changed;
    let reply:string;
    try {
      await this.reads.resolve({admin:true,scope:null},card.event_id,{index:card.n,action:choice==='a'?'apply':'dismiss',operation_id:'telegram-button:'+press});
      reply=choice==='a'?lines.update_applied:lines.update_dismissed;
    }catch(error) {
      if(!(error instanceof HttpError)||error.status>=500)throw error;
      reply=error.status===409?lines.update_decided:error.status===404?lines.update_gone:lines.update_failed;
    }
    const now=(await this.rows('c.id=$1',[card.id]))[0];
    const ending=now?TaskUpdateCards.ending(now):null;
    // Only a message that still shows this change is edited: one a newer change took over says that one (ADR-0426).
    if(now&&ending&&now.state==='sent')await this.settle(now,ending,lines);
    return reply;
  }
}
