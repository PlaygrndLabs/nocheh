/*
 * The agent writes Markdown; WhatsApp reads its own few marks: *bold*, _italic_, ~strike~ and ```monospace```. A reply is
 * turned into those here, and split into messages WhatsApp takes whole. Nothing is escaped (WhatsApp has no escapes), so
 * only Markdown the agent clearly meant is changed and every other character goes as written.
 */

/** A message's length limit, in UTF-16 units as a JS string counts them. WhatsApp takes far more, but a long wall of text
 * reads badly on a phone, and this keeps a reply in the few messages the Telegram door would send. */
export const MESSAGE_LIMIT=4000;

const TABLE_SEPARATOR=/^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
const cells=(row:string)=>row.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());

/** A pipe table as a bold heading and bullet lines per row, as the Telegram door renders one (services/telegram/
 * formatting.py): a phone has no room for columns. */
function tableBlock(lines:string[]):string {
  const headers=lines.length>=3?cells(lines[0]!):[];
  if(headers.length<2)return lines.join('\n');
  const labelled=cells(lines[2]!).length===headers.length+1;
  return lines.slice(2).map((row,index)=>{
    const values=cells(row);
    const heading=labelled?values[0]||`Row ${index+1}`:values.find(Boolean)??`Row ${index+1}`;
    const data=[...(labelled?values.slice(1):values),...headers.map(()=>'')].slice(0,headers.length);
    const bullets=headers.map((header,column)=>[header,data[column]!] as const).filter(([,value])=>labelled||value!==heading)
      .map(([header,value])=>`• ${header}: ${value}`);
    return [`**${heading}**`,...bullets].join('\n');
  }).join('\n\n');
}

export function tablesToBullets(text:string):string {
  if(!text.includes('|')||!text.includes('-'))return text;
  const lines=text.split('\n'),out:string[]=[];
  let fenced=false;
  for(let i=0;i<lines.length;) {
    const line=lines[i]!,fence=line.trimStart().startsWith('```');
    if(fence)fenced=!fenced;
    if(!fenced&&!fence&&line.includes('|')&&i+1<lines.length&&TABLE_SEPARATOR.test(lines[i+1]!)) {
      let j=i+2;
      while(j<lines.length&&lines[j]!.includes('|'))j++;
      out.push(tableBlock(lines.slice(i,j)));
      i=j;
    } else {out.push(line);i++;}
  }
  return out.join('\n');
}

/** Markdown as WhatsApp shows it. Code is set aside first and never changed. */
export function whatsappText(markdown:string):string {
  if(!markdown)return markdown;
  const held:string[]=[];
  // A private-use character: the agent's text never needs one, and a stray one only shows as itself.
  const hold=(value:string)=>`${held.push(value)-1}`;
  let text=tablesToBullets(markdown.replace(/\r\n/g,'\n'));
  // A fenced block, its opening fence ending its line (prose may lead in), the closing one on a line of its own. WhatsApp
  // has no language tag, so it is dropped.
  text=text.replace(/^((?:(?!```)[^\n])*)```[^`\n]*\n([\s\S]*?)^[ \t]*```[ \t]*$/gm,(_,lead:string,body:string)=>lead+hold('```'+body.replace(/\n$/,'')+'```'));
  text=text.replace(/`([^`\n]+)`/g,(_,code:string)=>hold('```'+code+'```'));
  // A link shows its address after its words, so the reader sees where it goes; WhatsApp links a bare address itself.
  text=text.replace(/\[([^\]\n]+)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g,(_,label:string,url:string)=>hold(label===url||!url?label:`${label} (${url})`));
  text=text.replace(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm,(_,heading:string)=>hold(`*${heading.replace(/\*\*(.+?)\*\*/g,'$1')}*`));
  // A list's "* " or "+ " marker is WhatsApp's "- ", so a later star never reads as the start of italics.
  text=text.replace(/^([ \t]*)[*+][ \t]+/gm,'$1- ');
  text=text.replace(/\*\*\*(?=\S)([^\n]*?\S)\*\*\*/g,(_,both:string)=>hold(`*_${both}_*`));
  // Only ** is bold: __ is as often a name in code (__init__) as emphasis.
  text=text.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g,(_,bold:string)=>hold(`*${bold}*`));
  text=text.replace(/~~(?=\S)([^\n]*?\S)~~/g,(_,strike:string)=>hold(`~${strike}~`));
  // Word-bounded, so 2*3*4 and file_name_here stay as written.
  text=text.replace(/(?<![\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g,(_,italic:string)=>hold(`_${italic}_`));
  // Restored last held first: a later hold may wrap an earlier one, such as a link inside bold.
  for(let index=held.length-1;index>=0;index--)text=text.replace(`${index}`,()=>held[index]!);
  return text;
}

/** Where a too-long text is cut: after a paragraph, else a line, else a space, in the later half; else at the limit, never
 * inside a surrogate pair. */
function cutAt(text:string,limit:number):number {
  const region=text.slice(0,limit);
  for(const mark of ['\n\n','\n',' ']) {
    const at=region.lastIndexOf(mark);
    if(at>=limit/2)return at;
  }
  const code=text.charCodeAt(limit-1);
  return code>=0xd800&&code<=0xdbff?limit-1:limit;
}

/** A WhatsApp text as messages of at most `limit` UTF-16 units. A monospace block cut in two is closed at the end of one
 * message and opened again in the next, so each reads on its own. */
export function chunks(text:string,limit=MESSAGE_LIMIT):string[] {
  if(!text.trim())return [];
  if(text.length<=limit)return [text];
  const FENCE='```',out:string[]=[];
  let rest=text,open=false;
  // Room for a closing and a reopening fence, so a cut block still fits.
  const body=Math.max(1,limit-2*(FENCE.length+1));
  while(rest) {
    const prefix=open?FENCE:'';
    if(prefix.length+rest.length<=limit) {out.push(prefix+rest);break;}
    const at=Math.max(1,cutAt(rest,body));
    const piece=rest.slice(0,at).replace(/\s+$/,'');
    rest=rest.slice(at).replace(/^\n+/,'').replace(/^ +/,'');
    // Each ``` toggles monospace; an odd count leaves this piece inside a block.
    const fences=(piece.match(/```/g)??[]).length;
    const inside:boolean=open!==(fences%2===1);
    if(piece)out.push(prefix+piece+(inside?FENCE:''));
    open=inside;
  }
  return out.filter(chunk=>chunk.trim());
}

/** Utf-16 length, the unit WhatsApp and Telegram count. A JS string already counts it; named for the reader. */
export const utf16Length=(text:string)=>text.length;
