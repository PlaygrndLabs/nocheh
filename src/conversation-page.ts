import {HttpError} from './http.js';
import {messageSender} from './stores/archive-row-details.js';
import {reactionPreview} from './reaction-preview.js';
import {sourceContentTypes} from './source-content.js';
import {repliesElsewhere} from './observed-source.js';
import {isChatKind} from './chat-wire.js';

/** How a conversation is read in order: one page of messages, oldest first. */
export const PAGE_TEXT=1500,FILE_TEXT=1000,PAGE_BUDGET=30000;
/** A sealed job box's copy of its chat is read whole, in bigger pages (job-box.ts); one record's
 *  text and file texts together stay within the page budget, so one message never blocks the copy. */
export const BOX_PAGE_RECORDS=200,BOX_PAGE_BUDGET=600000,BOX_RECORD_TEXT=BOX_PAGE_BUDGET;
export type PageEntry='message'|'edit'|'reaction'|'assistant'|'service';

const object=(value:unknown):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,any>:{};
const identifier=(value:unknown):string|null=>typeof value==='number'&&Number.isSafeInteger(value)||typeof value==='string'&&/^-?\d{1,20}$/.test(value)?String(value):null;
const cut=(text:string,limit:number)=>({text:text.slice(0,limit),...(text.length>limit?{truncated:true}:{})});
/** A box record's text, then its file texts, within one budget. The first text that passes it ends with a
 *  note of how much was cut, the note counting toward the budget, and later texts are left empty. */
function boxTexts(texts:string[]):{text:string;truncated?:true}[] {
  const total=texts.reduce((sum,text)=>sum+text.length,0),note=(count:number)=>'\n[… '+count.toLocaleString('en-US')+' more characters cut from this copy]';
  if(total<=BOX_RECORD_TEXT)return texts.map(text=>({text}));
  let left=BOX_RECORD_TEXT-note(total).length;
  const kept=texts.map(text=>{
    // Never half of a character that takes two.
    let keep=Math.min(text.length,left);if(keep<text.length&&/[\uD800-\uDBFF]/.test(text[keep-1]??''))keep--;
    left-=keep;return text.slice(0,keep);
  });
  const first=kept.findIndex((text,i)=>text.length<texts[i]!.length),gone=total-kept.reduce((sum,text)=>sum+text.length,0);
  return kept.map((text,i)=>text.length<texts[i]!.length?{text:i===first?text+note(gone):text,truncated:true}:{text});
}

/** What a stored record is in a conversation; null for updates that are not part of it, such as button presses. */
export function pageEntry(kind:string,payload:unknown):PageEntry|null {
  const value=object(payload);
  if(kind.endsWith('_delivered_message'))return 'assistant';
  if(kind==='browser_input')return 'message';
  if(kind==='telegram_desktop_message')return 'message';
  if(kind.startsWith('telegram_desktop_'))return 'service';
  if(!isChatKind(kind))return null;
  if(value.message||value.channel_post)return 'message';
  if(value.edited_message||value.edited_channel_post)return 'edit';
  if(value.message_reaction||value.message_reaction_count)return 'reaction';
  return null;
}

/** Reactions an exported message carries, as counts with the names Telegram listed (`named`), else as counts alone. */
function exportedReactions(message:Record<string,any>,named:boolean) {
  if(!Array.isArray(message.reactions))return undefined;
  return message.reactions.slice(0,20).map((item:unknown)=>{
    const reaction=object(item),recent=Array.isArray(reaction.recent)?reaction.recent:[];
    const by=recent.map(entry=>object(entry).from).filter((name:unknown):name is string=>typeof name==='string'&&name.length>0).slice(0,10);
    return {reaction:reaction.type==='emoji'&&typeof reaction.emoji==='string'?reaction.emoji.slice(0,16):'custom',
      count:Number.isSafeInteger(reaction.count)?reaction.count:by.length,...(by.length&&named?{by}:{})};
  });
}

/** One record in the compact form the agent pages through. Reply and topic ids are Telegram message ids; an exported
 *  reply into another chat has none, since its id names that chat's message (repliesElsewhere). A sender is named by
 *  the name or username Telegram showed, else as "a person", never by an id (ADR-0261). A Telegram Desktop export wrote
 *  the names the exporting account saw, which for a saved contact is the name the owner gave them, so its sender and
 *  the people it lists on reactions are named only for the owner (`exportNames`); anyone else reads "a person".
 *  `whole`, for a sealed job box's copy, keeps every file and cuts texts only past one record's budget. */
export function pageItem(input:{id:string;kind:string;at:Date;payload:unknown;text:string;files?:{kind:string;text:string}[]},whole=false,exportNames=true) {
  const entry=pageEntry(input.kind,input.payload)!,value=object(input.payload);
  const message=object(value.message??value.edited_message??value.channel_post??value.edited_channel_post);
  const exported=input.kind.startsWith('telegram_desktop_');
  const reaction=entry==='reaction'?reactionPreview(input.kind,input.payload):null;
  const found=entry==='assistant'||entry==='reaction'?null:messageSender(input.kind,input.payload);
  const sender=found&&exported&&!exportNames?{name:null,username:null}:found;
  const reply=exported?repliesElsewhere(message)?null:identifier(message.reply_to_message_id):identifier(object(message.reply_to_message).message_id);
  const topic=exported?identifier(value.topic_id):message.is_topic_message?identifier(message.message_thread_id):null;
  const id=identifier(exported?message.id:message.message_id);
  const reactions=exported?exportedReactions(message,exportNames):undefined;
  const types=sourceContentTypes(input.kind,input.payload).filter(type=>type!=='reaction');
  const files=whole?input.files??[]:input.files?.slice(0,5)??[];
  const [text,...texts]:{text:string;truncated?:boolean}[]=whole?boxTexts([input.text,...files.map(file=>file.text)]):[cut(input.text,PAGE_TEXT),...files.map(file=>cut(file.text,FILE_TEXT))];
  return {source:'nocheh:event:'+input.id,at:input.at.toISOString(),type:entry,
    ...(id?{message_id:id}:{}),...(reply?{reply_to:reply}:{}),...(topic?{topic}:{}),
    ...(sender?{from:sender.name??(sender.username?'@'+sender.username:'a person')}:{}),
    ...(reaction?{reaction:{change:reaction.change,by:reaction.actor,message_id:reaction.target}}:{}),
    ...(input.text?text:{}),...(types.length?{content:types}:{}),
    ...(reactions?.length?{reactions}:{}),
    ...(files.length?{files:files.map((file,i)=>({kind:file.kind,...texts[i]!}))}:{})};
}

/** A page boundary is the last record's time, in microseconds, and its id, so a page never repeats or skips one. */
export function cursor(value:string):{micros:string;id:string}|null {
  if(!value)return null;
  const match=value.match(/^(\d{1,18})-([a-f0-9]{64})$/);
  if(!match)throw new HttpError(400,'invalid_cursor');
  return {micros:match[1]!,id:match[2]!};
}

/** A day (2026-10-01) or a moment with its zone; a day for `to` includes that whole day. */
export function pageDate(value:string,end=false):Date|null {
  if(!value)return null;
  if(/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day=new Date(value+'T00:00:00Z');if(Number.isNaN(day.getTime()))throw new HttpError(400,'invalid_date');
    return end?new Date(day.getTime()+86400000):day;
  }
  const moment=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)?new Date(value):null;
  if(!moment||Number.isNaN(moment.getTime()))throw new HttpError(400,'invalid_date');
  return moment;
}
