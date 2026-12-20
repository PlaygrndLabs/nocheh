/**
 * Archive search's words. Every query word must match a word of the message, and Persian and Arabic text spells one word
 * in more than one way: with or without short-vowel and hamza marks ("جلسهٔ" is "جلسه"), with Arabic ي or ك for Persian
 * ی or ک, and with Persian, Arabic or Latin digits. Both sides are folded the same way before PostgreSQL's simple parser
 * splits them, so those spellings find each other: the marks and the kashida are dropped, and the letters and digits are
 * mapped. The maddah mark stays, since آ and ا are different letters. The indexes are built on the same expression, so a
 * search still uses them.
 */
import {characters,firstCharacters} from '../file-text.js';

const MAPPED:readonly (readonly [string,string])[]=[
  ['ي','ی'],['ى','ی'],['ك','ک'],['ۀ','ه'],
  ...Array.from({length:10},(_,digit)=>[String.fromCharCode(0x06F0+digit),String(digit)] as const),
  ...Array.from({length:10},(_,digit)=>[String.fromCharCode(0x0660+digit),String(digit)] as const),
];
/** The Arabic marks U+064B..U+065F except the maddah (U+0653), the superscript alef and the kashida. */
const DROPPED=[...Array.from({length:0x0660-0x064B},(_,step)=>0x064B+step).filter(code=>code!==0x0653),0x0670,0x0640].map(code=>String.fromCharCode(code));
const FROM=MAPPED.map(([from])=>from).join('')+DROPPED.join(''),TO=MAPPED.map(([,to])=>to).join('');

/** A text expression folded for search. `value` is SQL: a column or a parameter. */
const folded=(value:string)=>`translate(${value},'${FROM}','${TO}')`;
/** A text's search words: the indexed expression for a column, and for a text parameter. */
export const lexical=(value:string)=>`to_tsvector('simple',${folded(value)})`;
/** A query's words, every one required, as plainto_tsquery makes them. */
export const lexicalQuery=(value:string)=>`plainto_tsquery('simple',${folded(value)})`;
/** A query's words, any one enough: for a first pass whose hits get the every-word check after. */
export const lexicalAnyQuery=(value:string)=>`replace(${lexicalQuery(value)}::text,' & ',' | ')::tsquery`;
const FOLD=new Map<string,string>([...MAPPED,...DROPPED.map(mark=>[mark,''] as const)]);
/** A text folded the same way in code, for comparing two spellings outside SQL. */
export const foldText=(text:string)=>[...text].map(char=>FOLD.get(char)??char).join('');
/** The most characters of a text that its search words are made from (ADR-0425). PostgreSQL refuses search words that
 *  take over 1 MB, which a long file of mostly different words, such as a log or a list of ids, reaches: its text could
 *  not be saved and its message's reply would wait. One word takes at most about 6 bytes for each character it uses, so
 *  150,000 characters stay under that; the agent still reads and finds in the whole text with archive_read. */
export const SEARCHED_CHARACTERS=150000;
/** A longer text is searched by this many of its first characters as written, then by each further word once. */
const SEARCHED_AS_WRITTEN=100000;
/** A word PostgreSQL's parser keeps as one because a dot or a slash joins its parts: a file name (IMG_2041.HEIC,
 *  q3-budget.xlsx), a path, an address or a version number. Each test looks at three characters, so a long text without
 *  spaces is read once, never again from each of its characters. */
const JOINED=/[\p{L}\p{N}][./][\p{L}\p{N}]/u;
const WORD_CHARACTER=/[\p{L}\p{N}]/u;
const wordCharacter=(text:string,index:number)=>WORD_CHARACTER.test(String.fromCodePoint(text.codePointAt(index)!));
/** A word without the marks around it, in lower case, as the parser reads "(Harrow)," once: one test per character. */
function bare(word:string):string {
  let start=0,end=word.length;
  while(start<end&&!wordCharacter(word,start))start+=word.codePointAt(start)!>0xFFFF?2:1;
  while(end>start) {
    const size=end-2>=start&&(word.charCodeAt(end-1)&0xFC00)===0xDC00?2:1;
    if(wordCharacter(word,end-size))break;
    end-=size;
  }
  return word.slice(start,end).toLowerCase();
}
/** A text longer than SEARCHED_CHARACTERS: its first SEARCHED_AS_WRITTEN characters as written, then every word of the rest
 *  not seen before, once, in order, each that still fits. A long report is found by a word deep in it; a file of mostly
 *  different words, such as a log, only by the words that fit. */
function longText(text:string):string {
  const start=firstCharacters(text,SEARCHED_AS_WRITTEN),seen=new Set(start.split(/\s+/).map(bare)),added:string[]=[];
  let room=SEARCHED_CHARACTERS-characters(start);
  for(const word of text.slice(start.length).split(/\s+/)) {
    const kept=bare(word);
    if(!kept||seen.has(kept))continue;
    const size=characters(kept)+1;
    if(size>room)continue;
    seen.add(kept);added.push(kept);room-=size;
  }
  return added.length?start+'\n'+added.join(' '):start;
}
/** The text a row's search words are made from, without NUL characters: the whole text up to SEARCHED_CHARACTERS, a longer
 *  one as longText keeps it, with the parts of every joined word added once on their own, so a file is found by any
 *  word of its name (ADR-0425). */
export function searchText(text:string):string {
  const clean=text.replaceAll('\0',''),kept=characters(clean)<=SEARCHED_CHARACTERS?clean:longText(clean),parts=new Set<string>();
  for(const word of kept.split(/\s+/))if(JOINED.test(word))for(const part of word.split(/[^\p{L}\p{N}]+/u))if(part)parts.add(part);
  return parts.size?firstCharacters(kept+'\n'+[...parts].join(' '),SEARCHED_CHARACTERS):kept;
}
