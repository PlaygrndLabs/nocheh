import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isQuote,joined,placed,quoteOf,quotes,saying,withoutQuotes,type Now,type Quote} from '../src/stores/task-words.js';

// ADR-0530: a task keeps where the words that tell its work stand, and reads them from their message each time.
const [first,second,third]=['a','b','c'].map(letter=>letter.repeat(64)) as [string,string,string];
const words='The gate sign is worn. Please paint it again before Monday.';
const paint=quoteOf(first,words,'paint it again'),worn=quoteOf(first,words,'The gate sign is worn');

test('quoted words are found where their message has them now',()=>{
  assert.deepEqual([paint.event,words.slice(paint.from,paint.to)],[first,'paint it again']);
  // Words that do not stand there as they are stand for the whole message.
  assert.deepEqual(quoteOf(first,words,'repaint it'),{event:first});
  assert.deepEqual(placed(words,{event:first}),{from:0,to:words.length});
  // An edit moved them, or took them out.
  const moved=placed('Hi all. '+words,paint)!;
  assert.equal(('Hi all. '+words).slice(moved.from,moved.to),'paint it again');
  assert.equal(placed('The gate sign is worn.',paint),null);
  // They read in the order that the message has them, with a mark where it says more between them.
  assert.equal(saying(words,[paint,worn]),'The gate sign is worn … paint it again');
  assert.equal(saying('The gate sign is worn.',[paint,worn]),'The gate sign is worn');
  assert.equal(saying('Never mind.',[paint,worn]),null);
});

test('more words join the ones that a task has, each part of a message once',()=>{
  const at=(object:string,words:string):Now=>({object,words}),now=new Map([[first,at('sign',words)],[second,at('lamp','We need a lamp there too.')]]);
  const says=(all:readonly Quote[],now:ReadonlyMap<string,Now>)=>all.map(quote=>saying(now.get(quote.event)!.words,[quote]));
  const lamp=quoteOf(second,'We need a lamp there too.','a lamp there'),held=[worn,lamp];
  assert.deepEqual(joined(held,[worn],now),held,'the same words again bring nothing');
  assert.deepEqual(says(joined(held,[paint],now),now),['The gate sign is worn','a lamp there','paint it again']);
  // Words that overlap become one, where the earlier ones stood; and a whole message holds all of its parts.
  assert.deepEqual(says(joined(held,[quoteOf(first,words,'sign is worn. Please paint it')],now),now),['The gate sign is worn. Please paint it','a lamp there']);
  assert.deepEqual(joined([worn,lamp,paint],[{event:first}],now),[{event:first},lamp]);
  assert.deepEqual(joined([{event:first},lamp],[paint],now),[{event:first},lamp]);
  // A later version of the message is that message still: words it no longer has make room for the ones a read brings from it.
  const edited='The gate sign is worn. Please take it down.',later=new Map([[first,at('sign',edited)],[third,at('sign',edited)],[second,now.get(second)!]]);
  assert.deepEqual(says(joined([worn,paint,lamp],[quoteOf(third,edited,'take it down')],later),later),['The gate sign is worn','take it down','a lamp there']);
  // One of a message that cannot be read now stays as it is, for when it can.
  assert.deepEqual(joined([paint],[lamp],new Map([[second,now.get(second)!]])),[paint,lamp]);
  // Of very many the first stays, where the work began, and the newest.
  const many=Array.from({length:15},(_,place):Quote=>({event:String(place).padStart(64,'0')}));
  assert.deepEqual(joined(many.slice(0,12),many.slice(12),new Map()),[many[0],...many.slice(4)]);
});

test('quotes are taken only in their shape, and those of a removed message go from whatever holds them',()=>{
  assert.deepEqual(quotes([paint,{event:second}]),[paint,{event:second}]);
  for(const bad of ['paint it again',null,[{...paint,event:'chat.3'}],[{...paint,to:paint.from}],[{...paint,from:-1}],[{...paint,to:4001}],[{...paint,hash:'paint'}],[{event:first,from:4,to:9}],[{...paint,says:'paint it again'}],
    Array(13).fill({event:first})])assert.throws(()=>quotes(bad),{status:400,code:'invalid_task_words'},JSON.stringify(bad));
  assert.equal(isQuote({in:'chat.3',says:'paint it again'}),false);
  const kept={applied:[{task:'t',fields:{title:'Paint the sign',said:[paint,{event:second}]}}],before:{said:[worn],notes:null}};
  assert.deepEqual(withoutQuotes(kept,[first]),{applied:[{task:'t',fields:{title:'Paint the sign',said:[{event:second}]}}],before:{said:[],notes:null}});
});
