import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MESSAGE_LIMIT,chunks,whatsappText} from '../src/whatsapp/format.js';

test('Markdown becomes WhatsApp\'s own marks, and nothing else changes',()=>{
  assert.equal(whatsappText('**bold** and ***both***'),'*bold* and *_both_*');
  assert.equal(whatsappText('__init__.py'),'__init__.py','a dunder name is not bold');
  assert.equal(whatsappText('*italic* and _italic_'),'_italic_ and _italic_');
  assert.equal(whatsappText('~~gone~~'),'~gone~');
  assert.equal(whatsappText('run `npm test` now'),'run ```npm test``` now');
  assert.equal(whatsappText('## A **Heading**'),'*A Heading*');
  assert.equal(whatsappText('see [the docs](https://example.com/a_(b)) here'),'see the docs (https://example.com/a_(b)) here');
  assert.equal(whatsappText('[https://example.com](https://example.com)'),'https://example.com');
  assert.equal(whatsappText('**[docs](https://example.com)**'),'*docs (https://example.com)*','a link inside bold');
  // What only looks like Markdown stays as written.
  assert.equal(whatsappText('snake_case_name and 2*3*4 and a * b'),'snake_case_name and 2*3*4 and a * b');
  assert.equal(whatsappText('* one\n* two'),'- one\n- two','a list marker is never read as italics');
  assert.equal(whatsappText(''),'');
});

test('code is set aside and never changed',()=>{
  assert.equal(whatsappText('Here:\n```python\nx = **y** *z*\n```\ndone'),'Here:\n```x = **y** *z*```\ndone');
  assert.equal(whatsappText('`**not bold**`'),'```**not bold**```');
});

test('a table becomes a bold heading and bullet lines per row',()=>{
  const table='| Name | Age |\n|---|---|\n| Ann | 30 |\n| Bob | 41 |';
  assert.equal(whatsappText(table),'*Ann*\n• Age: 30\n\n*Bob*\n• Age: 41');
  // Inside code a table is left alone.
  assert.equal(whatsappText('```\n| a | b |\n|---|---|\n```'),'```| a | b |\n|---|---|```');
});

test('a long reply splits after a paragraph, then a line, then a space, each part within the limit',()=>{
  const paragraph='word '.repeat(500).trim();
  const parts=chunks([paragraph,paragraph,paragraph].join('\n\n'));
  assert.equal(parts.length,3);
  for(const part of parts)assert.ok(part.length<=MESSAGE_LIMIT);
  assert.deepEqual(parts,[paragraph,paragraph,paragraph],'cut at the blank lines, no stray whitespace');
  const lines=chunks(Array.from({length:30},(_,i)=>`line ${i} `+'x'.repeat(20)).join('\n'),200);
  assert.ok(lines.every(part=>part.length<=200&&!part.startsWith('\n')));
  assert.equal(lines.join('\n'),Array.from({length:30},(_,i)=>`line ${i} `+'x'.repeat(20)).join('\n'));
  assert.deepEqual(chunks('   '),[],'nothing to send');
  assert.deepEqual(chunks('short'),['short']);
});

test('a cut never splits an emoji or leaves a monospace block open',()=>{
  const emoji='\u{1F600}'.repeat(3000);
  const parts=chunks(emoji);
  assert.equal(parts.join(''),emoji);
  for(const part of parts) {
    assert.ok(part.length<=MESSAGE_LIMIT);
    assert.doesNotMatch(part,/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  }
  const code='```'+Array.from({length:400},(_,i)=>`row ${i}`).join('\n')+'```';
  const blocks=chunks(code,500);
  assert.ok(blocks.length>1);
  for(const block of blocks) {
    assert.ok(block.length<=500);
    assert.equal((block.match(/```/g)??[]).length%2,0,'each part opens and closes its block');
  }
});
