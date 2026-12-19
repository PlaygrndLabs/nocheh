import {test} from 'node:test';
import assert from 'node:assert/strict';
import {SEARCHED_CHARACTERS,searchText} from '../src/stores/search-words.js';

test('search words add the parts of a dot- or slash-joined word, stop at 150,000 characters and read a long run once (ADR-0425)', () => {
  assert.equal(searchText('See IMG_2041.HEIC and q3-budget.xlsx (docs/plan.md). The end.\0'),
    'See IMG_2041.HEIC and q3-budget.xlsx (docs/plan.md). The end.\nIMG 2041 HEIC q3 budget xlsx docs plan md');
  assert.equal(searchText('Plain words, a sentence end. And v2'),'Plain words, a sentence end. And v2','nothing joined, nothing added');
  assert.equal(searchText('😀'.repeat(SEARCHED_CHARACTERS+5)),'😀'.repeat(SEARCHED_CHARACTERS),'counted in characters');
  const started=performance.now();
  for(const text of ['x'.repeat(1000000),'a.'.repeat(500000),'ab/'.repeat(300000)])assert.equal([...searchText(text)].length,SEARCHED_CHARACTERS);
  assert.ok(performance.now()-started<2000,'a long text without spaces is read once');
});
