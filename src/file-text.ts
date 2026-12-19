/**
 * How much of a file's text a model call takes at once (ADR-0420). A file's text is read whole when it arrives, up to a
 * million characters, and archived whole; a reply turn and learning take only its start, so a long file never makes a
 * request too large to send, slow or costly. The agent reads on with mcp__nocheh__archive_read and from.
 */
export const FILE_TEXT_AT_ONCE=50000;

/** How many characters a text has, counted as the agent's tools count them: an emoji is one. */
export function characters(text:string):number {
  return text.length-(text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length??0);
}

/** The first `count` characters of a text, never splitting an emoji in two. */
export function firstCharacters(text:string,count:number):string {
  if(count<=0)return '';
  if(text.length<=count)return text;
  let seen=0,index=0;
  while(index<text.length&&seen<count) {
    const unit=text.charCodeAt(index);
    index+=unit>=0xD800&&unit<=0xDBFF&&(text.charCodeAt(index+1)&0xFC00)===0xDC00?2:1;seen++;
  }
  return text.slice(0,index);
}

const number=(value:number)=>value.toLocaleString('en-US');

/** A file's text cut to its first `shown` characters, ending with a line that says how much is here and, given `readOn`,
 *  how to read the rest from where it stops. */
function cutShort(text:string,shown:number,readOn?:(from:number)=>string):string {
  const total=characters(text),kept=firstCharacters(text,shown);
  const where=shown?`Only the first ${number(shown)} of this file's ${number(total)} characters are here.`:`This file's ${number(total)} characters are not here.`;
  return kept+(shown?'\n\n':'')+'['+where+(readOn?' '+readOn(shown):'')+']';
}

/**
 * The texts of a turn's files within one budget: a short one whole, and what is left shared evenly by the long ones, so
 * a long file never crowds out a short one. A text cut short says so, and how to read on from where it stops.
 */
export function shareFileText(texts:readonly (string|null)[],readOn?:(index:number,from:number)=>string,budget=FILE_TEXT_AT_ONCE):(string|null)[] {
  const lengths=texts.map(text=>text===null?0:characters(text)),shown=lengths.map(()=>0);
  const order=texts.flatMap((text,index)=>text===null?[]:[index]).sort((a,b)=>lengths[a]!-lengths[b]!);
  let left=budget,waiting=order.length;
  for(const index of order){shown[index]=Math.min(lengths[index]!,Math.floor(left/waiting));left-=shown[index]!;waiting--;}
  return texts.map((text,index)=>text===null||shown[index]===lengths[index]?text:cutShort(text,shown[index]!,readOn&&(from=>readOn(index,from))));
}

/** Files' texts within one budget, taken in order: what learning reads, the message's own files first. */
export class FileTextBudget {
  constructor(private left=FILE_TEXT_AT_ONCE) {}
  take(text:string):string {
    const total=characters(text);
    if(total<=this.left){this.left-=total;return text;}
    const shown=this.left;this.left=0;return cutShort(text,shown);
  }
}
