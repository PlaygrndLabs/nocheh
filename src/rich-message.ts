/**
 * The words of a Telegram message with headings, lists or tables, a rich message, which has no text of its own (ADR-0514).
 * They stand in blocks, which a bot receives as the Bot API's `rich_message` and an export of Telegram Desktop writes under
 * partly other names. Both are read by the fields that hold words, not by the kinds of block, so a message says the same
 * whichever way it came in, and a kind Telegram adds later keeps its words too.
 */
const record=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const list=(value:unknown):unknown[]=>Array.isArray(value)?value:[];

/** The words of a rich text: a string, several in a row, or one inside a format. A custom emoji goes by the plain one it
 *  stands for, and a formula by its source. */
function said(value:unknown):string {
  if(typeof value==='string')return value;
  if(Array.isArray(value))return value.map(said).join('');
  const {text,alternative_text,expression}=record(value);
  return said(text??alternative_text??expression??'');
}
/** What stands before an item of a list: its box, ticked or not, its number in a list that counts, or a dash. */
function mark(kind:unknown,{has_checkbox,is_checked,task_state,value,label}:Record<string,unknown>,place:number):string {
  if(has_checkbox===true||task_state==='checked'||task_state==='unchecked')return is_checked===true||task_state==='checked'?'☑':'☐';
  if(value!==undefined&&typeof label==='string')return label;
  return typeof kind==='string'&&kind!=='bullet'?place+'.':'-';
}
/** What a block says, in the order it is shown: a line for each paragraph, list item and table row in it. */
function lines(block:unknown):string[] {
  const {title,summary,caption,text,expression,kind,items,cells,rows,blocks,credit}=record(block);
  const found=[title,summary,caption,record(caption).credit,text,expression].flatMap(words=>said(words).split('\n'));
  for(const [index,item] of list(items).entries()) {
    const [first,...rest]=lines(item);
    if(first!==undefined)found.push(mark(kind,record(item),index+1)+' '+first,...rest.map(line=>'  '+line));
  }
  for(const row of [...list(cells),...list(rows).map(row=>record(row).cells)]) {
    const words=list(row).map(cell=>said(cell).replace(/\s+/g,' ').trim());
    if(words.some(word=>word))found.push(words.join(' | '));
  }
  return [...found,...list(blocks).flatMap(inner=>lines(inner)),...said(credit).split('\n')].filter(line=>line.trim());
}

/** A message's own words: the `text` it came in with, else what its `payload`, a received update or an exported message,
 *  holds as a rich message. Null when it has none. */
export function messageText(text:unknown,payload:unknown):string|null {
  if(typeof text==='string'&&text.trim())return text;
  const {message,edited_message,channel_post,edited_channel_post}=record(payload);
  return lines(record(message??edited_message??channel_post??edited_channel_post).rich_message).join('\n')||(typeof text==='string'?text:null);
}
/** The own words of a Telegram message as it stands in an update or inside another message: its text, its caption, or what its
 *  rich message says (ADR-0515). Null when it has none. */
export function messageWords(message:unknown):string|null {
  const {text,caption}=record(message);
  return messageText(typeof text==='string'?text:caption,{message});
}
