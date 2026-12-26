import {canonical,digest} from '../archive.js';
import {HttpError} from '../http.js';

/** Where words that tell a task's work stand (ADR-0530): in the message of `event`, `from` one character of its words `to` another, with a
 *  digest of them; without a place, the whole message. The words themselves are not kept with the task, so they are always read as the
 *  message has them now, and nothing of a removed one stays. */
export type Quote={event:string;from?:number;to?:number;hash?:string};
/** Words that a read copied out of its question: `in` is the path of the entry they stand in, such as "chat.3" (task_words.py). */
export type Copy={in:string;says:string};
/** The words of a message as they are now, and which message it is, whatever version an event is of. */
export type Now={object:string;words:string};

/** A task keeps at most this many: the first, where it began, and the newest. */
const QUOTES=12;
/** At most this many characters of a message are looked through. */
export const MESSAGE_TEXT=4000;
const hashOf=(words:string)=>digest(words).slice(0,16);

export const isCopy=(value:any):value is Copy=>typeof value?.in==='string'&&typeof value.says==='string'&&!!value.says.trim();
export function isQuote(value:any):value is Quote {
  if(!value||typeof value!=='object'||typeof value.event!=='string'||!/^[a-f0-9]{64}$/.test(value.event)||Object.keys(value).some(key=>!['event','from','to','hash'].includes(key)))return false;
  const {from,to,hash}=value;
  return from===undefined?to===undefined&&hash===undefined
    :Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from>=0&&to>from&&to<=MESSAGE_TEXT&&typeof hash==='string'&&/^[a-f0-9]{16}$/.test(hash);
}
/** What is left of anything kept that holds quotes, once the ones of these messages are taken out. */
export const withoutQuotes=(value:unknown,events:readonly string[]):unknown=>Array.isArray(value)?value.filter(one=>!isQuote(one)||!events.includes(one.event)).map(one=>withoutQuotes(one,events))
  :value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,one])=>[key,withoutQuotes(one,events)])):value;
/** A task's quotes as a request gives them. */
export function quotes(value:unknown):Quote[] {
  if(!Array.isArray(value)||value.length>QUOTES||!value.every(isQuote))throw new HttpError(400,'invalid_task_words');
  return value;
}

const at=(event:string,words:string,from:number,to:number):Quote=>({event,from,to,hash:hashOf(words.slice(from,to))});
/** The place of the words `says` in the message of `event`, whose words are `words`; the whole message when they do not stand there as
 *  they are. */
export function quoteOf(event:string,words:string,says:string):Quote {
  const from=words.indexOf(says);
  return from<0?{event}:at(event,words,from,from+says.length);
}
/** Where a quote stands in the message's words as they are now, also when an edit moved it; null when an edit took it out. */
export function placed(words:string,{from,to,hash}:Quote):{from:number;to:number}|null {
  if(from===undefined)return {from:0,to:words.length};
  const long=to!-from,last=words.length-long,same=(place:number)=>place<=last&&hashOf(words.slice(place,place+long))===hash;
  if(same(from))return {from,to:to!};
  for(let place=0;place<=last;place++)if(same(place))return {from:place,to:place+long};
  return null;
}
/** The words of one message that these quotes stand for, in the order the message has them; null when an edit took all of them out. */
export function saying(words:string,held:readonly Quote[]):string|null {
  const places=held.flatMap(quote=>placed(words,quote)??[]).sort((a,b)=>a.from-b.from);
  return places.length?places.map(({from,to})=>words.slice(from,to)).join(' … '):null;
}
/** The quotes a task has, `held`, with the ones a read brings it. In one message those that overlap become one, and a held one whose words
 *  an edit took out makes room for the new ones; one of a message that cannot be read `now` stays as it is. */
export function joined(held:readonly Quote[],brought:readonly Quote[],now:ReadonlyMap<string,Now>):Quote[] {
  let all=[...held];
  for(const quote of brought) {
    const message=now.get(quote.event),own=message&&placed(message.words,quote);
    if(!own){all.push(quote);continue;}
    let {from,to}=own,whole=quote.from===undefined,place=all.length;
    const rest=all.filter((other,index)=>{
      if(now.get(other.event)?.object!==message.object)return true;
      const old=placed(message.words,other);
      if(old&&(old.from>=to||old.to<=from))return true;
      if(old){from=Math.min(from,old.from);to=Math.max(to,old.to);whole||=other.from===undefined;}
      place=Math.min(place,index);
      return false;
    });
    rest.splice(place,0,whole?{event:quote.event}:at(quote.event,message.words,from,to));
    all=rest;
  }
  if(all.length>QUOTES)all=[all[0]!,...all.slice(1-QUOTES)];
  return canonical(all)===canonical(held)?[...held]:all;
}
