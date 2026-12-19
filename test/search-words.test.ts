import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SEARCHED_CHARACTERS,searchText} from '../src/stores/search-words.js';

test('search words add the parts of a dot- or slash-joined word, stop at 150,000 characters and read a long run once (ADR-0425)', () => {
  assert.equal(searchText('See IMG_2041.HEIC and q3-budget.xlsx (docs/plan.md). The end.\0'),
    'See IMG_2041.HEIC and q3-budget.xlsx (docs/plan.md). The end.\nIMG 2041 HEIC q3 budget xlsx docs plan md');
  assert.equal(searchText('Plain words, a sentence end. And v2'),'Plain words, a sentence end. And v2','nothing joined, nothing added');
  assert.equal(searchText('😀'.repeat(SEARCHED_CHARACTERS)),'😀'.repeat(SEARCHED_CHARACTERS),'counted in characters');
  const started=performance.now();
  for(const text of ['x'.repeat(1000000),'a.'.repeat(500000),'ab/'.repeat(300000),'.'.repeat(1000000),'😀'.repeat(SEARCHED_CHARACTERS+5)])
    assert.ok([...searchText(text)].length<=SEARCHED_CHARACTERS);
  assert.ok(performance.now()-started<2000,'a long text without spaces is read once');
});

test('a long text is searched by its start as written, then by each later word once, within 150,000 characters (ADR-0425)', () => {
  const routine='Routine notes about seeds, tools and watering.\n'.repeat(12000);
  const report=routine+'The picnic moves to (Lake Harrow), on June 9.\n'+routine+'Budget: $4,200 for greenhouse glass.';
  const words=searchText(report);
  assert.equal(words.slice(0,100000),report.slice(0,100000),'the start as written');
  // "s" is the rest of the word the start cut in two.
  assert.deepEqual(words.slice(100000).split(/\s+/).filter(Boolean),['s','the','picnic','moves','to','lake','harrow','on','june','9','budget','4,200','for','greenhouse','glass'],
    'each later word once, lower case, without the marks around it');
  // A log of different words: as many later words as fit, and no more.
  const log=Array.from({length:20000},(_,line)=>`id-${String(line).padStart(5,'0')}-entry`).join(' ');
  const kept=searchText(log);
  assert.ok([...kept].length<=SEARCHED_CHARACTERS);
  assert.ok(kept.includes('id-08000-entry')&&!kept.includes('id-19999-entry'));
  assert.equal(searchText('😀'.repeat(SEARCHED_CHARACTERS+5)),'😀'.repeat(100000),'a word of no letters adds nothing');
  assert.ok(searchText('a'.repeat(SEARCHED_CHARACTERS)+' 𝐀𝐁 ').endsWith('\n𝐀𝐁'.toLowerCase()),'a letter outside the basic plane is kept whole');
});
