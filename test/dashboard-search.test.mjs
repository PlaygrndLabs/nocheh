import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const load = async entry => {
  const compiled = await build({entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node'});
  return import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const {staticItems, rank, score, chatItems, projectItems} = await load('dashboard/lib/search.ts');
const {resolveRoute, pageIds} = await load('dashboard/lib/routes.ts');
const {pageTabs} = await load('dashboard/lib/page-tabs.ts');

test('the search lists every page and every tab once, each opening without a rewrite', () => {
  const items = staticItems();
  assert.equal(new Set(items.map(item => item.key)).size, items.length, 'no item twice');
  for (const page of pageIds)
    assert.ok(
      items.some(item => item.key === 'page:' + page),
      page,
    );
  for (const [page, tabs] of Object.entries(pageTabs))
    for (const tab of Object.keys(tabs)) {
      const found = items.find(
        item => item.href === (tab === Object.keys(tabs)[0] ? '#' + page : `#${page}?view=${tab}`),
      );
      assert.ok(found, `${page} › ${tab}`);
    }
  for (const item of items) assert.equal(resolveRoute(item.href).hash, null, item.href);
});

test('a setting opens its own tab and names where it is', () => {
  for (const item of staticItems().filter(each => each.group === 'Settings')) {
    assert.ok(item.target, item.title);
    assert.ok(item.detail, item.title);
    const {page} = resolveRoute(item.href);
    const view = new URLSearchParams(item.href.split('?')[1] ?? '').get('view');
    if (page === 'settings') {
      assert.ok(!view || view in pageTabs.settings, item.href);
      assert.equal(item.detail, 'Settings › ' + pageTabs.settings[view ?? 'general'], item.title);
    }
  }
});

test('typed words rank a title that starts with them first, and find words a title leaves out', () => {
  const items = [
    {title: 'Monthly spending limit', keywords: 'budget cost'},
    {title: 'Time limit per job'},
    {title: 'Limit'},
  ];
  assert.deepEqual(
    rank(items, 'limit').map(item => item.title),
    ['Limit', 'Monthly spending limit', 'Time limit per job'],
  );
  assert.deepEqual(
    rank(items, 'budget').map(item => item.title),
    ['Monthly spending limit'],
  );
  assert.deepEqual(
    rank(items, 'spend lim').map(item => item.title),
    ['Monthly spending limit'],
    'word starts, any order',
  );
  assert.equal(score({title: 'Quiet hours'}, 'QUIET'), 80, 'case does not matter');
  assert.equal(score({title: 'Café notes'}, 'cafe'), 80, 'accents do not matter');
  assert.equal(score({title: 'Quiet hours'}, 'loud'), 0);
  assert.equal(score({title: 'Quiet hours'}, '  '), 1, 'nothing typed matches everything');
});

test('a name finds the thing with that name before what only belongs to it, and says what each one is', () => {
  const group = {space_id: 'g1', name: 'Aurora planning', kind: 'group'};
  const topics = Array.from({length: 18}, (_, index) => ({
    space_id: `g1/${index}`,
    name: index === 17 ? 'Aurora design' : `Topic ${index}`,
    kind: 'topic',
    parent_space: 'g1',
    parent_name: 'Aurora planning',
  }));
  const projects = [
    {id: 'old', name: 'Aurora planning', state: 'archived', groups: []},
    {id: 'live', name: 'Aurora field guide', state: 'active', groups: ['g1']},
  ];
  // The server answers in no order, and a topic also matches by its group's name.
  const found = chatItems([...topics, group], 'aurora planning', projects);
  assert.deepEqual(
    found.map(item => [item.title, item.detail, item.href]),
    [['Aurora planning', 'Group in Aurora field guide', '#chats?chat=g1']],
    'the group’s own page lists its topics',
  );
  assert.deepEqual(
    chatItems([...topics, group], 'aurora', projects).map(item => [item.title, item.detail]),
    [
      ['Aurora planning', 'Group in Aurora field guide'],
      ['Aurora design', 'Topic in Aurora planning'],
    ],
  );
  assert.equal(chatItems(topics, 'aurora planning', projects).length, 5, 'without the group its topics still show');
  assert.deepEqual(
    projectItems(projects, 'aurora').map(item => [item.title, item.detail]),
    [
      ['Aurora field guide', 'Project'],
      ['Aurora planning', 'Archived project'],
    ],
    'an archived project never stands before a live one',
  );
});
