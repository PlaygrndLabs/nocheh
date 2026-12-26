import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/*
 * Step 4 on the dashboard: other people's private chats with Nocheh stay out of the default Messages list and show only
 * under "Members' chats", named by their person; and the owner-only local laws line is the owner's text, else the
 * built-in one. What a chat is comes from the directory's fields, never from its id.
 */
const load = async entry => {
  const compiled = await build({entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node'});
  return import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const {chatFilter, chatOptions, chosenChat, importNames, membersChats, otherPrivate, otherPrivateName} = await load(
  'dashboard/pages/messages/chat-names.ts',
);
const {localLawsLine} = await load('dashboard/pages/members/model.ts');

const chat = (space_id, changes = {}) => ({
  space_id,
  name: null,
  kind: 'private',
  owner: false,
  app_ids: [],
  ...changes,
});
const owner = chat('o'.repeat(64), {owner: true, name: 'Owner'});
const mira = chat('a'.repeat(64), {name: 'Mira Chen', app_ids: [{app: 'telegram', external: '701', state: 'current'}]});
const group = chat('b'.repeat(64), {kind: 'group', name: 'Aurora planning'});
const miraTopic = chat('c'.repeat(64), {kind: 'topic', parent_space: mira.space_id});
const ownerTopic = chat('d'.repeat(64), {kind: 'topic', parent_space: owner.space_id, owner: true});
const groupTopic = chat('e'.repeat(64), {kind: 'topic', parent_space: group.space_id});
const all = [owner, mira, group, miraTopic, ownerTopic, groupTopic];
const find = space => all.find(item => item.space_id === space) ?? null;

test('someone else’s private chat, or a topic of one, is a member’s chat; the owner’s chat and groups are not', () => {
  assert.equal(otherPrivate(mira, find), true);
  assert.equal(otherPrivate(miraTopic, find), true);
  for (const item of [owner, ownerTopic, group, groupTopic, null]) assert.equal(otherPrivate(item, find), false);
  // A topic whose chat the directory doesn't know is not put under a heading by guessing.
  assert.equal(otherPrivate(chat('f'.repeat(64), {kind: 'topic', parent_space: '9'.repeat(64)}), find), false);
});

test('a member’s chat is named by its person, else by its Telegram id, never as a bare name', () => {
  assert.equal(otherPrivateName(mira), 'Mira Chen’s private chat');
  assert.equal(otherPrivateName({...mira, name: '  '}), 'Private chat 701');
  assert.equal(otherPrivateName(chat('9'.repeat(64))), 'A private chat');
});

test('the default list leaves members’ chats out, the filter shows only them, and one chat is asked by itself', () => {
  assert.deepEqual(chatFilter(''), {private_chats: 'hide'});
  assert.deepEqual(chatFilter(membersChats), {private_chats: 'only'});
  assert.deepEqual(chatFilter('-10042'), {scope: '-10042'});
  assert.deepEqual(chatFilter('-10042', '7'), {scope: '-10042', topic: '7'});
  assert.ok(membersChats.startsWith(':'), 'no chat id starts with a colon');
});

const label = external => [{app: 'telegram', external, state: 'current'}];
const place = (space_id, changes) => chat(space_id.repeat(64), {kind: 'group', state: 'active', ...changes});
const club = place('1', {name: 'Book club', app_ids: label('-901')});
const twin = place('2', {name: 'Book club', app_ids: label('-902'), short_id: '7f3a'});
const moved = [...label('-1005'), {app: 'telegram', external: '-5', state: 'old'}];
const garden = place('3', {name: 'Garden swap', app_ids: moved});
// A topic carries its group's app ids, as /conversations answers it.
const topic = {kind: 'topic', parent_space: garden.space_id, app_ids: moved};
const ideas = place('4', {name: 'Ideas', topic_key: '12', observed_at: '2026-11-10T09:00:00.000Z', ...topic});
const silent = place('5', {name: 'Silent', topic_key: '3', ...topic});
const choir = place('6', {name: 'Choir practice', state: 'left', app_ids: label('-903')});
const known = [{...owner, app_ids: label('42')}, mira, club, twin, garden, ideas, silent, choir];
const directory = {
  items: known,
  find: space => known.find(item => item.space_id === space) ?? null,
  byAppId: id => known.find(item => item.app_ids.some(own => own.external === id)) ?? null,
  complete: true,
};
const kept = (...scopes) => scopes.map(scope => ({scope, events: 1200}));

test('an address names a chat by its app’s id, or a topic by Nocheh’s id, which asks for that topic of its group', () => {
  const scopes = ['-1005', '-5'];
  assert.deepEqual(chosenChat('-5', scopes, directory.find), {value: '-5', scope: '-5'});
  assert.deepEqual(chosenChat(ideas.space_id, scopes, directory.find), {
    value: ideas.space_id,
    scope: '-1005',
    topic: '12',
  });
  // The chat's own id reads as the chat, and an id nothing knows is still asked for as it is.
  assert.deepEqual(chosenChat(garden.space_id, scopes, directory.find), {value: '-1005', scope: '-1005'});
  assert.deepEqual(chosenChat('-77', scopes, directory.find), {value: '-77', scope: '-77'});
});

test('the chat filter groups the chats by what they are, with a group’s topics under it', () => {
  const names = importNames([
    {preview: {chats: [{id: 'c9', type: 'private_group', name: 'Synthetic book club'}]}},
    {preview: undefined},
  ]);
  const groups = chatOptions(
    kept('42', '-1005', '-5', '-903', '701', 'desktop:private_group:c9', 'desktop:saved_messages:c1', 'import:ab'),
    directory,
    names,
  );
  assert.deepEqual(
    groups.map(group => [group.label, group.options.map(option => option.label.trim())]),
    [
      ['Your chat', ['Private chat · 1,200']],
      // One topic someone wrote in; the one nobody wrote in has no messages to show.
      ['Groups Nocheh is in', ['Garden swap · 1,200', '› Ideas', 'Garden swap, before its upgrade · 1,200']],
      ['Off or left', ['Choir practice · 1,200']],
      // Named by its export; the import's own list of files is no chat.
      ['Imported history', ['Imported chat · 1,200', 'Synthetic book club · 1,200']],
      ['Members’ chats', ['Mira Chen’s private chat · 1,200']],
    ],
  );
  assert.equal(groups[1].options[1].value, ideas.space_id);
});

test('only groups with one name show their short id, and a chat not known yet stays with the members’', () => {
  const labels = (scopes, complete) =>
    chatOptions(kept(...scopes), {...directory, complete}, new Map()).map(group => [
      group.label,
      group.options.map(option => option.label),
    ]);
  assert.deepEqual(labels(['-901', '-902'], true), [
    ['Groups Nocheh is in', ['Book club · 1,200', 'Book club …7f3a · 1,200']],
  ]);
  assert.deepEqual(labels(['-901'], true), [['Groups Nocheh is in', ['Book club · 1,200']]]);
  // Until every chat is loaded it may be someone's private chat, so it never shows among the owner's by mistake.
  assert.deepEqual(labels(['-888'], false), [['Members’ chats', ['Unknown chat · 1,200']]]);
  assert.deepEqual(labels(['-888'], true), [['Off or left', ['Unknown chat · 1,200']]]);
});

test('the local laws line is the owner’s text, else the built-in one, and nothing before the texts load', () => {
  const key = 'members.local_laws';
  assert.equal(localLawsLine(null), null);
  assert.equal(localLawsLine({defaults: {[key]: ' Check your local laws. '}}), 'Check your local laws.');
  assert.equal(
    localLawsLine({texts: {[key]: 'Ask a lawyer first.'}, defaults: {[key]: 'Check.'}}),
    'Ask a lawyer first.',
  );
  assert.equal(localLawsLine({texts: {}, defaults: {}}), null);
});

test('every schedule text the owner can edit is listed on Settings › Assistant (ADR-0266)', async () => {
  const {readFileSync} = await import('node:fs');
  const page = readFileSync('dashboard/pages/settings/instructions.tsx', 'utf8');
  for (const key of ['reply.schedules', 'reply.scheduled', 'schedules.notice_texts']) assert.ok(page.includes(`key: '${key}'`), key);
});

test('every member and ask text the owner can edit is listed on Settings › Assistant', async () => {
  const {readFileSync} = await import('node:fs');
  const page = readFileSync('dashboard/pages/settings/instructions.tsx', 'utf8');
  for (const key of ['reply.member', 'telegram.member_private_daily_limit', 'telegram.not_allowed_private', 'members.local_laws',
    'reply.member_read', 'telegram.member_read', 'telegram.member_read_texts', 'members.reminder', 'members.reminder_texts'])
    assert.ok(page.includes(`key: '${key}'`), key);
});
