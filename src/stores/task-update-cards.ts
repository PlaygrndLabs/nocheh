import type pg from 'pg';
import {cardName} from '../action-text.js';
import {ownerChat,type AssistantPolicy} from '../assistant-policy.js';
import {chats} from '../chats.js';
import {digest} from '../archive.js';
import {telegramAddress} from '../frontdoor/telegram.js';
import {HttpError} from '../http.js';
import {approvalLines,fillTemplate,ownerPrompts,type ApprovalText} from '../prompts.js';
import type {RuntimeCall} from '../runtime.js';
import {parentSpace} from '../spaces.js';
import type {ReadChange,TaskReadRepository} from './task-reads.js';
import type {TaskRepository} from './tasks.js';

/*
 * A change auto update was not sure of goes to the owner's private chat as its own message, with Apply and Dismiss
 * (ADR-0416). Nothing goes to a group. The message is written by code from the change's fields; no model runs. Once the
 * change is answered, here, in the dashboard's Updates tab, or replaced by a later message about the same task
 * (ADR-0415), the message says so and loses its buttons.
 */

/** A message per waiting change: `waiting` to be sent, `sent`, `settled` once it says how the change ended, `skipped`
 *  when the change was answered before it went, `failed` when it could not be sent. */
export const taskUpdateCardSchema=`
CREATE TABLE IF NOT EXISTS task_update_cards (
 id text PRIMARY KEY CHECK(id ~ '^[a-f0-9]{64}$'),
 event_id text NOT NULL CHECK(event_id ~ '^[a-f0-9]{64}$'),n integer NOT NULL CHECK(n>=0),
 state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','sent','settled','skipped','failed')),
 tries integer NOT NULL DEFAULT 0,next_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(event_id,n)
);
CREATE INDEX IF NOT EXISTS task_update_cards_open ON task_update_cards(state,next_at) WHERE state IN ('waiting','sent');`;

/** A press: `nu`, a (apply) or d (dismiss), and the first 40 hex of the message's id. */
export const updateButton=/^nu([ad])([a-f0-9]{40})$/;
/** How many messages one pass sends at most, so a burst of reads reaches the chat a few at a time. */
const SEND_BATCH=10,SEND_TRIES=8;

export const updateCardId=(event:string,index:number)=>digest('task-update-card:'+event+':'+index);

type Card={id:string;event_id:string;n:number;state:string;tries:number;project_id:string|null;group_id:string|null;entry:ReadChange|null;gone:boolean};
type Ending='applied'|'dismissed'|'superseded'|'gone';

export class TaskUpdateCards {
  constructor(readonly control:pg.Pool,readonly policy:()=>Pick<AssistantPolicy,'owner_id'|'owner_chat'>,readonly call:RuntimeCall,
    readonly reads:Pick<TaskReadRepository,'resolve'>,readonly tasks:Pick<TaskRepository,'settings'>){}

  /** Each waiting change of one read gets a message; called once the read is stored. */
  static async queue(db:Pick<pg.Pool,'query'>,event:string,unsure:readonly unknown[]):Promise<void> {
    if(!unsure.length)return;
    const ids=unsure.map((_,index)=>updateCardId(event,index));
    await db.query(`INSERT INTO task_update_cards(id,event_id,n) SELECT id,$1,n-1 FROM unnest($2::text[]) WITH ORDINALITY x(id,n) ON CONFLICT DO NOTHING`,[event,ids]);
  }

  private async lines():Promise<Record<ApprovalText,string>> {
    return approvalLines((await ownerPrompts(this.control))['telegram.approval_texts']);
  }
  private async rows(where:string,values:unknown[]):Promise<Card[]> {
    return (await this.control.query(`SELECT c.id,c.event_id,c.n,c.state,c.tries,r.project_id,r.group_id,r.unsure->c.n AS entry,
        (r.unsure->c.n->>'task' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM owner_tasks t WHERE t.id=r.unsure->c.n->>'task' AND t.deleted_at IS NULL)) AS gone
      FROM task_update_cards c JOIN task_reads r ON r.event_id=c.event_id AND r.state='done' WHERE ${where}`,values)).rows.map(row=>({...row,n:Number(row.n),tries:Number(row.tries)}));
  }
  /** How a change ended, or null while it waits. */
  private static ending(card:Card):Ending|null {
    const resolved=card.entry?.resolved;
    return resolved==='applied'||resolved==='dismissed'||resolved==='superseded'?resolved:card.gone||!card.entry?'gone':null;
  }

  /** The message's text from the change's fields: which project and group, the task or the new one, what changes and why. */
  private async text(card:Card,lines:Record<ApprovalText,string>):Promise<string> {
    const entry=card.entry!,fields=entry.fields??{},shown=entry.shown??{};
    const project=card.project_id?(await this.control.query('SELECT name FROM projects WHERE id=$1',[card.project_id])).rows[0]?.name:null;
    const group=card.group_id?chats().get(parentSpace(card.group_id)??card.group_id)?.title:null;
    const priorities=(await this.tasks.settings({admin:true,scope:null})).priorities as {level:number;name:string}[];
    const name=(value:unknown,size=80)=>cardName(value,size)??'';
    const list=(names:readonly unknown[]|undefined,count:number)=>count?(names??[]).slice(0,count).map(item=>name(item,60)).filter(Boolean).join(', ')||String(count):lines.update_none;
    const out=[fillTemplate(lines.update_card,{project:`“${name(project)||lines.unnamed_group}”`,place:name(group)||lines.unnamed_group}),
      fillTemplate(entry.task===null?lines.update_new:lines.update_task,{title:`“${name(fields.title??entry.title,200)}”`})];
    if(fields.title!==undefined&&entry.task!==null)out.push(fillTemplate(lines.update_title,{value:`“${name(fields.title,200)}”`}));
    if(fields.stage!==undefined)out.push(fillTemplate(lines.update_stage,{value:name(shown.stage??fields.stage)}));
    if(fields.priority!==undefined)out.push(fillTemplate(lines.update_priority,{value:fields.priority?name(priorities.find(item=>item.level===fields.priority)?.name)||String(fields.priority):lines.update_none}));
    if(fields.waits_on)out.push(fillTemplate(lines.update_waits,{value:list(shown.waits_on,fields.waits_on.length)}));
    if(fields.blocked_by)out.push(fillTemplate(lines.update_blocked,{value:list(shown.blocked_by,fields.blocked_by.length)}));
    if(fields.due!==undefined)out.push(fillTemplate(lines.update_due,{value:fields.due||lines.update_none}));
    const why=cardName(entry.why,600);if(why)out.push('',fillTemplate(lines.update_why,{why}));
    return out.join('\n');
  }
  private owner():{chat:string;target:NonNullable<ReturnType<typeof telegramAddress>>}|null {
    const chat=ownerChat(this.policy()),target=chat?telegramAddress(chat):null;
    return chat&&target?{chat,target}:null;
  }

  /**
   * One pass of the worker stage: waiting messages are sent, a few at a time, unless their change was answered first;
   * sent ones whose change ended since say how and lose their buttons. Returns how many it sent or ended.
   */
  async run():Promise<number> {
    const owner=this.owner();if(!owner)return 0;
    const lines=await this.lines();let done=0;
    for(const card of await this.rows(`c.state='waiting' AND c.next_at<=now() ORDER BY c.created_at,c.n LIMIT ${SEND_BATCH}`,[])) {
      if(TaskUpdateCards.ending(card)){await this.mark(card.id,'skipped');continue;}
      const buttons=[[{text:Array.from(lines.update_apply).slice(0,40).join(''),callback:'nua'+card.id.slice(0,40)},{text:Array.from(lines.update_dismiss).slice(0,40).join(''),callback:'nud'+card.id.slice(0,40)}]];
      let state='failed';
      try{state=String((await this.call('telegram.notice',{id:card.id,...owner.target,text:await this.text(card,lines),buttons,send_class:'notice'},30000))?.state??'failed');}catch{}
      // An unclear send may have gone, so it is treated as sent: its later edit finds it or changes nothing.
      if(state==='done'||state==='ambiguous'){await this.mark(card.id,'sent');done++;}
      else if(card.tries+1>=SEND_TRIES)await this.mark(card.id,'failed');
      else await this.control.query(`UPDATE task_update_cards SET tries=tries+1,next_at=now()+make_interval(secs=>30*power(2,tries)),updated_at=now() WHERE id=$1`,[card.id]);
    }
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
    await this.call('telegram.notice',{id:card.id,...owner.target,text:(text?text+'\n\n':'')+said,edit:true,send_class:'notice'},30000).catch(()=>{});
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
    if(now&&ending)await this.settle(now,ending,lines);
    return reply;
  }
}
