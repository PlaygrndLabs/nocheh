/**
 * Archive search's words. Every query word must match a word of the message, and Persian and Arabic text spells one word
 * in more than one way: with or without short-vowel and hamza marks ("جلسهٔ" is "جلسه"), with Arabic ي or ك for Persian
 * ی or ک, and with Persian, Arabic or Latin digits. Both sides are folded the same way before PostgreSQL's simple parser
 * splits them, so those spellings find each other: the marks and the kashida are dropped, and the letters and digits are
 * mapped. The maddah mark stays, since آ and ا are different letters. The indexes are built on the same expression, so a
 * search still uses them.
 */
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
