import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/* How the messages of a task are laid out as a chat (ADR-0524): threads, days, places, albums, and what is left out. */
const load = async entry => {
  const compiled = await build({entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node'});
  return import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const {
  beginning,
  chatRows,
  dayName,
  fileWord,
  lengthText,
  messageWords,
  placeText,
  shownOf,
  sizeText,
  textPieces,
  withAlbums,
} = await load('dashboard/lib/chat.ts');

/** Thursday 26 November 2026, a time of that day in this machine's zone, or of one `days` before it. */
const at = (hour, minute = 0, days = 0, second = 0) => new Date(2026, 10, 26 - days, hour, minute, second).toISOString();
const now = new Date(2026, 10, 26, 18, 0);
const place = {group: 'Garden', topic: 'Beds'};
const say = (id, from, when, text, more = {}) => ({id, from, at: when, text, place, ...more});
const rows = (messages, options = {}) => chatRows(messages, {now, locale: 'en-US', ...options});
/** Which messages stand under another, and which say what they answer. */
const shape = list =>
  list.map(
    ({message, under, more, quote}) =>
      (under ? '└ ' : '') + message.id + (more ? ' +' : '') + (quote ? ' → ' + quote.id : ''),
  );

test('a day reads as today, yesterday, its name within a week, and its date before that', () => {
  const day = days => dayName(new Date(2026, 10, 26 - days, 9, 0), now, 'en-US');
  assert.equal(day(0), 'Today');
  assert.equal(day(1), 'Yesterday');
  assert.equal(day(2), 'Tuesday');
  assert.equal(day(6), 'Friday');
  assert.equal(day(7), 'November 19');
  assert.equal(dayName(new Date(2025, 11, 31, 23, 59), now, 'en-US'), 'December 31, 2025');
});

test('an answer stands under the message its thread began with, until something else comes between', () => {
  const list = rows([
    say('a', 'Lena', at(9), 'The beds are dry'),
    say('b', 'Ravi', at(9, 20), 'I water them', {answers: 'a'}),
    say('c', 'Lena', at(9, 40), 'Thank you', {answers: 'b'}),
    say('d', 'Sana', at(10), 'Which beds?', {answers: 'a'}),
    say('e', 'Ravi', at(10, 10), 'All of them', {answers: 'b'}),
    say('f', 'Tom', at(11), 'Lunch is here'),
    say('g', 'Ravi', at(12), 'Watered', {answers: 'a'}),
    say('h', 'Lena', at(12, 5), 'Great', {answers: 'g'}),
  ]);
  // One line ties a thread together; only an answer to neither its first message nor the one right above names it.
  assert.deepEqual(shape(list), ['a +', '└ b +', '└ c +', '└ d +', '└ e → b', 'f', 'g + → a', '└ h']);
});

test('somebody who goes on within five minutes is named once, and stays in the thread they write in', () => {
  const list = rows([
    say('a', 'Lena', at(9), 'The beds are dry'),
    say('b', 'Lena', at(9, 4), 'All of them'),
    say('c', 'Lena', at(9, 10), 'Who has time?'),
    say('d', 'Ravi', at(9, 12), 'I do', {answers: 'c'}),
    say('e', 'Ravi', at(9, 13), 'After lunch'),
    say('f', 'Ravi', at(9, 14), 'Coffee?', {near: true}),
    say('g', null, at(9, 15), 'Yes'),
    say('h', null, at(9, 16), 'Please'),
  ]);
  assert.deepEqual(shape(list), ['a', 'b', 'c +', '└ d +', '└ e', 'f', 'g', 'h']);
  assert.deepEqual(
    list.filter(({again}) => again).map(({message}) => message.id),
    ['b', 'e', 'h'],
  );
});

test('a day and a place are named once, and a time says its day where no label does', () => {
  const list = rows([
    say('a', 'Lena', at(23, 58, 2), 'The beds are dry'),
    say('b', 'Lena', at(0, 1, 1), 'Good night'),
    say('c', 'Ravi', at(9, 0, 1), 'I water them', {place: {group: 'Garden', topic: 'Tools'}}),
    say('d', 'Lena', at(9, 5), 'Thank you', {answers: 'c', place: {group: 'Garden', topic: 'Tools'}}),
    say('e', 'Ravi', at(9, 30), 'Done', {place: {group: 'Garden', topic: 'Tools'}}),
    say('f', 'Ravi', at(9, 31), 'See you', {place: {group: null, topic: null}}),
  ]);
  assert.deepEqual(
    list.map(row => [row.place, row.day, row.time.replace(/\s/g, ' ')]),
    [
      ['Garden › Beds', 'Tuesday', '11:58 PM'],
      [null, 'Yesterday', '12:01 AM'],
      ['Garden › Tools', null, '9:00 AM'],
      // It stands in the thread of the day before, where a label would cut the line.
      [null, null, 'Today 9:05 AM'],
      [null, 'Today', '9:30 AM'],
      [null, null, '9:31 AM'],
    ],
  );
  assert.equal(list[1].again, false, 'a new day names the person again');
  assert.equal(placeText({place: {group: 'Garden', topic: null}}), 'Garden');
  assert.equal(placeText({}), null);
});

test('an answer to a message that is left out still says what it answers', () => {
  const all = [
    say('a', 'Lena', at(9), 'The beds are dry'),
    say('b', 'Ravi', at(9, 1), 'I water them'),
    say('c', 'Lena', at(9, 2), 'Thank you', {answers: 'a'}),
    say('d', 'Lena', at(9, 3), 'Really', {answers: 'b'}),
  ];
  const list = rows([all[0], all[2], all[3]], {all, gap: 1});
  assert.deepEqual(shape(list), ['a', 'c → a', 'd → b'], 'no line runs over the gap');
});

test('a message keeps its key when more of the talk comes in', () => {
  const own = [say('1', 'Lena', at(9), 'Same words'), say('2', 'Lena', at(9), 'Same words')];
  const wide = [say('1', 'Tom', at(8), 'Before', {near: true}), {...own[0], id: '2'}, {...own[1], id: '3'}];
  const keys = rows(own).map(({key}) => key);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(
    rows(wide)
      .slice(1)
      .map(({key}) => key),
    keys,
  );
});

test('pictures sent in one go are one message, with the words, reactions and answers of all of them', () => {
  const photo = id => ({id, media: 'image', ready: true});
  const chat = {
    first: 'b',
    more: 2,
    messages: [
      say('a', 'Lena', at(9), '', {files: [photo('p1')], answers: 'z'}),
      say('b', 'Lena', at(9, 0, 0, 1), 'Three beds', {
        files: [photo('p2')],
        links: ['https://example.com/beds'],
        reactions: [{emoji: '👍', by: ['Ravi']}],
      }),
      say('c', 'Lena', at(9, 0, 0, 1), '', {files: [{id: 'v1', media: 'video', ready: true}]}),
      say('d', 'Lena', at(9, 0, 0, 2), 'And this one apart', {files: [photo('p3')]}),
      say('e', 'Lena', at(9, 0, 0, 3), '', {files: [{id: 'f1', media: null, ready: true, name: 'beds.pdf'}]}),
      say('f', 'Ravi', at(9, 5), 'Nice', {answers: 'c'}),
    ],
  };
  const whole = withAlbums(chat);
  assert.deepEqual(
    whole.messages.map(({id, files}) => [id, files?.map(file => file.id)]),
    [
      ['a', ['p1', 'p2', 'v1']],
      ['d', ['p3']],
      ['e', ['f1']],
      ['f', undefined],
    ],
  );
  const [album, , , answer] = whole.messages;
  assert.equal(album.text, 'Three beds');
  assert.deepEqual(album.links, ['https://example.com/beds']);
  assert.deepEqual(album.reactions, [{emoji: '👍', by: ['Ravi']}]);
  assert.equal(answer.answers, 'a', 'an answer to one of the pictures answers the album');
  assert.equal(whole.first, 'a');
  assert.equal(whole.more, 2);
  assert.equal(chat.messages[0].files.length, 1, 'what the server sent stays as it was');
});

test('a long chat shows how it began and its last six messages, until the rest is asked for', () => {
  const messages = Array.from({length: 14}, (_, index) => say('m' + index, 'Lena', at(8, index), 'Words ' + index));
  const ids = list => list.map(({id}) => id);
  const chat = {messages, first: 'm1', more: 0};
  const folded = shownOf(chat, false);
  assert.deepEqual(ids(folded.messages), ['m0', 'm1', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13']);
  assert.deepEqual([folded.gap, folded.folded], [2, 6]);
  assert.deepEqual(shownOf(chat, true), {messages, folded: 0});
  assert.deepEqual(shownOf({...chat, messages: messages.slice(0, 10)}, false).folded, 0, 'ten are shown whole');
  // What was too much to send stands where it was left out, also when the rest is open.
  assert.deepEqual(shownOf({...chat, more: 5}, true), {messages, gap: 2, folded: 0});
  // One that began with a message the reader may not see folds from the top.
  assert.deepEqual(shownOf({messages, more: 0}, false).gap, 0);
});

test('a message in a few words: its text, its list, or what came with it', () => {
  assert.equal(messageWords(say('a', 'Lena', at(9), 'Two\n\nlines  here')), 'Two lines here');
  assert.equal(messageWords(say('a', 'Lena', at(9), 'word '.repeat(50))).length, 140);
  const list = {title: '', items: [{text: 'Weed the beds', done: false}]};
  assert.equal(messageWords(say('a', 'Lena', at(9), '', {list})), 'Weed the beds');
  const ticks = {title: 'Before spring', done: ['Weed'], undone: [], added: []};
  assert.equal(messageWords(say('a', 'Lena', at(9), '', {ticks})), 'Before spring');
  const files = [
    {id: '1', media: 'image', ready: true},
    {id: '2', media: 'audio', ready: true, words: 'Water them today'},
    {id: '3', media: null, ready: false, name: 'beds.pdf'},
  ];
  assert.equal(messageWords(say('a', 'Lena', at(9), '', {files})), 'Photo, Water them today, beds.pdf');
  assert.equal(fileWord({id: '1', media: 'audio', ready: true}), 'Voice message');
  assert.equal(fileWord({id: '1', media: 'video', ready: true, name: 'clip.mp4'}), 'Video');
});

test('a long text shows its beginning up to the end of a word, one that is hardly longer shows whole', () => {
  assert.equal(beginning('word '.repeat(150)), null);
  const start = beginning('word '.repeat(300));
  assert.ok(start.length <= 700 && start.endsWith('word'), start.slice(-10));
  assert.equal(beginning('line\n'.repeat(14)), null);
  assert.equal(beginning('line\n'.repeat(30)).split('\n').length, 12);
});

test('addresses in a text are links, without the sentence around them', () => {
  const links = text =>
    textPieces(text)
      .filter(({href}) => href)
      .map(piece => piece.text);
  const text = 'See https://example.com/a. Then (https://example.com/b), and https://example.com/c_(d)!';
  assert.deepEqual(links(text), ['https://example.com/a', 'https://example.com/b', 'https://example.com/c_(d)']);
  assert.equal(
    textPieces(text)
      .map(piece => piece.text)
      .join(''),
    text,
    'nothing of the text is lost',
  );
  assert.deepEqual(links('ببین https://example.com/x، بعد «https://example.com/y»'), [
    'https://example.com/x',
    'https://example.com/y',
  ]);
  assert.deepEqual(links('javascript:alert(1) and https://'), []);
  assert.deepEqual(textPieces('no address'), [{text: 'no address'}]);
});

test('sizes and lengths read as words', () => {
  assert.deepEqual([12, 820_000, 2_400_000].map(sizeText), ['1 KB', '820 KB', '2.4 MB']);
  assert.deepEqual([3, 62.9, 3725].map(lengthText), ['0:03', '1:02', '1:02:05']);
});
