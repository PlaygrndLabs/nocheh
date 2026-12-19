import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FILE_TEXT_AT_ONCE,FileTextBudget,characters,firstCharacters,shareFileText} from '../src/file-text.js';

test('a turn takes a long file\'s start and says how to read on, and a long file never crowds out a short one (ADR-0420)',()=>{
  const short='Agenda: plan the trip.',long='x'.repeat(70000),other='y'.repeat(30000);
  const readOn=(index:number,from:number)=>`Read on with file ${index} from=${from}.`;
  assert.deepEqual(shareFileText([short,null],readOn),[short,null],'texts within the budget stay as they are');
  const [first,second,third]=shareFileText([long,short,other],readOn);
  assert.equal(second,short,'the short file is whole');
  const share=Math.floor((FILE_TEXT_AT_ONCE-characters(short))/2);
  assert.equal(first,'x'.repeat(share)+`\n\n[Only the first ${share.toLocaleString('en-US')} of this file's 70,000 characters are here. Read on with file 0 from=${share}.]`);
  assert.ok(third!.startsWith('y'.repeat(share)+'\n\n[Only the first '),'what is left is shared evenly by the long ones');
  assert.ok(characters(first!)+characters(second!)+characters(third!)<FILE_TEXT_AT_ONCE+400,'the turn stays within the budget, its notes aside');
  const [none]=shareFileText([long],readOn,0);
  assert.equal(none,'[This file\'s 70,000 characters are not here. Read on with file 0 from=0.]');
});

test('a cut never splits an emoji, and learning takes files in order within one budget (ADR-0420)',()=>{
  const emoji='😃'.repeat(10);
  assert.equal(characters(emoji),10);assert.equal(firstCharacters(emoji,3),'😃😃😃');
  assert.equal(shareFileText([emoji],undefined,4)[0],'😃😃😃😃\n\n[Only the first 4 of this file\'s 10 characters are here.]');
  const budget=new FileTextBudget(10);
  assert.equal(budget.take('abc'),'abc');
  assert.equal(budget.take('d'.repeat(20)),'d'.repeat(7)+'\n\n[Only the first 7 of this file\'s 20 characters are here.]');
  assert.equal(budget.take('efg'),'[This file\'s 3 characters are not here.]','a file after the budget is spent gets its length only');
});
