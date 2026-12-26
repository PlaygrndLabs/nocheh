/**
 * Opens every dashboard page in a real browser against the synthetic preview
 * (test/dashboard-preview.ts) and checks what the owner actually sees.
 *
 * Needs `npm run build`, a disposable PostgreSQL reachable through the usual
 * PG* variables, and Chromium (PLAYWRIGHT_CHROMIUM_EXECUTABLE, or the browser
 * Playwright manages). Run with `npm run test:dashboard-browser`.
 * NOCHEH_BROWSER_PART=2/3 runs every third test, from the second on, so that
 * several machines share the file.
 */
import {test as run, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {chromium} from 'playwright-core';
import {accountIdFor, chatIdFor, chatShortId} from '../dist/src/chats.js';
import {memberIdFor} from '../dist/src/members.js';
import {build} from 'esbuild';

const [part, parts] = (process.env.NOCHEH_BROWSER_PART || '1/1').split('/').map(Number);
if (!(part >= 1 && part <= parts)) throw Error('NOCHEH_BROWSER_PART is a part such as 2/3');
let found = 0;
const test = (...args) => {
  if (found++ % parts === part - 1) run(...args);
};

const port = Number(process.env.NOCHEH_DASHBOARD_PORT || 18900 + Math.floor(Math.random() * 500));
const origin = `http://127.0.0.1:${port}`;
/** The preview's chats with Nocheh's own ids (ADR-0252): a group first seen after step 2b, its topic, and a group
 * Telegram upgraded later, which keeps the id it got under its first Telegram id. */
const NEW_GROUP = chatIdFor('telegram', '-10088'),
  NEW_TOPIC = chatIdFor('telegram', '-10088', '3'),
  UPGRADED = chatIdFor('telegram', '-4005');
/** The preview's members (step 3): Mira, Omar (carried from the lists before step 3, never wrote) and Devon (paused). */
const MIRA = memberIdFor(accountIdFor('telegram', '73')),
  OMAR = memberIdFor(accountIdFor('telegram', '95')),
  DEVON = memberIdFor(accountIdFor('telegram', '84'));
const pages = [
  ['home', 'Home'],
  ['inbox', 'Inbox'],
  ['tasks', 'Tasks'],
  ['projects', 'Projects'],
  ['schedules', 'Schedules'],
  ['chats', 'Chats'],
  ['messages', 'Messages'],
  ['members', 'Members'],
  ['memory', 'Memory'],
  ['connections', 'Connections'],
  ['keys', 'Keys'],
  ['usage', 'Usage'],
  ['system', 'System'],
  ['settings', 'Settings'],
];
/** Every page, every tab, and an open chat. */
const routes = [
  ...pages,
  ...['allowed', 'history'].map(view => ['inbox?view=' + view, 'Inbox']),
  ...['today', 'upcoming', 'board', 'topics', 'updates', 'done', 'dropped', 'archive', 'trash'].map(view => [
    'tasks?view=' + view,
    'Tasks',
  ]),
  ['chats?view=rules', 'Chats'],
  ['keys?view=secrets', 'Keys'],
  ['chats?chat=-10042', 'Chats'],
  ['chats?chat=-10042%2Ftopic%2F7', 'Chats'],
  ['chats?chat=42', 'Chats'],
  ['chats?chat=' + chatIdFor('telegram', '-10088'), 'Chats'],
  ['members?member=' + MIRA, 'Members'],
  ['members?add=new', 'Members'],
  ['messages?view=import', 'Messages'],
  ...['people', 'notes', 'longterm'].map(view => ['memory?view=' + view, 'Memory']),
  ...['', '&tab=role', '&tab=connections', '&tab=knowledge'].map(tab => [
    'projects?project=' + 'ab'.repeat(32) + tab,
    'Projects',
  ]),
  ...['work', 'sends', 'machines', 'backups', 'databases'].map(view => ['system?view=' + view, 'System']),
  ...['general', 'telegram', 'whatsapp', 'models', 'privacy', 'assistant', 'tasks', 'machines', 'advanced'].map(
    view => ['settings?view=' + view, 'Settings'],
  ),
  // The sub-tabs of the two longest pages.
  ...['tools', 'jobs', 'instructions'].map(tab => ['settings?view=assistant&tab=' + tab, 'Settings']),
  ...['role', 'tools', 'memory'].map(tab => ['chats?chat=-10042&tab=' + tab, 'Chats']),
  ...['services', 'storage', 'diagnostics'].map(tab => ['system?tab=' + tab, 'System']),
  ...['jobs', 'history'].map(tab => ['system?view=work&tab=' + tab, 'System']),
  ['system?view=backups&tab=history', 'System'],
  ['usage?tab=speed', 'Usage'],
  ['inbox?view=history&tab=organizing', 'Inbox'],
  ['memory?view=longterm&tab=actions', 'Memory'],
  ...['hidden', 'saved'].map(list => ['memory?list=' + list, 'Memory']),
  ...['activity', 'groups', 'miniapp'].map(tab => ['settings?view=telegram&tab=' + tab, 'Settings']),
  ['settings?view=models&tab=providers', 'Settings'],
  ...['records', 'offsite'].map(tab => ['settings?view=privacy&tab=' + tab, 'Settings']),
  ...['priorities', 'columns'].map(tab => ['settings?view=tasks&tab=' + tab, 'Settings']),
  ['connections?view=github', 'Connections'],
  ...['notion', 'gmail', 'sheets'].map(service => ['connections?service=' + service, 'Connections']),
  ['chats?view=rules&tab=defaults', 'Chats'],
  ...['about', 'conversations'].map(tab => ['memory?view=notes&tab=' + tab, 'Memory']),
  ...['chats', 'pause'].map(tab => ['members?member=' + MIRA + '&tab=' + tab, 'Members']),
];

let server, browser, session;

/**
 * A new page in its own browser context that signs in to the preview with the one session the whole file shares: the
 * preview keeps at most 256 open sessions for 12 hours each (src/dashboard-auth.ts), fewer than this file opens pages.
 */
async function newPage(options) {
  const page = await browser.newPage(options);
  await page.context().addCookies([{...session, url: origin, httpOnly: true, sameSite: 'Strict'}]);
  // A route still reading its answer when the test closes the page would otherwise fail after the test has ended.
  const close = page.close.bind(page);
  page.close = async options => {
    await page.unrouteAll({behavior: 'ignoreErrors'});
    return close(options);
  };
  return page;
}

function browserPath() {
  const candidates = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, '/opt/pw-browsers/chromium'];
  return candidates.find(path => path && existsSync(path));
}

before(async () => {
  server = spawn(process.execPath, ['dist/test/dashboard-preview.js'], {
    env: {
      ...process.env,
      NOCHEH_WORKFLOW_FIXTURE: '1',
      NOCHEH_DASHBOARD_PORT: String(port),
      SERVICE_TOKEN: process.env.SERVICE_TOKEN || 'synthetic-browser-test-token-0123456789',
      TELEGRAM_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('preview did not start')), 60000);
    server.on('exit', code => reject(Error('preview exited with ' + code)));
    server.stdout.on('data', chunk => {
      if (String(chunk).includes('preview ready')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  browser = await chromium.launch({executablePath: browserPath()});
  const [name, value] = (await fetch(origin + '/')).headers.get('set-cookie').split(';')[0].split('=');
  session = {name, value};
});

after(async () => {
  // A page a test left open may still have a route reading its answer; closing the browser under it fails after the end.
  for (const context of browser?.contexts() ?? []) {
    for (const page of context.pages()) await page.unrouteAll({behavior: 'ignoreErrors'});
  }
  await browser?.close();
  server?.kill();
});

/** A page that records uncaught errors and React/console errors. */
/** A task may be in a fold or on another page, so a test finds its own by searching for it; the search stays on between tabs. */
async function findTask(page, title) {
  await page.getByLabel('Search tasks').fill(title);
  return page.getByRole('row').filter({hasText: title});
}

/**
 * The table of members: a row by its name, found on whichever page of the table holds it, and opened from there. From an
 * open member, the way is back to the table first.
 */
function tableOf(page, name, back) {
  const table = page.getByRole('table', {name});
  const row = link => table.getByRole('row').filter({has: page.getByRole('link', {name: link})});
  const turn = async label => {
    const button = page.getByRole('button', {name: label, exact: true});
    if (!(await button.count()) || !(await button.isEnabled())) return false;
    await button.click();
    return true;
  };
  const find = async link => {
    const up = page.getByRole('navigation', {name: 'Where this is'}).getByRole('link', {name: back});
    if (await up.count()) await up.click();
    await table.waitFor();
    while (await turn('Previous'));
    while (!(await row(link).count()) && (await turn('Next')));
    return row(link);
  };
  return {table, row, find, open: async link => (await find(link)).getByRole('link', {name: link}).click()};
}
/** The path over an open item's name: "All chats › Aurora field guide › Aurora planning ›", each step a link. */
const above = page => page.getByRole('navigation', {name: 'Where this is'});
/**
 * The tree of chats: a row by its name, found with the search, which also shows what is folded away. From an open chat,
 * the way is back to the tree first.
 */
function chatsTable(page) {
  const table = page.getByRole('table', {name: 'Chats'});
  const row = link => table.getByRole('row').filter({has: page.getByRole('link', {name: link})});
  const find = async (link, words = link) => {
    const back = above(page).getByRole('link', {name: 'All chats'});
    if (await back.count()) await back.click();
    await page.getByLabel('Find a chat').fill(words);
    await row(link).first().waitFor();
    return row(link);
  };
  const open = async (link, words) => (await find(link, words)).getByRole('link', {name: link}).click();
  return {table, row, find, open};
}
const membersTable = page => tableOf(page, 'Members', 'All members');
/** Unfolds the rarely needed detail of a setting. */
const readMore = (page, title) =>
  page
    .locator('[data-setting-row]')
    .filter({has: page.getByText(title, {exact: true})})
    .getByRole('button', {name: 'More'})
    .click();
/** Pauses a member from their page or their row, answering the question it asks. */
async function pauseMember(page, name, button) {
  await button.click();
  const ask = page.getByRole('alertdialog', {name: `Pause ${name}?`});
  await ask.getByText('in every group and in their private chat', {exact: false}).waitFor();
  await ask.getByRole('button', {name: 'Pause'}).click();
}
/** Types a new daily message limit and saves it with the page's Save. */
async function saveDailyMessages(page, value) {
  const bar = page.getByRole('region', {name: 'Save changes'});
  await page.getByLabel('Messages a day').fill(value);
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.waitFor({state: 'detached'});
}

async function open(hash, viewport = {width: 1440, height: 900}) {
  const page = await newPage({viewport});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  page.on('console', message => {
    // The fixture answers some capabilities with an error status on purpose.
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text()))
      problems.push('console: ' + message.text());
  });
  await page.goto(origin + '/#' + hash);
  await page.locator('main h1').first().waitFor();
  await page.waitForLoadState('networkidle');
  return {page, problems};
}

// A built-in instruction is found by name in its table, a page of them at a time, and edited in a drawer.
async function instruction(page, title) {
  await page.getByRole('searchbox', {name: 'Find an instruction'}).fill(title);
  await page.getByRole('button', {name: 'Edit ' + title, exact: true}).click();
  const drawer = page.getByRole('dialog', {name: title, exact: true});
  await drawer.getByRole('textbox', {name: title, exact: true}).waitFor();
  return drawer;
}
const done = drawer => drawer.getByRole('button', {name: 'Done'}).click();

test('every page and tab opens with its heading and without errors', async () => {
  for (const [route, title] of routes) {
    const {page, problems} = await open(route);
    assert.equal((await page.locator('main h1').first().textContent()).trim(), title, route);
    assert.deepEqual(problems, [], route);
    await page.close();
  }
});

test('navigation lists each page once, in order, links to the assistant console and collapses', async () => {
  const {page} = await open('home');
  const nav = page.getByRole('navigation', {name: 'Main'});
  assert.deepEqual(
    (await nav.locator('[data-sidebar=menu-button]').allTextContents()).map(text => text.trim().replace(/\d+$/, '')),
    pages.map(([, title]) => title),
  );
  // The dashboard chat page is off until Nocheh has its own chat page; Telegram only.
  assert.equal(await page.locator('a[href^="/hermes/chat"]').count(), 0);
  assert.equal(await page.locator('a[href="/hermes/nocheh"]', {hasText: 'Assistant console'}).count(), 1);
  assert.equal(await page.locator('a[href^="/providers"]').count(), 0);
  await page.getByRole('button', {name: 'Collapse navigation'}).click();
  await page.getByRole('button', {name: 'Expand navigation'}).waitFor();
  // Collapsed, every page is still a named link.
  assert.equal(await nav.getByRole('link', {name: 'Settings'}).count(), 1);
  assert.equal(await nav.getByRole('link', {name: 'Home', exact: true}).count(), 1);
  await page.getByRole('button', {name: 'Expand navigation'}).click();
  await page.close();
});

test('the menu shows live projects with their groups, marks the open one, and folds them away for good', async () => {
  const {page, problems} = await open('home');
  const nav = page.getByRole('navigation', {name: 'Main'});
  const tree = nav.getByRole('list', {name: 'Projects and their groups'});
  const groups = tree.getByRole('list', {name: 'Groups of Aurora field guide'});
  const link = name => tree.getByRole('link', {name, exact: true});
  await groups.getByRole('link', {name: 'Aurora planning', exact: true}).waitFor();
  // Projects and groups only: no topic, nothing archived, and no page's tabs.
  const addresses = await tree.getByRole('link').evaluateAll(links => links.map(each => each.getAttribute('href')));
  for (const address of addresses) assert.match(address, /^#(projects\?project=\w+|chats\?chat=[^/%]+)$/);
  assert.equal(await link('Old apartment move').count(), 0);
  assert.equal(await nav.getByRole('list', {name: /tabs$/}).count(), 0);
  // A name opens that very thing, and the thing that is open is the one marked, not the page it is on.
  const marked = () =>
    nav.locator('a[aria-current=page]').evaluateAll(links => links.map(each => each.textContent.trim()));
  await link('Aurora field guide').click();
  await page.getByRole('main').getByRole('heading', {name: 'Aurora field guide', level: 2}).waitFor();
  assert.deepEqual(await marked(), ['Aurora field guide']);
  await link('Aurora planning').click();
  await page.waitForURL(/#chats\?chat=-10042$/);
  await page.getByRole('main').getByRole('heading', {name: 'Aurora planning', level: 2}).waitFor();
  assert.deepEqual(await marked(), ['Aurora planning']);
  // An open topic marks its group.
  await page.goto(origin + '/#chats?chat=-10042%2Ftopic%2F7');
  await page.getByRole('main').getByRole('heading', {level: 2}).first().waitFor();
  assert.deepEqual(await marked(), ['Aurora planning']);
  await page.goto(origin + '/#chats');
  await page.getByRole('table', {name: 'Chats'}).waitFor();
  assert.deepEqual(await marked(), ['Chats']);
  // Folded, it stays folded after a reload; the narrow menu of icons never shows it.
  await nav.getByRole('button', {name: 'Hide the projects'}).click();
  await tree.waitFor({state: 'detached'});
  await page.reload();
  await nav.getByRole('button', {name: 'Show the projects'}).click();
  await link('Garden redesign').waitFor();
  await page.getByRole('button', {name: 'Collapse navigation'}).click();
  await tree.waitFor({state: 'detached'});
  await page.getByRole('button', {name: 'Expand navigation'}).click();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the menu lists any page’s tabs once asked, and opens one directly', async () => {
  const {page, problems} = await open('settings?view=models');
  const nav = page.getByRole('navigation', {name: 'Main'});
  // The open page shows its tabs itself, so the menu lists none until its chevron is pressed.
  assert.equal(await nav.getByRole('list', {name: /tabs$/}).count(), 0);
  await nav.getByRole('button', {name: 'Show Settings tabs'}).click();
  const settingsTabs = nav.getByRole('list', {name: 'Settings tabs'});
  assert.deepEqual(
    (await settingsTabs.getByRole('link').allTextContents()).map(text => text.trim()),
    ['General', 'Telegram', 'WhatsApp', 'Models', 'Privacy & data', 'Assistant', 'Tasks', 'Machines', 'Advanced'],
  );
  assert.equal(await settingsTabs.getByRole('link', {name: 'Models'}).getAttribute('aria-current'), 'true');
  await nav.getByRole('button', {name: 'Show Memory tabs'}).click();
  await nav.getByRole('list', {name: 'Memory tabs'}).getByRole('link', {name: 'Long-term memory'}).click();
  await page.getByRole('tab', {name: 'Long-term memory', selected: true}).waitFor();
  assert.match(page.url(), /#memory\?view=longterm$/);
  await page.getByRole('button', {name: 'Collapse navigation'}).click();
  assert.equal(await nav.getByRole('list', {name: /tabs$/}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the menu lists five projects and leads to the rest, also on a phone', async () => {
  const {page, problems} = await open('home', {width: 390, height: 844});
  await page.route('**/api/nocheh/projects?after=', async route => {
    const response = await route.fetch();
    const answer = await response.json();
    const one = answer.projects.find(item => item.state === 'active');
    const long = 'A very long name for the seventh project that never fits the menu';
    answer.projects = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', long].map((name, index) => ({
      ...one,
      id: String(index + 1).repeat(64),
      name: name === long ? name : 'Project ' + name,
      groups: [],
    }));
    await route.fulfill({response, json: answer});
  });
  await page.reload();
  await page.locator('main h1').first().waitFor();
  await page.getByRole('button', {name: 'Open navigation'}).click();
  const tree = page.getByRole('list', {name: 'Projects and their groups'});
  await tree.getByRole('link', {name: 'All projects'}).waitFor();
  assert.equal(await tree.getByRole('listitem').count(), 6);
  // A long name is cut inside the menu, and pointing at it shows it whole.
  const long = tree.getByRole('link', {name: /^A very long name/});
  assert.match(await long.getAttribute('title'), /fits the menu$/);
  const [inner, outer] = [await long.boundingBox(), await page.getByRole('dialog').boundingBox()];
  assert.ok(inner.x + inner.width <= outer.x + outer.width, 'the row stays inside the menu');
  await tree.getByRole('link', {name: 'All projects'}).click();
  await page.waitForURL(/#projects$/);
  await page.getByRole('dialog').waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('something opened from low in a list starts at its top, and the browser’s tab names it', async () => {
  const {page, problems} = await open('chats', {width: 1440, height: 360});
  const main = page.locator('#main');
  const down = () => main.evaluate(element => element.scrollTo({top: element.scrollHeight}));
  const top = () => main.evaluate(element => element.scrollTop);
  const last = page.getByRole('table', {name: 'Chats'}).getByRole('link').last();
  await last.waitFor();
  await down();
  assert.ok((await top()) > 0);
  await last.click();
  const heading = page.getByRole('main').getByRole('heading', {level: 2}).first();
  await heading.waitFor();
  assert.equal(await top(), 0);
  const name = (await heading.textContent()).trim();
  await page.waitForFunction(name => document.title.startsWith(name + ' · Chats · '), name);
  await page.goto(origin + '/#chats');
  await page.waitForFunction(() => document.title.startsWith('Chats · '));
  // A side panel is on the same place: the list stays where it was.
  await page.goto(origin + '/#tasks?view=open');
  const edit = page.getByRole('button', {name: /^Edit “/}).last();
  await edit.waitFor();
  await edit.scrollIntoViewIfNeeded();
  const before = await top();
  assert.ok(before > 0);
  await edit.click();
  await page.getByRole('dialog').waitFor();
  assert.equal(await top(), before);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Settings › General lists the parts of Nocheh with their state and chooses the pages of the menu', async () => {
  const {page, problems} = await open('settings');
  const main = page.getByRole('main');
  const nav = page.getByRole('navigation', {name: 'Main'});
  const bar = page.getByRole('region', {name: 'Save changes'});
  const save = async () => {
    await bar.getByRole('button', {name: 'Save'}).click();
    await bar.getByText('No unsaved changes').waitFor();
  };
  // Each part shows its state and is a link to the page that switches it.
  const part = title =>
    main
      .getByRole('list', {name: 'Parts of Nocheh'})
      .getByRole('link')
      .filter({has: page.getByText(title, {exact: true})});
  await part('Secret check').getByText('On', {exact: true}).waitFor();
  await part('WhatsApp').getByText('Off', {exact: true}).waitFor();
  await part('Machines').getByText('On', {exact: true}).waitFor();
  await part('Acting without asking').getByText('Ask me first').waitFor();
  assert.equal(await part('Long-term memory').getAttribute('href'), '#memory?view=longterm');
  assert.equal(await part('Machines').getAttribute('href'), '#settings?view=machines');
  // The two parts about tasks show the switches of Settings › Tasks, their only home.
  await part('Update tasks from group messages').getByText('On', {exact: true}).waitFor();
  await part('Stage in Telegram topic names').getByText('On', {exact: true}).waitFor();
  await part('Stage in Telegram topic names').click();
  const stage = main.getByRole('switch', {name: 'Show the stage in Telegram topic names'});
  await stage.click();
  await save();
  await page.goto(origin + '/#settings');
  await part('Stage in Telegram topic names').getByText('Off', {exact: true}).waitFor();
  await part('Stage in Telegram topic names').click();
  await stage.click();
  await save();
  assert.equal(await stage.isChecked(), true);
  await page.goto(origin + '/#settings');

  // Pages leave the menu once the choice is saved; the pages that hold what needs the owner are not offered.
  const menu = main.getByRole('region', {name: 'Pages in the menu'});
  assert.deepEqual(
    (await menu.getByRole('switch').evaluateAll(all => all.map(item => item.getAttribute('aria-label')))).map(name =>
      name.replace(/^Show (.*) in the menu$/, '$1'),
    ),
    ['Schedules', 'Messages', 'Members', 'Memory', 'Connections', 'Keys', 'Usage'],
  );
  // The pages of the menu, without the projects listed under Projects.
  const listed = async () =>
    (await nav.locator('[data-sidebar=menu-button]').allTextContents()).map(text => text.trim().replace(/\d+$/, ''));
  await menu.getByRole('button', {name: 'Tracker pages only'}).click();
  for (const name of ['Schedules', 'Keys', 'Usage', 'Connections'])
    assert.equal(await menu.getByRole('switch', {name: `Show ${name} in the menu`}).isChecked(), false, name);
  assert.equal(await menu.getByRole('button', {name: 'Tracker pages only'}).isDisabled(), true, 'it is chosen now');
  await menu.getByText('Not saved').waitFor();
  assert.deepEqual(
    await listed(),
    pages.map(([, title]) => title),
    'nothing leaves before Save',
  );
  await save();
  const kept = ['Home', 'Inbox', 'Tasks', 'Projects', 'Chats', 'Messages', 'Members', 'Memory', 'System', 'Settings'];
  assert.deepEqual(await listed(), kept);
  // A hidden page still opens by its address, and shows in the menu while it is open.
  await page.goto(origin + '/#keys');
  await page.locator('main h1', {hasText: 'Keys'}).waitFor();
  assert.equal(await nav.getByRole('link', {name: 'Keys'}).getAttribute('aria-current'), 'page');
  // One switch brings a page back; "Show every page" brings them all.
  await page.goto(origin + '/#settings');
  await menu.getByRole('switch', {name: 'Show Usage in the menu'}).click();
  await save();
  assert.deepEqual(await listed(), [...kept.slice(0, 8), 'Usage', ...kept.slice(8)]);
  await menu.getByRole('button', {name: 'Show every page'}).click();
  await save();
  assert.deepEqual(
    await listed(),
    pages.map(([, title]) => title),
  );
  assert.equal(await menu.getByRole('button', {name: 'Show every page'}).isDisabled(), true);
  // Advanced has the Speed card and only what has no other place: not this choice, and no model or spending limit.
  await page.goto(origin + '/#settings?view=advanced');
  await main.getByRole('heading', {name: 'Speed'}).waitFor();
  assert.deepEqual(await main.locator('[data-setting-row] code').allTextContents(), ['NOCHEH_LOG_MAX_SIZE']);
  assert.deepEqual(problems, []);
  await page.close();
});

test('old bookmarks open the page and tab that now hold them', async () => {
  const cases = [
    ['overview', 'Home', null, '#home'],
    ['activity', 'Inbox', null, '#inbox'],
    ['inbox?view=history&tab=runs&run=r1', 'Schedules', null, '#schedules'],
    ['access', 'Chats', null, '#chats'],
    ['sharing', 'Chats', 'Sharing', '#chats?view=rules'],
    ['archive', 'Messages', null, '#messages'],
    ['imports', 'Messages', 'Import', '#messages?view=import'],
    ['memory?view=projects', 'Projects', null, '#projects'],
    ['memory?project=p1&view=projects', 'Projects', null, '#projects?project=p1'],
    ['learned', 'Memory', 'Facts', '#memory?view=facts'],
    ['memoryMap', 'Memory', 'People', '#memory?view=people'],
    ['memoryMap?request=r1', 'Inbox', null, '#inbox?kind=memory_access&decision=r1'],
    ['honcho', 'Memory', 'Long-term memory', '#memory?view=longterm'],
    ['memory?view=longterm&tab=facts&chat=42', 'Memory', 'Facts', '#memory?view=facts&chat=42'],
    ['memory?view=longterm&tab=cleanup', 'Memory', 'Facts', '#memory?view=facts&list=hidden'],
    ['monitoring', 'System', 'Health', '#system'],
    ['databases', 'System', 'Databases', '#system?view=databases'],
    ['operations', 'System', 'Backups', '#system?view=backups'],
    ['system?view=usage', 'Usage', null, '#usage'],
    ['usage?tab=days&days=30', 'Usage', 'Cost', '#usage?days=30'],
    ['usage?tab=replies', 'Usage', 'Speed', '#usage?tab=speed'],
    ['settings?view=connections', 'Connections', 'Connections', '#connections'],
    ['connections?view=yours', 'Connections', 'Connections', '#connections'],
    ['connections?view=projects', 'Connections', 'Connections', '#connections'],
    ['settings?view=connections&tab=github', 'Connections', 'GitHub app', '#connections?view=github'],
    ['settings?view=features', 'Settings', 'General', '#settings'],
    ['settings?view=speed', 'Settings', 'Advanced', '#settings?view=advanced'],
  ];
  for (const [hash, title, tab, canonical] of cases) {
    const {page, problems} = await open(hash);
    assert.equal((await page.locator('main h1').first().textContent()).trim(), title, hash);
    if (tab) assert.equal((await page.getByRole('tab', {selected: true}).first().textContent()).trim(), tab, hash);
    assert.equal(new URL(page.url()).hash, canonical, hash);
    assert.deepEqual(problems, [], hash);
    await page.close();
  }
});

test('the browser’s tab and history name the open project or chat before its page', async () => {
  const {page, problems} = await open('projects');
  const named = start => page.waitForFunction(name => document.title.startsWith(name), start);
  await named('Projects · ');
  await page.goto(origin + '/#projects?project=' + 'ab'.repeat(32));
  await named('Aurora field guide · Projects · ');
  await page.goto(origin + '/#chats?chat=-10042');
  await named('Aurora planning · Chats · ');
  await page.goto(origin + '/#chats');
  await named('Chats · ');
  assert.deepEqual(problems, []);
  await page.close();
});

test('home leads with what needs the owner', async () => {
  const {page, problems} = await open('home');
  const needs = page.getByRole('list', {name: 'What needs you'});
  await needs.getByRole('link').first().waitFor();
  await page.getByRole('link', {name: /^Waiting for you\s*\d+/}).waitFor();
  // Today's replies and cost open today's usage.
  for (const name of [/^Replies today/, /^Cost today/])
    assert.equal(await page.getByRole('link', {name}).getAttribute('href'), '#usage?days=1');
  // One count of problems: the page's first line, System's badge, the foot of the menu, and System › Health.
  const line = await page.getByText(/^Nocheh is running, but \d+ things need a look\./).textContent();
  const count = Number(line.match(/but (\d+) things/)[1]);
  const nav = page.getByRole('navigation', {name: 'Main'});
  assert.equal(await nav.getByTitle(`${count} things need a look`).textContent(), String(count));
  await page.getByRole('link', {name: `${count} things need a look`, exact: true}).click();
  const health = page.getByRole('table', {name: 'Things that need a look'});
  await settles(health.locator('tbody tr'), count);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Home ticks off a task due today and opens it by its name', async () => {
  const {page, problems} = await open('home');
  const title = 'Water the balcony plants';
  const send = (path, body) =>
    page.evaluate(
      async ([path, body]) => {
        const headers = {'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? '', 'Content-Type': 'application/json'};
        const answer = await fetch('/api/nocheh' + path, {method: 'POST', headers, body: JSON.stringify(body)});
        return answer.json();
      },
      [path, {operation_id: 'home-' + Math.random(), ...body}],
    );
  // Due yesterday, so it is the first of the few Home shows.
  const due_on = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const task = await send('/tasks', {title, due_on});
  assert.ok(task.id, JSON.stringify(task));
  await page.reload();
  const row = page.getByRole('list', {name: 'Today', exact: true}).getByRole('listitem').filter({hasText: title});
  await row.getByText(/^Overdue/).waitFor();
  await row.getByRole('link', {name: title}).click();
  await page.waitForURL(new RegExp('#tasks\\?view=today&task=' + task.id + '$'));
  await page.getByRole('dialog').waitFor();
  await page.goto(origin + '/#home');
  await row.getByRole('checkbox', {name: `Mark “${title}” done`}).click();
  await page.getByRole('status').filter({hasText: 'Task done.'}).waitFor();
  await row.waitFor({state: 'detached'});
  await page
    .getByRole('list', {name: 'Done this week'})
    .getByRole('link', {name: new RegExp(title)})
    .waitFor();
  await send('/tasks/' + task.id + '/delete', {});
  assert.deepEqual(problems, []);
  await page.close();
});

test('on a quiet day Home says so in one line and shows no empty card', async () => {
  const {page, problems} = await open('inbox');
  await page.route('**/api/nocheh/monitoring', route =>
    route.fulfill({json: {application: {ok: true}, services: [], routes: [], telegram_enabled: true}}),
  );
  await page.route('**/api/nocheh/decisions?*', route =>
    route.fulfill({json: {items: [], total: 0, totals: {}, next_cursor: null}}),
  );
  await page.route('**/api/nocheh/tasks?*when=today*', async route => {
    const response = await route.fetch();
    const answer = await response.json();
    await route.fulfill({response, json: {...answer, tasks: [], counts: {...answer.counts, today: 0}}});
  });
  await page.goto(origin + '/#home');
  await page.reload();
  await page.getByRole('link', {name: /^Waiting for you\s*0/}).waitFor();
  await page.getByText(/^Nocheh is running\./).waitFor();
  await page.getByRole('link', {name: 'Everything is running', exact: true}).waitFor();
  for (const name of [/^Needs you/, 'Today', 'What Nocheh keeps'])
    assert.equal(await page.getByRole('main').getByRole('heading', {name, exact: true}).count(), 0, String(name));
  assert.deepEqual(problems, []);
  await page.close();
});

test('an unclear action waits for the owner’s word, and an unclear page read closes itself', async () => {
  const unclear = '6'.repeat(64),
    read = '5'.repeat(64);
  const {page, problems} = await open('inbox');
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/tools/resolve')) posts.push(request.postDataJSON());
  });
  // Waiting lists the unclear command, but not the page read that closed itself.
  await page.getByText('printf synthetic-unclear').waitFor();
  assert.equal(await page.getByText('https://example.org/aurora-weather').count(), 0);
  await page.goto(origin + '/#inbox?kind=controlled_action&decision=' + unclear);
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Nocheh isn’t sure whether this ran').waitFor();
  assert.equal(await dialog.getByText(/connection dropped/).count(), 0);
  for (const name of ['It ran', 'It didn’t run', 'Dismiss'])
    assert.equal(await dialog.getByRole('button', {name}).isEnabled(), true, name);
  await dialog.getByRole('button', {name: 'It didn’t run'}).click();
  await dialog.waitFor({state: 'detached'});
  const sent = posts.at(-1);
  assert.equal(typeof sent.operation_id, 'string');
  assert.deepEqual(
    {...sent, operation_id: undefined},
    {id: unclear, fingerprint: '6a'.repeat(32), outcome: 'not_run', expected_revision: 4, operation_id: undefined},
  );
  await page.getByText('printf synthetic-unclear').waitFor({state: 'detached'});
  // History says how each one closed; a closed one offers no buttons.
  await page.goto(origin + '/#inbox?view=history');
  await page.getByText('You marked it didn’t run').waitFor();
  await page.getByText('Closed, no answer').waitFor();
  await page.goto(origin + '/#inbox?view=history&action=' + read);
  await dialog.getByText('Closed by itself').waitFor();
  assert.equal(await dialog.getByRole('button', {name: 'Dismiss'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Group Privacy left on in BotFather is a Get started step and a warning in Telegram settings', async () => {
  writeFileSync('/tmp/nocheh-ui-scenario', 'group-privacy');
  try {
    const {page, problems} = await open('home');
    const step = page
      .getByRole('list', {name: 'Get started'})
      .getByRole('link', {name: /Let the bot read group messages/});
    assert.match(await step.textContent(), /Turn off Group Privacy in @BotFather/);
    await step.click();
    const notice = page.getByRole('status').filter({hasText: 'Group Privacy is on'});
    assert.match(await notice.textContent(), /Bot Settings › Group Privacy and choose Turn off/);
    assert.equal(await notice.getByRole('link', {name: '@BotFather'}).getAttribute('href'), 'https://t.me/BotFather');
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  // Without Telegram's answer there is no warning.
  const {page} = await open('settings?view=telegram');
  await page.locator('#telegram-token').waitFor();
  assert.equal(await page.getByText('Group Privacy is on').count(), 0);
  await page.close();
});

test('a new installation is guided on Home and finds its Telegram ID without a terminal', async () => {
  writeFileSync('/tmp/nocheh-ui-scenario', 'fresh');
  try {
    const {page, problems} = await open('home');
    const steps = page.getByRole('list', {name: 'Get started'});
    await steps.getByRole('link', {name: /Add your Telegram ID/}).waitFor();
    await page.getByText('1 of 6 done').waitFor();
    // A missing OpenAI key is a warning that names what stops working.
    assert.match(
      await steps.getByRole('link', {name: /Add an OpenAI key/}).textContent(),
      /Memory search and voice notes need it/,
    );
    assert.equal(
      await steps.getByRole('link', {name: /Connect your Telegram bot/}).count(),
      0,
      'a done step is no link',
    );
    // Steps on the list aren't repeated as things that need the owner.
    const needs = page.getByRole('list', {name: 'What needs you'});
    assert.equal(await needs.getByText(/Telegram is turned off|No model is set up/).count(), 0);
    await steps.getByRole('link', {name: /Add your Telegram ID/}).click();
    await page.getByRole('tab', {name: /Telegram/, selected: true}).waitFor();
    await page.getByRole('button', {name: 'Find my ID'}).click();
    const found = page.getByRole('list', {name: 'Accounts that wrote to the bot'});
    await found.getByText('Owner').waitFor();
    await found.getByRole('button', {name: 'Use this ID'}).click();
    assert.equal(await page.locator('#telegram-owner').inputValue(), '42');
    await page.getByRole('region', {name: 'Save changes'}).getByText('1 unsaved change').waitFor();
    await page.getByRole('region', {name: 'Save changes'}).getByRole('button', {name: 'Discard'}).click();
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  // A saved ID changes only from the command line: the field is read-only and says how.
  const {page} = await open('settings?view=telegram');
  const owner = page.locator('#telegram-owner');
  assert.equal(await owner.inputValue(), '42');
  assert.equal(await owner.getAttribute('readonly'), '');
  await page.getByText('./bin/nocheh config set TELEGRAM_OWNER_ID <id>').waitFor();
  assert.equal(await page.getByRole('button', {name: 'Find my ID'}).count(), 0);
  await page.close();
  writeFileSync('/tmp/nocheh-ui-scenario', 'no-owner');
  try {
    // Without a saved bot token there is nothing to look in yet.
    const {page: empty} = await open('settings?view=telegram');
    assert.equal(await empty.getByRole('button', {name: 'Find my ID'}).isDisabled(), true);
    assert.equal(await empty.locator('#telegram-owner').getAttribute('readonly'), null);
    await empty.close();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
});

test('WhatsApp is turned on with the owner’s number, and the spare phone is linked with a code and unlinked', async () => {
  const {page, problems} = await open('settings?view=whatsapp');
  const bar = page.getByRole('region', {name: 'Save changes'});
  // While it is off there is only its switch; turning it on shows the rest.
  const on = page.getByRole('switch', {name: 'WhatsApp', exact: true});
  const owner = page.locator('#whatsapp-owner');
  await page.getByText('Off: Nocheh gets no WhatsApp messages.', {exact: false}).waitFor();
  assert.equal(await page.getByRole('main').getByRole('switch').count(), 1);
  assert.equal(await owner.count(), 0);
  await on.click();
  // Linking asks the running door, so it waits for WhatsApp to be on and saved.
  await page.getByText('Link the spare phone after saving').waitFor();
  assert.equal(await page.locator('#whatsapp-spare').count(), 0);
  // The owner types their number as they know it; it is shown with + and saved as the door writes it.
  await owner.fill('+1 555 000 0001');
  assert.equal(await owner.inputValue(), '15550000001');
  // An unsaved number stays in view when WhatsApp is turned off again.
  await on.click();
  await owner.waitFor();
  await on.click();
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  await page.getByText('./bin/nocheh config set WHATSAPP_OWNER_ID <number>').waitFor();
  assert.equal(await owner.getAttribute('readonly'), '');
  const card = page.getByRole('region', {name: /Linked phone/});
  await card.getByText('Not linked').waitFor();
  // The owner's own number is never linked as the spare phone.
  const spare = card.locator('#whatsapp-spare');
  await spare.fill('+1 555 000 0001');
  await card.getByRole('button', {name: 'Get code'}).click();
  await card.getByRole('alert').filter({hasText: 'That is your own number'}).waitFor();
  await spare.fill('+1 555 000 0002');
  await card.getByRole('button', {name: 'Get code'}).click();
  assert.equal(await card.getByLabel('Pairing code').textContent(), 'ABCD-2345');
  await card.getByText('Link with phone number instead').waitFor();
  // The status is asked again every 3 s while the code waits, so the card turns to Linked by itself.
  await card.getByText('Linked as Spare phone · +15550000002.').waitFor({timeout: 20000});
  assert.equal(await card.getByLabel('Pairing code').count(), 0);
  await card.getByRole('button', {name: 'Unlink'}).click();
  await page.getByRole('alertdialog', {name: 'Unlink the spare phone?'}).getByRole('button', {name: 'Unlink'}).click();
  await card.getByText('Not linked').waitFor();
  // Off again, so the rest of the preview runs without WhatsApp.
  await page.getByRole('switch', {name: 'WhatsApp', exact: true}).click();
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a settings edit survives switching tabs and Save at the top of the page saves and applies it', async () => {
  const {page, problems} = await open('settings?view=telegram&tab=groups');
  const tabs = page.getByRole('tablist', {name: 'Settings sections'});
  // Save is always in the same place on Settings, turned off until there is something to save.
  const save = page.getByRole('region', {name: 'Save changes'}).getByRole('button', {name: 'Save'});
  assert.equal(await save.isDisabled(), true);
  const headerBefore = await page.locator('main header').boundingBox();
  await page.locator('#telegram-names').fill('Nocheh,Helper');
  await tabs.getByRole('tab', {name: /Advanced/}).click();
  await tabs.getByRole('tab', {name: /Telegram.*unsaved/}).waitFor();
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.getByText('1 unsaved change').waitFor();
  assert.equal(await save.isEnabled(), true);
  assert.deepEqual(await page.locator('main header').boundingBox(), headerBefore, 'the header does not move');
  // Save stays at the top of the screen, never in a card at the bottom, even after scrolling down.
  await page.locator('main').evaluate(main => main.scrollTo(0, main.scrollHeight));
  assert.ok((await bar.boundingBox()).y < 120, 'Save sits at the top of the screen');
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await bar.getByRole('button', {name: 'Save'}).isDisabled(), true);
  await tabs.getByRole('tab', {name: /Telegram/}).click();
  assert.equal(await page.locator('#telegram-names').inputValue(), 'Nocheh,Helper');
  assert.deepEqual(problems, []);
  await page.close();
});

test('a step to another page asks before it drops unsaved edits: Cancel keeps them, a sub-tab never asks, and Back asks too', async () => {
  const {page, problems} = await open('chats?chat=-10042&tab=role');
  const main = page.getByRole('main');
  const menu = page.locator('[data-slot="sidebar"]').first();
  const role = main.getByLabel('Role', {exact: true});
  const question = page.getByRole('alertdialog', {name: 'Leave without saving?'});
  await role.fill('Plans the trip.');
  // The other parts of this group keep the edit.
  await main.getByRole('tab', {name: 'Overview'}).click();
  await main.getByRole('tab', {name: 'Role and tools'}).click();
  assert.equal(await role.inputValue(), 'Plans the trip.');
  await menu.getByRole('link', {name: 'Members', exact: true}).click();
  await question.waitFor();
  await question.getByRole('button', {name: 'Cancel'}).click();
  await question.waitFor({state: 'detached'});
  assert.equal(new URL(page.url()).hash, '#chats?chat=-10042&tab=role');
  assert.equal(await role.inputValue(), 'Plans the trip.');
  await menu.getByRole('link', {name: 'Members', exact: true}).click();
  await question.getByRole('button', {name: 'Leave without saving'}).click();
  await main.getByRole('heading', {name: 'Members', level: 1}).waitFor();
  // Back to the group: the edit is gone, and nothing unsaved asks any more.
  await page.goBack();
  await role.waitFor();
  assert.equal(await role.inputValue(), '');
  // The browser's own Back and Forward ask as a link does.
  await role.fill('Plans the trip.');
  await page.evaluate(() => history.forward());
  await question.getByRole('button', {name: 'Leave without saving'}).click();
  await main.getByRole('heading', {name: 'Members', level: 1}).waitFor();
  // With nothing unsaved, nothing asks.
  await page.goto(origin + '/#chats?chat=-10042');
  await main.getByRole('tab', {name: 'Overview'}).waitFor();
  await menu.getByRole('link', {name: 'Members', exact: true}).click();
  await main.getByRole('heading', {name: 'Members', level: 1}).waitFor();
  assert.equal(await question.count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('edits in General and Assistant wait while another Settings tab shows, marked on their tab, and one Save saves them all', async () => {
  const {page, problems} = await open('settings');
  const tabs = page.getByRole('tablist', {name: 'Settings sections'});
  const bar = page.getByRole('region', {name: 'Save changes'});
  const main = page.getByRole('main');
  const zone = main.locator('#owner-time-zone');
  await zone.waitFor();
  const before = await zone.inputValue();
  const next = before === 'Asia/Tokyo' ? 'Europe/Lisbon' : 'Asia/Tokyo';
  await zone.selectOption(next);
  await tabs.getByRole('tab', {name: 'Assistant'}).click();
  await tabs.getByRole('tab', {name: /General.*unsaved/}).waitFor();
  await zone.waitFor({state: 'hidden'});
  // The limits of one chat wait while another chat is chosen.
  await main.getByRole('tab', {name: 'Tools and limits'}).click();
  const steps = main.locator('[id="pref-agent.max_iterations"]');
  const chat = main.getByLabel('Which chat');
  const ofChat = 'Your private chat';
  await steps.fill('31');
  await chat.selectOption({label: ofChat});
  await steps.fill('12');
  await chat.selectOption({label: 'Defaults for every chat (edited)'});
  assert.equal(await steps.inputValue(), '31');
  // Machines saves each change at once, so Save shows there only because of what waits on the other tabs.
  await tabs.getByRole('tab', {name: 'Machines'}).click();
  await bar.getByText('3 unsaved changes').waitFor();
  await tabs.getByRole('tab', {name: /General/}).click();
  assert.equal(await zone.inputValue(), next, 'the edit is still there');
  // Discard drops what waits on every tab.
  await bar.getByRole('button', {name: 'Discard'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await zone.inputValue(), before);
  assert.equal(await tabs.getByRole('tab', {name: /unsaved/}).count(), 0);
  // Again, and saved from Machines, where the controls then go away.
  await tabs.getByRole('tab', {name: 'Assistant'}).click();
  await main.getByRole('tab', {name: 'Tools and limits'}).click();
  await steps.fill('31');
  await chat.selectOption({label: ofChat});
  await steps.fill('12');
  await tabs.getByRole('tab', {name: 'Machines'}).click();
  await tabs.getByRole('tab', {name: /Assistant.*unsaved/}).waitFor();
  await bar.getByText('2 unsaved changes').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  await bar.waitFor({state: 'detached'});
  assert.equal(await tabs.getByRole('tab', {name: /unsaved/}).count(), 0);
  await tabs.getByRole('tab', {name: 'Assistant'}).click();
  await main.getByRole('tab', {name: 'Tools and limits'}).click();
  await page.waitForFunction(() => document.getElementById('pref-agent.max_iterations')?.value === '31');
  await chat.selectOption({label: ofChat});
  await page.waitForFunction(() => document.getElementById('pref-agent.max_iterations')?.value === '12');
  // A model setting marks Models, never Advanced.
  await tabs.getByRole('tab', {name: 'Models'}).click();
  await main.locator('#monthly-limit').fill('40');
  await tabs.getByRole('tab', {name: /Models.*unsaved/}).waitFor();
  assert.equal(await tabs.getByRole('tab', {name: /unsaved/}).count(), 1);
  await bar.getByRole('button', {name: 'Discard'}).click();
  assert.deepEqual(problems, []);
  await page.close();
});

test('off-the-record hashtags are added and removed in Settings › Privacy & data', async () => {
  const {page, problems} = await open('settings?view=privacy');
  const list = page.getByRole('list', {name: 'Off-the-record hashtags'});
  const shown = async () => (await list.getByRole('listitem').allTextContents()).map(text => text.trim());
  assert.deepEqual(await shown(), ['#OTR', '#OFR', '#credential']);
  const box = page.locator('#off-record-tag');
  const bar = page.getByRole('region', {name: 'Save changes'});
  // What can't be a hashtag is refused in place and stays in the box.
  await box.fill('2024');
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  await page.getByRole('alert').filter({hasText: '“2024” can’t be a hashtag.'}).waitFor();
  assert.equal(await box.inputValue(), '2024');
  await bar.getByText('No unsaved changes').waitFor();
  await box.fill('#secret');
  await box.press('Enter');
  assert.deepEqual(await shown(), ['#OTR', '#OFR', '#credential', '#secret']);
  assert.equal(await box.inputValue(), '');
  assert.equal(await box.evaluate(node => node === document.activeElement), true, 'the keyboard goes on from the box');
  await page.getByRole('button', {name: 'Remove #OFR'}).click();
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement?.ariaLabel),
    'Remove #OTR',
    'and from the list after one is removed',
  );
  await bar.getByText('1 unsaved change').waitFor();
  await bar.getByText('Off-the-record hashtags').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  await page.reload();
  await list.waitFor();
  assert.deepEqual(await shown(), ['#OTR', '#credential', '#secret']);
  // With none left the page says that everything is saved.
  for (const tag of await shown()) await page.getByRole('button', {name: 'Remove ' + tag}).click();
  await page.getByText('Nocheh saves every message it gets.').waitFor();
  // Text left in the box is no change, and the card says what to do with it.
  await box.fill('OTR, OFR credential');
  await page.getByText('Press Add to put it in the list.').waitFor();
  assert.deepEqual(await shown(), []);
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  assert.deepEqual(await shown(), ['#OTR', '#OFR', '#credential']);
  await page.getByText('Press Add to put it in the list.').waitFor({state: 'detached'});
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a slow apply shows its step and time, and a reload keeps following it to the end', async () => {
  writeFileSync('/tmp/nocheh-ui-scenario', 'slow-apply');
  try {
    const {page, problems} = await open('settings?view=telegram&tab=groups');
    const bar = page.getByRole('region', {name: 'Save changes'});
    await page.locator('#telegram-names').fill('Nocheh,Slow');
    await bar.getByRole('button', {name: 'Save'}).click();
    // The services restart for a while; the page names the step and counts the time.
    const progress = bar.getByText(/^Restarting services… 0:0\d$/);
    await progress.waitFor();
    const first = await progress.textContent();
    await page.waitForTimeout(2100);
    assert.notEqual(await progress.textContent(), first, 'the time counts up');
    // A reload in the middle follows the running apply instead of offering to apply again.
    await page.reload();
    await page.locator('main h1').first().waitFor();
    await bar.getByText(/^(Restarting services|Refreshing memory)… 0:0\d$/).waitFor();
    assert.equal(await bar.getByText('Saved, not in use yet').count(), 0);
    assert.equal(await bar.getByRole('button', {name: 'Save'}).isDisabled(), true);
    await bar.getByText(/^Refreshing memory… /).waitFor();
    await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor({timeout: 15000});
    await bar.getByText('No unsaved changes').waitFor();
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
});

test('an apply the dashboard lost ends with a clear error and the Save button back', async () => {
  writeFileSync('/tmp/nocheh-ui-scenario', 'lost-apply');
  try {
    const {page, problems} = await open('settings?view=telegram&tab=groups');
    const bar = page.getByRole('region', {name: 'Save changes'});
    await page.locator('#telegram-names').fill('Nocheh,Lost');
    await bar.getByRole('button', {name: 'Save'}).click();
    await bar.getByText(/^Restarting services… /).waitFor();
    await bar.getByText('Couldn’t save').waitFor({timeout: 10000});
    await page.getByRole('alert').filter({hasText: 'Couldn’t save: The dashboard restarted while applying'}).waitFor();
    assert.equal(await bar.getByRole('button', {name: 'Try again'}).isEnabled(), true);
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
});

test('a group’s role and skills are edited on its chat page and saved from the top of the page', async () => {
  // A group's page is four sub-tabs: its overview, its tasks, its role and tools, and what it remembers.
  const {page, problems} = await open('chats?chat=-10042');
  assert.deepEqual(await page.getByRole('tablist', {name: 'This chat'}).getByRole('tab').allTextContents(), [
    'Overview',
    'Tasks',
    'Role and tools',
    'Memory',
  ]);
  await page.getByRole('tab', {name: 'Role and tools'}).click();
  assert.equal(new URL(page.url()).hash, '#chats?chat=-10042&tab=role');
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Role and skills'})});
  await card.getByRole('textbox', {name: 'Role'}).fill('You help this group plan stargazing trips.');
  // A skill is a row of the skills table, written in a drawer.
  await card.getByRole('button', {name: 'Add skill'}).click();
  await page.getByRole('dialog', {name: 'New skill'}).waitFor();
  const skill = page.getByRole('dialog');
  await skill.getByRole('textbox', {name: 'Name'}).fill('Kp Forecast');
  await skill.getByRole('textbox', {name: 'When to use it'}).fill('When someone asks about tonight’s aurora.');
  await skill.getByRole('textbox', {name: 'Instructions'}).fill('Give the Kp index and the best viewing hour.');
  await done(skill);
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.getByText('2 unsaved changes').waitFor();
  // An edit made on one sub-tab is kept, and saved, from another.
  await page.getByRole('tab', {name: 'Overview'}).click();
  await bar.getByText('2 unsaved changes').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  // A name Hermes cannot use opens that skill and is explained in place; nothing is saved.
  const bad = page.getByRole('dialog');
  await bad.getByText('Name it with lower-case English letters').waitFor();
  await bad.getByRole('textbox', {name: 'Name'}).fill('kp-forecast');
  await done(bad);
  await bar.getByRole('button', {name: 'Try again'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.goto(origin + '/#chats?chat=-10042&tab=role');
  await page.reload();
  const row = card.getByRole('row').filter({hasText: 'kp-forecast'});
  await row.getByText('When someone asks about tonight’s aurora.').waitFor();
  assert.equal(
    await card.getByRole('textbox', {name: 'Role'}).inputValue(),
    'You help this group plan stargazing trips.',
  );
  const {page: topic} = await open('chats?chat=-10042%2Ftopic%2F7&tab=role');
  // A topic uses its group's role and skills: it has none of its own, and its path leads to the group's page.
  await above(topic).getByRole('link', {name: 'Aurora planning'}).waitFor();
  assert.equal(await topic.getByRole('heading', {name: 'Role and skills'}).count(), 0);
  await topic.close();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the private chat and groups each start from their own default role and skills', async () => {
  const {page, problems} = await open('settings?view=assistant');
  const mine = page.locator('section', {
    has: page.getByRole('heading', {name: 'Role and skills in your private chat'}),
  });
  const groups = page.locator('section', {has: page.getByRole('heading', {name: 'Role and skills in groups'})});
  await mine.getByText('Your private chat can use these.').waitFor();
  await groups.getByText('Every group and topic can use these.').waitFor();
  await mine.getByRole('table', {name: 'Skills in your private chat'}).getByText('weekly-menu').waitFor();
  assert.equal(await groups.getByRole('table').count(), 0, 'groups never start from the private chat’s skills');
  const saved = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/memory/persona'))
      saved.push(request.postDataJSON().scope);
  });
  await groups.getByRole('textbox', {name: 'Role'}).fill('You help each group plan its week.');
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.getByText('1 unsaved change').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.deepEqual(saved, ['default:groups']);
  await page.reload();
  await groups.getByRole('textbox', {name: 'Role'}).waitFor();
  assert.equal(await groups.getByRole('textbox', {name: 'Role'}).inputValue(), 'You help each group plan its week.');
  assert.equal(await mine.getByRole('textbox', {name: 'Role'}).inputValue(), '');
  assert.deepEqual(problems, []);
  await page.close();
});

test('a page for a feature the connected agent lacks says so instead of offering a retry', async () => {
  const page = await newPage({viewport: {width: 1440, height: 900}});
  await page.route(/\/api\/nocheh\/memory\/persona\?/, route =>
    route.fulfill({status: 409, contentType: 'application/json', body: '{"error":"agent_capability_unavailable"}'}),
  );
  await page.goto(origin + '/#chats?chat=-10042&tab=role');
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Role and skills'})});
  await card.getByText('The connected agent can’t do this').waitFor();
  await card.getByText('It doesn’t offer the role and skills.').waitFor();
  assert.equal(await card.getByRole('button', {name: 'Try again'}).count(), 0);
  await page.close();
});

/** How many rows of the table say Changed, on all its pages. */
async function changedCount(card, table) {
  const turn = async label => {
    const button = card.getByRole('button', {name: label, exact: true});
    if (!(await button.count()) || !(await button.isEnabled())) return false;
    await button.click();
    return true;
  };
  while (await turn('Previous'));
  let count = await table.getByText('Changed', {exact: true}).count();
  while (await turn('Next')) count += await table.getByText('Changed', {exact: true}).count();
  return count;
}

test('a built-in instruction is replaced, checked and reset to the built-in text', async () => {
  const {page, problems} = await open('settings?view=assistant&tab=instructions');
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Built-in instructions'})});
  const bar = page.getByRole('region', {name: 'Save changes'});
  // The instructions are a table, a page at a time, never one long list.
  const table = card.getByRole('table', {name: 'Built-in instructions'});
  assert.equal(await table.locator('tbody tr').count(), 12);
  await card.getByRole('button', {name: 'Next'}).waitFor();
  let drawer = await instruction(page, 'Groups');
  await drawer
    .getByRole('textbox', {name: 'Groups'})
    .fill('Reply in Persian and stay quiet with [NO_REPLY] otherwise.');
  await done(drawer);
  drawer = await instruction(page, 'Learning from conversations');
  await drawer.getByRole('textbox', {name: 'Learning from conversations'}).fill('Learn only decisions.');
  await done(drawer);
  await bar.getByText('2 unsaved changes').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  // The values Nocheh fills in cannot be dropped by mistake: the failed save opens the text it is about.
  drawer = page.getByRole('dialog', {name: 'Learning from conversations'});
  await drawer.getByText('Keep {trigger_id} and {citable_ids} in the text').waitFor();
  await drawer
    .getByRole('textbox', {name: 'Learning from conversations'})
    .fill('Learn only decisions from {trigger_id} citing {citable_ids}.');
  await done(drawer);
  await bar.getByRole('button', {name: 'Try again'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.reload();
  await table.getByText('Changed').first().waitFor();
  assert.equal(await changedCount(card, table), 2);
  drawer = await instruction(page, 'Groups');
  await drawer.getByRole('button', {name: 'Reset to built-in'}).click();
  assert.equal(
    await drawer.getByRole('textbox', {name: 'Groups'}).inputValue(),
    'This is a shared space. For routine chatter return exactly [NO_REPLY].',
  );
  await drawer.getByText('Reset when saved').waitFor();
  await done(drawer);
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.getByRole('searchbox', {name: 'Find an instruction'}).fill('');
  assert.equal(await changedCount(card, table), 1);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the private answer’s rules, first line, button and notices are built-in instructions the owner can edit', async () => {
  const {page, problems} = await open('settings?view=assistant&tab=instructions');
  const texts = {};
  for (const title of ['Private answers', 'Private answer’s first line', 'Answer privately button and notices']) {
    const drawer = await instruction(page, title);
    const box = drawer.getByRole('textbox', {name: title, exact: true});
    assert.equal(await box.isEditable(), true, title);
    texts[title] = await box.inputValue();
    await done(drawer);
  }
  assert.equal(texts['Private answers'], 'This is a private answer, in the private chat of the person who asked.');
  assert.match(texts['Private answer’s first line'], /\{group\}.*\{groups\}/);
  assert.match(texts['Answer privately button and notices'], /^button: 🔒 Answer privately$/m);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the reminder lines are a built-in instruction, and a line that drops a value Nocheh fills in is refused', async () => {
  const {page, problems} = await open('settings?view=assistant&tab=instructions');
  const bar = page.getByRole('region', {name: 'Save changes'});
  const title = 'Reminder lines: who set it and where';
  let drawer = await instruction(page, title);
  // Its description says so, and so does the text itself.
  await drawer
    .getByText(/at most one message per group every 10 minutes/)
    .first()
    .waitFor();
  const box = drawer.getByRole('textbox', {name: title});
  const text = await box.inputValue();
  assert.match(text, /^set_by: 👤 Set by \{who\} in \{place\}$/m);
  await box.fill(text.replace('set_by: 👤 Set by {who} in {place}', 'set_by: 👤 Set by {who}'));
  await done(drawer);
  await bar.getByRole('button', {name: 'Save'}).click();
  await page
    .getByRole('alert')
    .filter({hasText: 'A “name: text” line lost a value in braces that Nocheh fills in'})
    .first()
    .waitFor();
  // The edit is kept until the owner puts the value back or discards it.
  drawer = await instruction(page, title);
  assert.match(await drawer.getByRole('textbox', {name: title}).inputValue(), /^set_by: 👤 Set by \{who\}$/m);
  await done(drawer);
  await bar.getByRole('button', {name: 'Discard'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  drawer = await instruction(page, title);
  assert.equal(await drawer.getByRole('textbox', {name: title}).inputValue(), text);
  assert.deepEqual(problems, []);
  await page.close();
});

test('long-term memory is re-run or replaced only after the owner sees what it would send', async () => {
  const {page, problems} = await open('memory?view=longterm');
  const status = page.getByRole('region', {name: 'Long-term memory'});
  await status.getByText('Engine: Honcho').waitFor();
  // Re-running and looking stay folded at the end of the page, and open by themselves here, as learning has failed.
  const fold = page.getByRole('button', {name: 'Re-run, replace or look inside'});
  await page.getByRole('heading', {name: 'What it remembers'}).waitFor();
  assert.equal(await fold.getAttribute('aria-expanded'), 'true');
  assert.equal(
    await status.getByRole('link', {name: 'Run it again'}).getAttribute('href'),
    '#memory?view=longterm&tab=actions',
  );
  const card = page.locator('section').filter({has: page.getByRole('heading', {name: 'Re-run or replace'})});
  // The three actions are rows of one table, so the page needs no scrolling to reach them.
  const actions = card.getByRole('table', {name: 'Re-run or replace'});
  assert.deepEqual(
    (await actions.getByRole('rowheader').allTextContents()).map(text => text.trim()),
    ['Retry failed learning', 'Re-learn chats', 'Replace long-term memory'],
  );
  await actions.getByText('3 learning tasks failed.').waitFor();
  await actions.getByRole('button', {name: 'Retry failed learning'}).click();
  await page.getByRole('status').filter({hasText: 'Running 3 learning tasks again.'}).waitFor();
  await actions.getByText('Nothing has failed.').waitFor();
  await status.getByRole('link', {name: 'Run it again'}).waitFor({state: 'detached'});
  assert.equal(await actions.getByRole('button', {name: 'Retry failed learning'}).isDisabled(), true);

  // Re-learn opens a dialog that says what it forgets and sends before its button works.
  await actions.getByRole('button', {name: 'Re-learn…'}).click();
  const relearn = page.getByRole('dialog', {name: 'Re-learn chats'});
  await relearn.getByText(/every chat and learns again from 180 saved messages from 5 conversations/).waitFor();
  await relearn.getByRole('radio', {name: 'Chosen chats'}).click();
  const start = relearn.getByRole('button', {name: 'Re-learn', exact: true});
  assert.equal(await start.isDisabled(), true, 'a chat must be chosen first');
  await relearn.getByRole('searchbox', {name: 'Chats to re-learn'}).fill('-10042');
  await relearn.getByRole('listbox', {name: 'Chats to re-learn'}).getByRole('option').first().click();
  await relearn.getByText(/these chats and learns again from 12 saved messages from 1 conversation/).waitFor();
  await start.click();
  await page.getByRole('status').filter({hasText: 'Re-learning 12 saved messages.'}).waitFor();
  await relearn.waitFor({state: 'detached'});

  await actions.getByRole('button', {name: 'Replace…'}).click();
  const replacing = page.getByRole('dialog', {name: 'Replace long-term memory'});
  await replacing.getByText('Up to 212 saved messages you allowed it to learn will be sent again.').waitFor();
  const replace = replacing.getByRole('button', {name: 'Replace long-term memory'});
  assert.equal(await replace.isDisabled(), true, 'replacing waits for the typed confirmation');
  await replacing.getByLabel('Type “replace” to confirm').fill('replace');
  await replace.click();
  await page.getByRole('status').filter({hasText: 'It is learning your saved messages again.'}).waitFor();
  await replacing.waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('discard drops unsaved edits', async () => {
  const {page, problems} = await open('settings?view=telegram&tab=groups');
  const before = await page.locator('#telegram-names').inputValue();
  await page.locator('#telegram-names').fill('Something else');
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.getByRole('button', {name: 'Discard'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await bar.getByRole('button', {name: 'Save'}).isDisabled(), true);
  assert.equal(await page.locator('#telegram-names').inputValue(), before);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the sealed box switch saves with the job limits in either order, and again after a change elsewhere', async () => {
  const {page, problems} = await open('settings?view=assistant&tab=jobs');
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/background-jobs/settings'))
      posts.push(request.postDataJSON());
  });
  const bar = page.getByRole('region', {name: 'Save changes'});
  const box = page.getByRole('switch', {name: 'Sealed box for jobs'});
  const minutes = page.locator('#job-minutes_limit');
  const on = async () => (await box.getAttribute('aria-checked')) === 'true';
  // One save sends the switch and the limits together, over one revision, whichever was changed first.
  for (const order of ['switch first', 'limit first']) {
    const wasOn = await on();
    const next = String(Number(await minutes.inputValue()) - 5);
    if (order === 'switch first') await box.click();
    await minutes.fill(next);
    if (order === 'limit first') await box.click();
    await bar.getByText('2 unsaved changes').waitFor();
    const sent = posts.length;
    await bar.getByRole('button', {name: 'Save'}).click();
    await bar.getByText('No unsaved changes').waitFor();
    assert.equal(posts.length, sent + 1, order);
    assert.equal(posts.at(-1).box_tools, !wasOn, order);
    assert.equal(posts.at(-1).minutes_limit, Number(next), order);
    assert.equal(await on(), !wasOn, order);
    assert.equal(await minutes.inputValue(), next, order);
  }
  // Changed elsewhere meanwhile: the save is refused with the edit kept, and Try again saves over the new revision.
  const other = await open('settings?view=assistant&tab=jobs');
  const otherBar = other.page.getByRole('region', {name: 'Save changes'});
  const wasOn = await on();
  const next = String(Number(await minutes.inputValue()) - 5);
  await minutes.fill(next);
  await other.page.getByRole('switch', {name: 'Sealed box for jobs'}).click();
  await otherBar.getByRole('button', {name: 'Save'}).click();
  await otherBar.getByText('No unsaved changes').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByRole('button', {name: 'Try again'}).waitFor();
  assert.match(await bar.textContent(), /Job settings were changed somewhere else\. Your edits are kept/);
  assert.equal(await minutes.inputValue(), next, 'the edit is kept');
  await bar.getByRole('button', {name: 'Try again'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.reload();
  await minutes.waitFor();
  assert.equal(await minutes.inputValue(), next);
  assert.equal(await on(), !wasOn, 'the switch saved elsewhere stays');
  assert.deepEqual([...problems, ...other.problems], []);
  await other.page.close();
  await page.close();
});

test('a custom provider is checked, added and saved from one dialog', async () => {
  // Providers have their own sub-tab; with one already added the page opens on Models.
  const {page, problems} = await open('settings?view=models');
  const subTabs = page.getByRole('tablist', {name: 'Model settings'});
  await subTabs.getByRole('tab', {name: 'Models', selected: true}).waitFor();
  await subTabs.getByRole('tab', {name: 'Providers'}).click();
  await page.getByRole('button', {name: 'Add provider'}).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', {name: /Custom/}).click();
  await dialog.getByLabel('Name').fill('Example gateway');
  await dialog.getByLabel('Address').fill('https://gateway.example.test/');
  await dialog.getByLabel('API key').fill('synthetic-gateway-key');
  // Its models are listed from the address and key before it is added.
  await dialog
    .getByText(/\d+ models? found|Connected/)
    .first()
    .waitFor();
  // The address works without /v1: the check finds the API there, and that address is saved.
  await dialog.getByText('Nocheh will call https://gateway.example.test/v1').waitFor();
  await dialog.getByRole('button', {name: 'Add provider'}).click();
  await dialog.waitFor({state: 'detached'});
  await page.getByText('Example gateway').first().waitFor();
  await page.getByText('https://gateway.example.test/v1', {exact: true}).waitFor();
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.waitFor();
  assert.equal(await bar.getByText('synthetic-gateway-key').count(), 0);
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await bar.getByRole('button', {name: 'Save'}).isDisabled(), true);
  // Leaving out /v1 when editing it keeps the saved address and its saved key.
  await page.getByRole('button', {name: 'Edit Example gateway'}).click();
  const edit = page.getByRole('dialog');
  await edit.getByLabel('Address').fill('https://gateway.example.test');
  await edit.getByText('Leave empty to keep the saved key.').waitFor();
  await edit.getByText('Nocheh will call https://gateway.example.test/v1').waitFor();
  await edit.getByRole('button', {name: 'Done'}).click();
  await edit.waitFor({state: 'detached'});
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await page.getByText(/Nocheh login|CPA/).count(), 0);
  // Every model is picked from a dropdown of the provider's models, and any other name can still be typed.
  await subTabs.getByRole('tab', {name: 'Models'}).click();
  const mainModel = page.locator('#main-model');
  await mainModel.locator('option', {hasText: 'gpt-5.6-sol'}).waitFor({state: 'attached'});
  assert.equal(await mainModel.evaluate(element => element.tagName), 'SELECT');
  assert.equal(await page.locator('#reply-model').evaluate(element => element.tagName), 'SELECT');
  await mainModel.selectOption({label: 'Type another name…'});
  assert.equal(await page.locator('#main-model').evaluate(element => element.tagName), 'INPUT');
  assert.deepEqual(problems, []);
  await page.close();
});

test('the memory search model can be changed after confirming a memory rebuild', async () => {
  const {page, problems} = await open('settings?view=models');
  const model = page.locator('#embedding-model');
  await model.locator('option', {hasText: 'text-embedding-3-large'}).waitFor({state: 'attached'});
  assert.equal(await model.locator('option[disabled]').count(), 0);
  await model.selectOption('text-embedding-3-large');
  await page.getByText(/Saving rebuilds long-term memory with text-embedding-3-large/).waitFor();
  const bar = page.getByRole('region', {name: 'Save changes'});
  // Cancelling the confirmation saves nothing.
  await bar.getByRole('button', {name: 'Save'}).click();
  let dialog = page.getByRole('alertdialog', {name: 'Switch memory search to text-embedding-3-large?'});
  await dialog.getByText(/learns again from your saved messages/).waitFor();
  await dialog.getByRole('button', {name: 'Cancel'}).click();
  await dialog.waitFor({state: 'detached'});
  await bar.getByText('1 unsaved change').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  dialog = page.getByRole('alertdialog', {name: 'Switch memory search to text-embedding-3-large?'});
  await dialog.getByRole('button', {name: 'Switch and rebuild'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  await bar.getByText('No unsaved changes').waitFor();
  // Back to the model memory is stored with needs no rebuild and no question.
  await model.selectOption('text-embedding-3-small');
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).nth(0).waitFor();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

/** Opens the task panel's fold of the fields fewer tasks use. It stays open on a device once opened. */
const openMoreFields = async panel => {
  const fold = panel.getByRole('button', {name: /^More fields/});
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
};

test('a task is added, edited, finished and reopened from the Tasks page', async () => {
  const {page, problems} = await open('tasks');
  const title = 'Renew the passport ' + Date.now();
  await page.getByLabel('New task').fill(title);
  await page.locator('#task-due').fill('2030-01-04');
  await page.getByRole('button', {name: 'Add'}).click();
  await page.getByRole('status').filter({hasText: 'Task added.'}).waitFor();
  const row = await findTask(page, title);
  await row.getByText('Fri, Jan 4, 2030').waitFor();
  await row.getByRole('button', {name: `Edit “${title}”`}).click();
  const dialog = page.getByRole('dialog');
  // Save and Discard sit at the top, and stay off until something changes.
  await dialog.getByRole('button', {name: 'Save'}).waitFor();
  assert.equal(await dialog.getByRole('button', {name: 'Save'}).isDisabled(), true);
  await dialog.locator('#task-panel-notes').fill('Bring **two** photos');
  await dialog.locator('#task-panel-priority').selectOption({label: 'High'});
  await dialog.locator('#task-panel-due').fill('');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Task saved.'}).waitFor();
  // Notes read as Markdown in the preview.
  await dialog.getByRole('radiogroup', {name: 'Notes view'}).getByRole('radio', {name: 'Preview'}).click();
  await dialog.locator('strong', {hasText: 'two'}).waitFor();
  // A subtask and a comment, both kept in the history.
  await dialog.getByLabel('New subtask').fill('Find the old passport');
  await dialog.getByLabel('New subtask').press('Enter');
  await dialog.getByRole('list', {name: 'Subtasks'}).getByText('Find the old passport').waitFor();
  await dialog.getByLabel('New comment').fill('Office opens at nine');
  await dialog.getByRole('button', {name: 'Comment'}).click();
  await dialog.getByRole('list', {name: 'Comments'}).getByText('Office opens at nine').waitFor();
  const history = dialog.getByRole('list', {name: 'History'});
  await history.getByText(/Priority/).waitFor();
  // A change is undone from the history, and so is the undo; both wait while the form has unsaved edits (ADR-0390).
  const changed = history
    .getByRole('listitem')
    .filter({hasText: /Priority/})
    .first();
  await dialog.locator('#task-panel-title').fill(title + ' soon');
  await dialog.getByText('Save or discard your edits to undo a change or restore a version.').waitFor();
  assert.equal(await changed.getByRole('button', {name: /^Undo/}).isDisabled(), true);
  await dialog.getByRole('button', {name: 'Discard'}).click();
  await changed.getByRole('button', {name: /^Undo/}).click();
  await page.getByRole('status').filter({hasText: 'Change undone.'}).waitFor();
  await history.getByText(/Undid a change/).waitFor();
  await page.waitForFunction(() => document.querySelector('#task-panel-due')?.value === '2030-01-04');
  // Restoring a version asks first, then puts every later change back in one step.
  await history
    .getByRole('listitem')
    .filter({hasText: /→ High/})
    .getByRole('button', {name: /^Restore the version/})
    .click();
  const restore = page.getByRole('alertdialog', {name: 'Restore this version?'});
  await restore.getByRole('button', {name: 'Restore', exact: true}).click();
  await page.getByRole('status').filter({hasText: 'Version restored.'}).waitFor();
  await history.getByText(/Restored an earlier version/).waitFor();
  await page.waitForFunction(() => document.querySelector('#task-panel-due')?.value === '');
  await dialog.getByRole('button', {name: 'Close'}).click();
  await dialog.waitFor({state: 'detached'});
  await row.getByText('Bring two photos').waitFor();
  await row.getByText('High').waitFor();
  await row.getByText('0/1').waitFor();
  assert.equal(await row.getByText(/2030/).count(), 0, 'clearing the due date removes it');
  // Its stage changes right in the row.
  await row.getByLabel(`Status of “${title}”`).selectOption({label: 'In progress'});
  await page.getByRole('status').filter({hasText: 'Moved to In progress.'}).waitFor();
  await row.getByRole('checkbox', {name: `Mark “${title}” done`}).click();
  await page.getByRole('status').filter({hasText: 'Task done.'}).waitFor();
  await row.waitFor({state: 'detached'});
  await page.getByRole('tab', {name: 'Finished'}).click();
  const done = page.getByRole('row').filter({hasText: title});
  await done.getByRole('checkbox', {name: `Reopen “${title}”`}).click();
  await done.waitFor({state: 'detached'});
  await page.getByRole('tab', {name: /^Open/}).click();
  await page.getByRole('row').filter({hasText: title}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a page number stays with its own tab and list, and a tree of more than 200 tasks has further pages', async () => {
  const {page, problems} = await open('tasks?view=done');
  const asked = [];
  // The preview has a handful of open tasks: they stand in for the done ones too, and its answers say there are more.
  await page.route(/\/api\/nocheh\/tasks\?state=(open|done)&parent=top/, async route => {
    const url = new URL(route.request().url());
    asked.push([url.searchParams.get('state'), url.searchParams.get('after')]);
    const after = url.searchParams.get('after');
    url.searchParams.delete('after');
    url.searchParams.set('state', 'open');
    const response = await route.fetch({url: url.href}),
      list = await response.json();
    list.next = after ? null : url.searchParams.get('limit');
    await route.fulfill({response, json: list});
  });
  await page.reload();
  const next = page.getByRole('main').getByRole('button', {name: 'Next'});
  await next.click();
  await page.getByRole('main').getByRole('button', {name: 'Previous', disabled: false}).waitFor();
  assert.deepEqual(asked.at(-1), ['done', '10']);
  // A link to the open tasks, not the tab: the tree starts at its first task.
  asked.length = 0;
  await page.evaluate(() => (location.hash = '#tasks'));
  await page.getByText(/^Tasks 1 to \d+$/).waitFor();
  assert.deepEqual(
    asked.filter(([state]) => state === 'open').map(([, after]) => after),
    [null],
  );
  await next.click();
  await page.getByText(/^Tasks 201 to \d+$/).waitFor();
  assert.deepEqual(asked.at(-1), ['open', '200']);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a reminder a person set says who and where, keeps its exact time and setter, and you keep up to 10 of your own', async () => {
  const {page, problems} = await open('tasks');
  const title = 'Water the greenhouse plants';
  // The task as the owner API gives it, the way the page reads it.
  const read = id =>
    page.evaluate(async id => {
      const headers = {'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''};
      return (await fetch('/api/nocheh/tasks/' + id, {headers})).json();
    }, id);
  const listed = await page.evaluate(async () => {
    const headers = {'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''};
    return (await (await fetch('/api/nocheh/tasks', {headers})).json()).tasks;
  });
  const task = listed.find(item => item.title === title);
  const person = task.reminders.find(item => item.set_by === 'person' && item.state === 'pending');
  assert.match(person.at, /:30\.000Z$/, 'set to the second');
  // The server renders who set it and where from the owner's reminder lines; the page has no words of its own for it.
  assert.match(person.source, /^👤 Set by .*Sam Rivera.*, a member in group .*Aurora planning/);
  assert.equal(task.reminders.find(item => item.set_by === 'owner').source, null);
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/nocheh/tasks/' + task.id))
      posts.push(request.postDataJSON());
  });
  await (await findTask(page, title)).getByRole('button', {name: `Edit “${title}”`}).click();
  const dialog = page.getByRole('dialog');
  // The line shows under the reminder still to come and under the one Telegram refused, which reads Not sent.
  const setBy = dialog.getByText(/Set by .*Sam Rivera.*a member in group .*Aurora planning/);
  // The closed fold says what is set in it, the refused reminder too.
  await dialog.getByRole('button', {name: /^More fields .*10 reminders · 1 reminder not sent/}).waitFor();
  await openMoreFields(dialog);
  await setBy.first().waitFor();
  assert.equal(await setBy.count(), 2);
  await dialog.getByText(/^Not sent · /).waitFor();
  // Nine of the owner's own are set: one more fills the task, and Add turns off.
  const add = dialog.getByRole('button', {name: 'Add reminder'});
  assert.equal(await add.isEnabled(), true);
  await add.click();
  await dialog.getByText('A task keeps up to 10 reminders of your own. Remove one to add another.').waitFor();
  assert.equal(await add.isDisabled(), true);
  await dialog.getByLabel('Reminder 11', {exact: true}).fill('2030-01-04T09:00');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Task saved.'}).waitFor();
  // The ones the owner didn't touch go back exactly as stored, the person's to the second; only the new one as typed.
  const stored = task.reminders.filter(item => item.state === 'pending').map(item => item.at);
  assert.deepEqual(posts.at(-1).reminders, [...stored, '2030-01-04T09:00']);
  const saved = await read(task.id);
  const kept = saved.reminders.find(item => item.at === person.at);
  assert.deepEqual({set_by: kept.set_by, source: kept.source}, {set_by: 'person', source: person.source});
  assert.equal(saved.reminders.find(item => item.at === '2030-01-04T09:00:00.000Z').set_by, 'owner');
  assert.equal(await setBy.count(), 2, 'it still names who set it');
  // A new time for the person's reminder makes it the owner's eleventh, which the server refuses in plain words.
  await dialog.getByLabel('Reminder 1', {exact: true}).fill('2030-01-05T09:00');
  assert.equal(await setBy.count(), 1, 'a reminder the owner changed is the owner’s');
  await dialog.getByRole('button', {name: 'Save'}).click();
  await dialog
    .getByText('A task keeps up to 10 reminders of your own, and one save can add at most 10. Remove one first.')
    .waitFor();
  assert.equal((await read(task.id)).reminders.find(item => item.at === person.at).set_by, 'person');
  await dialog.getByRole('button', {name: 'Discard'}).click();
  assert.equal(await setBy.count(), 2);
  assert.deepEqual(problems, []);
  await page.close();
});

test('today, upcoming and the board show tasks by date and status', async () => {
  const {page, problems} = await open('tasks?view=today');
  // Today's tasks are one table, under a line for each day.
  await page.getByRole('row').filter({hasText: 'Pay the rent'}).waitFor();
  await page
    .getByRole('table', {name: 'Tasks'})
    .getByRole('columnheader', {name: /^Today · /})
    .waitFor();
  await page.getByText('Book a dentist checkup').waitFor({state: 'detached'});
  await page.getByRole('radio', {name: /^Upcoming/}).click();
  // Where a task belongs stands in the List column, each name a link to that very thing.
  const flights = page.getByRole('row').filter({hasText: 'Book the Iceland flights'});
  await flights.getByText('Personal › Aurora planning › Iceland planning').waitFor();
  assert.equal(await flights.getByRole('link', {name: 'Aurora planning'}).getAttribute('href'), '#chats?chat=-10042');
  await page.getByRole('tab', {name: /Board/}).click();
  const board = page.getByLabel('Board');
  await board.getByRole('list', {name: 'In progress tasks'}).getByText('Draft the launch announcement').waitFor();
  await board.getByRole('list', {name: 'Waiting tasks'}).getByText('Check the booking page works').waitFor();
  await board.getByLabel('Status of “Book a dentist checkup”').selectOption({label: 'In progress'});
  await page.getByRole('status').filter({hasText: 'Moved to In progress.'}).waitFor();
  await board.getByRole('list', {name: 'In progress tasks'}).getByText('Book a dentist checkup').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the board shows four cards a column at a time, and an open chat leads back to the table or on to another chat', async () => {
  const {page, problems} = await open('tasks?view=board');
  const todo = page.getByLabel('Board').getByRole('list', {name: 'To do tasks'});
  await settles(todo.getByRole('listitem'), 4);
  await page.getByText(/^1–4 of \d+$/).waitFor();
  const first = await todo.getByRole('listitem').first().innerText();
  await page.getByRole('button', {name: 'Next To do tasks'}).click();
  await page.getByText(/^5–\d+ of \d+$/).waitFor();
  assert.notEqual(await todo.getByRole('listitem').first().innerText(), first);
  // A chat opens in place of the table of chats; another chat is one choice away, on the same sub-tab.
  await page.goto(origin + '/#chats?chat=-10042&tab=tools');
  await page.getByRole('heading', {name: 'Aurora planning', level: 2}).waitFor();
  assert.equal(await page.getByRole('table', {name: 'Chats'}).count(), 0);
  await page.getByLabel('Open another chat').selectOption(UPGRADED);
  await page.getByRole('heading', {name: 'Garden swap', level: 2}).waitFor();
  // An older link to the tools opens the sub-tab that has them now.
  await page.getByRole('tab', {name: 'Role and tools', selected: true}).waitFor();
  await above(page).getByRole('link', {name: 'All chats'}).click();
  await page.getByRole('table', {name: 'Chats'}).getByRole('link', {name: 'Garden swap'}).waitFor();
  assert.equal(new URL(page.url()).hash, '#chats');
  // Topic memory is a setting of every group, so a chat links to it in Settings; Sharing is one page of rules, with how
  // Nocheh asks when a fact from another chat could help folded under them.
  await page.goto(origin + '/#chats?chat=-10042&tab=memory');
  await page.getByRole('link', {name: 'Change topic memory'}).click();
  await page.getByRole('radiogroup', {name: 'Topic memory'}).waitFor();
  assert.match(new URL(page.url()).hash, /^#settings\?/);
  await page.goto(origin + '/#chats?view=rules');
  await page.getByText('When a fact from another chat could help').waitFor();
  assert.equal(await page.getByRole('tablist', {name: 'Sharing'}).count(), 0);
  await page
    .getByRole('table', {name: 'Sharing rules'})
    .getByRole('button', {name: 'Trip notes from the topic'})
    .waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('task statuses, priorities and columns are edited in Settings', async () => {
  const {page, problems} = await open('settings?view=tasks');
  const status = page.getByRole('list', {name: 'Statuses'}).getByLabel('Status name 3');
  const priority = page.getByLabel('Priority name Level 4');
  const bar = page.getByRole('region', {name: 'Save changes'});
  /** Names both, and answers what they were called. */
  const rename = async (column, level) => {
    const before = [await status.inputValue()];
    await status.fill(column);
    // Priorities are on the next sub-tab; the status edit is kept while it is shown.
    await page.getByRole('tab', {name: 'Priorities', exact: true}).click();
    before.push(await priority.inputValue());
    await priority.fill(level);
    await bar.getByRole('button', {name: 'Save'}).click();
    await bar.getByText('No unsaved changes').waitFor();
    return before;
  };
  const before = await rename('On hold', 'Now');
  // The time zone is in Settings › General only.
  assert.equal(await page.getByLabel('Time zone', {exact: true}).count(), 0);
  await page.goto(origin + '/#tasks?view=board');
  await page.getByLabel('Board').getByRole('list', {name: 'On hold tasks'}).waitFor();
  // Other tests go by the names there were.
  await page.goto(origin + '/#settings?view=tasks');
  await rename(...before);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a project gets its own stages in Settings, its board shows them, and it can go back to your statuses', async () => {
  const {page, problems} = await open('settings?view=tasks');
  const bar = page.getByRole('region', {name: 'Save changes'});
  await page.getByLabel('Stages for').selectOption({label: 'Garden redesign'});
  await page.getByText('Garden redesign uses your statuses.', {exact: false}).waitFor();
  await page.getByRole('button', {name: 'Give Garden redesign its own stages'}).click();
  // The new list starts as a copy of your statuses; one is renamed and one is added.
  const stages = page.getByRole('list', {name: 'Stages of Garden redesign'});
  await stages.getByLabel('Status name 2').fill('Planting');
  await page.getByRole('button', {name: 'Add stage'}).click();
  await stages.getByRole('listitem').last().getByRole('textbox').fill('Watering');
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  const garden = await page
    .locator('#status-list option', {hasText: 'Garden redesign (own stages)'})
    .getAttribute('value');
  assert.equal(new URL(page.url()).hash, '#settings?view=tasks&project=' + garden);
  // Your own statuses are as they were.
  await page.getByLabel('Stages for').selectOption({label: 'Every list (your statuses)'});
  assert.notEqual(
    await page.getByRole('list', {name: 'Statuses'}).getByLabel('Status name 2').inputValue(),
    'Planting',
  );
  // The project's board has its stages as columns; every other list keeps yours.
  await page.goto(origin + '/#tasks?view=board&list=' + garden);
  await page.getByLabel('Board').getByRole('list', {name: 'Planting tasks'}).waitFor();
  await page.getByLabel('Board').getByRole('list', {name: 'Watering tasks'}).waitFor();
  await page.goto(origin + '/#tasks?view=board&list=personal');
  await page.getByLabel('Board').getByRole('list').first().waitFor();
  assert.equal(await page.getByLabel('Board').getByRole('list', {name: 'Planting tasks'}).count(), 0);
  // An archived project is offered only while it has its own stages, and says that it is archived.
  const lists = /\/api\/nocheh\/tasks\?limit=1$/;
  await page.route(lists, async route => {
    const response = await route.fetch();
    const json = await response.json();
    for (const scope of json.scopes) if (scope.id !== 'personal') scope.state = 'archived';
    await route.fulfill({response, json});
  });
  await page.goto(origin + '/#settings?view=tasks');
  await page.locator('#status-list option', {hasText: 'archived'}).waitFor({state: 'attached'});
  assert.deepEqual(await page.locator('#status-list option').allTextContents(), [
    'Every list (your statuses)',
    'Garden redesign (archived, own stages)',
  ]);
  await page.unroute(lists);
  await page.reload();
  // Back to your statuses: the project's tasks take the one of the same kind.
  await page.getByLabel('Stages for').selectOption({label: 'Garden redesign (own stages)'});
  await page.getByRole('button', {name: 'Use your statuses again'}).click();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await page.locator('#status-list option', {hasText: '(own stages)'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a project’s page says which stages its tasks use and leads to them in Settings, and Back returns', async () => {
  const {page, problems} = await open('projects?project=' + 'ab'.repeat(32) + '&tab=role');
  const bar = page.getByRole('region', {name: 'Save changes'});
  await page.getByText('Uses your statuses: ', {exact: false}).waitFor();
  await page.getByRole('link', {name: 'Change task stages'}).click();
  await page.getByRole('button', {name: 'Give Aurora field guide its own stages'}).click();
  const stages = page.getByRole('list', {name: 'Stages of Aurora field guide'});
  await stages.getByLabel('Status name 1').fill('Idea');
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.goBack();
  await page.getByText('Its own: Idea, ', {exact: false}).waitFor();
  await page.getByRole('link', {name: 'Change task stages'}).click();
  await stages.waitFor();
  await page.getByRole('button', {name: 'Use your statuses again'}).click();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a topic is tracked from the Topics tab: its row changes stage, opens its task, and stops tracking', async () => {
  const {page, problems} = await open('tasks?view=topics');
  // Every live project with its groups; a topic that is not tracked waits in its group's fold, and Track is one press.
  const table = page.getByRole('table', {name: 'Topics'});
  const garden = table.getByRole('link', {name: 'Garden redesign'});
  assert.equal(await garden.getAttribute('href'), '#projects?project=' + '9'.repeat(64));
  assert.equal(
    await table.getByRole('link', {name: 'Night sky club'}).getAttribute('href'),
    '#chats?chat=' + NEW_GROUP,
  );
  assert.equal(await table.getByText('Personal', {exact: true}).count(), 0, 'a topic is always a project’s');
  await page.getByRole('button', {name: 'Show what is in the topics of Night sky club that are not tracked'}).click();
  await page.getByRole('button', {name: 'Track Meteor watch'}).click();
  await page.getByText('Meteor watch is tracked.').waitFor();
  const row = table.getByRole('row', {name: /Meteor watch/});
  // The row starts at the first stage; its sign leads to the chat, its name to the task.
  const stage = row.getByLabel('Status of “Meteor watch”');
  await stage.waitFor();
  assert.equal(await stage.inputValue(), 'todo');
  assert.equal(
    await row.getByRole('link', {name: 'Open the chat Meteor watch'}).getAttribute('href'),
    '#chats?chat=' + encodeURIComponent(chatIdFor('telegram', '-10088', '3')),
  );
  // The stage changes in the row.
  await stage.selectOption({label: 'In progress'});
  await page.getByText('Moved to In progress.').waitFor();
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Status of “Meteor watch”"]')?.value === 'doing',
  );
  // A tracked topic is not offered again; the group itself still is.
  assert.equal(await page.getByRole('button', {name: 'Track Meteor watch'}).count(), 0);
  await page.getByRole('button', {name: 'Track Night sky club'}).waitFor();
  // A topic Telegram would not let Nocheh rename says what to change (ADR-0394).
  const listed = /\/api\/nocheh\/tasks\?.*topics=1/;
  await page.route(listed, async route => {
    const real = await (await route.fetch()).json();
    for (const task of real.tasks) task.topic_problem = 'no_permission';
    await route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(real)});
  });
  await page.reload();
  await row.getByText('Make Nocheh an admin of the group that can manage topics', {exact: false}).waitFor();
  await page.unroute(listed);
  await page.reload();
  await row.waitFor();
  assert.equal(await row.getByText('manage topics', {exact: false}).count(), 0);
  // The row is an ordinary task: it opens with its history.
  await row.getByRole('button', {name: 'Edit Meteor watch'}).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByText('Status: To do → In progress').waitFor();
  await drawer.getByRole('button', {name: 'Close'}).click();
  await drawer.waitFor({state: 'detached'});
  // Stopping takes the row away and keeps the task in its list.
  await row.getByRole('button', {name: 'Stop tracking Meteor watch'}).click();
  await page.getByText('Meteor watch is no longer tracked. Its task stays in its list.').waitFor();
  await stage.waitFor({state: 'detached'});
  await page.getByRole('tab', {name: /^Open/}).click();
  await page.getByRole('table', {name: 'Tasks'}).getByRole('button', {name: 'Edit “Meteor watch”'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the stage in Telegram topic names is a switch in Settings, on until it is turned off', async () => {
  const {page, problems} = await open('settings?view=tasks');
  const bar = page.getByRole('region', {name: 'Save changes'});
  const names = page.getByRole('switch', {name: 'Show the stage in Telegram topic names'});
  assert.equal(await names.isChecked(), true);
  await names.click();
  await page.getByText('Off: tracked topics keep their own names.').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.reload();
  await page.getByText('Off: tracked topics keep their own names.').waitFor();
  assert.equal(await names.isChecked(), false);
  // On again, so the rest of the fixture is as it was.
  await names.click();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await names.isChecked(), true);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a group’s pinned task list is one switch, on a project’s Topics tab and on the group’s own page, off until it is turned on', async () => {
  const {page, problems} = await open('tasks?view=topics&list=' + '8'.repeat(64));
  // The switch is on the group's own line; what a pinned list is, is said once under the table.
  const row = page.getByRole('table', {name: 'Topics'}).getByRole('row', {name: /Aurora planning/});
  const turn = row.getByRole('switch', {name: 'Pin task list in Aurora planning'});
  await row.getByTitle('Off: Nocheh sends no message here.').waitFor();
  assert.equal(await turn.isChecked(), false);
  // ADR-0402: one switch. The "Open board" button comes with the message and has no switch of its own.
  assert.equal(await row.getByRole('switch').count(), 1);
  // On: Nocheh pins one message in that group, and the row says what became of it.
  await turn.click();
  await page.getByText('Nocheh will pin the task list in Aurora planning.').waitFor();
  await row.getByTitle('On. The task list is pinned in the group.').waitFor();
  assert.equal(await turn.isChecked(), true);
  // What needs the owner shows as one link, which leads to the group's own page, where it says what to change.
  const listed = /\/api\/nocheh\/tasks\/status-messages\?/;
  const answerWith = change =>
    page.route(listed, async route => {
      const real = await (await route.fetch()).json();
      await route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(change(real))});
    });
  const look = row.getByRole('link', {name: 'Needs a look'});
  // Once the bot has its main Mini App and the list is pinned, there is nothing to look at.
  await answerWith(real => ({...real, app: true}));
  await page.reload();
  await turn.waitFor();
  assert.equal(await look.count(), 0);
  await page.unroute(listed);
  // A message Telegram would not let Nocheh pin says what to change (ADR-0396).
  await answerWith(real => ({
    ...real,
    app: true,
    groups: real.groups.map(group => ({...group, state: 'not_pinned'})),
  }));
  await page.reload();
  assert.equal(await look.getAttribute('href'), '#chats?chat=-10042&tab=tasks');
  await page.goto(origin + '/#chats?chat=-10042&tab=tasks');
  const card = page.getByRole('region', {name: 'Pin task list in this group'});
  await card.getByText('an admin of the group with the “Pin messages” right', {exact: false}).waitFor();
  await page.unroute(listed);
  // The button under the message waits for the bot's main Mini App, and the group's page says where to set it.
  await answerWith(real => ({...real, app: false}));
  await page.reload();
  await card
    .getByText('Its “Open board” button is not shown yet: the bot has no main Mini App.', {exact: false})
    .waitFor();
  assert.equal(
    await card.getByRole('link', {name: 'Settings › Telegram › Mini app'}).getAttribute('href'),
    '#settings?view=telegram&tab=miniapp',
  );
  await page.unroute(listed);
  // Once the bot has one, it says who the button serves.
  await answerWith(real => ({...real, app: true}));
  await page.reload();
  await card.getByText('Its “Open board” button opens the project’s board for members', {exact: false}).waitFor();
  await page.unroute(listed);
  // The same switch is on the group's own page in Chats, under its project.
  await page.goto(origin + '/#chats?chat=-10042&tab=tasks');
  const own = card.getByRole('switch', {name: 'Pin task list in Aurora planning'});
  await card.getByText('On. The task list is pinned in the group.').waitFor();
  assert.equal(await own.isChecked(), true);
  // Off again there: the message is removed, and the Topics tab says the same. The fixture is as it was.
  await own.click();
  await page.getByText('Nocheh removes its task list from Aurora planning.').waitFor();
  await card.getByText('Off: Nocheh sends no message here.').waitFor();
  await page.goto(origin + '/#tasks?view=topics&list=' + '8'.repeat(64));
  await row.getByTitle('Off: Nocheh sends no message here.').waitFor();
  assert.equal(await turn.isChecked(), false);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a group’s page shows how the group works, and the owner’s own note is kept until Nocheh is asked to learn it again', async () => {
  const {page, problems} = await open('chats?chat=-10042&tab=tasks');
  const card = page.getByRole('region', {name: 'How this group works'});
  const bar = page.getByRole('region', {name: 'Save changes'});
  await card.getByText('Not learned yet.', {exact: false}).waitFor();
  const note = card.getByRole('textbox', {name: 'Workflow note'});
  // The note is saved at the top like every other edit; the card has no Save of its own.
  assert.equal(await card.getByRole('button', {name: 'Save'}).count(), 0);
  await note.fill('Builders hand work to review; a tick on the plan list means the next person’s turn.');
  await bar.getByText('1 unsaved change').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await card.getByText('Written by you', {exact: false}).waitFor();
  if (process.env.NOCHEH_SHOT) await card.screenshot({path: process.env.NOCHEH_SHOT});
  // Learn again hands it back to Nocheh; the note stays until a new one is written.
  await card.getByRole('button', {name: 'Learn again'}).click();
  await page.getByText('Nocheh learns it again from the group’s messages now.').waitFor();
  await card.getByText('Learned by Nocheh', {exact: false}).waitFor();
  assert.equal(
    await note.inputValue(),
    'Builders hand work to review; a tick on the plan list means the next person’s turn.',
  );
  // An emptied note is gone, and the fixture is as it was.
  await note.fill('');
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await card.getByText('Not learned yet.', {exact: false}).waitFor();
  // Beside the owner’s text on the project, the messages may have nothing to add (ADR-0459): learned, and empty.
  await page.route(/\/api\/nocheh\/tasks\/workflows\?group=/, async route => {
    const learned = {written_by: 'nocheh', messages: 240, written_at: '2030-01-01T12:00:00Z', learning: false};
    return route.fulfill({json: {...(await (await route.fetch()).json()), ...learned}});
  });
  await page.reload();
  await card.getByText('Nocheh read 240 messages on', {exact: false}).waitFor();
  await card.getByText('They add nothing to “How this project works”.', {exact: false}).waitFor();
  if (process.env.NOCHEH_SHOT) await card.screenshot({path: process.env.NOCHEH_SHOT.replace('.png', '-empty.png')});
  assert.deepEqual(problems, []);
  await page.close();
});

test('a project’s page holds the owner’s own words on how the project works, empty until the owner writes them', async () => {
  // ADR-0459: each read of a message in one of the project’s groups gets them beside that group’s own note.
  const {page, problems} = await open('projects?tab=role&project=' + 'ab'.repeat(32));
  const card = page.getByRole('region', {name: 'How this project works'});
  const words = card.getByRole('textbox', {name: 'How this project works'});
  const bar = page.getByRole('region', {name: 'Save changes'});
  await words.waitFor();
  assert.equal(await words.inputValue(), '');
  // One Save, at the top of the page, for these words and the project’s role and skills alike.
  assert.equal(await page.getByRole('button', {name: 'Save', exact: true}).count(), 1);
  await words.fill('Not this.');
  await bar.getByRole('button', {name: 'Discard'}).click();
  assert.equal(await words.inputValue(), '');
  await words.fill('Mira reviews every change. A task is done once its work is on the site.\n');
  await bar.getByText('1 unsaved change').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.reload();
  await card.getByText('Written by you on', {exact: false}).waitFor();
  assert.equal(await words.inputValue(), 'Mira reviews every change. A task is done once its work is on the site.');
  if (process.env.NOCHEH_SHOT) await card.screenshot({path: process.env.NOCHEH_SHOT});
  // Emptied, it is gone, and the fixture is as it was.
  await words.fill('');
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await card.getByText('Written by you on', {exact: false}).waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('old work in the backlog is counted, closed at once and opened again', async () => {
  // ADR-0497: the preview's garden has two open tasks nobody mentioned for 95 and 70 days.
  const {page, problems} = await open('tasks?view=backlog');
  const table = page.getByRole('table', {name: 'Tasks'});
  await table.getByText('Compare the old fence quotes').waitFor();
  const closing = page.getByRole('button', {name: 'Close old tasks'});
  await closing.click();
  const dialog = page.getByRole('dialog', {name: 'Close old tasks'});
  await dialog.getByText(/^2 of \d+ tasks would close\. \d+ would stay open\.$/).waitFor();
  const days = dialog.getByLabel('Days without a mention');
  await days.fill('80');
  await dialog.getByText(/^1 of \d+ tasks would close\./).waitFor();
  await dialog.getByRole('button', {name: 'Close 1 task', exact: true}).waitFor();
  await days.fill('300');
  await dialog.getByText('No open task is that old.').waitFor();
  assert.equal(await dialog.getByRole('button', {name: 'Close', exact: true}).last().isDisabled(), true);
  await days.fill('0');
  await dialog.getByText('Enter a number of days from 1 to 3650.').waitFor();
  await days.fill('60');
  if (process.env.NOCHEH_SHOT) await page.screenshot({path: process.env.NOCHEH_SHOT});
  await dialog.getByRole('button', {name: 'Close 2 tasks'}).click();
  await page.getByText('2 tasks closed. “Close old tasks” can open them again.').waitFor();
  await table.getByText('Compare the old fence quotes').waitFor({state: 'detached'});
  // They are in Dropped with the reason, and the same window takes the closing back.
  await page.getByRole('tab', {name: 'Finished'}).click();
  await page.getByRole('radio', {name: /^Dropped/}).click();
  await table.getByRole('button', {name: 'Compare the old fence quotes'}).click();
  await page.getByText('Reason: Nobody mentioned it for 60 days.').waitFor();
  await escape(page);
  await page.getByRole('tab', {name: /^Open/}).click();
  await page.getByRole('radio', {name: /^Backlog/}).click();
  await closing.click();
  await dialog.getByText('No open task is that old.').waitFor();
  await dialog.getByText(/^You closed 2 tasks this way on /).waitFor();
  if (process.env.NOCHEH_SHOT) await page.screenshot({path: process.env.NOCHEH_SHOT.replace(/(\.\w+)$/, '-undo$1')});
  await dialog.getByRole('button', {name: 'Open them again'}).click();
  await page.getByText('2 tasks open again.').waitFor();
  await table.getByText('Compare the old fence quotes').waitFor();
  // Nobody mentions a personal task in a chat.
  await page.getByRole('radio', {name: /^Personal/}).click();
  await closing.waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('a history scan the owner approved shows on the Updates tab with how far it got, and Stop while it runs', async () => {
  const {page, problems} = await open('tasks?view=updates');
  const id = 'a'.repeat(64);
  const scan = {
    id,
    project: '8'.repeat(64),
    project_name: 'Aurora field guide',
    state: 'running',
    groups: 2,
    group_at: 1,
    messages: 120,
    windows: 3,
    added: 7,
    changed: 2,
    left_out: 1,
    problem: null,
    rebuild: false,
    looks: false,
    created_at: '2030-01-01T00:00:00Z',
    finished_at: null,
  };
  await page.route(/\/api\/nocheh\/tasks\/scans\?/, route =>
    route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({scans: [scan]})}),
  );
  let stopped = false;
  await page.route(/\/api\/nocheh\/tasks\/scans\/a{64}\/stop$/, route => {
    stopped = true;
    return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({id, state: 'stopped'})});
  });
  await page.reload();
  const card = page.getByRole('region', {name: 'History scans'});
  await card
    .getByText('Reading group 1 of 2: 120 messages read, 7 tasks added, 2 changed, 1 guess left out.')
    .waitFor();
  // After the messages it looks once more at each open task; the owner may also ask for those looks alone.
  Object.assign(scan, {looks: true});
  await page.reload();
  await card
    .getByText(
      'Looking once more at each open task, group 1 of 2: 120 messages read, 7 tasks added, 2 changed, 1 guess left out.',
    )
    .waitFor();
  Object.assign(scan, {groups: 1, messages: 0, added: 0, rebuild: true});
  await page.reload();
  await card.getByText('Aurora field guide (open tasks looked at again)').waitFor();
  await card
    .getByText(
      'Looking once more at each open task: 2 changed, 1 guess left out. Updates from messages wait until it ends.',
    )
    .waitFor();
  await card.getByRole('button', {name: 'Stop'}).click();
  await page.getByText('Stopped. What it wrote stays.').waitFor();
  assert.equal(stopped, true);
  // A reading that has ended waits in a fold under the changes.
  Object.assign(scan, {state: 'done', finished_at: '2030-01-01T01:00:00Z'});
  await page.reload();
  await page.getByRole('button', {name: 'Past readings of old messages (1)'}).click();
  await page.getByText('Done: 2 changed, 1 guess left out.', {exact: false}).waitFor();
  assert.equal(await card.count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('auto update is a switch in Settings, on until it is turned off; its Updates tab keeps what it left out', async () => {
  const {page, problems} = await open('settings?view=tasks');
  const bar = page.getByRole('region', {name: 'Save changes'});
  const auto = page.getByRole('switch', {name: 'Keep tasks current from group messages'});
  assert.equal(await auto.isChecked(), true);
  await auto.click();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await auto.isChecked(), false);
  await page.getByText('Off: tasks change only when someone changes them.').waitFor();
  // Off: the Updates tab says so, counts nothing and leads to the switch.
  await page.goto(origin + '/#tasks?view=updates');
  await page.getByText('Updates from group messages are off', {exact: false}).waitFor();
  await page.getByRole('tab', {name: 'Updates', exact: true}).waitFor();
  await page.getByRole('main').getByRole('link', {name: 'Settings › Tasks'}).click();
  await auto.click();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.equal(await auto.isChecked(), true);
  // On: auto update asks nobody (ADR-0433), so the tab counts nothing; Left out lists its guesses with the message they
  // came from.
  await page.goto(origin + '/#tasks?view=updates');
  await page.getByRole('tab', {name: 'Updates', exact: true}).waitFor();
  await page.getByRole('radiogroup', {name: 'Show updates'}).getByText('Left out').click();
  const table = page.getByRole('table', {name: 'Updates'});
  const priority = table.getByRole('row', {name: /Draft the launch announcement/});
  await priority.getByText('Priority: Urgent', {exact: true}).waitFor();
  await priority.getByText('The launch may have moved to this week.').waitFor();
  assert.deepEqual(
    await Promise.all(
      ['Studio launch', 'Aurora planning'].map(name => priority.getByRole('link', {name}).getAttribute('href')),
    ),
    ['#projects?project=' + '8'.repeat(64), '#chats?chat=-10042'],
  );
  assert.match(
    await priority.getByRole('link', {name: 'Open the message'}).getAttribute('href'),
    /#messages\?source=(e2){32}$/,
  );
  const added = table.getByRole('row', {name: /Order more seed trays/});
  await added.getByText('New task', {exact: true}).waitFor();
  assert.equal(await table.getByText('Label the seed trays').count(), 0, 'a change Nocheh made needs no look');
  // One from a message that was read after a newer one says why it was left out (ADR-0501).
  const older = table.getByRole('row', {name: /Pick the photos/});
  await older.getByText('The task moved on after this was sent.').waitFor();
  await older.getByRole('button', {name: 'Dismiss the change to Pick the photos'}).click();
  await older.waitFor({state: 'detached'});
  // Dismiss leaves the task list as it is; Apply makes the change as the owner's own.
  await added.getByRole('button', {name: 'Dismiss the change to Order more seed trays'}).click();
  await page.getByText('Dismissed. The task stays as it is.').waitFor();
  await added.waitFor({state: 'detached'});
  await priority.getByRole('button', {name: 'Apply the change to Draft the launch announcement'}).click();
  await page.getByText('Draft the launch announcement is updated.').waitFor();
  await page.getByText('Nothing left out').waitFor();
  // What was dismissed stays in a fold.
  await page.getByRole('button', {name: 'Dismissed or replaced (2)'}).click();
  await page
    .getByRole('table', {name: 'Dismissed or replaced'})
    .getByRole('row', {name: /Order more seed trays/})
    .getByText('Dismissed', {exact: true})
    .waitFor();
  // Changes holds only what was changed: by Nocheh, each with Undo, or by the owner from a guess.
  await page.getByRole('radiogroup', {name: 'Show updates'}).getByText('Changes').click();
  const made = table.getByRole('row', {name: /Label the seed trays/});
  await made.getByText('Stage: In progress').waitFor();
  await made.getByRole('button', {name: 'Undo the change to Label the seed trays'}).waitFor();
  await priority.getByText('Applied by you').waitFor();
  assert.equal(await added.count(), 0, 'a guess that was dismissed changed nothing');
  // A change Nocheh made shows in its task's history with the message it read and its reason.
  await made.getByRole('button', {name: 'Label the seed trays', exact: true}).click();
  const nochehs = page
    .getByRole('dialog')
    .getByRole('list', {name: 'History'})
    .getByRole('listitem')
    .filter({hasText: 'Reason: Mira says she started labelling the trays.'});
  await nochehs.getByText(/^From a message by Mira Chen in .+/).waitFor();
  assert.match(
    await nochehs.getByRole('link', {name: 'Open the message'}).getAttribute('href'),
    /#messages\?source=(e1){32}$/,
  );
  await page.getByRole('dialog').getByRole('button', {name: 'Close'}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});
  await priority.getByRole('button', {name: 'Draft the launch announcement'}).click();
  const drawer = page.getByRole('dialog');
  const change = drawer
    .getByRole('list', {name: 'History'})
    .getByRole('listitem')
    .filter({hasText: /→ (Urgent|Now)/});
  await change.waitFor();
  // Undone from the task's history, like any change.
  await change.getByRole('button', {name: /^Undo/}).click();
  await page.getByRole('status').filter({hasText: 'Change undone.'}).waitFor();
  await drawer.getByRole('button', {name: 'Close'}).click();
  await drawer.waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('a change read from a pull request names it in Updates and in the task’s history, with a link', async () => {
  // ADR-0458: each group of a project reads the news of its code with its own chat, so a row names the group too.
  const {page, problems} = await open('tasks?view=updates');
  const row = page.getByRole('table', {name: 'Updates'}).getByRole('row', {name: /Check the booking page works/});
  await row.getByText('Pull request #12 in widgets, approved', {exact: true}).waitFor();
  await row.getByText('Studio launch › Aurora planning').waitFor();
  // A stage goes by its name of today: the statuses test above renames this one.
  await row.getByText('Stage: Waiting', {exact: true}).waitFor();
  const address = 'https://github.com/example-org/widgets/pull/12';
  assert.equal(await row.getByRole('link', {name: 'Open on GitHub'}).getAttribute('href'), address);
  assert.equal(await row.getByRole('link', {name: 'Open the message'}).count(), 0);
  await row.getByRole('button', {name: 'Check the booking page works', exact: true}).click();
  const change = page
    .getByRole('dialog')
    .getByRole('list', {name: 'History'})
    .getByRole('listitem')
    .filter({hasText: 'Reason: The pull request is approved'});
  await change.getByText(/^From pull request #12 in widgets, approved by Sam Reed/).waitFor();
  assert.equal(await change.getByRole('link', {name: 'Open on GitHub'}).getAttribute('href'), address);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a change Nocheh made is undone from its row in Updates, and one that can’t be opens its task', async () => {
  const {page, problems} = await open('home');
  // The first is a reaction only an export lists: it is read under an id of its own, while the task's history names the
  // message it is on (ADR-0464).
  await page.route(/\/api\/nocheh\/tasks\/updates\?show=all/, async route => {
    const response = await route.fetch(),
      list = await response.json();
    for (const row of list.updates)
      if (row.applied.some(change => change.title === 'Check the booking page works'))
        Object.assign(row, {message: row.event, event: 'c0'.repeat(32)});
    await route.fulfill({response, json: list});
  });
  await page.goto(origin + '/#tasks?view=updates');
  const table = page.getByRole('table', {name: 'Updates'});
  const undo = title => table.getByRole('button', {name: 'Undo the change to ' + title});
  await undo('Check the booking page works').click();
  await page.getByRole('status').filter({hasText: 'Change undone.'}).waitFor();
  await table
    .getByRole('row', {name: /Check the booking page works/})
    .getByText('Undone')
    .waitFor();
  // The undo is a change of the task like any other; undoing it there leaves the fixture as it was.
  await table.getByRole('button', {name: 'Check the booking page works', exact: true}).click();
  const drawer = page.getByRole('dialog');
  const history = drawer.getByRole('list', {name: 'History'}).getByRole('listitem');
  await history.filter({hasText: 'Undid a change'}).getByRole('button', {name: /^Undo/}).click();
  await page.waitForFunction(() => document.querySelector('#task-panel-status')?.value === 'waiting');
  await drawer.getByRole('button', {name: 'Close'}).click();
  await drawer.waitFor({state: 'detached'});
  // This one kept nothing to put back.
  await undo('Label the seed trays').click();
  await page.getByText('The task changed again after this. Its history shows what can be undone.').waitFor();
  await drawer.getByText('Reason: Mira says she started labelling the trays.').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('off-site storage connects from one Cloudflare token or a Backblaze key, then saves with the passphrase', async () => {
  const {page, problems} = await open('settings?view=privacy&tab=offsite');
  // Off-site copies is one card: its switch comes first, and its settings show only once it is on.
  const sending = page.getByRole('switch', {name: 'Off-site copies'});
  assert.equal(await page.getByRole('radiogroup', {name: 'Storage'}).count(), 0);
  await page.getByText('Off: backups stay only on this machine.').waitFor();
  await sending.click();
  const storage = page.getByRole('radiogroup', {name: 'Storage'});
  assert.equal(await storage.getByRole('radio', {name: 'Cloudflare'}).getAttribute('aria-checked'), 'true');
  // Cloudflare is set up in a window with two numbered steps and a status line.
  await page.getByRole('button', {name: 'Connect Cloudflare'}).click();
  const setup = page.getByRole('dialog', {name: 'Connect Cloudflare R2'});
  await setup.getByRole('status').filter({hasText: 'Waiting for the token…'}).waitFor();
  // Cloudflare opens its token page with both permissions already chosen.
  const link = new URL(await setup.getByRole('link', {name: 'Open Cloudflare'}).getAttribute('href'));
  assert.equal(link.searchParams.get('name'), 'nocheh-offsite-setup');
  assert.deepEqual(JSON.parse(link.searchParams.get('permissionGroupKeys')), [
    {key: 'workers_r2', type: 'edit'},
    {key: 'account_api_tokens', type: 'edit'},
  ]);
  const token = page.locator('#offsite-cloudflare-token');
  await token.fill('refused');
  await page.getByRole('button', {name: 'Connect', exact: true}).click();
  const refused = page.getByRole('alert').filter({hasText: 'Cloudflare didn’t accept this token'});
  await refused.waitFor();
  assert.doesNotMatch(await refused.textContent(), /nocheh-offsite-setup/);
  // A stop after the token was accepted leaves it for another try, and says where to delete it.
  await token.fill('no-r2');
  await page.getByRole('button', {name: 'Connect', exact: true}).click();
  const stopped = page.getByRole('alert').filter({hasText: 'R2 isn’t turned on'});
  await stopped.waitFor();
  assert.match(await stopped.textContent(), /delete “nocheh-offsite-setup”/);
  // A token that reaches two accounts asks which one.
  await token.fill('two-accounts');
  await page.getByRole('button', {name: 'Connect', exact: true}).click();
  await page.locator('#offsite-cloudflare-account').selectOption({label: 'Example work'});
  await page.getByRole('button', {name: 'Connect', exact: true}).click();
  const done = page.getByRole('status').filter({hasText: 'Connected to bucket nocheh-backups.'});
  await done.waitFor();
  assert.match(
    await done.textContent(),
    /locked for 7 days.*Now choose a passphrase below if you want one, and save\./,
  );
  await page.getByText('Connected. Copies go to bucket nocheh-backups.').waitFor();
  assert.equal(await setup.count(), 0, 'the setup window closes once connected');
  assert.equal(await token.count(), 0, 'the token form closes once connected');
  // Turning copies on is still the owner's unsaved edit, and saves with the passphrase.
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.getByText('1 unsaved change').waitFor();
  // The passphrase is optional; without one the page warns that copies are not encrypted.
  const plain = page.getByText('Copies are not encrypted.');
  await plain.waitFor();
  await page.locator('#NOCHEH_OFFSITE_PASSPHRASE').fill('short');
  assert.equal(await plain.count(), 0, 'the warning goes once a passphrase is typed');
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  // A saved passphrase shows as masked dots with a green Saved mark, and the switch stays on.
  const passphrase = page.locator('#NOCHEH_OFFSITE_PASSPHRASE');
  assert.equal(await passphrase.inputValue(), '');
  assert.equal(await passphrase.getAttribute('placeholder'), '••••••••••••');
  await passphrase.locator('xpath=..').getByText('Saved', {exact: true}).waitFor();
  assert.equal(await sending.getAttribute('aria-checked'), 'true');
  // Backblaze fills everything from a key limited to one bucket. Choosing it alone saves nothing.
  await storage.getByRole('radio', {name: 'Backblaze'}).click();
  assert.equal(await bar.getByText('No unsaved changes').count(), 1);
  await page.getByRole('button', {name: 'Connect Backblaze'}).click();
  const backblaze = page.getByRole('dialog', {name: 'Connect Backblaze B2'});
  await backblaze.getByText('Keep only the last version', {exact: false}).waitFor();
  await backblaze.getByRole('status').filter({hasText: 'Waiting for the key…'}).waitFor();
  await page.locator('#offsite-backblaze-key-id').fill('0041example');
  await page.getByLabel('Application key').fill('K004example');
  await backblaze.getByRole('status').filter({hasText: 'Key pasted. Press Connect.'}).waitFor();
  await page.getByRole('button', {name: 'Connect', exact: true}).click();
  await page.getByRole('status').filter({hasText: 'Connected to bucket example-backups.'}).waitFor();
  assert.equal(await backblaze.count(), 0, 'the setup window closes once connected');
  await bar.getByText('No unsaved changes').waitFor();
  // Other S3 storage keeps every field to fill in by hand, and is saved with Save.
  await storage.getByRole('radio', {name: 'Other S3'}).click();
  assert.equal(await page.locator('#NOCHEH_OFFSITE_ENDPOINT').inputValue(), 'https://s3.us-west-004.backblazeb2.com');
  await page.locator('#NOCHEH_OFFSITE_BUCKET').fill('example-other');
  await bar.getByText('2 unsaved changes').waitFor();
  // Going back drops what was typed for it.
  await storage.getByRole('radio', {name: 'Backblaze'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.getByText('Connected. Copies go to bucket example-backups.').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Connections is a tree: you and each live project, with their services under them', async () => {
  // ADR-0271: a project's own page shows the same rows for that project only.
  const {page, problems} = await open('connections');
  const tree = page.getByRole('table', {name: 'Connections', exact: true});
  await tree.getByRole('link', {name: 'Connect GitLab for Aurora field guide'}).waitFor();
  const names = await tree
    .locator('tbody tr')
    .evaluateAll(rows => rows.map(row => row.querySelector('a, span.font-medium').textContent.trim()));
  const aurora = names.indexOf('Aurora field guide');
  assert.deepEqual(names.slice(0, 5), ['You', 'Notion', 'Gmail', 'Google Sheets', 'GitHub']);
  assert.deepEqual(names.slice(aurora + 1, aurora + 5), ['Notion', 'GitHub', 'Google Sheets', 'GitLab']);
  // Folding you hides only what is yours.
  await tree.getByRole('button', {name: 'Hide what is in You'}).click();
  await tree.getByRole('link', {name: 'Connect Gmail for you'}).waitFor({state: 'detached'});
  await tree.getByRole('link', {name: 'Connect GitLab for Aurora field guide'}).waitFor();
  await tree.getByRole('button', {name: 'Show what is in You'}).click();
  // Nothing here waits for a Save, and a project's name leads to the project.
  assert.equal(await page.getByRole('region', {name: 'Save changes'}).count(), 0);
  await tree.getByRole('link', {name: 'Aurora field guide', exact: true}).click();
  await page.getByRole('tab', {name: 'Connections'}).click();
  const own = page.getByRole('table', {name: 'This project’s connections'});
  await own.getByRole('link', {name: 'Connect GitLab for Aurora field guide'}).waitFor();
  assert.equal(await own.locator('tbody tr').count(), 4);
  // Without Google keys, Google Sheets starts them right there, for the project the owner is on.
  await own.getByRole('link', {name: 'Connect Google Sheets for Aurora field guide'}).click();
  const card = page.getByRole('dialog', {name: 'Google Sheets for Aurora field guide'});
  await card.getByRole('button', {name: 'Set up Google Sheets'}).click();
  const setup = page.getByRole('dialog', {name: 'Connect Google Sheets'});
  await setup.getByRole('link', {name: 'Google Sheets API'}).waitFor();
  await setup.getByRole('status').filter({hasText: 'Waiting for your Google keys…'}).waitFor();
  assert.equal(await setup.getByRole('link', {name: 'Gmail API'}).count(), 0);
  await escape(page);
  await setup.waitFor({state: 'detached'});
  await card.waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Notion is connected through its sign-in, turned on with an approval choice, and disconnected', async () => {
  const {page, problems} = await open('connections');
  // ADR-0271: the row's pill opens the service in a panel over the list, and the address names it.
  await page.getByRole('link', {name: 'Connect Notion for you'}).click();
  const card = page.getByRole('dialog', {name: 'Your Notion'});
  await card.getByText('Not connected').waitFor();
  assert.match(page.url(), /#connections\?service=notion$/);
  // There is nothing to turn on before the sign-in, and nothing here waits for a Save.
  assert.equal(await card.getByRole('switch', {name: 'Use Notion'}).count(), 0);
  assert.equal(await page.getByRole('region', {name: 'Save changes'}).count(), 0);
  // Notion's sign-in returns to the dashboard, which finishes it and cleans the address.
  await card.getByRole('button', {name: 'Connect Notion'}).click();
  await page.getByRole('status').filter({hasText: 'Notion is connected.'}).waitFor();
  await card.getByText('Connected, off').waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.match(page.url(), /#connections\?service=notion$/);
  // The switch comes first: while it is off, the sign-in and Ask me first stay folded away.
  await card.getByText('Off: Nocheh keeps the sign-in but makes no Notion calls.').waitFor();
  assert.equal(await card.getByLabel('Ask me first').count(), 0);
  await card.getByText('Sample Owner', {exact: true}).waitFor();
  await card.getByText('owner@example.com', {exact: true}).waitFor();
  // Each change is saved at once; Nothing asks me asks first, and Cancel leaves the choice as it was.
  await card.getByRole('switch', {name: 'Use Notion'}).click();
  await card.getByRole('switch', {name: 'Use Notion', checked: true}).waitFor();
  await card.getByLabel('Ask me first').selectOption({label: 'Nothing asks me'});
  await page
    .getByRole('alertdialog', {name: 'Let Nocheh use your Notion without asking?'})
    .getByRole('button', {name: 'Cancel'})
    .click();
  assert.equal(await card.getByLabel('Ask me first').inputValue(), 'changes');
  const saved = page.waitForResponse(
    response => response.url().endsWith('/api/nocheh/notion') && response.request().method() === 'POST',
  );
  await card.getByLabel('Ask me first').selectOption({label: 'Everything asks me'});
  await saved;
  await page.reload();
  await card.getByRole('switch', {name: 'Use Notion', checked: true}).waitFor();
  assert.equal(await card.getByLabel('Ask me first').inputValue(), 'everything');
  await card.getByRole('button', {name: 'Disconnect'}).click();
  await page.getByRole('alertdialog', {name: 'Disconnect Notion?'}).getByRole('button', {name: 'Disconnect'}).click();
  await card.getByText('Not connected').waitFor();
  await card.getByRole('switch', {name: 'Use Notion'}).waitFor({state: 'detached'});
  // A wrong Business-plan token is refused in plain words.
  await card.getByText('Paste an MCP token instead').click();
  await card.getByLabel('Notion MCP token').fill('wrong-token');
  await card.getByRole('button', {name: 'Save token'}).click();
  await card.getByText('Notion refused that token.', {exact: false}).waitFor();
  problems.splice(0, problems.length, ...problems.filter(problem => !/400/.test(problem)));
  assert.deepEqual(problems, []);
  await page.close();
});

test('your Gmail takes your Google keys, signs in through Google and disconnects', async () => {
  // ADR-0272: the owner's own Gmail, read only, private chat only.
  const {page, problems} = await open('connections?service=gmail');
  const card = page.getByRole('dialog', {name: 'Your Gmail'});
  await card.getByText('Not connected').waitFor();
  // Setting up is one window: make the keys, paste them, then sign in, with a status line at the bottom.
  await card.getByRole('button', {name: 'Set up Gmail'}).click();
  const setup = page.getByRole('dialog', {name: 'Connect Gmail'});
  assert.equal(await setup.getByRole('button', {name: 'Connect Gmail'}).isDisabled(), true);
  await setup.getByText(origin + '/?connect=gmail').waitFor();
  await setup.getByRole('status').filter({hasText: 'Waiting for your Google keys…'}).waitFor();
  await setup.getByLabel('Client ID').fill('not-a-client');
  await setup.getByLabel('Client secret').fill('synthetic-secret');
  await setup.getByRole('button', {name: 'Save keys'}).click();
  await setup.getByText('That doesn’t look like a Google client ID and secret.', {exact: false}).waitFor();
  await setup.getByLabel('Client ID').fill('123456789012-abcdef.apps.googleusercontent.com');
  await setup.getByRole('button', {name: 'Save keys'}).click();
  await setup.getByRole('button', {name: 'Change keys'}).waitFor();
  await setup.getByRole('status').filter({hasText: 'Keys saved. Press Connect Gmail.'}).waitFor();
  // Google's sign-in returns to the dashboard, which finishes it and cleans the address.
  await setup.getByRole('button', {name: 'Connect Gmail'}).click();
  await page.getByRole('status').filter({hasText: 'Gmail is connected.'}).waitFor();
  await card.getByText('On', {exact: true}).waitFor();
  await card.getByText('owner@example.com', {exact: true}).waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.match(page.url(), /#connections\?service=gmail$/);
  // The same sign-in lets your own Google Sheets in, so ending it says that both end.
  await card.getByRole('button', {name: 'Disconnect'}).click();
  const question = page.getByRole('alertdialog', {name: 'Disconnect Google?'});
  await question.getByText('This ends your Gmail and your own Google Sheets here.', {exact: false}).waitFor();
  await question.getByRole('button', {name: 'Disconnect'}).click();
  await card.getByText('Not connected').waitFor();
  // With the keys still saved, the button says what the error messages say: Connect Gmail.
  await card.getByRole('button', {name: 'Connect Gmail'}).click();
  await page.getByRole('dialog', {name: 'Connect Gmail'}).getByRole('button', {name: 'Change keys'}).waitFor();
  problems.splice(0, problems.length, ...problems.filter(problem => !/400/.test(problem)));
  assert.deepEqual(problems, []);
  await page.close();
});

test('Google Sheets connect for you or a project, each with its own picked sheets or all sheets', async () => {
  // ADR-0332: your own on Connections, a project's on its page too; both sign in with your Google keys.
  const {page, problems} = await open('connections?service=sheets');
  await page.evaluate(() =>
    fetch('/api/nocheh/connections/gmail/client', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''},
      body: JSON.stringify({
        client_id: '123456789012-abcdef.apps.googleusercontent.com',
        client_secret: 'synthetic-secret',
      }),
    }),
  );
  await page.reload();
  const card = page.getByRole('dialog', {name: 'Your Google Sheets'});
  await card.getByText('Not connected').waitFor();
  // Before the sign-in there is nothing to pick from.
  assert.equal(await card.getByRole('radiogroup', {name: 'Which sheets'}).count(), 0);
  assert.equal(await card.getByLabel('Sheet link').count(), 0);
  await card.getByRole('button', {name: 'Connect Google Sheets'}).click();
  await page.getByRole('status').filter({hasText: 'Google Sheets is connected.'}).waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.match(page.url(), /#connections\?service=sheets$/);
  await card.getByRole('radio', {name: 'Picked sheets', checked: true}).waitFor();
  // ADR-0337: one list to tick: the picked sheets first, then the account's own sheets, last changed first. A search
  // narrows both by name.
  const listed = card.getByRole('list', {name: 'Your sheets'});
  const box = (name, checked) => listed.getByRole('checkbox', {name, ...(checked === undefined ? {} : {checked})});
  const names = () => listed.locator('span.font-medium').allTextContents();
  await box('Made-up orders', false).waitFor();
  assert.deepEqual(await names(), ['Made-up orders', 'Stock count', 'Team trips 2026']);
  await card.getByLabel('Search your sheets').fill('stock');
  await box('Made-up orders').waitFor({state: 'detached'});
  await box('Stock count', false).click();
  await page.getByRole('status').filter({hasText: 'Stock count is on the list.'}).waitFor();
  await box('Stock count', true).waitFor();
  await card.getByLabel('Search your sheets').fill('nothing like it');
  await card.getByText('No sheet has that in its name.').waitFor();
  await card.getByLabel('Search your sheets').fill('');
  await box('Made-up orders', false).waitFor();
  assert.deepEqual(await names(), ['Stock count', 'Made-up orders', 'Team trips 2026']);
  await box('Stock count', true).click();
  await page.getByRole('status').filter({hasText: 'Stock count is off the list.'}).waitFor();
  await box('Stock count', false).waitFor();
  assert.deepEqual(await names(), ['Made-up orders', 'Stock count', 'Team trips 2026']);
  // A pasted link is checked with this sign-in and listed by the sheet's own name.
  await card.getByLabel('Sheet link').fill('not a link');
  await card.getByRole('button', {name: 'Add', exact: true}).click();
  await card.getByText('That isn’t a Google Sheets link.', {exact: false}).waitFor();
  await card
    .getByLabel('Sheet link')
    .fill('https://docs.google.com/spreadsheets/d/Made-up-sheet-id_0123456789abcdef/edit#gid=0');
  await card.getByRole('button', {name: 'Add', exact: true}).click();
  await box('Sample budget Made', true).waitFor();
  // All sheets asks first, then saves at once.
  await card.getByRole('radio', {name: 'All sheets'}).click();
  await page
    .getByRole('alertdialog', {name: 'Open all sheets?'})
    .getByRole('button', {name: 'Open all sheets'})
    .click();
  await card.getByRole('radio', {name: 'All sheets', checked: true}).waitFor();
  await page.reload();
  await card.getByRole('radio', {name: 'All sheets', checked: true}).waitFor();
  await card.getByText('All sheets are open now.', {exact: false}).waitFor();
  await box('Sample budget Made', true).click();
  await box('Sample budget Made').waitFor({state: 'detached'});
  // A project's has its own sign-in and list; its sign-in comes back to the project's own page.
  const project = 'projects?tab=connections&service=sheets&project=' + 'ab'.repeat(32);
  await page.goto(origin + '/#' + project);
  const sheets = page.getByRole('dialog', {name: 'Google Sheets for Aurora field guide'});
  await sheets.getByText('Not connected').waitFor();
  await sheets.getByRole('button', {name: 'Connect Google Sheets'}).click();
  await page.getByRole('status').filter({hasText: 'Google Sheets is connected for the project.'}).waitFor();
  assert.equal(new URL(page.url()).hash, '#projects?project=' + 'ab'.repeat(32) + '&tab=connections&service=sheets');
  await sheets.getByText('No sheet picked').waitFor();
  const projectSheets = sheets.getByRole('list', {name: 'This project’s sheets'});
  await projectSheets.getByRole('checkbox', {name: 'Team trips 2026', checked: false}).click();
  await projectSheets.getByRole('checkbox', {name: 'Team trips 2026', checked: true}).waitFor();
  // Under the project's name on the Connections page, the same row says what it reads.
  await page.goto(origin + '/#connections');
  const row = page
    .getByRole('table', {name: 'Connections'})
    .getByRole('row')
    .filter({has: page.getByRole('link', {name: 'Manage Google Sheets for Aurora field guide'})});
  await row.getByText('1 sheet').first().waitFor();
  await page.goto(origin + '/#' + project);
  await sheets.getByRole('button', {name: 'Disconnect'}).click();
  await page
    .getByRole('alertdialog', {name: 'Disconnect Google Sheets?'})
    .getByRole('button', {name: 'Disconnect'})
    .click();
  await sheets.getByText('Not connected').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a project has its own Notion: its sign-in and switch are apart from yours, and Nothing asks me is not offered', async () => {
  // ADR-0268: the project's Notion signs in on its own and comes back to the project's page.
  const project = '#projects?project=' + 'ab'.repeat(32) + '&tab=connections';
  const {page, problems} = await open(project.slice(1));
  await page
    .getByRole('table', {name: 'This project’s connections'})
    .getByRole('link', {name: 'Connect Notion for Aurora field guide'})
    .click();
  const card = page.getByRole('dialog', {name: 'Notion for Aurora field guide'});
  await card.getByText('Not connected').waitFor();
  // A sign-in cancelled on Notion comes back here too, and says so.
  await page.evaluate(
    id => sessionStorage.setItem('nocheh.sign-in.v1', JSON.stringify({service: 'notion', project: id})),
    'ab'.repeat(32),
  );
  await page.goto(origin + '/?connect=notion&error=access_denied');
  await card.getByText('Notion sign-in was cancelled.').waitFor();
  assert.equal(new URL(page.url()).hash, project + '&service=notion');
  assert.equal(new URL(page.url()).search, '');
  await card.getByRole('button', {name: 'Connect Notion'}).click();
  await page.getByRole('status').filter({hasText: 'The project’s Notion is connected.'}).waitFor();
  assert.equal(new URL(page.url()).hash, project + '&service=notion');
  // Yours is another sign-in, still off.
  await page.goto(origin + '/#connections');
  await page.getByRole('link', {name: 'Connect Notion for you'}).waitFor();
  await page.goto(origin + '/' + project + '&service=notion');
  await card.getByText('Synthetic workspace').waitFor();
  // Each change of a project's card saves at once.
  await card.getByRole('switch', {name: 'Use this project’s Notion'}).click();
  await card.getByRole('switch', {name: 'Use this project’s Notion', checked: true}).waitFor();
  assert.deepEqual(await card.getByLabel('Ask me first').locator('option').allTextContents(), [
    'Reads run, changes ask me',
    'Everything asks me',
  ]);
  // Wait from before the change: its save can answer before the select returns.
  const saved = page.waitForResponse(
    response => response.url().endsWith('/api/nocheh/notion') && response.request().method() === 'POST',
  );
  await card.getByLabel('Ask me first').selectOption({label: 'Everything asks me'});
  await saved;
  await page.reload();
  await card.getByRole('switch', {name: 'Use this project’s Notion', checked: true}).waitFor();
  assert.equal(await card.getByLabel('Ask me first').inputValue(), 'everything');
  assert.deepEqual(problems, []);
  await page.close();
});

test('GitHub is connected through its own app, lists the chosen repositories, copies one and is disconnected', async () => {
  // GitHub has its own tab, and a sign-in that returns opens it.
  const {page, problems} = await open('connections?view=github');
  const card = page.getByRole('region', {name: 'GitHub app'});
  await card.getByText('Not connected').waitFor();
  // A sign-in that comes back while Nocheh is busy keeps its code in the address, so a reload can finish it.
  await page.goto(origin + '/?connect=github&code=preview-busy&state=fixture-state');
  await card.getByText('Reload this page in a minute to finish.', {exact: false}).waitFor();
  assert.equal(new URL(page.url()).search, '?connect=github&code=preview-busy&state=fixture-state');
  problems.splice(0, problems.length, ...problems.filter(problem => !/409/.test(problem)));
  await page.goto(origin + '/#connections?view=github');
  await card.getByText('Not connected').waitFor();
  // GitHub creates the app, then asks which repositories it may read, and each time sends the browser back here.
  await card.getByRole('button', {name: 'Connect GitHub'}).click();
  await page.getByRole('status').filter({hasText: 'GitHub is connected.'}).waitFor();
  await card.getByText('Connected to octo-example', {exact: true}).waitFor();
  await card.getByText('Nocheh-a1b2c3', {exact: true}).waitFor();
  await card.getByText('octo-example', {exact: true}).waitFor();
  assert.equal(new URL(page.url()).search, '');
  assert.match(page.url(), /#connections\?view=github$/);
  const widgets = card
    .getByRole('list', {name: 'Repositories'})
    .getByRole('listitem')
    .filter({hasText: 'example-org/widgets'});
  await widgets.getByRole('button', {name: 'Copy'}).click();
  await page.getByRole('status').filter({hasText: 'example-org/widgets is copied.'}).waitFor();
  await card.getByRole('button', {name: 'Disconnect'}).click();
  await page.getByRole('alertdialog', {name: 'Disconnect GitHub?'}).getByRole('button', {name: 'Disconnect'}).click();
  await card.getByText('Not connected').waitFor();
  // The app stays on GitHub until the owner deletes it there.
  assert.equal(
    await card.getByRole('link', {name: 'Open it on GitHub'}).getAttribute('href'),
    'https://github.com/settings/apps/nocheh-a1b2c3',
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('a repository is linked to a project from Connections or from the project, and unlinked there', async () => {
  // ADR-0269: by name, copied or not; each change saves at once.
  const {page, problems} = await open('connections?view=github');
  const card = page.getByRole('region', {name: 'GitHub app'});
  await card.getByText('Not connected').waitFor();
  await card.getByRole('button', {name: 'Connect GitHub'}).click();
  await page.getByRole('status').filter({hasText: 'GitHub is connected.'}).waitFor();
  const who = card.getByLabel('Who uses example-org/widgets');
  const options = await who.locator('option').allTextContents();
  assert.equal(options[0], 'You only');
  assert.ok(options.includes('Project: Aurora field guide'), options.join());
  await who.selectOption({label: 'Project: Aurora field guide'});
  await page.getByRole('status').filter({hasText: 'Linked to Aurora field guide'}).waitFor();
  // ADR-0450: a project's repository says how the reads of its pull requests for the task lists stand.
  const widgets = card
    .getByRole('list', {name: 'Repositories'})
    .getByRole('listitem')
    .filter({hasText: 'example-org/widgets'});
  await widgets.getByText('12 pull requests read for the task lists, checked 3 min ago.').waitFor();
  // ADR-0271: under the project's name stands what it uses; under yours, how many no project uses.
  await page.goto(origin + '/#connections');
  const tree = page.getByRole('table', {name: 'Connections'});
  const github = page.getByRole('dialog', {name: 'GitHub for Aurora field guide'});
  const ofProject = tree
    .getByRole('row')
    .filter({has: page.getByRole('link', {name: 'Manage GitHub for Aurora field guide'})});
  await ofProject.getByText('example-org/widgets').first().waitFor();
  assert.equal(
    await tree.getByRole('link', {name: 'Aurora field guide', exact: true}).getAttribute('href'),
    '#projects?project=' + 'ab'.repeat(32),
  );
  // Your own repositories are all the others the app reads, so their pill leads to the app's tab.
  assert.equal(
    await tree.getByRole('link', {name: 'Manage GitHub for you'}).getAttribute('href'),
    '#connections?view=github',
  );
  await ofProject.getByRole('link', {name: 'Manage GitHub for Aurora field guide'}).click();
  await github.waitFor();
  assert.equal(new URL(page.url()).hash, '#connections?service=github&project=' + 'ab'.repeat(32));
  await escape(page);
  await github.waitFor({state: 'detached'});
  assert.equal(new URL(page.url()).hash, '#connections');
  // Another project can take it over, but only after a question that says who loses it.
  await page.goto(origin + '/#projects?tab=connections&service=github&project=' + 'cd'.repeat(32));
  const other = page.getByRole('dialog', {name: 'GitHub for Garden redesign'});
  await other.getByLabel('Repository to link').selectOption({label: 'example-org/widgets (now: Aurora field guide)'});
  await other.getByRole('button', {name: 'Link', exact: true}).click();
  const move = page.getByRole('alertdialog', {name: 'Move example-org/widgets to Garden redesign?'});
  await move.getByText('Aurora field guide uses it now and loses it', {exact: false}).waitFor();
  await move.getByRole('button', {name: 'Cancel'}).click();
  await other.getByText('No repository is linked to this project yet.').waitFor();
  await page.goto(origin + '/#projects?tab=connections&service=github&project=' + 'ab'.repeat(32));
  const listed = github.getByRole('list', {name: 'This project’s repositories'});
  await listed.getByText('example-org/widgets').waitFor();
  await github.getByLabel('Repository to link').selectOption({label: 'example-org/gadgets'});
  await github.getByRole('button', {name: 'Link', exact: true}).click();
  await listed.getByText('example-org/gadgets').waitFor();
  // GitHub refuses its pull requests: the line says what to allow and links to the app's permissions.
  const gadgets = listed.getByRole('listitem').filter({hasText: 'example-org/gadgets'});
  await gadgets.getByText('GitHub refused its pull requests.', {exact: false}).waitFor();
  assert.equal(
    await gadgets.getByRole('link', {name: 'Open the app’s permissions'}).getAttribute('href'),
    'https://github.com/settings/apps/nocheh-a1b2c3/permissions',
  );
  await listed
    .getByRole('listitem')
    .filter({hasText: 'example-org/widgets'})
    .getByRole('button', {name: 'Unlink'})
    .click();
  await page.getByRole('status').filter({hasText: 'example-org/widgets is yours only now'}).waitFor();
  await page.reload();
  await listed.getByText('example-org/gadgets').waitFor();
  assert.equal(await listed.getByText('example-org/widgets').count(), 0);
  await page.goto(origin + '/#connections?view=github');
  assert.equal(await card.getByLabel('Who uses example-org/widgets').inputValue(), '');
  // Back as the next test expects it: not connected.
  await card.getByRole('button', {name: 'Disconnect'}).click();
  await page.getByRole('alertdialog', {name: 'Disconnect GitHub?'}).getByRole('button', {name: 'Disconnect'}).click();
  await card.getByText('Not connected').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a machine is added with its public key, tested, edited, turned off and removed, and its commands are in the log', async () => {
  const {page, problems} = await open('settings?view=machines');
  const card = page.getByRole('region', {name: 'Machines'});
  // The machines are rows of one table.
  const list = card.getByRole('table', {name: 'Machines'});
  const row = name => list.locator('tbody tr').filter({has: page.getByText(name, {exact: true})});
  await row('build-vm').getByText('Ready').waitFor();
  await row('test-vm').getByText('Test failed: the machine refused the key').waitFor();
  // The form checks what the store would refuse before anything is sent.
  await card.getByRole('button', {name: 'Add machine'}).click();
  const form = page.getByRole('dialog', {name: 'Add a machine'});
  const local = 'For a VM on this computer, use host.docker.internal, not localhost.';
  await form.getByText('An IP address or a host name. ' + local).waitFor();
  await form.getByRole('textbox', {name: 'Name'}).fill('Build-VM');
  await form.getByRole('textbox', {name: 'Address'}).fill('-oProxyCommand=x');
  await form.getByRole('button', {name: 'Add machine'}).click();
  await form.getByText('Another machine already has this name.').waitFor();
  await form.getByText('Write a host name or an IP address', {exact: false}).waitFor();
  await form.getByText('Use a Linux login name', {exact: false}).waitFor();
  // localhost is Nocheh's own container: the form says what to use for a VM on this computer, and still takes it.
  await form.getByRole('textbox', {name: 'Address'}).fill('127.0.0.1');
  await form.getByText(local, {exact: true}).waitFor();
  assert.equal(await form.getByRole('alert').filter({hasText: local}).count(), 0);
  await form.getByRole('textbox', {name: 'Name'}).fill('lab-vm');
  await form.getByRole('textbox', {name: 'Address'}).fill('192.0.2.20');
  await form.getByRole('textbox', {name: 'Login'}).fill('nocheh');
  await form.getByRole('button', {name: 'Add machine'}).click();
  const setup = page.getByRole('dialog', {name: 'Put the key on lab-vm'});
  await setup
    .getByText('On the machine, signed in as nocheh, paste the setup command into a terminal', {exact: false})
    .waitFor();
  assert.match(
    await setup.getByRole('textbox', {name: 'Setup command for lab-vm'}).inputValue(),
    /^mkdir -p ~\/\.ssh .* 'ssh-ed25519 [A-Za-z0-9+/]+ nocheh lab-vm' >> ~\/\.ssh\/authorized_keys; }; } && .*internal-sftp.*; fi; fi$/,
  );
  // A browser that refuses the clipboard, as on a plain http address, leaves the key to select by hand.
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {writeText: async () => Promise.reject(new Error('denied'))},
    }),
  );
  await setup.getByRole('button', {name: 'Copy setup command'}).click();
  await setup.getByText('This browser didn’t allow copying.', {exact: false}).waitFor();
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {writeText: async text => void (window.copied = text)},
    }),
  );
  await setup.getByRole('button', {name: 'Copy setup command'}).click();
  await page.getByRole('status').filter({hasText: 'The setup command is copied.'}).waitFor();
  assert.match(
    await page.evaluate(() => window.copied),
    /^mkdir -p ~\/\.ssh .* nocheh lab-vm' >> ~\/\.ssh\/authorized_keys; }; } && .*internal-sftp.*; fi; fi$/,
  );
  await setup.getByRole('button', {name: 'Copy public key'}).click();
  await page.getByRole('status').filter({hasText: 'The public key is copied.'}).waitFor();
  assert.match(await page.evaluate(() => window.copied), /^ssh-ed25519 [A-Za-z0-9+/]+ nocheh lab-vm$/);
  await setup.getByRole('status').filter({hasText: 'Waiting for the key on the machine.'}).waitFor();
  await setup.getByRole('button', {name: 'Test'}).click();
  await setup.getByText('lab-vm is ready').first().waitFor();
  await setup.getByRole('button', {name: 'Done'}).click();
  await row('lab-vm').getByText('Ready').waitFor();
  assert.match(await row('lab-vm').textContent(), /Host key: SHA256:[A-Za-z0-9+/]{43}/);

  // Edit: a new name saves at once and keeps the host key.
  await row('lab-vm').getByRole('button', {name: 'Edit'}).click();
  const edit = page.getByRole('dialog', {name: 'Edit lab-vm'});
  assert.equal(await edit.getByRole('textbox', {name: 'Address'}).inputValue(), '192.0.2.20');
  await edit.getByRole('textbox', {name: 'Name'}).fill('build-VM');
  await edit.getByRole('button', {name: 'Save'}).click();
  await edit.getByText('Another machine already has this name.').waitFor();
  await edit.getByRole('textbox', {name: 'Name'}).fill('lab-vm-2');
  // A change made meanwhile refuses the first Save; the edit stays, and the next Save goes over the machine as it is now.
  const changed = await page.evaluate(async () => {
    const headers = {'Content-Type': 'application/json', 'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''};
    const {machines} = await (await fetch('/api/nocheh/machines', {headers})).json();
    const lab = machines.find(machine => machine.name === 'lab-vm');
    const body = JSON.stringify({enabled: true, revision: lab.revision});
    return (await fetch('/api/nocheh/machines/' + lab.id, {method: 'POST', headers, body})).ok;
  });
  assert.equal(changed, true);
  const reread = page.waitForResponse(
    response => response.url().endsWith('/api/nocheh/machines') && response.request().method() === 'GET',
  );
  await edit.getByRole('button', {name: 'Save'}).click();
  await edit.getByText('This changed somewhere else. Check it and try again.').waitFor();
  await reread;
  assert.equal(await edit.getByRole('textbox', {name: 'Name'}).inputValue(), 'lab-vm-2');
  await edit.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'lab-vm-2 is saved.'}).waitFor();
  await row('lab-vm-2').getByText('Ready').waitFor();
  // A new address, port or login asks first, in plain words; Cancel keeps the machine and the edit.
  await row('build-vm').getByRole('button', {name: 'Edit'}).click();
  const move = page.getByRole('dialog', {name: 'Edit build-vm'});
  await move.getByRole('textbox', {name: 'Port'}).fill('2200');
  await move.getByRole('button', {name: 'Save'}).click();
  const moving = page.getByRole('alertdialog', {name: 'Change where Nocheh reaches build-vm?'});
  assert.equal(
    (await moving.textContent()).includes(
      'A job works on it. Nocheh forgets the host key it trusts for build-vm. Jobs running on it stop, and cards waiting for your approval are withdrawn. Then press Test, so Nocheh trusts the machine again.',
    ),
    true,
  );
  await moving.getByRole('button', {name: 'Cancel'}).click();
  assert.equal(await move.getByRole('textbox', {name: 'Port'}).inputValue(), '2200');
  await move.getByRole('button', {name: 'Cancel'}).click();
  assert.match(await row('build-vm').textContent(), /nocheh@192\.0\.2\.10:22/);
  await row('lab-vm-2').getByRole('button', {name: 'Edit'}).click();
  await page.getByRole('dialog', {name: 'Edit lab-vm-2'}).getByRole('textbox', {name: 'Address'}).fill('192.0.2.21');
  await page.getByRole('dialog', {name: 'Edit lab-vm-2'}).getByRole('button', {name: 'Save'}).click();
  await page
    .getByRole('alertdialog', {name: 'Change where Nocheh reaches lab-vm-2?'})
    .getByRole('button', {name: 'Change and forget the host key'})
    .click();
  await page.getByRole('status').filter({hasText: 'lab-vm-2 is changed. Press Test to trust its host key.'}).waitFor();
  await row('lab-vm-2').getByText('Not tested').waitFor();
  assert.match(await row('lab-vm-2').textContent(), /nocheh@192\.0\.2\.21:22/);
  await row('lab-vm-2').getByRole('button', {name: 'Test'}).click();
  await row('lab-vm-2').getByText('Ready').waitFor();

  // A machine that can't be reached says so in words, and its badge stays a warning.
  await row('spare-vm').getByRole('switch', {name: 'Use spare-vm'}).click();
  await row('spare-vm').getByText('Not tested').waitFor();
  await row('spare-vm').getByRole('button', {name: 'Test'}).click();
  await card.getByRole('alert').filter({hasText: 'spare-vm: Can’t reach the machine.'}).waitFor();
  await row('spare-vm').getByText('Test failed: can’t reach the machine').waitFor();

  // Turning a machine with a running job off asks first; Cancel leaves it on.
  await row('build-vm').getByRole('switch', {name: 'Use build-vm'}).click();
  const offMachine = page.getByRole('alertdialog', {name: 'Turn off build-vm?'});
  await offMachine.getByText('A job works on it.', {exact: false}).waitFor();
  await offMachine.getByRole('button', {name: 'Cancel'}).click();
  assert.equal(await row('build-vm').getByRole('switch', {name: 'Use build-vm'}).getAttribute('aria-checked'), 'true');

  // The one switch for everything asks first; while it is off the card says so and folds the machines away.
  await card.getByRole('switch', {name: 'Machine control'}).click();
  await page
    .getByRole('alertdialog', {name: 'Turn off machine control?'})
    .getByRole('button', {name: 'Turn off'})
    .click();
  await card.getByText('Off: no job can work on your machines until you turn it on.').waitFor();
  await list.waitFor({state: 'detached'});
  await card.getByRole('switch', {name: 'Machine control'}).click();
  await page.getByRole('status').filter({hasText: 'Machine control is on.'}).waitFor();
  await card.getByText('Off: no job can work on your machines until you turn it on.').waitFor({state: 'detached'});
  await list.waitFor();

  // A new host key is trusted only after a confirm and the next Test; Remove asks too.
  await row('lab-vm-2').getByRole('button', {name: 'Trust a new host key'}).click();
  await page
    .getByRole('alertdialog', {name: 'Trust a new host key for lab-vm-2?'})
    .getByRole('button', {name: 'Forget the old key'})
    .click();
  await row('lab-vm-2').getByText('Not tested').waitFor();
  await row('lab-vm-2').getByRole('button', {name: 'Remove'}).click();
  await page.getByRole('alertdialog', {name: 'Remove lab-vm-2?'}).getByRole('button', {name: 'Remove'}).click();
  await page.getByRole('status').filter({hasText: 'lab-vm-2 is removed.'}).waitFor();
  await row('lab-vm-2').waitFor({state: 'detached'});

  // Each machine's commands open in the log, filtered to it; internal ones only on request.
  await row('build-vm').getByRole('link', {name: 'Log'}).click();
  await page.getByRole('tab', {name: 'Machine log', selected: true}).waitFor();
  const log = page.getByRole('table', {name: 'Machine commands'});
  await log.getByText('npm test 2>&1 | tail -n 40').waitFor();
  assert.equal(await page.getByRole('combobox', {name: 'Machine'}).inputValue(), 'ab12'.repeat(8));
  assert.equal(await log.getByText('cd ~ && pwd').count(), 0);
  await page.getByRole('button', {name: 'Next'}).click();
  await log.getByText('sudo -n true').waitFor();
  await page.getByRole('checkbox', {name: 'All commands, also internal ones'}).check();
  await page.getByRole('button', {name: 'Next'}).click();
  await log.getByText('cd ~ && pwd').waitFor();
  await log.getByRole('button', {name: 'curl -fsS', exact: false}).click();
  const drawer = page.getByRole('dialog', {name: 'Command on build-vm'});
  await drawer.getByText('Can’t reach the machine').waitFor();
  await drawer.getByText('Didn’t run').waitFor();
  assert.match(await drawer.textContent(), /Fingerprint of what ran \(SHA-256\)[a-f0-9]{64}/);
  assert.match(await drawer.textContent(), /Fingerprint of what it printed \(SHA-256\)[a-f0-9]{64}/);
  await drawer.getByRole('button', {name: 'Close'}).click();
  // A command still running hasn't been counted yet: its output is not known, not nothing.
  await page.getByRole('button', {name: 'Previous'}).click();
  await log.getByRole('button', {name: 'npm test 2>&1 | tail -n 40'}).click();
  await drawer.getByText('Running').first().waitFor();
  assert.match(await drawer.textContent(), /PrintedNot known yet/);
  assert.match(await drawer.textContent(), /Fingerprint of what ran \(SHA-256\)[a-f0-9]{64}/);
  assert.match(await drawer.textContent(), /Fingerprint of what it printed \(SHA-256\)Not known yet/);
  await drawer.getByRole('button', {name: 'Close'}).click();

  // Background work lists the job with its machine; its drawer shows the plan its card showed and links to its commands.
  await page.goto(origin + '/#system?view=work&tab=jobs');
  const jobs = page.getByRole('table', {name: 'Background jobs'});
  const job = jobs.getByRole('row').filter({hasText: 'Set up the garden site on build-vm'});
  await job.waitFor();
  assert.match(await job.textContent(), / · on build-vm · started /);
  await job.getByRole('button', {name: 'Set up the garden site on build-vm', exact: true}).click();
  const detail = page.getByRole('dialog', {name: 'Set up the garden site on build-vm'});
  assert.deepEqual(
    (await detail.getByRole('list', {name: 'Plan'}).getByRole('listitem').allTextContents()).map(text => text.trim()),
    [
      'Install git and the build tools',
      'Copy the project into ~/projects/garden-site',
      'Install its packages and run its tests',
      'Start it and check that it answers on port 8080',
    ],
  );
  assert.deepEqual(
    (await detail.getByRole('list', {name: 'To-do list'}).getByRole('listitem').allTextContents()).map(text =>
      text.trim(),
    ),
    ['Install git and the build tools', 'Copy the project into ~/projects/garden-site'],
  );
  await detail.getByRole('button', {name: 'Close'}).click();
  // Stop says that it ends the programs on the machine too; Cancel leaves the job running.
  await job.getByRole('button', {name: 'Stop'}).click();
  const stop = page.getByRole('alertdialog', {name: 'Stop this job?'});
  await stop.getByText('Nocheh also ends the programs it started on build-vm.', {exact: false}).waitFor();
  await stop.getByRole('button', {name: 'Cancel'}).click();
  // A machine job still waiting has run nothing there, and Stop says so.
  const waiting = jobs.getByRole('row').filter({hasText: 'Rotate the logs on build-vm'});
  await waiting.getByRole('button', {name: 'Stop'}).click();
  await stop.getByText('The job is cancelled before it starts.', {exact: false}).waitFor();
  await stop.getByText('Nothing has run on build-vm yet.', {exact: false}).waitFor();
  assert.equal(await stop.getByText('The running job', {exact: false}).count(), 0);
  assert.equal(await stop.getByText('ends the programs it started', {exact: false}).count(), 0);
  await stop.getByRole('button', {name: 'Cancel'}).click();
  // Programs Nocheh couldn't end are the owner's to end.
  await jobs
    .getByRole('row')
    .filter({hasText: 'Build the photo gallery on build-vm'})
    .getByText('Nocheh couldn’t end its programs on build-vm. End them yourself.')
    .waitFor();
  await job.getByRole('button', {name: 'Set up the garden site on build-vm', exact: true}).click();
  await detail.getByRole('link', {name: 'Commands it ran on build-vm'}).click();
  await log.getByText('npm test 2>&1 | tail -n 40').waitFor();
  assert.equal(await page.getByRole('combobox', {name: 'Job'}).inputValue(), '9c'.repeat(32));
  assert.equal(await page.getByRole('combobox', {name: 'Machine'}).inputValue(), '');
  assert.deepEqual(problems, []);
  await page.close();
});

test('machine control that isn’t running says so without an alert', async () => {
  writeFileSync('/tmp/nocheh-ui-scenario', 'unavailable');
  try {
    const {page, problems} = await open('settings?view=machines');
    await page.getByRole('status').filter({hasText: 'Machine control isn’t running'}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Add machine'}).isDisabled(), true);
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
});

test('personal tasks and each project keep separate lists, with tags, a group and people on a task', async () => {
  const {page, problems} = await open('tasks');
  const lists = page.getByRole('radiogroup', {name: 'List'});
  await lists.getByRole('radio', {name: /Garden redesign/}).click();
  await page.getByText('Send the garden supplier the measurements').waitFor();
  // A project list shows only its own tasks.
  await page.getByText('Book a dentist checkup').waitFor({state: 'detached'});
  const title = 'Order the planters ' + Date.now();
  await page.getByLabel('New task').fill(title);
  await page.locator('#task-tags').fill('Suppliers');
  await page.locator('#task-tags').press('Enter');
  await page.locator('#task-tags').fill('Urgent');
  await page.getByRole('button', {name: 'Add'}).click();
  const added = await findTask(page, title);
  await added.getByText('Urgent').waitFor();
  // A task points to a group and to people from its edit dialog.
  await added.getByRole('button', {name: `Edit “${title}”`}).click();
  const dialog = page.getByRole('dialog');
  // The panel says where the task is, and folds the fields fewer tasks use.
  await dialog.getByRole('navigation', {name: 'Where this is'}).getByRole('link', {name: 'Garden redesign'}).waitFor();
  assert.equal(await dialog.getByPlaceholder('Search by name or Telegram ID').isVisible(), false);
  await openMoreFields(dialog);
  await dialog.getByPlaceholder('Search by name or Telegram ID').click();
  await dialog.getByRole('option', {name: /Aurora planning\s*Group/}).click();
  await dialog.locator('#task-panel-people').selectOption({label: 'Devon'});
  await dialog.getByRole('button', {name: 'Remove tag Urgent'}).click();
  await dialog.getByRole('button', {name: 'Save'}).click();
  // A group is only a label: every chat of the project sees the task either way, so a group change asks nothing.
  await page.getByRole('status').filter({hasText: 'Task saved.'}).waitFor();
  assert.equal(await page.getByRole('dialog', {name: /^Move to /}).count(), 0);
  await dialog.getByRole('button', {name: 'Close'}).click();
  await dialog.waitFor({state: 'detached'});
  // It stands under that group now.
  await page.getByRole('table', {name: 'Tasks'}).getByRole('link', {name: 'Aurora planning', exact: true}).waitFor();
  await added.getByText('Devon').waitFor();
  await added.getByText('Urgent').waitFor({state: 'detached'});
  await page.getByLabel('Search tasks').fill('');
  await lists.getByRole('radio', {name: /Personal/}).click();
  await page.getByText('Book a dentist checkup').waitFor();
  // A project task stays out of the personal list.
  await page.getByText(title).waitFor({state: 'detached'});
  await lists.getByRole('radio', {name: 'All', exact: true}).click();
  await page.getByLabel('Tag', {exact: true}).selectOption('Health');
  await page.getByText('Book a dentist checkup').waitFor();
  // A tag narrows the list.
  await page.getByText('Send the garden supplier the measurements').waitFor({state: 'detached'});
  // Another tab keeps the list and the tag, and only a flat table has a List column.
  const columns = async () =>
    (await page.getByRole('table', {name: 'Tasks'}).getByRole('columnheader').allInnerTexts()).map(text => text.trim());
  assert.deepEqual(await columns(), ['Task', 'Status', 'Priority', 'Due', 'Change']);
  await page.getByLabel('Tag', {exact: true}).selectOption('Money');
  await page.getByRole('tab', {name: /^Due/}).click();
  // The tree shows the same task, so the flat table is known by its own column.
  await page.getByRole('columnheader', {name: 'List', exact: true}).waitFor();
  await page.getByRole('row').filter({hasText: 'Pay the rent'}).waitFor();
  assert.match(page.url(), /tag=Money/);
  assert.deepEqual((await columns()).slice(0, 7), ['Done', 'Task', 'Status', 'Priority', 'Due', 'List', 'Actions']);
  assert.deepEqual(problems, []);
  await page.close();
});

test('open tasks stand in a tree of lists, groups, topics and subtasks, each name a link and each one a fold', async () => {
  const {page, problems} = await open('tasks');
  const table = page.getByRole('table', {name: 'Tasks'});
  const heading = name => table.getByRole('row').filter({has: page.getByRole('link', {name, exact: true})});
  const studio = heading('Studio launch');
  await studio.getByText(/^\d+ tasks/).waitFor();
  assert.equal(
    await studio.getByRole('link', {name: 'Studio launch'}).getAttribute('href'),
    '#projects?project=' + '8'.repeat(64),
  );
  assert.equal(
    await heading('Aurora planning').last().getByRole('link').first().getAttribute('href'),
    '#chats?chat=-10042',
  );
  // A subtask waits under its task until it is unfolded.
  const photos = table.getByRole('row').filter({hasText: 'Pick the photos'});
  const announcement = 'what is in “Draft the launch announcement”';
  await table.getByRole('button', {name: 'Show ' + announcement}).click();
  await photos.waitFor();
  await table.getByRole('button', {name: 'Hide ' + announcement}).click();
  await photos.waitFor({state: 'detached'});
  // A folded project hides all that is in it, and stays folded after a reload.
  await studio.getByRole('button', {name: 'Hide what is in Studio launch'}).click();
  await table.getByText('Draft the launch announcement').waitFor({state: 'detached'});
  await page.reload();
  await studio.getByRole('button', {name: 'Show what is in Studio launch'}).waitFor();
  assert.equal(await table.getByText('Draft the launch announcement').count(), 0);
  // A search opens everything, and a subtask found without its task says what it is part of.
  await page.getByLabel('Search tasks').fill('Pick the photos');
  await photos.getByText('Part of').waitFor();
  await photos.getByRole('button', {name: 'Draft the launch announcement'}).waitFor();
  await page.getByLabel('Search tasks').fill('');
  await studio.getByRole('button', {name: 'Show what is in Studio launch'}).click();
  // One list is not a level of its own; it stays chosen on the other tabs, and Back leads back.
  await page.getByRole('radiogroup', {name: 'List'}).getByRole('radio', {name: 'Studio launch'}).click();
  await studio.waitFor({state: 'detached'});
  await table.getByText('Draft the launch announcement').waitFor();
  assert.equal(
    await page.getByRole('link', {name: 'Open project'}).getAttribute('href'),
    '#projects?project=' + '8'.repeat(64),
  );
  await page.getByRole('tab', {name: 'Topics'}).click();
  await page.getByRole('table', {name: 'Topics'}).getByRole('link', {name: 'Aurora planning'}).waitFor();
  assert.match(page.url(), /list=8{64}/);
  await page.goBack();
  await table.getByText('Draft the launch announcement').waitFor();
  // An address can name one group, which the page says with a cross to show them all.
  await page.goto(origin + '/#tasks?group=-10042');
  await table.getByText('Draft the launch announcement').waitFor();
  await table.getByText('Pay the rent').waitFor({state: 'detached'});
  await page.getByRole('button', {name: 'Show every group'}).click();
  await table.getByText('Pay the rent').waitFor();
  // What goes to the trash with its subtasks is one row there.
  await page.goto(origin + '/#tasks');
  const title = 'Sort the cables ' + Date.now();
  await page.getByLabel('New task').fill(title);
  await page.getByRole('button', {name: 'Add'}).click();
  await (await findTask(page, title)).getByRole('button', {name: `Edit “${title}”`}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('New subtask').fill('Find the long one');
  await dialog.getByLabel('New subtask').press('Enter');
  await dialog.getByRole('list', {name: 'Subtasks'}).getByText('Find the long one').waitFor();
  await dialog.getByRole('button', {name: /trash/i}).click();
  await page.goto(origin + '/#tasks?view=trash');
  await page.getByLabel('Search tasks').fill('');
  await page.getByRole('row').filter({hasText: title}).waitFor();
  assert.equal(await page.getByRole('row').filter({hasText: 'Find the long one'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a task’s group in a project is only a label, a subtask’s too', async () => {
  const {page, problems} = await open('tasks');
  await page
    .getByRole('radiogroup', {name: 'List'})
    .getByRole('radio', {name: /Studio launch/})
    .click();
  const title = 'Bring the extension cords ' + Date.now();
  await page.getByLabel('New task').fill(title);
  await page.getByRole('button', {name: 'Add'}).click();
  const added = await findTask(page, title);
  await added.getByRole('button', {name: `Edit “${title}”`}).click();
  const dialog = page.getByRole('dialog').filter({has: page.locator('#task-panel-list')});
  await openMoreFields(dialog);
  await dialog.getByText('Every chat in the project sees it. A group is only a label.').waitFor();
  await dialog.getByPlaceholder('Search by name or Telegram ID').click();
  await dialog.getByRole('option', {name: /Aurora planning\s*Group/}).click();
  await dialog.getByText('A label for Aurora planning. Every chat in the project sees it.').waitFor();
  // Every chat of the project sees the task whatever its group (ADR-0276), so a group change saves with no question.
  await dialog.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Task saved.'}).waitFor();
  assert.equal(await page.getByRole('dialog', {name: /^Move to /}).count(), 0);
  // A subtask starts with its parent's group, and its group is a label of its own the owner can change.
  await dialog.getByLabel('New subtask').fill('Count the plugs');
  await dialog.getByLabel('New subtask').press('Enter');
  await dialog.getByRole('list', {name: 'Subtasks'}).getByRole('button', {name: 'Count the plugs'}).click();
  const sub = page.getByRole('dialog').filter({has: page.locator('#task-panel-list')});
  await sub.getByText('A label for Aurora planning. Every chat in the project sees it.').waitFor();
  assert.equal(await sub.getByPlaceholder('Search by name or Telegram ID').isDisabled(), false);
  assert.equal(await sub.getByRole('button', {name: 'Remove Aurora planning'}).isDisabled(), false);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a task’s panel says where it is, and asks before unsaved edits are left for another task or a page', async () => {
  const {page, problems} = await open('tasks');
  await page
    .getByRole('radiogroup', {name: 'List'})
    .getByRole('radio', {name: /Studio launch/})
    .click();
  const title = 'Hang the studio sign ' + Date.now();
  const made = await page.evaluate(
    async ([title, scope]) => {
      const headers = {'content-type': 'application/json', 'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''};
      const body = JSON.stringify({operation_id: crypto.randomUUID(), title, scope, group: '-10042'});
      return (await fetch('/api/nocheh/tasks', {method: 'POST', headers, body})).json();
    },
    [title, '8'.repeat(64)],
  );
  await page.evaluate(id => (location.hash += '&task=' + id), made.id);
  const panel = page.getByRole('dialog', {name: 'Task', exact: true});
  const steps = panel.getByRole('navigation', {name: 'Where this is'}).getByRole('link');
  await steps.nth(1).waitFor();
  assert.deepEqual(await steps.allInnerTexts(), ['Studio launch', 'Aurora planning']);
  await panel.getByLabel('New subtask').fill('Buy the screws');
  await panel.getByLabel('New subtask').press('Enter');
  const subtask = panel.getByRole('list', {name: 'Subtasks'}).getByRole('button', {name: 'Buy the screws'});
  await subtask.waitFor();
  // An unsaved edit: neither a subtask nor a step of the path takes it away without a question.
  await panel.locator('#task-panel-title').fill(title + ' by noon');
  const ask = page.getByRole('alertdialog', {name: 'Leave without saving?'});
  await subtask.click();
  await ask.getByRole('button', {name: 'Cancel'}).click();
  await steps.first().click();
  await ask.getByRole('button', {name: 'Cancel'}).click();
  assert.equal(await panel.locator('#task-panel-title').inputValue(), title + ' by noon');
  // Nor does the browser's Back, or another page chosen in the search.
  await page.evaluate(() => history.back());
  await ask.getByRole('button', {name: 'Cancel'}).click();
  await page.evaluate(() => (location.hash = '#schedules'));
  await ask.getByRole('button', {name: 'Cancel'}).click();
  assert.equal(await panel.locator('#task-panel-title').inputValue(), title + ' by noon');
  await subtask.click();
  await ask.getByRole('button', {name: 'Leave without saving'}).click();
  // The subtask's path ends with the task it is part of, and with nothing unsaved the step opens that task at once.
  await page.waitForFunction(() => document.querySelector('#task-panel-title')?.value === 'Buy the screws');
  assert.deepEqual(await steps.allInnerTexts(), ['Studio launch', 'Aurora planning', title]);
  await steps.last().click();
  await page.waitForFunction(title => document.querySelector('#task-panel-title')?.value === title, title);
  // The group is a page of its own.
  await steps.nth(1).click();
  await page.getByRole('heading', {name: 'Aurora planning', level: 2}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

/** Opens a task of the preview by its title, on the page that is open; its panel, and the chat in it. */
async function openTask(page, title) {
  const id = await page.evaluate(async title => {
    const {tasks} = await (await fetch('/api/nocheh/tasks?limit=100')).json();
    return tasks.find(task => task.title === title).id;
  }, title);
  await page.evaluate(id => (location.hash = '#tasks?task=' + id), id);
  const panel = page.getByRole('dialog', {name: 'Task', exact: true});
  await panel.waitFor();
  return {panel, chat: panel.getByRole('list', {name: 'Messages'}), id};
}
/** Waits until every photo in sight of a chat is drawn. */
const photosDrawn = (page, count) =>
  page.waitForFunction(
    count => {
      const photos = [...document.querySelectorAll('ol[aria-label="Messages"] button[aria-label="Open the photo"]')];
      return photos.length === count && photos.every(photo => photo.querySelector('img')?.naturalWidth > 0);
    },
    count,
    {timeout: 10000},
  );

test('an opened task shows the chat it comes from: who said what, answers tied to what they answer, and every file', async () => {
  const {page, problems} = await open('tasks');
  const {panel, chat} = await openTask(page, 'Draft the launch announcement');
  await panel.getByRole('heading', {name: 'Chat'}).waitFor();
  const messages = chat.locator(':scope > li');
  // Three photos sent in one go are one message; the owner's own are "You", and an answer says that it is one.
  await settles(messages, 9);
  assert.deepEqual(
    (await messages.locator('.text-xs.font-semibold > bdi').allInnerTexts()).map(name => name.trim()),
    ['You', 'Ravi', 'Ravi', 'Sana', 'You', 'Ravi', 'You', 'Ravi', 'Sana'],
  );
  assert.equal(await messages.getByText(', in the thread above').count(), 3);
  await messages.first().getByText('Aurora planning › Launch posters').waitFor();
  await messages.nth(5).getByText('In answer to').waitFor({state: 'attached'});
  assert.equal(
    await messages.first().getByRole('link', {name: 'https://example.com/launch/poster'}).getAttribute('href'),
    'https://example.com/launch/poster',
  );
  await messages.nth(3).getByText('Forwarded from Print shop').waitFor();
  assert.equal(await messages.nth(6).getByRole('img', {name: 'Done'}).count(), 1);
  assert.equal(await messages.nth(6).getByRole('img', {name: 'Open'}).count(), 2);
  await messages.nth(7).getByText('Ticked: Send the file').waitFor();
  // The time leads to the message itself.
  assert.match(
    await messages
      .first()
      .getByRole('link', {name: /\d:\d\d/})
      .getAttribute('href'),
    /^#messages\?source=(?:e1){32}$/,
  );

  // A photo opens over the page, the others are a key or a button away, and closing it goes back to where it was.
  await messages.nth(5).scrollIntoViewIfNeeded();
  await photosDrawn(page, 4);
  const photo = messages.nth(5).getByRole('button', {name: 'Open the photo'}).first();
  await photo.click();
  const viewer = page.getByRole('dialog', {name: 'Photo'});
  await viewer.getByText('2 of 4').waitFor();
  await page.keyboard.press('ArrowRight');
  await viewer.getByText('3 of 4').waitFor();
  await viewer.getByRole('button', {name: 'Next photo'}).click();
  await viewer.getByText('4 of 4').waitFor();
  assert.equal(await viewer.getByRole('button', {name: 'Next photo'}).isDisabled(), true);
  await escape(page);
  await viewer.waitFor({state: 'detached'});
  assert.equal(await panel.isVisible(), true, 'the task stays open');
  assert.equal(await photo.evaluate(node => node === document.activeElement), true);

  // A voice message plays and stops, a file is saved, and one that Nocheh does not have says so.
  await messages.nth(2).getByRole('button', {name: 'Play voice message'}).click();
  await messages
    .nth(2)
    .getByText(/^0:0\d of 0:03$/)
    .waitFor();
  await messages.nth(2).getByRole('button', {name: 'Pause voice message'}).click();
  await messages.nth(2).getByRole('button', {name: 'Play voice message'}).waitFor();
  const [saved] = await Promise.all([
    page.waitForEvent('download'),
    messages.nth(3).getByRole('button', {name: 'Download print-guide.pdf'}).click(),
  ]);
  assert.equal(saved.suggestedFilename(), 'print-guide.pdf');
  await messages.nth(8).getByText('not saved in Nocheh').waitFor();
  assert.equal(await messages.nth(8).getByRole('button').count(), 0);

  // What was said around them is one tap away, and set apart.
  await panel.getByRole('button', {name: 'Show the chat around these messages'}).click();
  await settles(messages, 11);
  assert.deepEqual(await chat.locator('[data-near=true] p[dir=auto]').allInnerTexts(), [
    'Good morning all',
    'Is anybody still at the office?',
  ]);
  await panel.getByRole('button', {name: 'Show only this task’s messages'}).click();
  await settles(messages, 9);

  // A task somebody typed in comes from no message.
  await openTask(page, 'Send the garden supplier the measurements');
  await panel.getByRole('heading', {name: 'Comments'}).waitFor();
  await panel.getByRole('heading', {name: 'Chat'}).waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('a chat or a photo that did not load is asked for again', async () => {
  const {page, problems} = await open('tasks');
  const refused = {messages: true, files: true};
  for (const [kind, address] of [
    ['messages', /\/api\/nocheh\/tasks\/[a-f0-9]{64}\/messages$/],
    ['files', /\/api\/nocheh\/tasks\/[a-f0-9]{64}\/files\/[a-f0-9]{64}$/],
  ])
    await page.route(address, route =>
      refused[kind] ? route.fulfill({status: 503, json: {error: 'service_unavailable'}}) : route.continue(),
    );
  const {panel, chat} = await openTask(page, 'Draft the launch announcement');
  await panel.getByText('Couldn’t load the chat').waitFor();
  refused.messages = false;
  await panel.getByRole('button', {name: 'Try again'}).click();
  const again = chat.getByRole('button', {name: 'Load the photo again'}).first();
  await again.waitFor();
  refused.files = false;
  await again.click();
  await chat.getByRole('button', {name: 'Open the photo'}).first().locator('img').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('moving a task into a project’s list names the chats that will see it first', async () => {
  const {page, problems} = await open('tasks');
  const title = 'Ask for the studio keys ' + Date.now();
  await page.getByLabel('New task').fill(title);
  await page.getByRole('button', {name: 'Add'}).click();
  const added = await findTask(page, title);
  await added.getByRole('button', {name: `Edit “${title}”`}).click();
  const panel = page.getByRole('dialog').filter({has: page.locator('#task-panel-list')});
  await panel.locator('#task-panel-list').selectOption({label: 'Studio launch'});
  await panel.getByRole('button', {name: 'Save'}).click();
  const ask = page.getByRole('alertdialog', {name: 'Move to Studio launch?'});
  await ask
    .getByText(
      /People in Aurora planning will see this task from now on, and so will chats you add to this project later\. Earlier comments and history/,
    )
    .waitFor();
  // Cancel keeps the task where it was.
  await ask.getByRole('button', {name: 'Cancel'}).click();
  await ask.waitFor({state: 'detached'});
  assert.equal(await panel.locator('#task-panel-list').inputValue(), '8'.repeat(64), 'the choice stays unsaved');
  await panel.getByRole('button', {name: 'Save'}).click();
  await ask.getByRole('button', {name: 'Move'}).click();
  await page.getByRole('status').filter({hasText: 'Task saved.'}).waitFor();
  // A column stays private to the owner until it is shared with project chats. The lists its notice names come late,
  // as on a slow connection: the box waits for them, so the notice never says that no chat sees a list.
  const lists = /\/api\/nocheh\/tasks\?limit=1$/;
  await page.route(lists, async route => {
    const real = await route.fetch();
    await new Promise(resolve => setTimeout(resolve, 1500));
    await route.fulfill({response: real});
  });
  await page.goto(origin + '/#settings?view=tasks&tab=columns');
  await page.getByRole('button', {name: 'Add column'}).click();
  const columns = page.getByRole('list', {name: 'Your columns'});
  const shared = columns
    .getByRole('listitem')
    .last()
    .getByRole('checkbox', {name: 'Project chats can see this column'});
  assert.equal(await shared.isChecked(), false);
  const effort = 'Effort ' + String(Date.now()).slice(-4);
  await columns.getByRole('listitem').last().getByRole('textbox').first().fill(effort);
  // Sharing it names every project's chats first, and says the values already in it show there too.
  const share = page.getByRole('alertdialog', {name: `Let project chats see “${effort}”?`});
  await shared.click();
  await share
    .getByText(
      `People in each project’s chats will see “${effort}” on that project’s tasks, with every value already in it, also what was written before a task joined a project’s list: Garden redesign (Night sky club); Studio launch (Aurora planning).`,
      {exact: false},
    )
    .waitFor();
  await page.unroute(lists);
  await share.getByRole('button', {name: 'Cancel'}).click();
  await share.waitFor({state: 'detached'});
  assert.equal(await shared.isChecked(), false, 'cancelled, it stays private');
  await shared.click();
  await share.getByRole('button', {name: 'Let them see it'}).click();
  await share.waitFor({state: 'detached'});
  assert.equal(await shared.isChecked(), true);
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.reload();
  assert.equal(
    await page
      .getByRole('list', {name: 'Your columns'})
      .getByRole('listitem')
      .last()
      .getByRole('checkbox', {name: 'Project chats can see this column'})
      .isChecked(),
    true,
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('Projects is a tree: each project holds its groups, each group its topics, and archived projects stay apart', async () => {
  // ADR-0523. An archived project may have the name of a group in use: it is folded away, never beside the live ones.
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  let twin = {
    id: 'cf'.repeat(32),
    name: 'Aurora planning',
    description: '',
    state: 'archived',
    revision: 2,
    groups: [],
  };
  await page.route(/\/api\/nocheh\/projects\?after=$/, async route => {
    const real = await (await route.fetch()).json();
    await route.fulfill({json: {...real, projects: [twin, ...real.projects]}});
  });
  await page.goto(origin + '/#projects');
  const tree = page.getByRole('table', {name: 'Projects'});
  const names = () =>
    tree
      .getByRole('row')
      .locator('td:first-child')
      .evaluateAll(cells =>
        cells.map(cell => cell.querySelector('a, span.font-medium, div.text-sm')?.textContent ?? ''),
      );
  await tree.getByRole('link', {name: 'Aurora planning'}).waitFor();
  await page.getByText(/^2 projects with 1 group and 1 topic\. \d+ open tasks?\.$/).waitFor();
  const listed = (await names()).filter(name => !name.startsWith('No groups yet.'));
  assert.deepEqual(listed.slice(0, 5), [
    'Aurora field guide',
    'Aurora planning',
    'Iceland planning',
    'Garden redesign',
    'Not in a project',
  ]);
  assert.equal(listed.at(-1), 'Archived', 'what is not in use comes last, closed');
  assert.equal(await tree.getByRole('link', {name: 'Aurora planning'}).count(), 1, 'the archived one is not beside it');
  // Folding a project hides its groups and their topics, and is remembered.
  await tree.getByRole('button', {name: 'Hide what is in Aurora field guide'}).click();
  await tree.getByRole('link', {name: 'Iceland planning'}).waitFor({state: 'detached'});
  await page.reload();
  await tree.getByRole('button', {name: 'Show what is in Aurora field guide'}).waitFor();
  assert.equal(await tree.getByRole('link', {name: 'Aurora planning'}).count(), 0);
  await tree.getByRole('button', {name: 'Show what is in Aurora field guide'}).click();
  // A group's name opens the group itself, and the path over it leads back up to its project.
  assert.equal(
    await tree.getByRole('link', {name: 'Iceland planning'}).getAttribute('href'),
    '#chats?chat=-10042%2Ftopic%2F7',
  );
  await tree.getByRole('link', {name: 'Aurora planning'}).click();
  await page.getByRole('heading', {name: 'Aurora planning', level: 2}).waitFor();
  assert.equal(new URL(page.url()).hash, '#chats?chat=-10042');
  await above(page).getByRole('link', {name: 'Aurora field guide'}).click();
  await page.getByRole('heading', {name: 'Aurora field guide', level: 2}).waitFor();
  await page.getByRole('table', {name: 'Groups and topics'}).getByRole('link', {name: 'Iceland planning'}).waitFor();
  await above(page).getByRole('link', {name: 'All projects'}).click();
  // A project without groups says so and offers one; a group in none is put in one from its own row.
  const garden = tree.getByRole('row').filter({hasText: 'No groups yet.'});
  await garden.getByRole('button', {name: 'Add a group'}).click();
  await page.getByRole('menuitem', {name: /Aurora planning.*Aurora field guide/}).waitFor();
  await escape(page);
  await tree.getByRole('button', {name: 'Add to a project: Garden swap'}).click();
  await page.getByRole('menuitem', {name: 'Garden redesign'}).click();
  const ask = page.getByRole('alertdialog', {name: 'Add Garden swap to Garden redesign?'});
  await ask.getByText('No other group is in Garden redesign yet.').waitFor();
  await ask.getByRole('button', {name: 'Cancel'}).click();
  await ask.waitFor({state: 'detached'});
  // The archived ones, opened: restoring one is one press, right there.
  await tree.getByRole('button', {name: 'Show what is in the archived projects'}).click();
  await tree.getByRole('link', {name: 'Old apartment move'}).waitFor();
  const restored = [];
  await page.route(/\/api\/nocheh\/projects$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    restored.push([body.id, body.state]);
    twin = {...twin, state: body.state, revision: twin.revision + 1};
    await route.fulfill({json: twin});
  });
  await tree.getByRole('button', {name: 'Restore Aurora planning'}).click();
  await tree.getByRole('button', {name: 'Add a group to Aurora planning'}).waitFor();
  assert.deepEqual(restored, [[twin.id, 'active']]);
  assert.deepEqual(problems, []);
  await page.close();
});

test('an archived project’s page says so, shows what is in it and restores it', async () => {
  const {page, problems} = await open('projects?project=' + 'ce'.repeat(32));
  await page.getByRole('heading', {name: 'Old apartment move', level: 2}).waitFor();
  await page.getByText('This project is archived').waitFor();
  assert.equal(await page.getByRole('tablist', {name: 'This project'}).count(), 0, 'nothing is set on it');
  assert.equal(await page.getByRole('button', {name: 'Add a group'}).count(), 0);
  await page.getByRole('button', {name: 'Restore'}).click();
  await page.getByRole('tablist', {name: 'This project'}).waitFor();
  // Back again from the menu beside its name, asked first: the fixture is as it was.
  await page.getByRole('main').getByRole('button', {name: 'More', exact: true}).click();
  await page.getByRole('menuitem', {name: 'Archive'}).click();
  const ask = page.getByRole('alertdialog', {name: 'Archive Old apartment move?'});
  await ask.getByRole('button', {name: 'Archive'}).click();
  await page.getByText('This project is archived').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Chats is a tree: your own chat, each group with its topics and its project, then private chats folded', async () => {
  // Two groups with one name: the short ID after it tells which is which (ADR-0254).
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  await page.route(/\/api\/nocheh\/conversations\?/, async route => {
    const response = await route.fetch(),
      view = await response.json();
    for (const item of view.items ?? []) if (item.space_id === '-10073') item.name = 'Aurora planning';
    return route.fulfill({response, json: view});
  });
  await page.goto(origin + '/#chats');
  const list = chatsTable(page);
  await page.getByText(/^Nocheh is on in 2 groups and \d private chats\.$/).waitFor();
  const rows = await list.table.getByRole('row').allInnerTexts();
  assert.match(rows[1], /^You\b/, 'your own chat first');
  for (const chat of ['-10042', '-10073'])
    await list
      .row('Aurora planning')
      .getByText('…' + chatShortId(chat), {exact: true})
      .waitFor();
  assert.equal(
    await list
      .row('Garden swap')
      .getByText(/^…[0-9a-f]{4}$/)
      .count(),
    0,
  );
  // Each group's project is a link; one nobody chose for asks, and leads to the question on its own page.
  const project = list.table.getByRole('link', {name: 'Aurora field guide'}).first();
  assert.equal(await project.getAttribute('href'), '#projects?project=' + 'ab'.repeat(32));
  assert.equal(
    await list.row('Garden swap').getByRole('link', {name: 'Choose a project'}).getAttribute('href'),
    '#chats?chat=' + encodeURIComponent(UPGRADED),
  );
  // Other people's private chats wait under one line; each says whether Nocheh answers there.
  assert.equal(await list.row('Mira Chen').count(), 0);
  await list.table.getByRole('button', {name: 'Show what is in other people’s private chats'}).click();
  await list.row('Mira Chen').getByText('On', {exact: true}).waitFor();
  // A search shows what it finds wherever it is folded away, a topic with its group over it.
  await page.getByLabel('Find a chat').fill('Meteor');
  await list.row('Meteor watch').waitFor();
  await list.row('Night sky club').waitFor();
  assert.equal(await list.row('Garden swap').count(), 0);
  await page.close();
  // On a phone the project stands under the group's name, and nothing scrolls sideways.
  const {page: phone} = await open('chats', {width: 390, height: 844});
  await phone.getByRole('table', {name: 'Chats'}).getByRole('link', {name: 'Aurora field guide'}).waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await phone.close();
  assert.deepEqual(problems, []);
});

test('a project’s groups share memory by a switch in their row, asked before one starts to share', async () => {
  // No box on a group makes groups share (ADR-0247); the switch on its row in the project does, on for every group by
  // default (ADR-0267, ADR-0287, ADR-0523). The list and the save are answered here, so the fixture's own project is left
  // as it was.
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  const id = 'ab'.repeat(32);
  const saves = [];
  // A group kept to itself, then turned off: what is chosen for the others leaves that choice alone.
  const off = 'c7'.repeat(32);
  let saved = {share_chats: true, own_groups: [off]};
  await page.route(/\/api\/nocheh\/projects\?after=$/, async route => {
    const real = await (await route.fetch()).json();
    for (const project of real.projects)
      if (project.id === id) Object.assign(project, {groups: ['-10042', '-10073'], ...saved});
    await route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(real)});
  });
  await page.route(/\/api\/nocheh\/projects\/assignments\?after=$/, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        assignments: ['-10042', '-10073', off].map(space_id => ({
          space_id,
          project_id: id,
          mode: 'assigned',
          revision: 1,
        })),
        next: null,
      }),
    }),
  );
  await page.route(/\/api\/nocheh\/projects\/(ab)+\/context$/, async route => {
    const real = await (await route.fetch()).json();
    Object.assign(real.project, saved);
    await route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(real)});
  });
  await page.route(/\/api\/nocheh\/projects$/, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    saves.push([body.share_chats, body.own_groups]);
    saved = {share_chats: body.share_chats, own_groups: body.own_groups};
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({...body, revision: body.expected_revision + 1}),
    });
  });
  await page.goto(origin + '/#projects?project=' + id);
  const main = page.getByRole('main');
  const toast = text => page.getByRole('status').filter({hasText: text}).last().waitFor();
  const aurora = main.getByRole('switch', {name: 'Share memory: Aurora planning'});
  const weekend = main.getByRole('switch', {name: 'Share memory: Weekend notes'});
  await main.getByText('All groups share memory', {exact: false}).waitFor();
  assert.deepEqual([await aurora.isChecked(), await weekend.isChecked()], [true, true]);
  // Off is said at once: that group then reads only its own, and with one group left no group shares.
  await weekend.click();
  await toast('Weekend notes reads only its own now.');
  await main.getByText('Groups don’t share memory', {exact: false}).waitFor();
  // On again asks first, naming the group it shares with and who then sees what.
  await weekend.click();
  const ask = page.getByRole('alertdialog', {name: 'Let Weekend notes share memory with Aurora planning?'});
  await ask
    .getByText('Everyone in these groups, members or not, can see answers built from all of them.', {exact: false})
    .waitFor();
  await ask.getByRole('button', {name: 'Cancel'}).click();
  await ask.waitFor({state: 'detached'});
  assert.equal(await weekend.isChecked(), false);
  await weekend.click();
  await ask.getByRole('button', {name: 'Share memory'}).click();
  await toast('Weekend notes shares memory now.');
  // With every group off, sharing itself is off.
  await weekend.click();
  await toast('Weekend notes reads only its own now.');
  await aurora.click();
  await toast('Aurora planning reads only its own now.');
  assert.deepEqual(saves, [
    [true, ['-10073', off]],
    [true, [off]],
    [true, ['-10073', off]],
    [false, []],
  ]);
  // The first one back has none to share with yet, and the page says what is missing.
  await aurora.click();
  await toast('Turn on one more group: they then share memory.');
  assert.deepEqual(saves.at(-1), [true, ['-10073', off]]);
  // The dialog that renames the project has nothing about sharing.
  await main.getByRole('button', {name: 'Edit'}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit project'});
  await dialog.getByLabel('Name').waitFor();
  assert.equal(await dialog.getByRole('checkbox').count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Projects never says a project has no groups while the lists that say so can’t be read', async () => {
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const assignments = /\/api\/nocheh\/projects\/assignments\?after=$/;
  await page.route(assignments, route =>
    route.fulfill({status: 503, contentType: 'application/json', body: JSON.stringify({error: 'storage_unavailable'})}),
  );
  const main = page.getByRole('main');
  for (const [hash, what] of [
    ['#projects', 'projects'],
    ['#projects?project=' + 'ab'.repeat(32), 'its groups'],
  ]) {
    await page.goto(origin + '/' + hash);
    await main.getByText('Couldn’t load ' + what, {exact: true}).waitFor();
    assert.equal(await main.getByText('No groups yet', {exact: false}).count(), 0);
    assert.equal(await main.getByText('Not in a project').count(), 0);
  }
  await page.unroute(assignments);
  await main.getByRole('button', {name: 'Try again'}).first().click();
  await main.getByRole('table', {name: 'Groups and topics'}).getByRole('link', {name: 'Aurora planning'}).waitFor();
  await page.close();
});

test('a group joins a project only after seeing the groups already there, from the project’s page and its own', async () => {
  const {page, problems} = await open('projects?project=' + 'ab'.repeat(32));
  const main = page.getByRole('main');
  assert.equal(
    await main.getByRole('switch', {name: /^Share memory/}).count(),
    0,
    'one group has nothing to share with',
  );
  // Adding a group names the groups already there first, then private answers, then the task list. Only whole groups are
  // offered, by name and with where each is now: a topic follows its group, and an id is never typed in (ADR-0252).
  await main.getByRole('button', {name: 'Add a group'}).click();
  const menu = page.getByRole('menu');
  await menu.getByRole('menuitem', {name: /Weekend notes.*No project/}).waitFor();
  assert.equal(await menu.getByRole('menuitem', {name: /Meteor watch|Aurora planning|Mira Chen/}).count(), 0);
  await menu.getByRole('menuitem', {name: /Weekend notes/}).click();
  const ask = page.getByRole('alertdialog', {name: 'Add Weekend notes to Aurora field guide?'});
  await ask.getByText('Already in Aurora field guide: Aurora planning.').waitFor();
  const text = await ask.textContent();
  const order = [
    'Already in Aurora field guide',
    'Everyone in these groups, members or not, can see answers built from all of them.',
    'Put only related groups in one project',
    'members or not, will see every task on the list of Aurora field guide, whether or not its groups share memory. Members can change them where they may write tasks.',
  ].map(part => text.indexOf(part));
  assert.ok(
    order.every((at, index) => at >= 0 && (!index || at > order[index - 1])),
    'other groups come first',
  );
  await ask.getByRole('button', {name: 'Cancel'}).click();
  await ask.waitFor({state: 'detached'});
  // Taking a group out asks first and says its tasks stay on this project's list, for the project's other chats.
  const removed = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/nocheh/projects/assignments'))
      removed.push(request);
  });
  await main.getByRole('button', {name: 'Move Aurora planning'}).click();
  await menu.getByRole('menuitem', {name: 'Take out of Aurora field guide'}).click();
  const removing = page.getByRole('alertdialog', {name: 'Remove Aurora planning from Aurora field guide?'});
  await removing
    .getByText(
      'Its tasks, and its topics’ tasks, stay on Aurora field guide’s list. Aurora field guide’s chats still see them. This group no longer does.',
      {exact: false},
    )
    .waitFor();
  await removing.getByRole('button', {name: 'Cancel'}).click();
  await removing.waitFor({state: 'detached'});
  await main.getByRole('link', {name: 'Aurora planning'}).waitFor();
  assert.equal(removed.length, 0, 'nothing is saved before the confirm');
  await page.close();

  // Adding a group that is in another project moves it, and says its tasks stay on the old project's list.
  const moving = await newPage({viewport: {width: 1440, height: 900}});
  await moving.route(/\/api\/nocheh\/projects\/assignments\?after=$/, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        assignments: [
          {space_id: '-10042', project_id: 'ab'.repeat(32), mode: 'assigned', revision: 1},
          {space_id: '-10073', project_id: 'cd'.repeat(32), mode: 'assigned', revision: 2},
        ],
        next: null,
      }),
    }),
  );
  await moving.goto(origin + '/#projects?project=' + 'ab'.repeat(32));
  await moving.getByRole('main').getByRole('button', {name: 'Add a group'}).click();
  await moving.getByRole('menuitem', {name: /Weekend notes.*Garden redesign/}).click();
  const moveHere = moving.getByRole('alertdialog', {name: 'Move Weekend notes to Aurora field guide?'});
  await moveHere.getByText('It is in Garden redesign now.', {exact: false}).waitFor();
  await moveHere
    .getByText(
      'Its tasks, and its topics’ tasks, stay on Garden redesign’s list. From now on it sees Aurora field guide’s tasks instead.',
    )
    .waitFor();
  await moveHere.getByRole('button', {name: 'Cancel'}).click();
  await moving.close();

  // A group's card says its project's groups read each other while it shares, and moving it asks first, naming the groups in the
  // other project.
  const {page: chat, problems: chatProblems} = await open('chats?chat=-10042');
  const card = chat.locator('section', {has: chat.getByRole('heading', {name: 'Project', exact: true})});
  await card
    .getByText('While it shares its group chats, an answer in any of its groups can use all of them.', {
      exact: false,
    })
    .waitFor();
  assert.equal(await chat.getByRole('switch', {name: /Don’t share into/}).count(), 0);
  assert.equal(await chat.locator('#chat-project option', {hasText: '· shares'}).count(), 0);
  await chat.locator('#chat-project').selectOption({label: 'Garden redesign'});
  const move = chat.getByRole('alertdialog', {name: 'Move Aurora planning to Garden redesign?'});
  await move.getByText('No other group is in Garden redesign yet.').waitFor();
  await move
    .getByText(
      'Its tasks, and its topics’ tasks, stay on Aurora field guide’s list. From now on it sees Garden redesign’s tasks instead.',
    )
    .waitFor();
  await move.getByRole('button', {name: 'Cancel'}).click();
  assert.equal(await chat.locator('#chat-project').inputValue(), 'ab'.repeat(32));
  // "No project" asks first too, and says the group's tasks stay on the old list, for that project's chats.
  const leftPosted = [];
  await chat.route(/\/api\/nocheh\/projects\/assignments$/, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    leftPosted.push(body);
    return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({...body, revision: 9})});
  });
  await chat.locator('#chat-project').selectOption({label: 'No project'});
  const leave = chat.getByRole('alertdialog', {name: 'Remove Aurora planning from Aurora field guide?'});
  await leave
    .getByText(
      'Its tasks, and its topics’ tasks, stay on Aurora field guide’s list. Aurora field guide’s chats still see them. This group no longer does.',
      {exact: false},
    )
    .waitFor();
  await leave.getByRole('button', {name: 'Cancel'}).click();
  await leave.waitFor({state: 'detached'});
  assert.equal(await chat.locator('#chat-project').inputValue(), 'ab'.repeat(32));
  assert.equal(leftPosted.length, 0, 'nothing is saved before the confirm');
  await chat.locator('#chat-project').selectOption({label: 'No project'});
  await leave.getByRole('button', {name: 'Remove'}).click();
  await chat.getByRole('status').filter({hasText: 'Removed from its project.'}).waitFor();
  assert.deepEqual(
    leftPosted.map(({space_id, mode, project_id, tasks}) => ({space_id, mode, project_id, tasks})),
    [{space_id: '-10042', mode: 'none', project_id: null, tasks: undefined}],
  );
  await chat.close();

  // A move can take the group's tasks along instead, when the owner ticks it.
  const {page: taking} = await open('chats?chat=-10042');
  const takenPosted = [];
  await taking.route(/\/api\/nocheh\/projects\/assignments$/, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    takenPosted.push(body);
    return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({...body, revision: 9})});
  });
  await taking.locator('#chat-project').selectOption({label: 'Garden redesign'});
  const takeMove = taking.getByRole('alertdialog', {name: 'Move Aurora planning to Garden redesign?'});
  await takeMove
    .getByRole('checkbox', {name: /Take its tasks along to Garden redesign, with every task under them\./})
    .check();
  await takeMove.getByRole('button', {name: 'Move here'}).click();
  await taking.getByRole('status').filter({hasText: 'Moved to Garden redesign.'}).waitFor();
  assert.deepEqual(
    takenPosted.map(({mode, tasks}) => ({mode, tasks})),
    [{mode: 'assigned', tasks: 'move'}],
  );
  await taking.close();

  // A topic follows its group: the path over its name leads to both, and nothing there chooses a project.
  const {page: topic, problems: topicProblems} = await open('chats?chat=-10042%2Ftopic%2F7');
  assert.deepEqual(
    await above(topic)
      .getByRole('link')
      .evaluateAll(links => links.map(link => [link.textContent, link.getAttribute('href')])),
    [
      ['All chats', '#chats'],
      ['Aurora field guide', '#projects?project=' + 'ab'.repeat(32)],
      ['Aurora planning', '#chats?chat=-10042'],
    ],
  );
  assert.equal(await topic.locator('#chat-project').count(), 0, 'a topic has no project of its own');
  await topic.close();

  // A served group with no answer yet asks which project it joins; None is saved as an answer.
  const unanswered = await newPage({viewport: {width: 1440, height: 900}});
  const posted = [];
  await unanswered.route(/\/api\/nocheh\/projects\/effective\?space=-10042$/, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({space: '-10042', own_assignment: null, assignment: null, project: null, inherited: false}),
    }),
  );
  await unanswered.route(/\/api\/nocheh\/projects\/assignments$/, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    posted.push(route.request().postDataJSON());
    return route.fulfill({status: 200, contentType: 'application/json', body: '{"space_id":"-10042","mode":"none"}'});
  });
  // The question is on the first screen of the group's page.
  await unanswered.goto(origin + '/#chats?chat=-10042');
  const question = unanswered.getByRole('status').filter({hasText: 'Which project does this group join?'});
  await question.waitFor();
  await question.getByRole('button', {name: 'None'}).click();
  await unanswered.getByRole('status').filter({hasText: 'Joins no project.'}).waitFor();
  const sent = list =>
    list.map(({space_id, mode, project_id, expected_revision}) => ({space_id, mode, project_id, expected_revision}));
  assert.deepEqual(sent(posted), [{space_id: '-10042', mode: 'none', project_id: null, expected_revision: 0}]);
  await unanswered.close();

  // A group that only follows no project (an older removal or an undo) has not answered either.
  const following = await newPage({viewport: {width: 1440, height: 900}});
  const followingPosted = [];
  const inheritRow = space => ({space_id: space, project_id: null, mode: 'inherit', revision: 3});
  for (const space of ['-10042', '-10073'])
    await following.route(new RegExp('/api/nocheh/projects/effective\\?space=' + space + '$'), route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          space,
          own_assignment: inheritRow(space),
          assignment: null,
          project: null,
          inherited: false,
        }),
      }),
    );
  await following.route(/\/api\/nocheh\/projects\/assignments$/, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    followingPosted.push(body);
    return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({...body, revision: 4})});
  });
  await following.goto(origin + '/#chats?chat=-10042');
  const asked = following.getByRole('status').filter({hasText: 'Which project does this group join?'});
  await asked.getByRole('button', {name: 'None'}).click();
  await following.getByRole('status').filter({hasText: 'Joins no project.'}).waitFor();
  assert.deepEqual(sent(followingPosted), [{space_id: '-10042', mode: 'none', project_id: null, expected_revision: 3}]);
  // Turning Nocheh on there asks first too, and sends the answer with the switch, in one request (ADR-0253).
  const switched = [];
  await following.route(/\/api\/nocheh\/chats\/state$/, route => {
    const body = route.request().postDataJSON();
    switched.push(body);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({chat_id: body.chat_id, state: body.state, project_id: null}),
    });
  });
  await following.goto(origin + '/#chats?chat=-10073');
  const followingSwitch = following.getByRole('switch', {name: 'Nocheh in this group'});
  await followingSwitch.click();
  const followingJoin = following.getByRole('dialog', {name: 'Which project does this group join?'});
  await followingJoin.locator('#join-project').selectOption({label: 'None'});
  await followingJoin.getByRole('button', {name: 'Turn on'}).click();
  await following.getByRole('status').filter({hasText: 'Weekend notes joins no project.'}).waitFor();
  assert.deepEqual(
    switched.map(({chat_id, state, project}) => ({chat_id, state, project})),
    [{chat_id: '-10073', state: 'active', project: {mode: 'none'}}],
  );
  assert.equal(followingPosted.length, 1, 'no separate assignment is saved');
  await following.close();

  // A group already in a project names that project's other groups and its task list before Nocheh turns on there,
  // since it then joins them.
  const placed = await newPage({viewport: {width: 1440, height: 900}});
  const placedRow = {space_id: '-10073', project_id: 'ab'.repeat(32), mode: 'assigned', revision: 4};
  await placed.route(/\/api\/nocheh\/projects\/effective\?space=-10073$/, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        space: '-10073',
        own_assignment: placedRow,
        assignment: placedRow,
        project: {id: 'ab'.repeat(32), name: 'Aurora field guide', description: '', state: 'active', revision: 1},
        inherited: false,
      }),
    }),
  );
  const placedSent = [];
  placed.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/nocheh/chats/state'))
      placedSent.push(request.postDataJSON());
  });
  await placed.goto(origin + '/#chats?chat=-10073');
  const placedSwitch = placed.getByRole('switch', {name: 'Nocheh in this group'});
  await placedSwitch.click();
  const turnOn = placed.getByRole('alertdialog', {name: 'Turn Nocheh on in Weekend notes?'});
  await turnOn.getByText('Already in Aurora field guide: Aurora planning.').waitFor();
  await turnOn
    .getByText('Everyone in these groups, members or not, can see answers built from all of them.', {exact: false})
    .waitFor();
  await turnOn
    .getByText('will see every task on the list of Aurora field guide, whether or not its groups share memory', {
      exact: false,
    })
    .waitFor();
  await turnOn.getByRole('button', {name: 'Cancel'}).click();
  await turnOn.waitFor({state: 'detached'});
  assert.equal(await placedSwitch.isChecked(), false, 'Cancel leaves it off');
  assert.equal(placedSent.length, 0, 'nothing is sent before the confirm');
  await placedSwitch.click();
  await turnOn.getByRole('button', {name: 'Turn on'}).click();
  await placed.getByRole('switch', {name: 'Nocheh in this group', checked: true}).waitFor();
  assert.equal(await placed.getByRole('dialog', {name: 'Which project does this group join?'}).count(), 0);
  // Turning it off asks first: Nocheh stays in the group, silent, and its members keep their switches.
  await placed.getByRole('switch', {name: 'Nocheh in this group', checked: true}).click();
  const turnOff = placed.getByRole('alertdialog', {name: 'Turn Nocheh off in “Weekend notes”?'});
  await turnOff.getByText('It stays in the group, silent. Its members keep their switches.').waitFor();
  await turnOff.getByRole('button', {name: 'Turn off'}).click();
  await placed.getByRole('switch', {name: 'Nocheh in this group', checked: false}).waitFor();
  // A group already in a project keeps it: the switch sends no project.
  assert.deepEqual(
    placedSent.map(({chat_id, state, project}) => ({chat_id, state, project})),
    [
      {chat_id: '-10073', state: 'active', project: undefined},
      {chat_id: '-10073', state: 'off', project: undefined},
    ],
  );
  await placed.close();

  // Turning Nocheh on in a group asks which project it joins first; Cancel leaves it off. A new project named after the
  // group is offered beside the owner's own.
  const {page: off, problems: offProblems} = await open('chats?chat=-10073');
  const offSent = [];
  await off.route(/\/api\/nocheh\/chats\/state$/, route => {
    const body = route.request().postDataJSON();
    offSent.push(body);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({chat_id: body.chat_id, state: body.state, project_id: body.project.project_id}),
    });
  });
  const on = off.getByRole('switch', {name: 'Nocheh in this group'});
  await on.click();
  const join = off.getByRole('dialog', {name: 'Which project does this group join?'});
  await join.getByRole('button', {name: 'Cancel'}).click();
  await join.waitFor({state: 'detached'});
  assert.equal(await on.isChecked(), false, 'nothing turns on without an answer');
  assert.equal(offSent.length, 0);
  await on.click();
  const options = await join.locator('#join-project option').allTextContents();
  assert.deepEqual(options.slice(0, 3), ['Choose a project…', 'New project “Weekend notes”', 'None']);
  assert.ok(options.includes('Aurora field guide') && !options.includes('Old apartment move'), options.join(', '));
  await join.locator('#join-project').selectOption({label: 'Aurora field guide'});
  await join.getByText('Already in Aurora field guide: Aurora planning.').waitFor();
  await join
    .getByText('Everyone in these groups, members or not, can see answers built from all of them.', {exact: false})
    .waitFor();
  await join.getByRole('button', {name: 'Turn on'}).click();
  await off.getByRole('status').filter({hasText: 'Weekend notes joins Aurora field guide.'}).waitFor();
  assert.deepEqual(
    offSent.map(({chat_id, state, project}) => ({chat_id, state, project})),
    [{chat_id: '-10073', state: 'active', project: {mode: 'assigned', project_id: 'ab'.repeat(32)}}],
  );
  // The switch is no setting: nothing waits to be saved.
  await off.getByRole('region', {name: 'Save changes'}).getByText('No unsaved changes').waitFor();
  await off.close();

  // A suggested move names the groups already in the project before the owner decides.
  const {page: review, problems: reviewProblems} = await open('inbox?kind=knowledge&decision=' + 'f'.repeat(64));
  const proposal = review.getByRole('dialog');
  await proposal.getByText('This moves a group into or out of a project').waitFor();
  await proposal.getByText('Already in Aurora field guide: Aurora planning.').waitFor();
  await proposal
    .getByText('While a project shares its group chats, everyone in its groups, members or not, can see answers', {
      exact: false,
    })
    .waitFor();
  await review.close();

  // Sharing rules are the owner's own, and a rule names who will see what it lets in.
  const {page: rules, problems: ruleProblems} = await open('chats?view=rules');
  assert.equal(await rules.getByText(/Set by project/).count(), 0);
  await rules.getByRole('button', {name: 'New rule'}).click();
  const rule = rules.getByRole('dialog', {name: 'New sharing rule'});
  await rule
    .getByText('You and every member in the chat you share into, its topics included, will see what this rule lets in.')
    .waitFor();
  // A rule into a topic names its group: everyone there reads every topic, and the group's memory is shared.
  const into = rule.getByRole('listbox', {name: 'Into this chat'});
  const audience = 'You and every member in Aurora planning, its topics included, will see what this rule lets in.';
  await into.getByRole('option', {name: /^Iceland planning/}).click();
  await rule.getByText(audience).waitFor();
  assert.equal(await rule.getByText(/every member in Iceland planning/).count(), 0);
  await into.getByRole('option', {name: /^Aurora planning/}).click();
  await rule.getByText(audience).waitFor();
  assert.deepEqual(
    [...problems, ...chatProblems, ...topicProblems, ...offProblems, ...reviewProblems, ...ruleProblems],
    [],
  );
  await rules.close();
});

test('a project lists its Answer privately buttons: where, what the answer could read and what became of it', async () => {
  // They wait under a line that says how many there are, on the project's first screen.
  const {page, problems} = await open('projects?project=' + 'ab'.repeat(32));
  await page.getByText('Private answers (2)').click();
  const rows = page.getByRole('list', {name: 'Private answers'}).getByRole('listitem');
  await rows.first().waitFor();
  assert.equal(await rows.count(), 2);
  const answered = rows.filter({hasText: 'Answered'});
  await answered.getByText('Aurora planning › Iceland planning').waitFor();
  await answered.getByText('Could read: Aurora planning, Group -10077').waitFor();
  assert.equal(
    await answered.getByRole('link', {name: 'The question'}).getAttribute('href'),
    '#messages?source=' + '1'.repeat(64),
  );
  const refused = rows.filter({hasText: 'Refused'});
  await refused.getByText('(the project’s groups or the question changed)').waitFor();
  assert.equal(await refused.getByText(/^Could read/).count(), 0, 'nothing was frozen without a tap');
  assert.deepEqual(problems, []);
  await page.close();
});

test('Notes names a private answer’s profile by where it was asked and the day it ran', async () => {
  const {page, problems} = await open('memory?view=notes');
  const select = page.locator('#notes-profile');
  await select.waitFor();
  const labels = await select.locator('option').allTextContents();
  const day = await page.evaluate(() => new Date('2026-11-12T10:00:00+00:00').toLocaleDateString());
  assert.ok(
    labels.includes('Private answer · “Aurora planning” › Iceland planning · ' + day),
    'named from its receipt: ' + labels.join(' | '),
  );
  assert.ok(labels.includes('Private answer · ' + 'b2'.repeat(3)), 'one from before the receipt keeps its short tail');
  assert.deepEqual(problems, []);
  await page.close();
});

test('Notes lists past conversations as a table, each named by its title or first message, a page at a time', async () => {
  const {page, problems} = await open('memory?view=notes&tab=conversations');
  const table = page.getByRole('table', {name: 'Past conversations'});
  const chat = table.getByRole('row').filter({hasText: 'Private chat'});
  await chat.getByText('Where can we see the northern lights?').waitFor();
  // A conversation without a title is named by its first message, never "Untitled".
  await table.getByRole('button', {name: 'Planning a stargazing trip'}).waitFor();
  assert.equal(await page.getByText(/Untitled/).count(), 0);
  assert.equal(await table.getByRole('row').count(), 11, 'a header and ten conversations');
  await page.getByRole('button', {name: 'Older', exact: true}).click();
  await table.getByRole('button', {name: 'Older question 9'}).waitFor();
  assert.equal(await table.getByRole('row').count(), 3);
  await page.getByRole('button', {name: 'Newer', exact: true}).click();
  // Working notes are a table too, on their own sub-tab, each note with where it came from.
  const parts = page.getByRole('tablist', {name: 'Assistant notes'});
  await parts.getByRole('tab', {name: 'General notes'}).click();
  const notes = page.getByRole('table', {name: 'General notes'});
  await notes
    .getByRole('row')
    .filter({hasText: 'Alice is planning a trip to Iceland.'})
    .getByText(/forwarded/)
    .waitFor();
  await parts.getByRole('tab', {name: 'Past conversations'}).click();
  await table.getByRole('button', {name: 'Planning a stargazing trip'}).click();
  await page.getByRole('dialog', {name: 'Planning a stargazing trip'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('turning automatic organizing on is what lets it create projects, with no separate switch', async () => {
  const {page, problems} = await open('projects');
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Automatic organizing'})});
  const row = card.getByRole('row').filter({hasText: 'Organize the travel group'});
  await row.waitFor();
  assert.equal(await row.getByText('may create projects', {exact: false}).count(), 0);
  await row.getByRole('button', {name: 'Edit'}).click();
  const dialog = page.getByRole('dialog', {name: 'Automatic organizing'});
  await dialog
    .getByText('While it is on, Nocheh may create projects from what it learns in these chats', {exact: false})
    .waitFor();
  assert.equal(await dialog.getByRole('switch', {name: 'May create new projects'}).count(), 0);
  // The preview refuses a save that still sends the old switch, as the server does.
  await dialog.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Saved.'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the owner’s private chat stays out of sharing rules and projects', async () => {
  // A rule picks only groups and topics; an older rule that names a private chat is flagged.
  const {page: rules, problems} = await open('chats?view=rules');
  const legacy = rules.getByRole('row').filter({hasText: 'Notes from my chat'});
  await legacy.getByText('Reads a private chat. Nocheh skips it.').waitFor();
  // That older rule can still be turned off as it is.
  await legacy.getByRole('switch', {name: 'Turn off Notes from my chat'}).click();
  await rules.getByRole('status').filter({hasText: 'Rule turned off.'}).waitFor();
  await rules.getByRole('button', {name: 'New rule'}).click();
  const dialog = rules.getByRole('dialog', {name: 'New sharing rule'});
  const from = dialog.getByRole('listbox', {name: 'Share facts from'});
  await from
    .getByRole('option', {name: /Aurora planning/})
    .first()
    .waitFor();
  assert.equal(await from.getByRole('option', {name: /You|Mira Chen/}).count(), 0);
  const search = dialog.getByPlaceholder('Search by name or Telegram ID').first();
  await search.fill('42');
  await from
    .getByRole('option', {name: /Aurora planning/})
    .first()
    .waitFor();
  assert.equal(await from.getByRole('option', {name: /You/}).count(), 0);
  assert.equal(await from.getByRole('button', {name: /Use the ID/}).count(), 0);
  await search.fill('Mira');
  await from.getByText('Only groups and topics can be chosen here, never a private chat.').waitFor();
  assert.equal(await from.getByRole('button', {name: /Use the ID/}).count(), 0);
  await rules.close();

  // The owner's chat page offers no project, and clears one an older setting still names.
  const {page: own, problems: ownProblems} = await open('chats?chat=42&tab=memory');
  const older = own.getByRole('status').filter({hasText: 'An older setting puts this chat in a project'});
  await older.getByText('Nocheh ignores the setting that puts it in Aurora field guide.', {exact: false}).waitFor();
  assert.equal(await own.locator('#chat-project').count(), 0);
  await own.getByRole('button', {name: 'Remove it'}).click();
  await own.getByRole('status').filter({hasText: 'Removed from its project.'}).waitFor();
  await older.waitFor({state: 'detached'});
  assert.equal(await own.getByRole('button', {name: 'Remove it'}).count(), 0);
  assert.deepEqual([...problems, ...ownProblems], []);
  await own.close();
});

test('a group first seen after the new ids and a group Telegram upgraded open like any other, with their Telegram IDs', async () => {
  const {page, problems} = await open('chats');
  const list = chatsTable(page);
  const search = page.getByPlaceholder('Find a chat by name or Telegram ID');
  // A chat is found by any Telegram ID it has had, and its page names the current one and the earlier one.
  await search.fill('-4005');
  await list.table.getByRole('link', {name: 'Garden swap'}).click();
  await page.getByRole('heading', {name: 'Garden swap', level: 2}).waitFor();
  await page.locator('main header').getByText('Telegram ID -10099 · earlier -4005').waitFor();
  assert.equal(new URL(page.url()).hash, '#chats?chat=' + encodeURIComponent(UPGRADED));
  // A group first seen later has a digest id that is never shown; its topic is listed under it.
  await list.open('Night sky club');
  await page.getByRole('heading', {name: 'Night sky club', level: 2}).waitFor();
  await page.locator('main header').getByText('Telegram ID -10088').waitFor();
  await list.open('Meteor watch');
  await page.getByRole('heading', {name: 'Meteor watch', level: 2}).waitFor();
  await above(page).getByRole('link', {name: 'Night sky club'}).waitFor();
  // A group from before keeps its stored id, and its topic too.
  await list.open('Iceland planning');
  await page.getByRole('heading', {name: 'Iceland planning', level: 2}).waitFor();
  assert.equal(new URL(page.url()).hash, '#chats?chat=-10042%2Ftopic%2F7');
  const opened = await page.locator('main').innerText();
  await list.find('Iceland planning');
  for (const text of [await list.table.innerText(), opened])
    assert.ok(!/[0-9a-f]{64}/.test(text), 'no Nocheh id is shown');
  // Turning Nocheh on in the new group, which is off, asks which project it joins and turns it on at once, by its own
  // id: no setting is saved (ADR-0253). Turning it off asks first, then is off at once too.
  const switched = [],
    settings = [];
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    if (request.url().endsWith('/api/nocheh/chats/state')) switched.push(request.postDataJSON());
    if (/\/api\/nocheh\/settings(?:\/apply)?$/.test(request.url())) settings.push(request.url());
  });
  await (await list.find('Night sky club')).getByText('Off', {exact: true}).waitFor();
  await list.open('Night sky club');
  await page.getByText('Nocheh doesn’t answer here.').waitFor();
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: false}).click();
  const join = page.getByRole('dialog', {name: 'Which project does this group join?'});
  await join.locator('#join-project').selectOption({label: 'None'});
  await join.getByRole('button', {name: 'Turn on'}).click();
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: true}).waitFor();
  // The table says so too.
  await (await list.find('Night sky club')).getByText('On', {exact: true}).waitFor();
  await list.open('Night sky club');
  await page.getByRole('region', {name: 'Save changes'}).getByText('No unsaved changes').waitFor();
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: true}).click();
  const off = page.getByRole('alertdialog', {name: 'Turn Nocheh off in “Night sky club”?'});
  await off.getByText('It stays in the group, silent. Its members keep their switches.').waitFor();
  await off.getByRole('button', {name: 'Turn off'}).click();
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: false}).waitFor();
  await (await list.find('Night sky club')).getByText('Off', {exact: true}).waitFor();
  assert.deepEqual(
    switched.map(({chat_id, state, project}) => ({chat_id, state, project})),
    [
      {chat_id: NEW_GROUP, state: 'active', project: {mode: 'none'}},
      {chat_id: NEW_GROUP, state: 'off', project: undefined},
    ],
  );
  assert.ok(switched.every(body => typeof body.operation_id === 'string' && body.operation_id.length > 0));
  assert.deepEqual(settings, [], 'the switch saves no setting');
  assert.deepEqual(problems, []);
  await page.close();
});

test('a group and a person show the short ID a send card adds after their name, and a person links to their profile', async () => {
  const {page, problems} = await open('chats');
  const list = chatsTable(page);
  const header = page.locator('main header');
  // The same short ID as the server's, the one a card adds to a name that reads like another's (ADR-0254). The tree adds
  // it to such a name only, so here no row has one.
  await list.row('Aurora planning').waitFor();
  assert.equal(await list.table.getByText(/^…[0-9a-f]{4}$/).count(), 0);
  await list.open('Aurora planning');
  await page.getByRole('heading', {name: 'Aurora planning', level: 2}).waitFor();
  await header.getByText('…' + chatShortId('-10042'), {exact: true}).waitFor();
  assert.equal(await header.getByRole('link', {name: /^@/}).count(), 0, 'a group has no profile');
  // A topic is named by its group's on a card, and your own chat needs none.
  await list.open('Iceland planning');
  await page.getByRole('heading', {name: 'Iceland planning', level: 2}).waitFor();
  assert.equal(await header.getByText(/^…[0-9a-f]{4}$/).count(), 0);
  await list.open(/^You\b/, '');
  await page.getByRole('heading', {name: 'Your private chat', level: 2}).waitFor();
  assert.equal(await header.getByText(/^…[0-9a-f]{4}$/).count(), 0);
  // A person's private chat: their short ID, and their public username linked to their Telegram profile.
  await list.open('Mira Chen');
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  await header.getByText('…' + chatShortId('73'), {exact: true}).waitFor();
  assert.equal(await header.getByRole('link', {name: '@mira_chen'}).getAttribute('href'), 'https://t.me/mira_chen');
  assert.deepEqual(problems, []);
  await page.close();
});

test('a group’s Members here card has each member’s switch there, links each member, offers Make member, and an older topic is added by its number or link', async () => {
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  // The new group is on here, so its Topics card shows.
  await page.route(/\/api\/nocheh\/conversations\?/, async route => {
    const response = await route.fetch(),
      view = await response.json();
    for (const item of view.items ?? []) if ([NEW_GROUP, NEW_TOPIC].includes(item.space_id)) item.state = 'active';
    return route.fulfill({response, json: view});
  });
  const topics = [],
    switched = [],
    settings = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/api/nocheh/telegram/topics'))
      topics.push(request.postDataJSON());
    if (request.method() === 'POST' && request.url().endsWith('/api/nocheh/chats/state'))
      switched.push(request.postDataJSON());
    if (request.method() === 'POST' && /\/api\/nocheh\/(settings|members)/.test(request.url()))
      settings.push(request.url());
  });
  // A group Telegram upgraded opens as itself (ADR-0252).
  await page.goto(origin + '/#chats?chat=' + encodeURIComponent(UPGRADED));
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: true}).waitFor();
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Members here'})});
  const members = card.getByRole('list', {name: 'Members here'});
  // You always; Mira writes here and has no switch yet: New here, and on, as a member's group with no switch is. Her
  // name links to her page, on the tab with her groups.
  await members.getByText('You · always').waitFor();
  const mira = members.getByRole('listitem').filter({has: page.getByRole('link', {name: 'Mira Chen'})});
  const talks = mira.getByRole('switch', {name: 'Mira Chen in Garden swap'});
  await mira.getByText('New here').waitFor();
  assert.equal(await talks.isChecked(), true);
  assert.equal(await mira.getByRole('link', {name: 'Mira Chen'}).getAttribute('href'), '#members?member=' + MIRA);
  await card.getByText('You and 1 member can talk to Nocheh here.').waitFor();
  // Rosa writes here and isn't a member; Sam wrote and left, and Lee's only record is that he left: neither is offered.
  const rosa = card.getByRole('link', {name: 'Make Rosa a member'});
  await rosa.waitFor();
  assert.equal(await rosa.getAttribute('href'), '#members?add=' + accountIdFor('telegram', '61'));
  for (const name of ['Sam', 'Lee']) assert.equal(await card.getByText(name, {exact: true}).count(), 0, name);
  // One switch, for this group; what else a member can do is on their own page.
  assert.equal(await card.getByRole('switch').count(), 1);
  assert.equal(await card.getByRole('radiogroup').count(), 0);
  assert.equal(await card.getByRole('textbox').count(), 0);
  // Turning the group off and on again changes no setting and no member.
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: true}).click();
  await page
    .getByRole('alertdialog', {name: 'Turn Nocheh off in “Garden swap”?'})
    .getByRole('button', {name: 'Turn off'})
    .click();
  await card.getByText('Nocheh is off in this group, so nobody talks to it here until you turn it on.').waitFor();
  assert.equal(await talks.isDisabled(), true);
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: false}).click();
  const join = page.getByRole('dialog', {name: 'Which project does this group join?'});
  await join.locator('#join-project').selectOption({label: 'None'});
  await join.getByRole('button', {name: 'Turn on'}).click();
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: true}).waitFor();
  await page.getByRole('switch', {name: 'Mira Chen in Garden swap', checked: true, disabled: false}).waitFor();
  assert.deepEqual(
    switched.map(({chat_id, state}) => [chat_id, state]),
    [
      [UPGRADED, 'off'],
      [UPGRADED, 'active'],
    ],
  );
  assert.deepEqual(settings, [], 'the switch saves no setting and changes no member');
  // Make member opens the add flow with that person.
  await rosa.click();
  const add = page.getByRole('dialog', {name: 'Add a member'});
  await add.waitFor();
  assert.equal(await add.locator('#add-person').inputValue(), accountIdFor('telegram', '61'));
  assert.equal(await add.getByRole('checkbox', {name: /Garden swap/}).isChecked(), true);
  await add.getByRole('button', {name: 'Cancel'}).click();
  await add.waitFor({state: 'detached'});
  assert.equal(new URL(page.url()).hash, '#members');
  // Her switch is the one on her own page: it saves at once, and so does turning it back. This is done in a group where
  // hers is set already, so Garden swap stays New here for the test of her page.
  await page.goto(origin + '/#chats?chat=-10042');
  await card.getByText('You and 2 members can talk to Nocheh here.').waitFor();
  const posts = memberPosts(page);
  const hers = card.getByRole('switch', {name: 'Mira Chen in Aurora planning'});
  await hers.click();
  await page.getByRole('status').filter({hasText: 'Mira Chen is off here.'}).waitFor();
  await card.getByText('You and 1 member can talk to Nocheh here.').waitFor();
  await hers.click();
  await page.getByRole('status').filter({hasText: 'Mira Chen can talk here.'}).waitFor();
  await card.getByText('You and 2 members can talk to Nocheh here.').waitFor();
  assert.deepEqual(
    posts.map(({path, body}) => [path, body.changes]),
    [false, true].map(on => ['/members/' + MIRA, {groups: {'-10042': on}}]),
  );
  await page.goto(origin + '/#chats?chat=' + encodeURIComponent(NEW_GROUP));
  const topicsCard = page.locator('section', {has: page.getByRole('heading', {name: 'Topics', exact: true})});
  await topicsCard.getByRole('link', {name: 'Meteor watch'}).waitFor();
  assert.equal(
    await topicsCard.getByRole('link', {name: 'Meteor watch'}).getAttribute('href'),
    '#chats?chat=' + NEW_TOPIC,
  );
  for (const [reference, name] of [
    ['5', 'Comet log'],
    ['https://t.me/c/10088/6', 'Star charts'],
  ]) {
    await topicsCard.getByRole('button', {name: 'Add an older topic'}).click();
    const dialog = page.getByRole('dialog', {name: 'Add an older topic'});
    await dialog.getByLabel('Topic link or number').fill(reference);
    await dialog.getByLabel('Topic name').fill(name);
    await dialog.getByRole('button', {name: 'Add topic'}).click();
    await page.getByRole('status').filter({hasText: 'Topic added.'}).last().waitFor();
    await dialog.waitFor({state: 'detached'});
  }
  assert.deepEqual(topics, [
    {action: 'add', name: 'Comet log', chat_id: NEW_GROUP, topic_id: 5},
    {action: 'add', name: 'Star charts', link: 'https://t.me/c/10088/6'},
  ]);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a group people were seen in, past the first page of chats, is listed once and opens as itself', async () => {
  // More than 100 chats: the upgraded group is not on the first page. People were seen there, so the list shows it from
  // the people route, which names it by its Nocheh id, and opening it looks it up (ADR-0252).
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  await page.route(/\/api\/nocheh\/conversations\?limit=100$/, async route => {
    const response = await route.fetch(),
      first = await response.json();
    first.items = first.items.filter(item => item.space_id !== UPGRADED);
    first.next_cursor = first.items.at(-1).space_id;
    return route.fulfill({response, json: first});
  });
  await page.goto(origin + '/#chats');
  const list = page.getByRole('table', {name: 'Chats'});
  // Every chat of the table, whichever page it is on.
  await page.getByLabel('Find a chat').fill('Garden swap');
  await list.getByRole('link', {name: 'Garden swap'}).waitFor();
  assert.equal(await list.getByRole('link', {name: 'Garden swap'}).count(), 1, 'listed once');
  await page.getByLabel('Find a chat').fill('Unknown chat');
  await page.getByText('No chats match').waitFor();
  await page.getByLabel('Find a chat').fill('Garden swap');
  await list.getByRole('link', {name: 'Garden swap'}).click();
  await page.getByRole('heading', {name: 'Garden swap', level: 2}).waitFor();
  assert.equal(new URL(page.url()).hash, '#chats?chat=' + encodeURIComponent(UPGRADED));
  await page.locator('main header').getByText('Telegram ID -10099 · earlier -4005').waitFor();
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: true}).waitFor();
  await page.getByRole('link', {name: 'Make Rosa a member'}).waitFor();
  assert.equal(await page.getByText('Nocheh doesn’t know this chat.', {exact: false}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('each group says where Nocheh stands, and only a group Nocheh is in has a switch', async () => {
  const {page, problems} = await open('chats');
  const list = chatsTable(page);
  // The tree names each group's state from the chat directory (ADR-0253). What Nocheh is in comes first; the groups it
  // left or was removed from are folded away under one line.
  const gone = list.table.getByRole('row').filter({hasText: 'Nocheh isn’t in these'});
  await gone.getByText('2 groups').waitFor();
  assert.equal(await list.row('Choir practice').count(), 0);
  await gone.getByRole('button', {name: 'Show what is in the groups Nocheh isn’t in'}).click();
  for (const name of ['Choir practice', 'Hiking crew']) await list.row(name).waitFor();
  for (const [name, state] of [
    ['Aurora planning', 'On'],
    ['Weekend notes', 'Off'],
    ['Book swap', 'Leaving'],
    ['Choir practice', 'Left'],
    ['Hiking crew', 'Removed'],
  ])
    await (await list.find(name)).getByText(state, {exact: true}).waitFor();
  // A group someone else added is being left, one added without showing who was left, and one Nocheh was removed
  // from says so: none has a switch, or people to choose.
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Nocheh here', exact: true})});
  for (const [name, state, text] of [
    ['Book swap', 'Leaving', 'Someone else added Nocheh here, so it is leaving.'],
    [
      'Choir practice',
      'Left',
      'Nocheh left because someone added it without showing who. To use it here, turn off Remain anonymous and add Nocheh yourself.',
    ],
    ['Hiking crew', 'Removed', 'Nocheh was removed from this group.'],
  ]) {
    await list.open(name);
    await page.getByRole('heading', {name, level: 2}).waitFor();
    await card.getByText(text).waitFor();
    await card.getByText(state, {exact: true}).waitFor();
    assert.equal(await page.getByRole('switch', {name: 'Nocheh in this group'}).count(), 0, name);
    assert.equal(await page.getByRole('heading', {name: 'Members here'}).count(), 0, name);
  }
  // A topic follows its group: one in a group Nocheh was removed from says so, in the group's own words, and has no
  // reply mode or Telegram notice, as its group's page has none.
  assert.equal(await card.getByText(/Add the bot in Telegram first/).count(), 0, 'Hiking crew');
  await list.open('Trail maps');
  await page.getByRole('heading', {name: 'Trail maps', level: 2}).waitFor();
  await card.getByText('Nocheh was removed from this group.').waitFor();
  assert.match(await card.innerText(), /Follows its group, Hiking crew: Removed\./);
  for (const wrong of [/where Nocheh is/, /Add the bot in Telegram first/, /Answers only when called/])
    assert.equal(await card.getByText(wrong).count(), 0, String(wrong));
  // A group Nocheh is in but off has its switch.
  await list.open('Weekend notes');
  await card.getByText('Nocheh doesn’t answer here.').waitFor();
  await page.getByRole('switch', {name: 'Nocheh in this group', checked: false}).waitFor();
  // Imported history can be shared with a group Nocheh is on in, and only with one.
  await page.goto(origin + '/#messages?view=import&job=11111111-1111-4111-8111-111111111111');
  await page.locator('#map-chat-1 option', {hasText: 'Share with Garden swap'}).waitFor({state: 'attached'});
  const targets = await page.locator('#map-chat-1 option').allTextContents();
  assert.ok(
    targets.includes('Share with Aurora planning') && targets.includes('Share with Garden swap'),
    targets.join(),
  );
  assert.ok(!targets.some(target => /Weekend notes|Book swap|Choir practice/.test(target)), targets.join());
  // Settings lists no groups: each one is turned on or off in Chats.
  await page.goto(origin + '/#settings?view=telegram&tab=groups');
  await page.getByText('Add Nocheh to a group yourself in Telegram', {exact: false}).waitFor();
  assert.equal(await page.getByText('Groups Nocheh is on in').count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a file over 50 MB in a chosen export is left out of the upload and named in the review, so the import goes on', async () => {
  const {page, problems} = await open('messages?view=import');
  const folder = mkdtempSync(join(tmpdir(), 'nocheh-import-'));
  try {
    // Telegram Desktop's export folder: the messages, a photo and one long video over the per-file limit (ADR-0352).
    writeFileSync(join(folder, 'result.json'), JSON.stringify({name: 'Synthetic hiking group', messages: []}));
    writeFileSync(join(folder, 'photo_1.jpg'), Buffer.alloc(2048, 1));
    writeFileSync(join(folder, 'video_1.mp4'), Buffer.alloc(50 * 1024 * 1024 + 1, 2));
    await page.locator('input[type=file][webkitdirectory]').setInputFiles(folder);
    const notice = page.getByText('1 file is over 50 MB and left out');
    await notice.waitFor();
    await page.getByText('video_1.mp4 (50 MB)', {exact: false}).waitFor();
    await page.getByText('3 messages are off the record and left out.').waitFor();
    await page.getByText('a message Nocheh already has costs nothing.', {exact: false}).waitFor();
    const job = await page.evaluate(async () => {
      const headers = {'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''};
      return (await (await fetch('/api/nocheh/jobs', {headers})).json()).find(item => item.left_out);
    });
    const name = basename(folder) + '/';
    assert.deepEqual(job.names.sort(), [name + 'photo_1.jpg', name + 'result.json'], 'the video is never uploaded');
    assert.deepEqual(job.left_out, [{name: name + 'video_1.mp4', size: 50 * 1024 * 1024 + 1}]);
    assert.equal(job.planned, job.bytes, "the server is told the upload's size first, for its disk check");
    // A messages file over its limit stops the upload before anything is sent.
    writeFileSync(join(folder, 'result.json'), Buffer.alloc(128 * 1024 * 1024 + 1, 32));
    const before = await page.evaluate(async () => (await (await fetch('/api/nocheh/jobs')).json()).length);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(join(folder, 'result.json'));
    await page.getByText('result.json is bigger than 128 MB.').waitFor();
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/nocheh/jobs')).json()).length), before);
    assert.deepEqual(problems, []);
  } finally {
    rmSync(folder, {recursive: true, force: true});
    await page.close();
  }
});

test('every group Nocheh is on in can be shared with and refreshed, past the first 100 chats', async () => {
  // 120 more groups Nocheh is on in: Garden swap falls past the first 100 chats, and past the first 100 such groups.
  writeFileSync('/tmp/nocheh-ui-scenario', 'many-chats');
  try {
    const {page, problems} = await open('messages?view=import&job=11111111-1111-4111-8111-111111111111');
    await page.locator('#map-chat-1 option', {hasText: 'Share with Garden swap'}).waitFor({state: 'attached'});
    const targets = (await page.locator('#map-chat-1 option').allTextContents()).filter(text =>
      text.startsWith('Share with '),
    );
    assert.equal(targets.length, 122, 'Aurora planning, 120 clubs and Garden swap');
    assert.ok(['Aurora planning', 'Club 001', 'Club 120'].every(name => targets.includes('Share with ' + name)));
    // The chat list reads every page of the chats, so its first line counts them all; a search that finds no group
    // Nocheh is on in still lets Telegram be asked about all of them.
    await page.goto(origin + '/#chats');
    await page.getByText('Nocheh is on in 122 groups', {exact: false}).waitFor();
    assert.equal(await page.getByText('Not every chat could be loaded', {exact: false}).count(), 0);
    await page.getByLabel('Find a chat').fill('Choir');
    await page.getByRole('table', {name: 'Chats'}).getByRole('link', {name: 'Choir practice'}).waitFor();
    assert.equal(await page.getByRole('button', {name: /Refresh group names/}).isEnabled(), true);
    // Telegram is asked about 50 of the 122 a press. The owner is told how many are left to check, fewer each press,
    // and nothing more once every group was checked in the last hour; a press never promises to check them all.
    for (const toast of [
      'Checked 50 groups with Telegram. 72 more haven’t been checked in the last hour. Press again to check more.',
      'Checked 50 groups with Telegram. 22 more haven’t been checked in the last hour. Press again to check more.',
      'Checked 50 groups with Telegram.',
    ]) {
      await page.getByRole('button', {name: /Refresh group names/}).click();
      await page
        .getByRole('status')
        .filter({hasText: new RegExp('^' + toast.replaceAll('.', '\\.') + '$')})
        .waitFor();
    }
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
});

test('a group that moves to a page not read yet is never dropped quietly, and sharing it still asks first', async () => {
  writeFileSync('/tmp/nocheh-ui-scenario', 'many-chats');
  const page = await newPage({viewport: {width: 1440, height: 900}});
  try {
    const problems = [];
    page.on('pageerror', error => problems.push('page error: ' + error.message));
    // The served list is read again each minute: the test moves the page's clock on instead of waiting.
    await page.clock.install();
    await page.goto(origin + '/#messages?view=import&job=11111111-1111-4111-8111-111111111111');
    const map = page.locator('#map-chat-1');
    await map.locator('option', {hasText: 'Share with Club 099'}).waitFor({state: 'attached'});
    await map.selectOption({label: 'Share with Club 099'});
    // Club 000 is turned on and sorts first, so Club 099 leaves the first page; the pages after it can't be read.
    writeFileSync('/tmp/nocheh-ui-scenario', 'many-chats-moved');
    await page.clock.fastForward(61000);
    await page.getByText('Some groups may be missing').waitFor();
    await map.locator('option', {hasText: 'Share with Club 000'}).waitFor({state: 'attached'});
    assert.equal(await map.locator('option', {hasText: 'Share with Club 099'}).count(), 0);
    assert.equal(await map.locator('option', {hasText: 'Share with Garden swap'}).count(), 0);
    assert.equal(await map.inputValue(), '-2000000000099');
    // The mapping still goes to a group, so starting asks first. Cancelling starts nothing.
    await page.getByRole('button', {name: 'Start import'}).click();
    const dialog = page.getByRole('alertdialog', {name: 'Share imported history with a group?'});
    await dialog.getByRole('button', {name: 'Cancel'}).click();
    await dialog.waitFor({state: 'detached'});
    await page.getByRole('button', {name: 'Start import'}).waitFor();
    assert.deepEqual(problems, []);
  } finally {
    await page.close();
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
});

test('a sharing rule finds messages from its groups by their chat, a new-id group and an upgraded one included', async () => {
  // Hits name their Nocheh chat; the archive's scope stays the Telegram ID the message came with.
  const rule = {
    id: '5e'.repeat(32),
    name: 'Sky notes',
    enabled: true,
    sources: [NEW_TOPIC, UPGRADED],
    destination: '-10042',
    mode: 'approved',
    instructions: '',
    revision: 1,
    private_sources: [],
  };
  const hit = (id, scope, chat_id, text) => ({
    id: id.repeat(64),
    scope,
    chat_id,
    text,
    channel: 'telegram',
    occurred_at: new Date().toISOString(),
  });
  const page = await newPage({viewport: {width: 1440, height: 900}});
  await page.route(/\/api\/nocheh\/sharing\/rules\?after=$/, route =>
    route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({rules: [rule], next: null})}),
  );
  await page.route(/\/api\/nocheh\/search\?/, route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        hit('1', '-10088', NEW_GROUP, 'The sky cleared over the club field.'),
        hit('2', '-4005', UPGRADED, 'Clear sky for the seed swap, before Telegram upgraded the group.'),
        hit('3', '-10073', '-10073', 'Clear sky on the weekend walk.'),
        hit('4', '-10088', null, 'A sky message whose chat is not known.'),
      ]),
    }),
  );
  await page.goto(origin + '/#chats?view=rules&rule=' + rule.id);
  const drawer = page.getByRole('dialog', {name: 'Sky notes'});
  await drawer.getByRole('button', {name: 'Write a text to share'}).click();
  await drawer.getByPlaceholder('Search messages in the source chats').fill('sky');
  await drawer.getByRole('button', {name: 'Search messages'}).click();
  await drawer.getByText('The sky cleared over the club field.').waitFor();
  await drawer.getByText('Clear sky for the seed swap, before Telegram upgraded the group.').waitFor();
  assert.equal(await drawer.getByText('Clear sky on the weekend walk.').count(), 0, 'another group’s message');
  assert.equal(await drawer.getByText('A sky message whose chat is not known.').count(), 0);
  await page.close();
});

test('a rule keeps a source the chat directory is still looking up, and saving waits for it', async () => {
  // Past the first 100 chats a source is looked up by itself (ADR-0252). Until that lookup answers, the source is
  // neither a group nor private: it stays chosen, and Save waits. A failed lookup is asked again, never taken as unknown.
  const rule = {
    id: '5f'.repeat(32),
    name: 'Seed notes',
    enabled: true,
    sources: ['-10073', UPGRADED],
    destination: '-10042',
    mode: 'approved',
    instructions: '',
    revision: 1,
    private_sources: [],
  };
  let failing = true;
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  await page.route(/\/api\/nocheh\/sharing\/rules\?after=$/, route =>
    route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({rules: [rule], next: null})}),
  );
  await page.route(/\/api\/nocheh\/conversations\?limit=100$/, async route => {
    const response = await route.fetch(),
      page = await response.json();
    page.items = page.items.filter(item => item.space_id !== UPGRADED);
    page.next_cursor = page.items.at(-1).space_id;
    return route.fulfill({response, json: page});
  });
  await page.route(/\/api\/nocheh\/conversations\?limit=100&q=/, route =>
    failing ? route.abort('failed') : route.fallback(),
  );
  const posted = [];
  await page.route(/\/api\/nocheh\/sharing\/rules$/, route => {
    if (route.request().method() !== 'POST') return route.fallback();
    posted.push(route.request().postDataJSON());
    return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({...rule, revision: 2})});
  });
  await page.goto(origin + '/#chats?view=rules&rule=' + rule.id);
  await page.getByRole('dialog', {name: 'Seed notes'}).getByRole('button', {name: 'Edit'}).click();
  const dialog = page.getByRole('dialog', {name: 'Edit sharing rule'});
  const chosen = dialog.getByRole('list', {name: 'Chosen: Share facts from'});
  await chosen.getByText('Weekend notes').waitFor();
  await chosen.getByText('Loading…').waitFor();
  await dialog.getByLabel('Name').fill('Seed and weekend notes');
  assert.equal(await dialog.getByRole('button', {name: 'Save'}).isDisabled(), true, 'saving waits for the lookup');
  failing = false;
  await chosen.getByText('Garden swap').waitFor({timeout: 30000});
  await dialog.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('status').filter({hasText: 'Sharing rule saved.'}).last().waitFor();
  assert.deepEqual(posted.at(-1)?.sources, ['-10073', UPGRADED]);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a chat the directory doesn’t know offers nothing, and nothing is read from its id', async () => {
  const {page, problems} = await open('chats?chat=' + 'f'.repeat(64));
  await page.getByRole('heading', {name: 'Unknown chat', level: 2}).waitFor();
  await page.getByText('Nocheh doesn’t know this chat. It shows here once Nocheh sees a message from it.').waitFor();
  assert.equal(await page.getByRole('switch', {name: 'Nocheh in this group'}).count(), 0);
  assert.equal(await page.getByText('Private chat', {exact: true}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a share from the private side names where it came from and who will see it', async () => {
  // Sharing a fact from the private chat lists groups only, names where it came from and who sees it, and asks first.
  const {page: people, problems: peopleProblems} = await open('memory?view=people&person=' + '1'.repeat(64));
  const card = people.getByRole('listitem').filter({hasText: 'Mira prefers quiet aurora viewpoints'}).first();
  await card.getByRole('button', {name: 'Let a chat use it'}).click();
  await card.getByText('Came from: your private chat').waitFor();
  const choice = card.getByLabel('Chat', {exact: true});
  assert.deepEqual(
    (await choice.locator('option').allTextContents()).filter(text => /Owner|Mira Chen|Private/.test(text)),
    [],
  );
  await choice.selectOption({label: 'Aurora planning'});
  await card.getByText('Who will see it: everyone in Aurora planning.').waitFor();
  await card.getByRole('button', {name: 'Share', exact: true}).click();
  const ask = people.getByRole('alertdialog', {name: 'Share something from a private chat?'});
  await ask
    .getByText('This fact comes from your private chat. Everyone in Aurora planning will see the wording below.')
    .waitFor();
  await ask.getByRole('button', {name: 'Share it'}).click();
  await people.getByRole('status').filter({hasText: 'Aurora planning may now use this.'}).waitFor();
  // The correction editor says who can read the new wording.
  await card.getByRole('button', {name: 'Correct'}).click();
  await card
    .getByText(
      'Who can read the new wording: only you. Chats you shared it with pause until you approve the new wording.',
    )
    .waitFor();
  await people.close();

  // A suggestion names its source and its readers, posts once by default, and posts a lasting share only when ticked.
  const {page: inbox, problems: inboxProblems} = await open('inbox?kind=memory_access&decision=' + '4'.repeat(64));
  const drawer = inbox.getByRole('dialog');
  await drawer.getByText('Came from', {exact: true}).waitFor();
  await drawer.getByText('Everyone in Aurora planning').waitFor();
  await drawer.getByRole('button', {name: 'Post it once in Aurora planning'}).waitFor();
  await drawer.getByText('Nocheh posts this exact wording there now.').waitFor();
  await drawer.getByRole('radio', {name: 'Until I revoke it'}).click();
  await drawer
    .getByText(
      'Nocheh may use it when it answers in Aurora planning and all its topics, until you revoke it under Chats.',
    )
    .waitFor();
  assert.equal(await drawer.getByRole('checkbox', {name: 'Also post it in Aurora planning now'}).isChecked(), false);
  assert.deepEqual([...peopleProblems, ...inboxProblems], []);
  await inbox.close();
});

test('usage shows calls, tokens and cost, and never prices an unknown cost as free', async () => {
  const {page, problems} = await open('usage');
  const parts = page.getByRole('table', {name: 'Usage by part'});
  await parts.waitFor();
  // What costs most comes first; the part whose price nobody knows comes last, however often it was called.
  const first = await parts.locator('tbody tr:first-child td:first-child').allInnerTexts();
  assert.equal(first[0].trim(), 'Telegram replies');
  assert.equal(first.at(-1).trim(), 'Long-term memory');
  // Each day by its cost first, or by its calls.
  await page.getByRole('img', {name: 'Cost per day'}).waitFor();
  await page.getByRole('radiogroup', {name: 'Show per day'}).getByText('Calls').click();
  await page.getByRole('img', {name: 'Model calls per day'}).waitFor();
  await page
    .getByText(/At least \$|Unknown/)
    .first()
    .waitFor();
  // Input counts cached tokens too, and says how much the prompt cache covered.
  await page.getByRole('table', {name: 'Usage by part'}).getByText('67% cached').waitFor();
  await page.getByRole('radiogroup', {name: 'Period'}).getByText('Today').click();
  assert.equal(new URL(page.url()).hash, '#usage?days=1');
  // One day has nothing to compare, and the reply times on Speed do not follow the period.
  await page.getByRole('img', {name: /per day$/}).waitFor({state: 'detached'});
  await page.getByRole('tab', {name: 'Speed'}).click();
  await page.getByRole('table', {name: 'Recent replies'}).waitFor();
  assert.equal(await page.getByRole('radiogroup', {name: 'Period'}).count(), 0);
  // Every step is there on request.
  const steps = page.getByRole('table', {name: 'Reply time by stage'});
  assert.equal(await steps.isVisible(), false);
  await page.getByRole('button', {name: 'Every step'}).click();
  await steps.getByRole('cell', {name: 'Model response'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Usage, Messages and Inbox › History are tables of ten rows a page', async () => {
  // Recent replies stand on the Speed sub-tab of Usage, each by its chat, which opens where its time went.
  const {page, problems} = await open('usage?tab=speed');
  const replies = page.getByRole('table', {name: 'Recent replies'});
  await replies.locator('tbody tr').first().waitFor();
  assert.equal(await replies.locator('tbody tr').count(), 10);
  assert.deepEqual(
    (await replies.getByRole('columnheader').allInnerTexts()).map(text => text.trim()),
    ['Chat', 'When', 'Reply time'],
  );
  await replies.getByRole('button', {name: 'Aurora planning › Iceland planning'}).first().click();
  const timing = page.getByRole('dialog', {name: 'Reply timing'});
  await timing.getByText('Aurora planning › Iceland planning').waitFor();
  await escape(page);
  await timing.waitFor({state: 'detached'});
  await page.getByRole('button', {name: 'Older'}).click();
  await settles(replies.locator('tbody tr'), 2);
  assert.equal(await page.getByRole('table', {name: 'Usage by part'}).count(), 0, 'one sub-tab at a time');

  // Messages: ten a page, the reply beside its message, and the next page starts after the last one shown.
  await page.goto(origin + '/#messages');
  const messages = page.getByRole('table', {name: 'Messages'});
  await messages.getByRole('button', {name: /^Open the assistant’s reply: The tour leaves at 21:30/}).waitFor();
  assert.equal(await messages.locator('tbody tr').count(), 10);
  const shown = await messages.locator('tbody tr td:first-child').allInnerTexts();
  await page.getByRole('button', {name: 'Older'}).click();
  await page.getByText('Newest first · page 2').waitFor();
  const older = await messages.locator('tbody tr td:first-child').allInnerTexts();
  assert.ok(older.length > 0 && older.every(text => !shown.includes(text)), 'no message on two pages');
  await page.getByRole('button', {name: 'Newer'}).click();
  await settles(messages.locator('tbody tr'), 10);

  // Inbox › History: one table of finished actions; what memory organizing did is behind a chip.
  await page.goto(origin + '/#inbox?view=history');
  const decided = page.getByRole('table', {name: 'Actions'});
  await decided.getByRole('link', {name: 'Send a Telegram message'}).waitFor();
  // Each says why it ran (ADR-0294): the owner's words, a chat rule, a setting or their card.
  await decided.getByRole('columnheader', {name: 'Because'}).waitFor();
  await decided.getByText('You said “What do the prices on example.test/prices say?”').waitFor();
  await decided.getByText(/^Your rule: weather\.example\.test in /).waitFor();
  await decided.getByText('Your Gmail setting').waitFor();
  await decided.getByText('You approved its card').first().waitFor();
  // What still waits is in Waiting only.
  assert.equal(await decided.getByText('printf synthetic-preview').count(), 0);
  await page.getByRole('radiogroup', {name: 'Show'}).getByRole('radio', {name: 'Organizing'}).click();
  const organized = page.getByRole('table', {name: 'Memory organizing'});
  await organized.getByRole('link').first().click();
  await page.getByRole('dialog').waitFor();
  assert.match(new URL(page.url()).hash, /^#inbox\?view=history&tab=organizing&kind=knowledge&decision=/);
  assert.deepEqual(problems, []);
  await page.close();
});

test('System pages are sub-tabs of tables: failed tasks open filtered, and a backup task opens from History', async () => {
  const {page, problems} = await open('system');
  // Health › Status lists what needs a look as a table; Review opens the Tasks sub-tab filtered to the failures.
  const issue = page
    .getByRole('table', {name: 'Things that need a look'})
    .getByRole('row')
    .filter({hasText: 'background tasks failed'});
  await issue.getByRole('link', {name: 'Review'}).click();
  await page.getByRole('tab', {name: 'Tasks', selected: true}).waitFor();
  assert.match(new URL(page.url()).hash, /^#system\?view=work&tab=tasks&status=(failed|retryable_failed)$/);
  const tasks = page.getByRole('table', {name: 'Background tasks'});
  await tasks.locator('tbody tr').first().waitFor();
  assert.ok((await tasks.locator('tbody tr').count()) <= 10);
  assert.notEqual(await page.getByRole('combobox', {name: 'Status'}).inputValue(), '');
  // The number on the tab opens what it counts, and each count above the list shows just those tasks.
  await page.goto(origin + '/#system?view=work');
  await page.getByRole('tab', {name: 'Tasks', selected: true}).waitFor();
  const now = page.getByRole('group', {name: 'Tasks right now'});
  const running = now.getByRole('button', {name: /^\d+ running$/});
  await running.click();
  assert.equal(await running.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('combobox', {name: 'Status'}).inputValue(), 'running');
  await settles(
    tasks.locator('tbody tr').filter({hasText: 'Running'}),
    Math.min(10, parseInt(await running.innerText(), 10)),
  );
  await running.click();
  assert.equal(new URL(page.url()).hash, '#system?view=work');
  for (const text of await now.getByRole('button').allInnerTexts()) assert.doesNotMatch(text, /^0\b/, 'no zeros');
  await page.getByRole('button', {name: /^Why \d+ tasks are waiting$/}).click();
  await page.getByRole('table', {name: 'By kind of work'}).getByRole('rowheader', {name: 'Browser chat'}).waitFor();
  // The charts sit on their own sub-tab; the choice is in the address.
  await page.getByRole('tab', {name: 'History'}).click();
  await page.getByRole('img', {name: 'Activity'}).waitFor();
  assert.match(new URL(page.url()).hash, /tab=history/);
  assert.equal(await tasks.count(), 0);

  // Backups: what else can be done with them is a table row each, and past tasks are on the History sub-tab.
  await page.goto(origin + '/#system?view=backups');
  const actions = page.getByRole('table', {name: 'Copies and exports'});
  assert.deepEqual(await actions.getByRole('rowheader').allTextContents(), [
    'Off-site copy',
    'Test the off-site copy',
    'Export your archive',
    'Export archive and memory',
  ]);
  // Backups and their settings link to each other.
  await page.getByRole('main').getByRole('link', {name: 'Settings', exact: true}).click();
  await page.getByRole('tab', {name: 'Records and backups', selected: true}).waitFor();
  await page.getByRole('tab', {name: 'Off-site copies'}).click();
  await page.getByRole('link', {name: 'See backups'}).click();
  await actions.waitFor();
  assert.equal(new URL(page.url()).hash, '#system?view=backups');
  assert.match(
    await actions.getByRole('row').filter({hasText: 'Send copy now'}).getByRole('link').getAttribute('href'),
    /tab=offsite/,
  );
  await page.getByRole('tab', {name: 'History'}).click();
  const history = page.getByRole('table', {name: 'History'});
  await history.waitFor();
  // Settings other tests saved are tasks too, so the export may be on a later page of ten.
  const exported = history.getByRole('button', {name: 'Archive export'});
  for (let turn = 0; turn < 5 && !(await exported.count()); turn++)
    await page.getByRole('button', {name: 'Next'}).click();
  await exported.click();
  const drawer = page.getByRole('dialog', {name: 'Archive export'});
  await drawer.getByText('1,842 messages · 28 files').waitFor();
  await drawer.getByRole('button', {name: 'Download ZIP'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Backups lists every saved backup, and Restore on one opens with that one chosen', async () => {
  const {page, problems} = await open('system?view=backups');
  const saved = page.getByRole('table', {name: 'Saved backups'});
  await saved.getByRole('rowheader').first().waitFor();
  assert.equal(await saved.locator('tbody tr').count(), 10, 'ten a page');
  // The newest was the owner's own and went off-site too; the line above says when the last one was and what is next.
  assert.deepEqual(
    (await saved.locator('tbody tr').first().locator('td').allInnerTexts()).map(text => text.trim()),
    ['You', '28', 'Copied', 'Restore…'],
  );
  await page.getByText(/^Last backup .+ · next .+, keeping the last 7 · off-site copy sent .+\.$/).waitFor();
  const second = saved.locator('tbody tr').nth(1);
  const made = await second.getByRole('rowheader').innerText();
  await second.getByRole('button', {name: 'Restore… the backup of ' + made, exact: true}).click();
  const dialog = page.getByRole('dialog', {name: 'Restore a backup'});
  assert.equal(await dialog.getByLabel('Backup', {exact: true}).inputValue(), 'synthetic-backup-1');
  assert.equal(await dialog.getByRole('button', {name: 'Restore backup'}).isDisabled(), true);
  await dialog.getByRole('button', {name: 'Cancel'}).click();
  await dialog.waitFor({state: 'detached'});
  // Another row opens with its own backup, not the one looked at before.
  await saved
    .locator('tbody tr')
    .nth(3)
    .getByRole('button', {name: /^Restore/})
    .click();
  assert.equal(await dialog.getByLabel('Backup', {exact: true}).inputValue(), 'synthetic-backup-3');
  await dialog.getByRole('button', {name: 'Cancel'}).click();
  await page.getByRole('button', {name: 'Next'}).click();
  await settles(saved.locator('tbody tr'), 2);
  assert.deepEqual(problems, []);
  await page.close();
});

test('services sit under what they are part of: a stopped one opens its group, and is checked there', async () => {
  const {page, problems} = await open('system');
  await page
    .getByRole('table', {name: 'Things that need a look'})
    .getByRole('row')
    .filter({hasText: 'Long-term memory needs a look'})
    .getByRole('link', {name: 'Services'})
    .click();
  assert.equal(new URL(page.url()).hash, '#system?tab=services');
  const tree = page.getByRole('table', {name: 'Services'});
  const fold = name => tree.getByRole('button', {name: new RegExp(`^(Show|Hide) what is in ${name}$`)});
  await fold('Long-term memory').waitFor();
  assert.deepEqual(
    await Promise.all(
      ['Chat apps', 'Assistant', 'Long-term memory', 'Background work', 'Nocheh itself'].map(name =>
        fold(name).getAttribute('aria-expanded'),
      ),
    ),
    ['false', 'false', 'true', 'false', 'false'],
    'only the group with the stopped service is open',
  );
  const row = name => tree.getByRole('row').filter({has: page.getByText(name, {exact: true})});
  await row('Long-term memory').getByText('Needs a look').waitFor();
  await row('Main service').getByText('Needs a look').waitFor();
  await row('Learning').getByText('Running').waitFor();
  // What is switched off is no problem: its group is quiet and says so when opened.
  await fold('Chat apps').click();
  await row('Telegram bot').getByText('Off', {exact: true}).waitFor();
  await row('Telegram bot').getByText('Nocheh doesn’t receive or answer Telegram messages').waitFor();
  await fold('Chat apps').click();
  // A check starts here and says here how it went.
  await page.getByRole('button', {name: 'Check services'}).click();
  await page.getByText('Service check: done').waitFor();
  await page.getByRole('button', {name: 'Details'}).click();
  await page.getByRole('dialog', {name: 'Service check'}).getByRole('button', {name: 'Close'}).click();
  // A restart asks first.
  await page.getByRole('button', {name: 'Restart Nocheh…'}).click();
  await page.getByRole('alertdialog', {name: 'Restart Nocheh?'}).getByRole('button', {name: 'Cancel'}).click();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Health › Storage says how much of the disk is free and what uses the rest, backups by who made them', async () => {
  const {page, problems} = await open('system');
  await page.getByRole('tab', {name: 'Storage'}).click();
  await page.getByText('43.0 GB free').waitFor();
  await page.getByText(/^80\.0 GB in all\. Measured .+\.$/).waitFor();
  const rows = await page.getByRole('table', {name: 'Disk'}).getByRole('row').allInnerTexts();
  assert.deepEqual(
    rows.map(row => row.replace(/\s+/g, ' ').trim()),
    [
      'Databases 88.5 MB',
      'Automatic backups 3 saved 4.6 GB',
      'Command-line backups 3 saved, such as before an update 6.7 GB',
      'Other local files at least 120.8 MB',
      'Everything else The system, Docker images, build files and what could not be measured 25.5 GB',
    ],
    'the preview has no backup from Back up now, so no row for one',
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('an uncertain task marked as seen stops counting on Health and shows Seen in the list', async () => {
  const {page, problems} = await open('system');
  const line = page
    .getByRole('table', {name: 'Things that need a look'})
    .getByRole('row')
    .filter({hasText: 'an uncertain result'});
  const before = Number((await line.getByRole('cell').first().textContent()).match(/\d+/)[0]);
  await line.getByRole('link', {name: 'Review'}).click();
  const tasks = page.getByRole('table', {name: 'Background tasks'});
  const first = tasks.locator('tbody tr').first();
  await first.waitFor();
  // One task, from its drawer: the drawer records when it was marked and by whom.
  await first.getByRole('button').first().click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', {name: 'Mark as seen'}).click();
  await drawer.getByText(/ by you$/).waitFor();
  await escape(page);
  await tasks.getByText('Seen', {exact: true}).first().waitFor();
  await page.goto(origin + '/#system?view=health');
  const after = page
    .getByRole('table', {name: 'Things that need a look'})
    .getByRole('row')
    .filter({
      hasText: before - 1 === 1 ? 'task has an uncertain result' : `${before - 1} tasks have an uncertain result`,
    });
  if (before > 1) await after.waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('sent to apps lists each send with its outcome, and Health opens the ones that failed', async () => {
  const {page, problems} = await open('system');
  // The directory knows this topic's name, as it does once someone wrote there.
  await page.route('**/api/nocheh/conversations?*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    for (const item of json.items) if (item.space_id === '-10042/topic/7') item.name = 'Iceland';
    await route.fulfill({response, json});
  });
  // Health counts the last day's problems, leaving out expected no-ops and attempts a retry delivered, and opens them filtered.
  const issue = page
    .getByRole('table', {name: 'Things that need a look'})
    .getByRole('row')
    .filter({hasText: '2 sends to chat apps failed in the last day'});
  await issue.getByText('Approval card: 1 · Reply: 1').waitFor();
  await issue.getByRole('link', {name: 'Review'}).click();
  await page.getByRole('tab', {name: 'Sent to apps 2', selected: true}).waitFor();
  assert.equal(new URL(page.url()).hash, '#system?view=sends&filter=problems');
  await page.getByText(/^Last day: \d+ sent, 5 failed, 1 uncertain, 2 not sent$/).waitFor();
  const table = page.getByRole('table', {name: 'Sent to apps'});
  await table.getByRole('cell', {name: 'No answer in time'}).waitFor();
  // App, chat, what, result and reason, as a wide screen shows them.
  assert.deepEqual(
    await table
      .locator('tbody tr')
      .evaluateAll(rows => rows.map(row => [...row.cells].slice(1).map(cell => cell.innerText.trim()))),
    [
      ['Telegram', 'Mira Chen', 'Reply', 'Uncertain', 'No answer in time'],
      ['Telegram', 'Mira Chen', 'Approval card', 'Failed', 'The person blocked the bot'],
    ],
  );
  // All keeps no-ops and what Nocheh held back, in plain words, and pages back to older sends.
  await page.getByRole('radio', {name: 'Problems 2', checked: true}).waitFor();
  await page.getByRole('radiogroup', {name: 'Show'}).getByRole('radio', {name: 'All'}).click();
  assert.equal(new URL(page.url()).hash, '#system?view=sends');
  await table.getByText('Reaction cleared').waitFor();
  for (const name of [
    'Reactions not allowed in this chat',
    'Formatting rejected; sent on a retry',
    'Blocked: wrong chat',
    'Held back: too many at once',
  ])
    await table.getByRole('cell', {name}).waitFor();
  assert.equal(
    await table.getByRole('link', {name: 'Aurora planning › Iceland'}).first().getAttribute('href'),
    '#chats?chat=-10042%2Ftopic%2F7',
  );
  // A send names its chat (ADR-0252): a group first seen after step 2b links to its own id.
  assert.equal(
    await table.getByRole('link', {name: 'Night sky club'}).getAttribute('href'),
    '#chats?chat=' + NEW_GROUP,
  );
  assert.equal(await table.getByText('Bot setup').count(), 0);
  // Ten sends a page: the older ones are a page away each.
  const older = page.getByRole('button', {name: 'Older'});
  await older.click();
  for (const name of ['Already up to date', 'Button press expired']) await table.getByRole('cell', {name}).waitFor();
  await older.click();
  await page.getByText('Page 3 ·', {exact: false}).waitFor();
  await older.click();
  await table.getByText('Bot setup').waitFor();
  assert.equal(await older.isDisabled(), true);
  for (const number of [3, 2, 1]) {
    await page.getByRole('button', {name: 'Newer'}).click();
    await page.getByText(`Page ${number} ·`, {exact: false}).waitFor();
  }
  await table.getByText('Reaction cleared').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

/** Owner POSTs to the Members routes, as sent: path and body. */
function memberPosts(page) {
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/nocheh/members'))
      posts.push({path: new URL(request.url()).pathname.replace('/api/nocheh', ''), body: request.postDataJSON()});
  });
  return posts;
}

test('Members lists each member by name with their groups, and a carried member who never wrote shows by name', async () => {
  const {page, problems} = await open('members');
  const list = membersTable(page);
  await list.row(/Omar Haddad/).waitFor();
  // A table with the same columns on every row.
  assert.deepEqual(
    (await list.table.getByRole('columnheader').allInnerTexts()).map(text => text.trim()),
    ['Member', 'Groups', 'Private chat', 'State'],
  );
  const rows = await list.table
    .locator('tbody tr')
    .evaluateAll(found => found.map(row => [...row.cells].map(cell => cell.innerText.replace(/\s+/g, ' ').trim())));
  assert.deepEqual(rows, [
    ['Devon', 'Weekend notes off', 'On', 'Paused Resume'],
    // Each group by name: on ones first, a new one marked, and one switched off for her said so.
    ['Mira Chen @mira', 'Aurora planning Garden swap New Weekend notes off', 'On', 'Active Pause'],
    // Carried from the lists before step 3 and never seen writing: Telegram's name for him, from the identities route.
    ['Omar Haddad', 'Aurora planning', 'On', 'Active Pause'],
  ]);
  assert.equal(
    await list
      .row(/^Mira Chen/)
      .getByRole('link', {name: 'Garden swap'})
      .getAttribute('href'),
    '#chats?chat=' + UPGRADED,
  );
  await list.open(/Omar Haddad/);
  await page.getByRole('heading', {name: 'Omar Haddad', level: 2}).waitFor();
  assert.equal(new URL(page.url()).hash, '#members?member=' + OMAR);
  // The open member names the way back and to any other member.
  const way = page.getByRole('navigation', {name: 'Where this is'});
  assert.equal(await way.getByRole('link', {name: 'All members'}).getAttribute('href'), '#members');
  assert.deepEqual(await page.getByLabel('Open another member').locator('option').allInnerTexts(), [
    'Devon',
    'Mira Chen',
    'Omar Haddad',
  ]);
  const groups = page.locator('section', {has: page.getByRole('heading', {name: 'Groups', exact: true})});
  const aurora = groups.getByRole('listitem').filter({hasText: 'Aurora planning'});
  await aurora.getByText('Nothing from Telegram yet').waitFor();
  assert.equal(await aurora.getByRole('link', {name: 'Aurora planning'}).getAttribute('href'), '#chats?chat=-10042');
  // Its switches save at once, so there is no Save bar.
  assert.equal(await page.getByRole('region', {name: 'Save changes'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Keys lists each person’s keys, and Stop everything now ends them first, then gives the agent a new login', async () => {
  const {page, problems} = await open('keys');
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/nocheh/keys'))
      posts.push({path: new URL(request.url()).pathname.replace('/api/nocheh', ''), body: request.postDataJSON()});
  });
  const table = page.getByRole('table', {name: 'People and their keys'});
  await table.waitFor();
  assert.deepEqual(
    (await table.getByRole('columnheader').allInnerTexts()).map(text => text.trim()),
    ['Person', 'State', 'Open keys', 'Last used'],
  );
  // A member whose account has no name shows by the one Telegram showed, as on the Members page.
  await table.getByRole('link', {name: 'Omar Haddad'}).waitFor();
  const rows = async () =>
    table.locator('tbody tr').evaluateAll(found => found.map(row => [...row.cells].map(cell => cell.innerText.trim())));
  const before = await rows();
  // The owner first, as You, then each member; Mira's name opens her on the Members page.
  assert.deepEqual(before[0].slice(0, 3), ['You', 'On', '2']);
  assert.match(before[0][3], / ago$/);
  const mira = before.find(row => row[0] === 'Mira Chen');
  assert.deepEqual(mira.slice(1, 3), ['On', '1']);
  assert.equal(await table.getByRole('link', {name: 'Mira Chen'}).getAttribute('href'), '#members?member=' + MIRA);
  assert.deepEqual(
    before.find(row => row[0] === 'Devon'),
    ['Devon', 'Paused', '0', 'Not in 30 days'],
  );
  assert.ok(!before.some(row => row[0] === 'Member' || row[0] === 'Unknown person'));
  assert.equal(await page.getByTestId('keys-last-stop').count(), 0);
  const stop = page.getByRole('button', {name: 'Stop everything now'});
  const confirmStop = async () => {
    await stop.click();
    const dialog = page.getByRole('alertdialog', {name: 'Stop everything now?'});
    await dialog.getByRole('button', {name: 'Cancel'}).waitFor();
    await dialog.getByRole('button', {name: 'Stop everything'}).click();
  };
  // Cancel sends nothing.
  await stop.click();
  await page.getByRole('alertdialog', {name: 'Stop everything now?'}).getByRole('button', {name: 'Cancel'}).click();
  assert.deepEqual(posts, []);
  // The services don't start with the new login: the old one is back, and the keys stay ended.
  writeFileSync('/tmp/nocheh-ui-scenario', 'login-rollback');
  try {
    await confirmStop();
    await page.getByText(/^Restarting services… \d+:\d\d$/).waitFor();
    assert.equal(await stop.isDisabled(), true);
    await page
      .getByRole('alert')
      .filter({
        hasText:
          'Keys were ended, but the services didn’t start with the new login, so the old login is back. Try again.',
      })
      .waitFor();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  assert.deepEqual(
    posts.map(post => post.path),
    ['/keys/stop', '/keys/agent-login'],
  );
  assert.equal(typeof posts[0].body.operation_id, 'string');
  assert.deepEqual(posts[1].body, {});
  await page.getByTestId('keys-last-stop').getByText('Last stopped just now: 3 keys, 1 card, 1 run ended.').waitFor();
  assert.deepEqual(
    (await rows()).map(row => row[2]),
    before.map(() => '0'),
  );
  // Another task is running: keys end, the login waits.
  writeFileSync('/tmp/nocheh-ui-scenario', 'login-busy');
  try {
    await confirmStop();
    await page
      .getByRole('alert')
      .filter({hasText: 'Keys were ended, but another task, such as a backup, is running. Try again when it finishes.'})
      .waitFor();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  // The new login starts but its answer is lost: the page finds it in the job list and follows it to the end.
  writeFileSync('/tmp/nocheh-ui-scenario', 'login-lost');
  try {
    await confirmStop();
    await page.getByText(/^Restarting services… \d+:\d\d$/).waitFor();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  await page.getByRole('status').filter({hasText: 'Everything stopped. The agent has a new login.'}).last().waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  // Saved settings wait to be applied: the login does not change, and the page says how to go on.
  writeFileSync('/tmp/nocheh-ui-scenario', 'login-pending');
  try {
    await confirmStop();
    await page
      .getByRole('alert')
      .filter({
        hasText:
          'Keys were ended, but saved settings are waiting to be applied, so the agent login didn’t change. Apply or discard them in Settings, then stop again.',
      })
      .waitFor();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  // Keys can't be ended again after the restart: said, so the owner stops again.
  writeFileSync('/tmp/nocheh-ui-scenario', 'login-unclosed');
  try {
    await confirmStop();
    await page
      .getByRole('alert')
      .filter({
        hasText:
          'The agent has a new login, but ending the keys again after the restart didn’t go through. Stop again to be sure.',
      })
      .waitFor();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  // Leaving Keys during the login and coming back still shows it, with the button off, and how it ended.
  writeFileSync('/tmp/nocheh-ui-scenario', 'login-rollback');
  try {
    await confirmStop();
    await page.getByText(/^Restarting services… \d+:\d\d$/).waitFor();
    await page.evaluate(() => (location.hash = '#members'));
    await page.getByRole('heading', {name: 'Members', level: 1}).waitFor();
    await page.evaluate(() => (location.hash = '#keys'));
    await page.getByText(/^(Restarting services|Going back to the old login)… \d+:\d\d$/).waitFor();
    assert.equal(await stop.isDisabled(), true);
    await page.getByRole('alert').filter({hasText: 'so the old login is back'}).waitFor();
  } finally {
    rmSync('/tmp/nocheh-ui-scenario', {force: true});
  }
  // Pressed again, it is a new stop with a new operation id, and this time the new login works.
  await confirmStop();
  await page.getByText(/^Restarting services… \d+:\d\d$/).waitFor();
  // A reload while it runs still shows it, with the button off, until it ends.
  await page.reload();
  await page.getByText(/^Restarting services… \d+:\d\d$/).waitFor();
  assert.equal(await stop.isDisabled(), true);
  await page.getByRole('status').filter({hasText: 'Everything stopped. The agent has a new login.'}).last().waitFor();
  assert.deepEqual(
    posts.map(post => post.path),
    Array.from({length: 7}, () => ['/keys/stop', '/keys/agent-login']).flat(),
  );
  assert.equal(new Set(posts.filter(post => post.path === '/keys/stop').map(post => post.body.operation_id)).size, 7);
  assert.equal(await page.getByRole('alert').count(), 0);
  await page.getByTestId('keys-last-stop').getByText('Last stopped just now: 0 keys, 1 card, 1 run ended.').waitFor();
  assert.equal(await stop.isEnabled(), true);
  assert.deepEqual(problems, []);
  await page.close();
});

test('each member switch saves at once, the three under talk are off while it is, and a New here group is on', async () => {
  const {page, problems} = await open('members?member=' + MIRA);
  const posts = memberPosts(page);
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  const toast = text => page.getByRole('status').filter({hasText: text}).last().waitFor();
  const talk = 'Talk to Nocheh in groups they joined';
  const under = [
    'Small jobs (no daily limit)',
    'Post to their other groups',
    'Web pages and outside tools (no approval)',
  ];
  for (const name of under) assert.equal(await page.getByRole('switch', {name}).isEnabled(), true, name);
  await page.getByRole('switch', {name: talk, checked: true}).click();
  await toast('Mira Chen can’t talk to Nocheh now.');
  await page.getByRole('switch', {name: talk, checked: false}).waitFor();
  // With talk off, the three under it can't be changed, and each keeps its own setting.
  for (const name of under) {
    const control = page.getByRole('switch', {name});
    assert.equal(await control.isDisabled(), true, name);
    assert.equal(await control.getAttribute('aria-checked'), 'true', name);
  }
  await page.getByRole('switch', {name: talk, checked: false}).click();
  await page.getByRole('switch', {name: talk, checked: true}).waitFor();
  await page.getByRole('switch', {name: under[2], checked: true}).click();
  await page.getByRole('switch', {name: under[2], checked: false}).waitFor();
  await page.getByRole('radiogroup', {name: 'Tasks'}).getByRole('radio', {name: 'Read only'}).click();
  await page.getByRole('radiogroup', {name: 'Tasks'}).getByRole('radio', {name: 'Read only', checked: true}).waitFor();
  // Garden swap: Telegram shows her there and she has no switch yet, so it is New here and on; Weekend notes is off.
  const groups = page.locator('section', {has: page.getByRole('heading', {name: 'Groups', exact: true})});
  const garden = groups.getByRole('listitem').filter({hasText: 'Garden swap'});
  await garden.getByText('New here').waitFor();
  await garden.getByRole('switch', {name: 'Mira Chen in Garden swap', checked: true}).click();
  await garden.getByRole('switch', {name: 'Mira Chen in Garden swap', checked: false}).waitFor();
  assert.equal(await garden.getByText('New here').count(), 0, 'a switch is set there now');
  const weekend = groups.getByRole('listitem').filter({hasText: 'Weekend notes'});
  await weekend.getByText('Nocheh here: Off').waitFor();
  await weekend.getByRole('switch', {name: 'Mira Chen in Weekend notes', checked: false}).click();
  await toast('Mira Chen can talk in Weekend notes.');
  assert.deepEqual(
    posts.map(({path, body}) => [path, body.changes]),
    [
      ['/members/' + MIRA, {talk: false}],
      ['/members/' + MIRA, {talk: true}],
      ['/members/' + MIRA, {tools: false}],
      ['/members/' + MIRA, {tasks: 'read'}],
      ['/members/' + MIRA, {groups: {[UPGRADED]: false}}],
      ['/members/' + MIRA, {groups: {'-10073': true}}],
    ],
  );
  assert.equal(
    new Set(posts.map(({body}) => body.operation_id)).size,
    posts.length,
    'each change has its own operation',
  );
  assert.equal(await page.getByRole('region', {name: 'Save changes'}).count(), 0, 'no Save bar');
  // Saved: a reload shows the same.
  await page.reload();
  await page.getByRole('switch', {name: under[2], checked: false}).waitFor();
  await page.getByRole('radiogroup', {name: 'Tasks'}).getByRole('radio', {name: 'Read only', checked: true}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a member is added from people seen in a group, with one of their groups unticked, and opens at once', async () => {
  const {page, problems} = await open('chats?chat=-10042');
  const posts = memberPosts(page);
  const nia = accountIdFor('telegram', '91');
  await page.getByRole('link', {name: 'Make Nia a member'}).click();
  const dialog = page.getByRole('dialog', {name: 'Add a member'});
  assert.equal(await dialog.locator('#add-person').inputValue(), nia);
  // Every group Telegram shows her in starts ticked.
  const aurora = dialog.getByRole('checkbox', {name: /Aurora planning/}),
    night = dialog.getByRole('checkbox', {name: /Night sky club/});
  assert.deepEqual([await aurora.isChecked(), await night.isChecked()], [true, true]);
  assert.equal(await dialog.getByRole('checkbox').count(), 2);
  await night.uncheck();
  await dialog.getByRole('button', {name: 'Add member'}).click();
  await page.getByRole('heading', {name: 'Nia', level: 2}).waitFor();
  assert.equal(new URL(page.url()).hash, '#members?member=' + memberIdFor(nia));
  assert.equal(posts.length, 1);
  const {operation_id, ...body} = posts[0].body;
  assert.equal(typeof operation_id, 'string');
  // The unticked group is sent off: with no switch it would be on.
  assert.deepEqual(
    [posts[0].path, body],
    ['/members', {account_id: nia, groups: {'-10042': true, [NEW_GROUP]: false}}],
  );
  for (const name of ['Talk to Nocheh in groups they joined', 'Small jobs (no daily limit)'])
    assert.equal(await page.getByRole('switch', {name}).getAttribute('aria-checked'), 'true', name);
  const groups = page.locator('section', {has: page.getByRole('heading', {name: 'Groups', exact: true})});
  await groups.getByRole('switch', {name: 'Nia in Aurora planning', checked: true}).waitFor();
  await groups.getByRole('switch', {name: 'Nia in Night sky club', checked: false}).waitFor();
  // She is a member now, so Aurora planning no longer offers to make her one.
  await page.goto(origin + '/#chats?chat=-10042');
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Members here'})});
  await card.getByRole('link', {name: 'Nia', exact: true}).waitFor();
  assert.equal(await card.getByRole('link', {name: 'Make Nia a member'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a member is added by Telegram user ID, ticking groups from every group Nocheh is in, none ticked at first', async () => {
  const {page, problems} = await open('members');
  const posts = memberPosts(page);
  await page.getByRole('button', {name: 'Add member'}).click();
  const dialog = page.getByRole('dialog', {name: 'Add a member'});
  await dialog.getByRole('radio', {name: 'By Telegram user ID'}).click();
  const boxes = dialog.getByRole('checkbox');
  // Every group Nocheh is in, on or off or leaving; never one it left, was removed from or knows only from history.
  assert.deepEqual(
    (await boxes.evaluateAll(inputs => inputs.map(input => input.closest('label').innerText.trim()))).map(text =>
      text.replace(/\s+/g, ' '),
    ),
    [
      'Aurora planning',
      'Book swap Nocheh: Leaving',
      'Garden swap',
      'Night sky club Nocheh: Off',
      'Weekend notes Nocheh: Off',
      'Unnamed group Nocheh: Off',
    ],
  );
  for (const box of await boxes.all()) assert.equal(await box.isChecked(), false);
  const add = dialog.getByRole('button', {name: 'Add member'});
  await dialog.getByLabel('Telegram user ID').fill('42');
  assert.equal(await add.isDisabled(), true, 'nothing ticked yet');
  await dialog.getByRole('checkbox', {name: /Garden swap/}).check();
  await add.click();
  await dialog.getByText('That’s you. You can always talk to Nocheh.').waitFor();
  await dialog.getByLabel('Telegram user ID').fill('not a number');
  await add.click();
  await dialog.getByText('A Telegram user ID is a number, like 123456789.').waitFor();
  assert.equal(posts.length, 0, 'nothing is sent until the ID is one');
  await dialog.getByLabel('Telegram user ID').fill('777');
  await add.click();
  await page.getByRole('heading', {name: 'Telegram ID 777', level: 2}).waitFor();
  const {operation_id, ...body} = posts[0].body;
  assert.equal(typeof operation_id, 'string');
  const joined = ['-10042', '-10073', '-10077', NEW_GROUP, UPGRADED, chatIdFor('telegram', '-10091')];
  assert.deepEqual(body, {
    telegram_id: '777',
    groups: Object.fromEntries(joined.map(chat => [chat, chat === UPGRADED])),
  });
  // Telegram never showed them anywhere: their first message proves they are there.
  const groups = page.locator('section', {has: page.getByRole('heading', {name: 'Groups', exact: true})});
  await groups.getByRole('switch', {name: 'Telegram ID 777 in Garden swap', checked: true}).waitFor();
  await groups.getByRole('listitem').filter({hasText: 'Garden swap'}).getByText('Nothing from Telegram yet').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Resume saves at once from their page, Pause asks first from their row, and so does Remove', async () => {
  const {page, problems} = await open('members?member=' + DEVON);
  const posts = memberPosts(page);
  await page.getByRole('heading', {name: 'Devon', level: 2}).waitFor();
  await page.getByText('Their switches are kept for when you resume them.', {exact: false}).waitFor();
  // Paused, with read-only tasks and jobs switched off: the switches show what is kept.
  await page.getByRole('radiogroup', {name: 'Tasks'}).getByRole('radio', {name: 'Read only', checked: true}).waitFor();
  await page.getByRole('switch', {name: 'Small jobs (no daily limit)', checked: false}).waitFor();
  await page.getByRole('button', {name: 'Resume', exact: true}).click();
  await page.getByRole('status').filter({hasText: 'Devon is active again.'}).waitFor();
  await page.getByRole('button', {name: 'Pause', exact: true}).waitFor();
  const list = membersTable(page);
  const devon = await list.find(/^Devon/);
  await devon.getByText('Active', {exact: true}).waitFor();
  // Pausing someone stops what they are doing, so it asks; cancelling changes nothing.
  await devon.getByRole('button', {name: 'Pause Devon'}).click();
  await page.getByRole('alertdialog', {name: 'Pause Devon?'}).getByRole('button', {name: 'Cancel'}).click();
  await page.getByRole('alertdialog').waitFor({state: 'detached'});
  assert.equal(posts.length, 1);
  await pauseMember(page, 'Devon', devon.getByRole('button', {name: 'Pause Devon'}));
  await page.getByRole('status').filter({hasText: 'Devon is paused.'}).waitFor();
  await devon.getByRole('button', {name: 'Resume Devon'}).click();
  await devon.getByText('Active', {exact: true}).waitFor();
  // Remove asks first; cancelling sends nothing.
  await list.open(/Omar Haddad/);
  await page.getByRole('heading', {name: 'Omar Haddad', level: 2}).waitFor();
  await page.getByRole('button', {name: 'Remove', exact: true}).click();
  const ask = page.getByRole('alertdialog', {name: 'Remove Omar Haddad as a member?'});
  await ask.getByText('Their tasks and reminders stay.', {exact: false}).waitFor();
  await ask.getByRole('button', {name: 'Cancel'}).click();
  await ask.waitFor({state: 'detached'});
  assert.equal(posts.filter(({path}) => path.endsWith('/remove')).length, 0);
  await page.getByRole('button', {name: 'Remove', exact: true}).click();
  await page
    .getByRole('alertdialog', {name: 'Remove Omar Haddad as a member?'})
    .getByRole('button', {name: 'Remove'})
    .click();
  await page.getByRole('status').filter({hasText: 'Omar Haddad is no longer a member.'}).waitFor();
  // Back at the table, without them.
  await list.row(/Devon/).waitFor();
  assert.equal(new URL(page.url()).hash, '#members');
  assert.equal(await list.row(/Omar Haddad/).count(), 0);
  assert.deepEqual(
    posts.map(({path, body}) => [path, body.changes ?? null]),
    [
      ['/members/' + DEVON, {state: 'active'}],
      ['/members/' + DEVON, {state: 'paused'}],
      ['/members/' + DEVON, {state: 'active'}],
      ['/members/' + OMAR + '/remove', null],
    ],
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('the limits every member shares are saved together by the page, and a typed one is kept while a member is open', async () => {
  const {page, problems} = await open('members');
  const posts = memberPosts(page);
  const messages = page.getByLabel('Messages a day'),
    schedules = page.getByLabel('Schedules each');
  await messages.waitFor();
  assert.deepEqual([await messages.inputValue(), await schedules.inputValue()], ['200', '5']);
  const bar = page.getByRole('region', {name: 'Save changes'});
  assert.equal(await bar.count(), 0, 'nothing to save yet');
  // A number out of range says so by its field, and Save sends nothing.
  await messages.fill('0');
  await page.getByText('Choose a whole number from 1 to 10,000.', {exact: true}).waitFor();
  await schedules.fill('51');
  await page.getByText('Choose a whole number from 1 to 50.', {exact: true}).waitFor();
  await bar.getByText('2 unsaved changes').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await page.getByText('Messages a day: Choose a whole number from 1 to 10,000.', {exact: false}).first().waitFor();
  assert.equal(posts.length, 0);
  await messages.fill('150');
  await schedules.fill('3');
  // Opening a member keeps what was typed, and Save is still there.
  await membersTable(page).open(/^Mira Chen/);
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  const again = bar.getByRole('button', {name: 'Try again'});
  await again.waitFor();
  await page.getByRole('link', {name: 'All members'}).click();
  assert.deepEqual([await messages.inputValue(), await schedules.inputValue()], ['150', '3']);
  await again.click();
  await page.getByRole('status').filter({hasText: 'Saved and applied.'}).waitFor();
  await bar.waitFor({state: 'detached'});
  // Discard puts back what is saved; the next save sends only what changed.
  await schedules.fill('9');
  await bar.getByRole('button', {name: 'Discard'}).click();
  assert.equal(await schedules.inputValue(), '3');
  await schedules.fill('5');
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.waitFor({state: 'detached'});
  assert.deepEqual(
    posts.map(({path, body: {operation_id, ...body}}) => [path, typeof operation_id, body]),
    [
      ['/members/settings', 'string', {daily_messages: 150, member_schedules: 3}],
      ['/members/settings', 'string', {member_schedules: 5}],
    ],
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('a new member, a saved switch and the daily cap show at once while the member list is still reloading', async () => {
  const {page, problems} = await open('members');
  // Every reload of the member list waits until released, so the page has only what each change answered.
  let release;
  const held = new Promise(resolve => (release = resolve));
  await page.route('**/api/nocheh/members', async route => {
    if (route.request().method() === 'GET') await held;
    await route.continue();
  });
  await page.getByRole('button', {name: 'Add member'}).click();
  const dialog = page.getByRole('dialog', {name: 'Add a member'});
  await dialog.getByRole('radio', {name: 'By Telegram user ID'}).click();
  await dialog.getByLabel('Telegram user ID').fill('778');
  await dialog.getByRole('checkbox', {name: /Garden swap/}).check();
  await dialog.getByRole('button', {name: 'Add member'}).click();
  await page.getByRole('heading', {name: 'Telegram ID 778', level: 2}).waitFor();
  assert.equal(await page.getByText('This member isn’t here any more').count(), 0);
  await page
    .getByLabel('Open another member')
    .locator('option', {hasText: 'Telegram ID 778'})
    .waitFor({state: 'attached'});
  const groups = page.locator('section', {has: page.getByRole('heading', {name: 'Groups', exact: true})});
  await groups.getByRole('switch', {name: 'Telegram ID 778 in Garden swap', checked: true}).click();
  await page.getByRole('status').filter({hasText: 'Telegram ID 778 is off in Garden swap.'}).waitFor();
  await groups.getByRole('switch', {name: 'Telegram ID 778 in Garden swap', checked: false}).waitFor();
  // The table has the new member too, and the daily cap under it.
  const list = membersTable(page);
  await (await list.find(/Telegram ID 778/)).waitFor();
  const input = page.getByLabel('Messages a day');
  await saveDailyMessages(page, '120');
  assert.equal(await input.inputValue(), '120');
  // The list catches up and says the same.
  const reloaded = page.waitForResponse(
    response => new URL(response.url()).pathname === '/api/nocheh/members' && response.request().method() === 'GET',
  );
  release();
  await reloaded;
  assert.equal(await input.inputValue(), '120');
  await list.open(/Telegram ID 778/);
  await groups.getByRole('switch', {name: 'Telegram ID 778 in Garden swap', checked: false}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a change whose answer was lost is applied when made again after a later change, not answered with its old receipt', async () => {
  const {page, problems} = await open('members?member=' + MIRA);
  const posts = memberPosts(page);
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  // The first Pause reaches Nocheh and is applied, but its answer is lost on the way back.
  let lose = true;
  await page.route('**/api/nocheh/members/' + MIRA, async route => {
    if (!lose || route.request().method() !== 'POST') return route.continue();
    lose = false;
    await route.fetch();
    await route.abort('failed');
  });
  const pause = page.getByRole('button', {name: 'Pause', exact: true}),
    resume = page.getByRole('button', {name: 'Resume', exact: true});
  await pauseMember(page, 'Mira Chen', pause);
  await page.getByText('Failed to fetch').waitFor();
  // Another change brings the list back: Mira is paused. She is resumed, then paused again.
  await page.getByRole('link', {name: 'All members'}).click();
  await saveDailyMessages(page, '130');
  await membersTable(page).open(/^Mira Chen/);
  await resume.click();
  await page.getByRole('status').filter({hasText: 'Mira Chen is active again.'}).waitFor();
  await pauseMember(page, 'Mira Chen', pause);
  await page.getByRole('status').filter({hasText: 'Mira Chen is paused.'}).waitFor();
  const changes = posts.filter(({path}) => path === '/members/' + MIRA);
  assert.deepEqual(
    changes.map(({body}) => body.changes),
    [{state: 'paused'}, {state: 'active'}, {state: 'paused'}],
  );
  assert.notEqual(changes[2].body.operation_id, changes[0].body.operation_id, 'the second Pause is a new change');
  await page.reload();
  await resume.waitFor();
  // Back as she was for the tests after this one.
  await resume.click();
  await pause.waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the owner reads where group web pages and outside tools skip the card, and that members are chosen on Members', async () => {
  const groupTools =
    'In a group, web pages and outside tools run without a card when you ask, or a member with “Web pages and outside tools” on asks, unless the model built an address or input that could carry data; commands still wait, and Notion is never used in a group.';
  const {page, problems} = await open('home');
  // The preview keeps no owner freedom setting, and the Inbox has no allowed action left here.
  await page.route('**/api/nocheh/owner-autonomy', route =>
    route.fulfill({json: {mode: 'approval_required', revision: 1}}),
  );
  await page.route('**/api/nocheh/tools/actions', async route => {
    const answer = await route.fetch();
    await route.fulfill({response: answer, json: {...(await answer.json()), permissions: []}});
  });
  await page.goto(origin + '/#settings?view=assistant');
  const freedom = page.getByRole('radiogroup', {name: 'Acting for you'});
  for (const name of ['Ask me first', 'Do what I ask'])
    assert.ok((await freedom.getByRole('radio', {name: new RegExp(name)}).innerText()).includes(groupTools), name);
  await page.goto(origin + '/#inbox?view=allowed');
  await page
    .getByText('Except web pages and outside tools other than Notion asked for in a group', {exact: false})
    .waitFor();
  // A group's Allowed actions with nothing allowed names the exceptions and what still waits; the private chat has none.
  await page.goto(origin + '/#chats?chat=' + encodeURIComponent(UPGRADED) + '&tab=tools');
  const allowed = page.locator('section', {has: page.getByRole('heading', {name: 'Allowed actions'})});
  const groupAllowed =
    'Web pages and outside tools other than Notion run without a card when you ask here, or a member with “Web pages and outside tools” on asks, unless the model built an address or input that could carry data. A message for this chat asked for here goes out without one. Commands still wait for your approval in the Inbox.';
  await allowed.getByText(groupAllowed).waitFor();
  assert.equal(await allowed.getByText('Anything else waits', {exact: false}).count(), 0);
  const privateAllowed = 'Nothing without asking. Each action waits for your approval in the Inbox.';
  await page.goto(origin + '/#chats?chat=42&tab=tools');
  await allowed.getByText(privateAllowed).waitFor();
  // A topic of the owner's private chat is no group: no member talks there, so nothing skips the card.
  const ownerTopic = '42/topic/9';
  await page.route(
    url =>
      url.pathname === '/api/nocheh/conversations' && !['q', 'kind', 'after'].some(name => url.searchParams.has(name)),
    async route => {
      const answer = await route.fetch();
      const body = await answer.json();
      const owner = body.items.find(item => item.space_id === '42');
      const topic = {
        ...owner,
        space_id: ownerTopic,
        name: 'Trip ideas',
        kind: 'topic',
        parent_space: '42',
        parent_name: owner.name,
        topic_key: '9',
        configured: false,
        closed: false,
      };
      await route.fulfill({response: answer, json: {...body, items: [...body.items, topic], total: body.total + 1}});
    },
  );
  await page.goto(origin + '/#chats?chat=' + encodeURIComponent(ownerTopic) + '&tab=tools');
  await page.reload();
  await page.getByRole('heading', {name: 'Trip ideas', level: 2}).waitFor();
  await above(page).getByRole('link', {name: 'You'}).waitFor();
  assert.equal(await allowed.count(), 0, 'what is allowed belongs to the whole private chat');
  assert.equal(await page.getByRole('main').getByText('run without a card', {exact: false}).count(), 0);
  // A member's own switch says the same of Notion.
  await page.goto(origin + '/#members?member=' + MIRA);
  await readMore(page, 'Web pages and outside tools (no approval)');
  await page
    .getByText('Commands still ask you, Notion is never used in a group, and each chat’s tool switches still apply.', {
      exact: false,
    })
    .waitFor();
  await page.goto(origin + '/#settings?view=telegram&tab=groups');
  const groups = page.locator('section', {has: page.getByRole('heading', {name: 'In groups'})});
  assert.equal(await groups.getByRole('link', {name: 'Members'}).getAttribute('href'), '#members');
  assert.equal(await groups.getByRole('link', {name: 'Chats'}).getAttribute('href'), '#chats');
  assert.deepEqual(problems, []);
  await page.close();
});

test('Settings lists the member texts and no group access setting, and Background jobs has no daily job count', async () => {
  const {page, problems} = await open('settings?view=assistant&tab=instructions');
  for (const title of [
    'Reply to people who may not talk in a group',
    'Reply to a member past the daily limit',
    'Tool runs a group allows without a card',
  ]) {
    const drawer = await instruction(page, title);
    const box = drawer.getByRole('textbox', {name: title, exact: true});
    assert.equal(await box.isEditable(), true, title);
    if (title.startsWith('Tool runs')) assert.match(await box.inputValue(), /^allowed_follow_up: .+\nallowed: .+$/);
    await done(drawer);
  }
  await page.getByRole('searchbox', {name: 'Find an instruction'}).fill('reason_member_changed');
  await page
    .getByRole('table', {name: 'Built-in instructions'})
    .getByText(/reason_member_changed when the member who asked was paused or removed/)
    .waitFor();
  await page.getByRole('tab', {name: 'Background jobs'}).click();
  await page.locator('#job-minutes_limit').waitFor();
  assert.equal(await page.locator('#job-member_daily_jobs').count(), 0);
  assert.equal(await page.getByText('Jobs a member may start each day').count(), 0);
  for (const view of ['telegram', 'advanced']) {
    await page.goto(origin + '/#settings?view=' + view);
    await page.locator('main h1').first().waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal(await page.getByText('Who can talk in groups').count(), 0, view);
    assert.equal(await page.getByText('TELEGRAM_GROUP_ACCESS').count(), 0, view);
  }
  assert.deepEqual(problems, []);
  await page.close();
});

test('pages fit a phone screen and the menu opens as a drawer', async () => {
  for (const [route] of routes) {
    const {page, problems} = await open(route, {width: 390, height: 844});
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    assert.ok(overflow <= 1, `${route} scrolls sideways by ${overflow}px on a phone`);
    assert.deepEqual(problems, [], route);
    await page.close();
  }
  const {page} = await open('home', {width: 390, height: 844});
  await page.getByRole('button', {name: 'Open navigation'}).click();
  await page.getByRole('dialog').getByRole('link', {name: 'Settings'}).waitFor();
  await page.close();
});

test('a member’s private chat with Nocheh is its own switch, kept apart from group talk, and Pause says it stops', async () => {
  const {page, problems} = await open('members?member=' + MIRA);
  const posts = memberPosts(page);
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  const toast = text => page.getByRole('status').filter({hasText: text}).last().waitFor();
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Private chat', exact: true})});
  await card.getByText('Group talk off doesn’t stop it.', {exact: false}).waitFor();
  const privateChat = 'Private chat with Nocheh';
  const talk = 'Talk to Nocheh in groups they joined';
  // Group talk off leaves the private chat switch as it is, and it can still be changed.
  await page.getByRole('switch', {name: talk, checked: true}).click();
  await toast('Mira Chen can’t talk to Nocheh now.');
  assert.equal(await page.getByRole('switch', {name: privateChat, checked: true}).isEnabled(), true);
  await page.getByRole('switch', {name: privateChat, checked: true}).click();
  await toast('Mira Chen can’t talk to Nocheh privately now.');
  // The table says so in its Private chat column.
  const list = membersTable(page);
  await (await list.find(/^Mira Chen/)).getByRole('cell', {name: 'Off', exact: true}).waitFor();
  await page.reload();
  await list.open(/^Mira Chen/);
  await page.getByRole('switch', {name: privateChat, checked: false}).click();
  await toast('Mira Chen can talk to Nocheh privately.');
  await page.getByRole('switch', {name: talk, checked: false}).click();
  await page.getByRole('switch', {name: talk, checked: true}).waitFor();
  assert.deepEqual(
    posts.map(({path, body}) => [path, body.changes]),
    [
      ['/members/' + MIRA, {talk: false}],
      ['/members/' + MIRA, {private_chat: false}],
      ['/members/' + MIRA, {private_chat: true}],
      ['/members/' + MIRA, {talk: true}],
    ],
  );
  // Remove, and Pause, say the private chat stops too.
  await page.getByRole('button', {name: 'Remove', exact: true}).click();
  const remove = page.getByRole('alertdialog', {name: 'Remove Mira Chen as a member?'});
  await remove.getByText('or in their private chat with it any more', {exact: false}).waitFor();
  await remove.getByRole('button', {name: 'Cancel'}).click();
  await pauseMember(page, 'Mira Chen', page.getByRole('button', {name: 'Pause', exact: true}));
  await page
    .getByText('They can’t talk to Nocheh in any group or in their private chat with it', {exact: false})
    .waitFor();
  await page.getByRole('button', {name: 'Resume', exact: true}).click();
  await toast('Mira Chen is active again.');
  // Her chat with Nocheh opens in Messages, with only that chat's messages.
  await card.getByRole('link', {name: 'Read this chat'}).click();
  assert.equal(new URL(page.url()).hash, '#messages?chat=73');
  const rows = page.getByRole('table', {name: 'Messages'}).locator('tbody tr');
  await rows.first().waitFor();
  assert.deepEqual(await rows.getByRole('link', {name: 'Mira Chen’s private chat'}).count(), await rows.count());
  // Someone who never wrote to Nocheh has no chat to read.
  await page.goto(origin + '/#members?member=' + DEVON);
  await page.getByRole('heading', {name: 'Devon', level: 2}).waitFor();
  assert.equal(await page.getByRole('link', {name: 'Read this chat'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the owner sets a member’s own time zone on their page, or gives them the owner’s again', async () => {
  const {page, problems} = await open('members?member=' + MIRA);
  const posts = memberPosts(page);
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  const zone = page.getByLabel('Time zone', {exact: true});
  assert.equal(await zone.inputValue(), '');
  assert.match(await zone.locator('option').first().textContent(), /^Same as yours/);
  await zone.selectOption('Asia/Tokyo');
  await page.getByRole('status').filter({hasText: 'Mira Chen’s time zone is Asia/Tokyo.'}).last().waitFor();
  await zone.selectOption('');
  await page.getByRole('status').filter({hasText: 'Mira Chen uses your time zone again.'}).last().waitFor();
  assert.deepEqual(
    posts.map(({body}) => body.changes),
    [{time_zone: 'Asia/Tokyo'}, {time_zone: null}],
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('Personal assistant is a member’s own switch under Private chat', async () => {
  const {page, problems} = await open('members?member=' + MIRA);
  const posts = memberPosts(page);
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  const toast = text => page.getByRole('status').filter({hasText: text}).last().waitFor();
  const assistant = page.getByRole('switch', {name: 'Personal assistant', checked: false});
  await page.getByText('They set their own schedules by asking in their private chat', {exact: false}).waitFor();
  await assistant.click();
  await toast('Mira Chen can set their own schedules.');
  await page.getByRole('switch', {name: 'Personal assistant', checked: true}).click();
  await toast('Mira Chen’s schedules stop now.');
  // Without a private chat it can't be switched, and says why.
  await page.getByRole('switch', {name: 'Private chat with Nocheh', checked: true}).click();
  await page.getByText('Needs Private chat with Nocheh.', {exact: false}).waitFor();
  assert.equal(await page.getByRole('switch', {name: 'Personal assistant'}).isDisabled(), true);
  await page.getByRole('switch', {name: 'Private chat with Nocheh', checked: false}).click();
  await page.getByRole('switch', {name: 'Personal assistant'}).and(page.locator(':not([disabled])')).waitFor();
  assert.deepEqual(
    posts.map(({path, body}) => [path, body.changes]),
    [
      ['/members/' + MIRA, {assistant: true}],
      ['/members/' + MIRA, {assistant: false}],
      ['/members/' + MIRA, {private_chat: false}],
      ['/members/' + MIRA, {private_chat: true}],
    ],
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('the Members page shows the owner-only local laws line, from a text the owner can edit', async () => {
  const {page, problems} = await open('members');
  const line = page.getByTestId('members-local-laws');
  await line.waitFor();
  assert.equal(
    (await line.textContent()).trim(),
    "Before you read your members' private chats with Nocheh, check what your local laws allow.",
  );
  assert.equal(
    await page
      .locator('main')
      .getByText(/\b(team|staff)\b/i)
      .count(),
    0,
    'the owner’s words say member',
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('Messages keeps members’ private chats out of the default list, under their own filter and by their name', async () => {
  const {page, problems} = await open('messages');
  const asked = 'Which night did the Aurora planning group pick for the tour?';
  await page.getByText('Can you remind me what time the aurora tour starts on Friday?').first().waitFor();
  assert.equal(await page.getByText(asked).count(), 0, 'not in the default list');
  const chat = page.locator('#message-chat');
  assert.equal(
    (await chat.locator('option').first().textContent()).trim(),
    'Your chats and groups',
    'the default says what it holds',
  );
  const group = chat.locator('optgroup[label="Members’ chats"]');
  await group.locator('option', {hasText: 'Mira Chen’s private chat · 2'}).waitFor({state: 'attached'});
  assert.equal(await chat.locator(':scope > option', {hasText: 'Mira Chen’s private chat'}).count(), 0);
  await chat.selectOption({label: 'Members’ chats'});
  const rows = page.getByRole('table', {name: 'Messages'});
  await rows.getByText(asked).first().waitFor();
  await rows.getByText('Mira Chen’s private chat').first().waitFor();
  assert.equal(await page.getByText('Can you remind me what time the aurora tour starts on Friday?').count(), 0);
  assert.equal(new URL(page.url()).hash.includes('chat=%3Amembers'), true, page.url());
  // Searching from the default list leaves the members’ chats out too.
  await chat.selectOption({label: 'Your chats and groups'});
  await page.locator('#message-search').fill('Aurora planning');
  await page.locator('#message-search').press('Enter');
  await page.getByRole('table', {name: 'Search results'}).or(page.getByText('No messages match')).first().waitFor();
  assert.equal(await page.getByText(asked).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Messages lists chats by what they are with topics under their group, and a chat’s name opens its page', async () => {
  const {page, problems} = await open('chats?chat=-10042');
  const topic = '-10042/topic/7',
    chat = page.locator('#message-chat'),
    rows = page.getByRole('table', {name: 'Messages'}).locator('tbody tr');
  // A group's Messages link opens the group's messages, a topic's only the topic's.
  await page.getByRole('link', {name: 'Messages', exact: true}).and(page.locator('main a')).click();
  await rows.nth(3).waitFor();
  assert.equal(await chat.inputValue(), '-10042');
  assert.equal(await rows.count(), 4);
  assert.deepEqual(
    await chat
      .locator('optgroup')
      .evaluateAll(found => found.map(list => [list.label, [...list.children].map(option => option.label.trim())])),
    [
      ['Your chat', ['Private chat · 9']],
      ['Groups Nocheh is in', ['Aurora planning · 4', '› Iceland planning']],
      ['Members’ chats', ['Mira Chen’s private chat · 2']],
    ],
  );
  await page.goto(origin + '/#chats?chat=' + encodeURIComponent(topic));
  await page.getByRole('heading', {name: 'Iceland planning', level: 2}).waitFor();
  await page.getByRole('link', {name: 'Messages', exact: true}).and(page.locator('main a')).click();
  await settles(rows, 2);
  assert.equal(await chat.inputValue(), topic);
  assert.deepEqual(await rows.getByRole('link', {name: 'Iceland planning'}).count(), 2);
  // The panel names the topic too, and each name goes to that very chat.
  await rows.getByRole('button', {name: /what is the Kp forecast/}).click();
  const panel = page.getByRole('dialog', {name: 'Message in Aurora planning › Iceland planning'});
  assert.equal(
    await panel.getByRole('link', {name: 'Iceland planning', exact: true}).first().getAttribute('href'),
    '#chats?' + new URLSearchParams({chat: topic}),
  );
  await panel.getByRole('button', {name: 'Close'}).click();
  await rows.first().getByRole('link', {name: 'Aurora planning'}).click();
  await page.getByRole('heading', {name: 'Aurora planning', level: 2}).waitFor();
  assert.equal(new URL(page.url()).hash, '#chats?chat=-10042');
  assert.deepEqual(problems, []);
  await page.close();
});

test('a finished import opens the messages of the chat it brought in, under the name in its export', async () => {
  const {page, problems} = await open('messages?view=import&job=44444444-4444-4444-8444-444444444444');
  const kept = '#messages?' + new URLSearchParams({chat: 'desktop:private_group:chat-9'});
  assert.equal(await page.getByRole('link', {name: 'Synthetic book club'}).getAttribute('href'), kept);
  await page.getByRole('link', {name: 'See imported messages'}).click();
  assert.equal(new URL(page.url()).hash, kept);
  await page.locator('#message-chat option:checked', {hasText: 'Synthetic book club'}).waitFor({state: 'attached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('Notes groups its chats: the ones in use, earlier notes, then answers in private, each named as what it is', async () => {
  const {page, problems} = await open('memory?view=notes');
  const select = page.locator('#notes-profile');
  await select.waitFor();
  const labels = (await select.locator('option').allTextContents()).map(label => label.trim());
  const day = await page.evaluate(() => new Date('2026-11-14T09:00:00+00:00').toLocaleDateString());
  assert.equal(labels[0], 'Your private chat', 'the page opens on your own chat');
  // The chats in use come first, then older notes, then what one-off answers wrote.
  const groups = await select
    .locator('optgroup')
    .evaluateAll(all => all.map(group => [group.label, [...group.children].map(option => option.textContent.trim())]));
  assert.deepEqual(groups.slice(0, 2), [
    ['Chats', ['Your private chat', 'Aurora planning', 'Member · Mira Chen']],
    ['Earlier notes', ['Your private chat · earlier notes']],
  ]);
  assert.equal(groups[2][0], 'Answers in private');
  assert.equal(
    await select.inputValue(),
    'fixture-owner',
    'opens on the current notes, not the earlier setup listed first',
  );
  assert.equal(groups[2][1][0], 'Your question about a member · ' + day, 'the newest answer first');
  assert.equal(labels.filter(label => label === 'Mira Chen').length, 0, 'never shown as a bare chat name');
  assert.deepEqual(problems, []);
  await page.close();
});

test('Settings lists the member private chat texts and the local laws line, each editable', async () => {
  const {page, problems} = await open('settings?view=assistant&tab=instructions');
  const texts = {};
  for (const title of [
    'Members’ private chats',
    'Reply to a member past the daily limit, in private',
    'Reply to people who may not talk in private',
    'Local laws line on the Members page',
  ]) {
    const drawer = await instruction(page, title);
    const box = drawer.getByRole('textbox', {name: title, exact: true});
    assert.equal(await box.isEditable(), true, title);
    texts[title] = await box.inputValue();
    if (title === 'Reply to people who may not talk in private')
      await drawer.getByText('a member who is paused or has their private chat switched off', {exact: false}).waitFor();
    await done(drawer);
  }
  assert.match(texts['Members’ private chats'], /the owner can read it/);
  assert.match(texts['Reply to people who may not talk in private'], /its owner and the people they add/);
  assert.deepEqual(problems, []);
  await page.close();
});

/** Takes a line by its handle over `target`, `part` of the way down it, and lets go. */
async function dragLine(page, title, target, {part = 0.2, drop = true} = {}) {
  const from = await page.getByRole('button', {name: `Move “${title}”`, exact: true}).boundingBox();
  const to = await target.boundingBox();
  const x = from.x + from.width / 2,
    y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step++) await page.mouse.move(x, y + ((to.y + to.height * part - y) * step) / 10);
  if (drop) await page.mouse.up();
}
/** Polls until the lines of a list read so, top to bottom. */
async function reads(list, expected) {
  const now = async () => (await list.locator('[data-line]').allInnerTexts()).map(text => text.trim().split('\n')[0]);
  for (let tries = 0; tries < 50 && JSON.stringify(await now()) !== JSON.stringify(expected); tries++)
    await list.page().waitForTimeout(100);
  assert.deepEqual(await now(), expected);
}

/*
 * The members' app (ADR-0265) at /m/, against the preview's in-memory member API (test/dashboard-preview-member.ts):
 * Lena (201) reads and writes, Ravi (202) only reads, Sana (203) has her private chat off, Tom (204) is paused, Noor
 * (205) is in no group, 42 is the owner.
 */
const memberLaunch = (id, {auth = Math.floor(Date.now() / 1000), language = 'en', start} = {}) =>
  new URLSearchParams({
    user: JSON.stringify({id, first_name: 'Synthetic', language_code: language}),
    auth_date: String(auth),
    // A group's "Open board" button (ADR-0398): Telegram adds the chat's kind and what the link asked for.
    ...(start ? {chat_type: 'supergroup', chat_instance: '-4242424242', start_param: start} : {}),
    hash: '0'.repeat(64),
  }).toString();
/** What an "Open board" link asks for: the tab's letter and the project's id in 43 characters. */
const boardStart = (tab, project) => tab + Buffer.from(project, 'hex').toString('base64url');
const memberProjectId = name =>
  createHash('sha256')
    .update('preview-member:project:' + name)
    .digest('hex');
const resetMembers = () => fetch(origin + '/__preview/member/reset', {method: 'POST'});
/** The member page for one launch, recording errors, every member API answer and every storage key it touches. */
async function openMember(id, options = {}) {
  const page = options.page ?? (await browser.newPage({viewport: {width: 390, height: 844}}));
  if (options.init) await page.addInitScript(options.init);
  const problems = [],
    answers = [];
  if (!options.page) {
    page.on('pageerror', error => problems.push('page error: ' + error.message));
    page.on('console', message => {
      if (message.type() === 'error' && !/Failed to load resource/.test(message.text()))
        problems.push('console: ' + message.text());
    });
    page.on('response', async response => {
      if (!new URL(response.url()).pathname.startsWith('/api/member/')) return;
      // A test may close its page while an answer is still being read; that late answer is dropped, not an unhandled error.
      const headers = await response
        .request()
        .allHeaders()
        .catch(() => null);
      if (headers === null) return;
      answers.push({
        path: new URL(response.url()).pathname,
        headers,
        request: response.request().postData(),
        body: await response.text().catch(() => ''),
      });
    });
  }
  // A page opened again loads afresh, as a new launch from the menu does (an address that differs only after # would not).
  if (options.page) await page.goto('about:blank');
  await page.goto(origin + '/m/#tgWebAppData=' + encodeURIComponent(memberLaunch(id, options)));
  await page.waitForLoadState('networkidle');
  return {page, problems, answers};
}
/**
 * Presses Escape once the page has nothing left to do. A window that just opened is drawn a moment before it listens for
 * the key, and until then the key closes the window under it.
 */
async function escape(page) {
  await page.evaluate(() => new Promise(done => requestIdleCallback(() => done())));
  await page.keyboard.press('Escape');
}
/** Waits for a list to settle on a count, after a filter reloads it. */
async function settles(locator, expected) {
  for (let tries = 0; tries < 50 && (await locator.count()) !== expected; tries++)
    await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await locator.count(), expected);
}
/** A place behind the members' app's menu: Board, Groups, Trash or Settings. */
async function memberGo(page, name) {
  await page.getByRole('button', {name: 'Menu'}).click();
  await page.getByRole('menu', {name: 'Menu'}).getByRole('menuitem', {name}).click();
  await page.getByRole('menu').waitFor({state: 'detached'});
}
/** Where the members' app is: the list, or a place behind the menu. */
const memberPlace = page => page.locator('main').getAttribute('data-place');
/** The titles of a members' app list, top first. */
const memberTitles = list =>
  list.locator(':scope > li').evaluateAll(items => items.map(item => item.querySelector('span[dir=auto]').textContent));
/** A to-do's full details in the members' app: its line opens a short sheet, and All details there opens the rest. */
async function memberDetails(page, title) {
  await page.getByRole('list', {name: 'To-do list'}).getByText(title, {exact: true}).click();
  await page.getByRole('dialog', {name: title}).getByRole('button', {name: 'All details'}).click();
  const drawer = page.getByRole('dialog', {name: title});
  await drawer.locator('[data-task]').waitFor();
  return drawer;
}
/** The project the members' list shows: its name is the page's picker. */
const memberProject = (page, name) => page.getByRole('button', {name: name + '. Change project', exact: true});
async function chooseMemberProject(page, name) {
  await page.getByRole('button', {name: /\. Change project$/}).click();
  await page.getByRole('radiogroup', {name: 'Projects'}).getByRole('radio', {name}).click();
  await memberProject(page, name).waitFor();
}

test('the members’ app opens from the launch on one list, with a menu for the rest, no password and a bare address', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  await page.getByRole('heading', {name: 'To-do list', level: 1}).waitFor();
  assert.equal(new URL(page.url()).hash, '', 'the launch is gone from the address');
  assert.equal(await page.getByRole('navigation').count(), 0, 'no tab bar');
  assert.equal(await page.locator('input[type=password]').count(), 0, 'no password');
  // Everything else is behind the round menu button, each with its way back to the list (ADR-0452).
  await page.getByRole('button', {name: 'Menu'}).click();
  const menu = page.getByRole('menu', {name: 'Menu'});
  await menu.getByText('Signed in as Lena').waitFor();
  assert.deepEqual(
    (await menu.getByRole('menuitem').allInnerTexts()).map(text => text.trim()),
    ['Board', 'Groups', 'Trash', 'Settings'],
  );
  await menu.getByRole('menuitem', {name: 'Settings'}).click();
  await page.getByRole('heading', {name: 'Settings', level: 1}).waitFor();
  assert.equal(await memberPlace(page), 'settings');
  await page.getByRole('navigation', {name: 'Main'}).getByRole('button', {name: 'List'}).click();
  await page.getByRole('heading', {name: 'To-do list', level: 1}).waitFor();
  // Every call goes to the members' API with the launch and nothing of the owner's.
  assert.ok(answers.length > 0);
  for (const {headers} of answers) {
    assert.ok(headers['x-telegram-init-data']?.includes('auth_date='));
    assert.equal(headers['x-nocheh-mini-session'], undefined);
    assert.equal(headers.authorization, undefined);
  }
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app shows only the member’s boards: one numbered list, Done, the backlog, the trash and groups', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  await memberProject(page, 'Studio launch').waitFor();
  const list = page.getByRole('list', {name: 'To-do list'});
  await list.getByText('Print the launch posters').waitFor();
  assert.equal(await list.getByRole('listitem').count(), 5);
  // The page opens on one line that says what waits on the member, then the counts as tiles (ADR-0454).
  await page.getByText('Nothing waits on you. 5 to-dos are open.', {exact: true}).waitFor();
  const show = page.getByRole('radiogroup', {name: 'Show'});
  assert.deepEqual(
    (await show.getByRole('radio').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim()),
    ['Open 5 1 due this week', 'My turn 0 All clear', 'Done 1 This week'],
  );
  // Numbered from the top, P1 first (ADR-0452).
  assert.deepEqual(
    await list.locator(':scope > li').evaluateAll(items => items.map(item => item.textContent.match(/^P\d+/)?.[0])),
    ['P1', 'P2', 'P3', 'P4', 'P5'],
  );
  // A board is the project's whole list: a task of Print crew, a group Lena is not in, names that group in its sheet.
  await list.getByText('Proof the banner', {exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'Proof the banner'});
  await sheet.getByText('P5 · Studio launch · Print crew').waitFor();
  await sheet.getByRole('button', {name: 'Close'}).click();
  // A title is text, never HTML.
  await list.getByText('<img src=x onerror=alert(1)> Label the seed trays').waitFor();
  assert.equal(await page.locator('img[src="x"]').count(), 0);
  // Done: what is finished, and who finished it in its details.
  await page.getByRole('radio', {name: 'Done'}).click();
  const done = page.getByRole('list', {name: 'Done'});
  await done.getByText('Send the thank-you notes').click();
  await page.getByRole('dialog', {name: 'Send the thank-you notes'}).getByRole('button', {name: 'All details'}).click();
  await page.getByRole('dialog').getByText('Finished by Ravi').waitFor();
  await page.getByRole('dialog').getByRole('button', {name: 'Close'}).click();
  await page.getByRole('radio', {name: 'Open'}).click();
  // Done this week folds away under the list.
  const week = page.getByRole('region', {name: 'Done this week'});
  await week.getByRole('button', {name: /Done this week/}).click();
  await week.getByText('Send the thank-you notes').waitFor();
  // A task left alone for long is in the backlog, folded under the list, not on it (ADR-0410).
  assert.equal(await list.getByText('Sort the old props').count(), 0);
  const backlog = page.getByRole('region', {name: 'Backlog'});
  await backlog.getByRole('button', {name: /Backlog/}).click();
  await backlog.getByText('Sort the old props').waitFor();
  // The trash is behind the menu.
  await memberGo(page, 'Trash');
  await page.getByText('Old flyer draft').waitFor();
  await page.getByRole('navigation', {name: 'Main'}).getByRole('button', {name: 'List'}).click();
  // Another project, remembered on this phone for the next launch.
  await chooseMemberProject(page, 'Garden redesign');
  await page.getByText('Measure the beds').waitFor();
  assert.match(
    await page.evaluate(() => JSON.parse(localStorage.getItem('nocheh.member-ui')).project),
    /^[a-f0-9]{64}$/,
  );
  await openMember(201, {page});
  await memberProject(page, 'Garden redesign').waitFor();
  // Groups: each with its board, and a tap opens that group's to-dos.
  await memberGo(page, 'Groups');
  const groups = page.getByRole('list', {name: 'Groups'});
  await groups.getByText('Studio launch · 3 open tasks').waitFor();
  await groups.getByRole('listitem').filter({hasText: 'Weekend notes'}).getByText('No task board').waitFor();
  await groups.getByRole('listitem').filter({hasText: 'Book club'}).getByText('Board closed').waitFor();
  await groups.getByRole('button', {name: /Aurora planning/}).click();
  await memberProject(page, 'Studio launch').waitFor();
  await page.getByText('Print the launch posters').waitFor();
  // Nothing from a project the member is in none of the groups of ever reached the page.
  assert.equal(answers.filter(({body}) => body.includes('HIDDENMARK')).length, 0);
  assert.deepEqual(problems, []);
  await page.close();
});

/** The preview's messages for ADR-0261 step 4 (test/dashboard-preview.ts, sourcesFixture). */
const sourceIds = {
  tour: 'e1'.repeat(32),
  tourReply: 'e2'.repeat(32),
  forecast: 'e3'.repeat(32),
  packing: 'e4'.repeat(32),
  booking: 'e5'.repeat(32),
  opening: 'e6'.repeat(32),
  photo: 'e8'.repeat(32),
  voice: 'b'.repeat(64),
};
/** One of a message panel's sections, by its heading. */
const panelSection = (page, title) =>
  page.getByRole('dialog').locator('section', {has: page.getByRole('heading', {name: title, exact: true})});
const linksTo = async (scope, id) => scope.locator(`a[href="#messages?source=${id}"]`).count();

test('hiding a message hides its direct reply too by default, and Undo brings both back', async () => {
  const {page, problems} = await open('messages?source=' + sourceIds.tour);
  const hide = panelSection(page, 'Hide from the assistant');
  const reply = hide.getByRole('checkbox');
  await reply.waitFor();
  assert.equal(await reply.isChecked(), true, 'a direct reply comes ticked');
  // Unticking keeps the reply in use; ticking again picks it back.
  await reply.uncheck();
  await hide.getByRole('button', {name: 'Hide from assistant', exact: true}).waitFor();
  await reply.check();
  await hide.getByRole('button', {name: 'Hide with 1 reply', exact: true}).click();
  await page.getByText('Hidden from the assistant. 1 reply hidden too.', {exact: true}).waitFor();
  await hide.getByRole('button', {name: 'Undo hiding, with 1 reply', exact: true}).click();
  await page.getByText('The assistant may use this message again. 1 reply back too.', {exact: true}).waitFor();
  await hide.getByRole('button', {name: 'Hide with 1 reply', exact: true}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a message shows what it replies to, its replies and the facts long-term memory learned from it', async () => {
  const {page, problems} = await open('messages?source=' + sourceIds.tour);
  const thread = panelSection(page, 'Thread');
  await thread.getByText('Replies (1)', {exact: true}).waitFor();
  await thread.getByText('Nocheh’s reply in your private chat', {exact: false}).waitFor();
  assert.equal(await linksTo(thread, sourceIds.tourReply), 1);
  // A reply is called a reply, never an original.
  await thread.getByRole('link', {name: 'Reply', exact: true}).waitFor();
  assert.equal(await thread.getByRole('link', {name: /^Original message/}).count(), 0);
  assert.equal(await thread.locator('dt', {hasText: 'Replies to'}).count(), 0, 'it replies to nothing');
  const learned = panelSection(page, 'Learned into memory');
  const exact = learned.getByRole('listitem').filter({hasText: 'You booked the 21:30 aurora tour for Friday.'});
  await exact.getByText('Exact source', {exact: true}).waitFor();
  // The message open now is named, not linked to itself; the other message a batch fact came from is linked.
  await exact.getByText('This message', {exact: true}).waitFor();
  const batch = learned.getByRole('listitem').filter({hasText: 'The aurora tour leaves from the harbour car park.'});
  await batch.getByText('Learned with other messages', {exact: true}).waitFor();
  assert.equal(await linksTo(batch, sourceIds.tourReply), 1);
  assert.equal(await linksTo(learned, sourceIds.tour), 0);
  // Opening a reply from the Thread section moves the panel to it.
  await thread.locator(`a[href="#messages?source=${sourceIds.tourReply}"]`).click();
  await page.waitForURL(url => url.hash.includes('source=' + sourceIds.tourReply));
  await panelSection(page, 'Learned into memory')
    .getByText('Long-term memory hasn’t learned from this message.', {exact: true})
    .waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a message in a topic shows its Topic and never Replies to, and a retired message it replies to is never linked', async () => {
  const {page, problems} = await open('messages?source=' + sourceIds.forecast);
  let thread = panelSection(page, 'Thread');
  await thread.locator('dt', {hasText: 'Topic'}).waitFor();
  await thread.getByText('“Aurora planning” › Iceland planning', {exact: true}).waitFor();
  await thread.getByRole('link', {name: 'The topic’s first message'}).waitFor();
  assert.equal(await linksTo(thread, sourceIds.opening), 1);
  assert.equal(await thread.locator('dt', {hasText: 'Replies to'}).count(), 0, 'the opening is its topic, not a reply');
  await page.goto(origin + '/#messages?source=' + sourceIds.opening);
  thread = panelSection(page, 'Thread');
  await thread.getByText('this message opens the topic', {exact: false}).waitFor();
  assert.equal(await thread.getByText(/^Replies \(/).count(), 0, 'the whole topic is not listed as its replies');
  await page.goto(origin + '/#messages?source=' + sourceIds.packing);
  thread = panelSection(page, 'Thread');
  await thread.getByText('The message it replies to · Hidden from assistant', {exact: true}).waitFor();
  assert.equal(await linksTo(thread, sourceIds.photo), 0);
  await page.goto(origin + '/#messages?source=' + sourceIds.booking);
  thread = panelSection(page, 'Thread');
  await thread.locator('dt', {hasText: 'Forwarded from'}).waitFor();
  await thread.getByText('the channel “Night sky news”', {exact: true}).waitFor();
  assert.equal(await linksTo(thread, sourceIds.tour), 1);
  // A read long-term memory couldn't answer says so, and is not shown as nothing learned.
  await page.goto(origin + '/#messages?source=' + sourceIds.voice);
  await panelSection(page, 'Learned into memory')
    .getByText('Long-term memory can’t be reached right now. Try again in a minute.', {exact: true})
    .waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app has a Board of tracked topics by stage, and a member with write access moves one', async () => {
  await resetMembers();
  const {page, problems} = await openMember(201);
  await memberGo(page, 'Board');
  const board = page.getByRole('region', {name: 'Studio launch'});
  // A topic shows by its own name under its stage, with who it waits on, its priority in words, its group and its task (ADR-0427).
  const printing = board.getByRole('region', {name: 'At the printer'});
  const posters = printing.getByRole('listitem').filter({hasText: 'Launch posters'});
  await posters
    .getByText('waits on Ravi, Sana and 2 other people · High priority · Aurora planning · Print the launch posters')
    .waitFor();
  await posters.getByLabel('High priority').waitFor();
  // A tracked whole group is one line too, by the group's name.
  const crew = board.getByRole('region', {name: 'Not started'}).getByRole('listitem').filter({hasText: 'Print crew'});
  await crew.getByText('waits on nobody · Proof the banner').waitFor();
  assert.equal(await board.getByText('Book the venue').count(), 0, 'a task that tracks no topic is not on the Board');
  // The stage changes from the line.
  await crew.getByRole('button', {name: 'Stage of Print crew: Not started. Change stage'}).click();
  const stages = page.getByRole('dialog', {name: 'Stage of Print crew'});
  await stages.getByRole('radio', {name: 'At the printer'}).click();
  await page.getByText('Print crew is now at At the printer.').waitFor();
  await printing.getByRole('listitem').filter({hasText: 'Print crew'}).waitFor();
  // The line opens the task behind it.
  await posters
    .getByRole('button', {name: /Launch posters/})
    .first()
    .click();
  const drawer = page.getByRole('dialog');
  await drawer.getByText('Matte paper, A2.', {exact: false}).waitFor();
  await drawer.getByRole('button', {name: 'Close'}).first().click();
  await drawer.waitFor({state: 'detached'});
  // With read access the topics show under their stages, and no button changes one.
  const reader = await openMember(202);
  await memberGo(reader.page, 'Board');
  await reader.page.getByRole('heading', {name: 'Board', level: 1}).waitFor();
  await reader.page.getByText('Launch posters', {exact: true}).waitFor();
  assert.equal(await reader.page.getByRole('button', {name: /Change stage$/}).count(), 0);
  assert.deepEqual([...problems, ...reader.problems], []);
  await page.close();
  await reader.page.close();
});

test('the members’ app adds a pasted list, one to-do per line, on someone’s turn and on top, then comments, reminds, finishes and trashes one', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  const list = page.getByRole('list', {name: 'To-do list'});
  await settles(list.getByRole('listitem'), 5);
  await page.getByRole('button', {name: 'Add to-dos'}).click();
  const form = page.getByRole('dialog', {name: 'Add to-dos'});
  // Everyone in the project's groups sees what is added, whatever its group (ADR-0276).
  await form.getByText('Everyone in Studio launch’s groups will see this task, whatever its group.').waitFor();
  // A pasted list: its numbers, bullets and empty lines are left out (ADR-0452).
  await form.getByLabel('To-dos, one per line').fill('P1. Hang the bunting\n\n2) Buy the tape\n- [ ] Sweep the hall');
  await form.getByRole('radiogroup', {name: 'Whose turn'}).getByRole('radio', {name: 'Sana', exact: true}).click();
  await form.getByRole('radiogroup', {name: 'Put them'}).getByRole('radio', {name: 'On top'}).click();
  await form.getByRole('button', {name: 'Add 3 to-dos'}).click();
  await page.getByText('Added 3 to-dos.').waitFor();
  await settles(list.getByRole('listitem'), 8);
  assert.deepEqual((await memberTitles(list)).slice(0, 4), [
    'Hang the bunting',
    'Buy the tape',
    'Sweep the hall',
    'Print the launch posters',
  ]);
  await list.getByRole('listitem').first().getByLabel('Whose turn: Sana').waitFor();
  // Each line is its own to-do, labelled with Lena's own group, on Sana's turn by the token the list names her by; then
  // the whole list's new order.
  const created = answers
    .filter(({path, request}) => path === '/api/member/tasks' && request)
    .map(({request}) => JSON.parse(request));
  assert.deepEqual(
    created.map(({title, group, assignees}) => [title, group, assignees.length]),
    [
      ['Hang the bunting', '-30001', 1],
      ['Buy the tape', '-30001', 1],
      ['Sweep the hall', '-30001', 1],
    ],
  );
  assert.match(created[0].assignees[0], /^[a-f0-9]{32}$/);
  const order = answers.find(({path, request}) => path === '/api/member/tasks/order' && request);
  assert.equal(JSON.parse(order.request).tasks.length, 8);
  const drawer = await memberDetails(page, 'Hang the bunting');
  await drawer.getByText('Made by Lena', {exact: false}).waitFor();
  // A comment, as plain text.
  await drawer.getByLabel('Write a comment').fill('Bring the <b>ladder</b>.');
  await drawer.getByRole('button', {name: 'Send'}).click();
  await drawer.getByText('Bring the <b>ladder</b>.').waitFor();
  // Remind me, at a time in the phone's own zone.
  await drawer.getByRole('button', {name: 'Remind me'}).click();
  await drawer.getByLabel('Remind me at').fill('2030-01-04T09:00');
  await drawer.getByRole('button', {name: 'Set', exact: true}).click();
  await drawer.getByRole('list', {name: 'Reminders'}).getByRole('listitem').waitFor();
  // Finish, then Reopen; then the trash and back.
  await drawer.getByRole('button', {name: 'Finish'}).click();
  await drawer.getByRole('button', {name: 'Reopen'}).click();
  await drawer.getByRole('button', {name: 'Finish'}).waitFor();
  await drawer.getByRole('button', {name: 'Move to trash'}).click();
  await drawer.getByText('In the trash').waitFor();
  await drawer.getByRole('button', {name: 'Restore', exact: true}).click();
  await drawer.getByRole('button', {name: 'Move to trash'}).waitFor();
  // The newest change is undone from the history, the undo itself too, and an earlier version is restored (ADR-0390).
  const history = drawer.getByRole('list', {name: 'History'});
  await history.getByRole('button', {name: 'Undo'}).click();
  await drawer.getByText('In the trash').waitFor();
  await history.getByText('Undid a change').waitFor();
  await history.getByRole('button', {name: 'Undo'}).click();
  await drawer.getByRole('button', {name: 'Move to trash'}).waitFor();
  await history.getByRole('button', {name: 'Restore this version'}).first().click();
  await history.getByText('Restored an earlier version').waitFor();
  const reverts = answers.filter(({path, request}) => /\/tasks\/[0-9a-f]+\/revert$/.test(path) && request);
  assert.deepEqual(
    reverts.map(({request}) => [JSON.parse(request).mode, Object.keys(JSON.parse(request)).sort().join()]),
    ['undo', 'undo', 'restore'].map(mode => [mode, 'activity,expected_version,mode,operation_id']),
  );
  // The reminder went with the phone's own offset, never as a bare wall-clock time.
  const reminder = answers.find(({request}) => request?.includes('"reminders"'));
  assert.match(JSON.parse(reminder.request).patch.reminders[0], /^2030-01-04T09:00:00(?:[+-]\d{2}:\d{2})$/);
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('the members’ app reloads a task someone else changed, and says so', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  const drawer = await memberDetails(page, 'Print the launch posters');
  await drawer.getByText('Use the matte paper.').waitFor();
  const id = await drawer.locator('[data-task]').getAttribute('data-task');
  await fetch(origin + '/__preview/member/touch/' + id, {method: 'POST'});
  await drawer.getByRole('button', {name: 'Edit'}).click();
  await drawer.getByLabel('Title').fill('Print the posters on A2');
  await drawer.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('dialog').getByText('Someone changed this task. Here is the new version.').waitFor();
  await page.getByRole('dialog', {name: 'Print the launch posters (changed)'}).waitFor();
  assert.ok(answers.some(({path, body}) => path.endsWith('/tasks/' + id) && body.includes('"conflict"')));
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('the members’ app with read access only shows no buttons and says why', async () => {
  await resetMembers();
  const {page, problems} = await openMember(202);
  await page.getByText('You can read this list. The owner can let you change it.').first().waitFor();
  // One project: its name is the heading, with no picker.
  await page.getByRole('heading', {name: 'Studio launch', level: 1}).waitFor();
  assert.equal(await page.getByRole('button', {name: 'Add to-dos'}).count(), 0);
  assert.equal(await page.getByRole('button', {name: /Change project$/}).count(), 0, 'one project, no picker');
  assert.equal(await page.getByRole('checkbox').count(), 0, 'no tick without write access');
  assert.equal(await page.getByRole('button', {name: /^Move “/}).count(), 0, 'no handle without write access');
  // A to-do's sheet shows whose turn it is and its stage, and changes neither.
  await page.getByRole('list', {name: 'To-do list'}).getByText('Print the launch posters', {exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'Print the launch posters'});
  for (const radio of await sheet.getByRole('radio').all()) assert.equal(await radio.isDisabled(), true);
  assert.equal(await sheet.getByRole('button', {name: 'Mark done'}).count(), 0);
  await sheet.getByRole('button', {name: 'Close'}).click();
  const drawer = await memberDetails(page, 'Print the launch posters');
  await drawer.getByText('Use the matte paper.').waitFor();
  for (const name of ['Edit', 'Finish', 'Move to trash', 'Remind me', 'Send', 'Change', 'Remove'])
    assert.equal(await drawer.getByRole('button', {name, exact: true}).count(), 0, name);
  assert.equal(await drawer.getByLabel('Write a comment').count(), 0);
  // Others' reminders are a count, never names.
  await drawer.getByText('3 other reminders').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app hides Remind me with one line when reminders can’t reach the member', async () => {
  await resetMembers();
  const {page, problems} = await openMember(203);
  const drawer = await memberDetails(page, 'Print the launch posters');
  await drawer.getByRole('button', {name: 'Finish'}).waitFor();
  assert.equal(await drawer.getByRole('button', {name: 'Remind me'}).count(), 0);
  await drawer.getByText('Reminders can’t reach you: your private chat with Nocheh is off.').waitFor();
  await drawer.getByRole('button', {name: 'Close'}).click();
  await memberGo(page, 'Settings');
  await page.getByText('Reminders are off for you: Your private chat with Nocheh is off.').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app still removes the member’s own reminders when new ones can’t reach them', async () => {
  await resetMembers();
  const {page, problems} = await openMember(203);
  const drawer = await memberDetails(page, 'Print the launch posters');
  const id = await drawer.locator('[data-task]').getAttribute('data-task');
  await drawer.getByRole('button', {name: 'Close'}).click();
  // Two reminders Sana set before her private chat with Nocheh was turned off.
  for (let index = 0; index < 2; index++)
    await fetch(origin + '/__preview/member/remind/' + id + '/203', {method: 'POST'});
  await memberDetails(page, 'Print the launch posters');
  const mine = drawer.getByRole('list', {name: 'Reminders'});
  await settles(mine.getByRole('listitem'), 2);
  assert.equal(await drawer.getByRole('button', {name: 'Change'}).count(), 0, 'no new time can be set');
  assert.equal(await drawer.getByRole('button', {name: 'Remind me'}).count(), 0);
  await mine.getByRole('button', {name: 'Remove'}).first().click();
  await page.getByText('Reminder removed.').waitFor();
  await settles(mine.getByRole('listitem'), 1);
  await drawer.getByRole('button', {name: 'Close'}).click();
  // Settings › My reminders removes the other.
  await memberGo(page, 'Settings');
  const listed = page.getByRole('list', {name: 'My reminders'});
  await settles(listed.getByRole('listitem'), 1);
  await listed.getByRole('button', {name: 'Remove'}).click();
  await page.getByText('You have no reminders waiting.').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('the owner’s one time zone is set in Settings › General, and Schedules names it', async () => {
  const {page, problems} = await open('settings');
  // General opens first.
  await page.getByRole('tab', {name: 'General', selected: true}).waitFor();
  const zone = page.locator('#owner-time-zone');
  await zone.waitFor();
  const before = await zone.inputValue();
  const next = before === 'Asia/Tokyo' ? 'Europe/Lisbon' : 'Asia/Tokyo';
  await zone.selectOption(next);
  const bar = page.getByRole('region', {name: 'Save changes'});
  await bar.getByText('Your time zone').waitFor();
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  await page.reload();
  await page.locator('#owner-time-zone').waitFor();
  assert.equal(await page.locator('#owner-time-zone').inputValue(), next);
  // Schedules shows it, read only, with the way to change it.
  await page.goto(origin + '/#schedules');
  await page.getByText('New schedules run in your time zone, ' + next.replace(/_/g, ' ')).waitFor();
  assert.equal(await page.locator('#owner-time-zone').count(), 0);
  await page.getByRole('link', {name: 'Change in Settings › General'}).click();
  await page.locator('#owner-time-zone').waitFor();
  await page.goto(origin + '/#settings?view=general');
  await page.locator('#owner-time-zone').selectOption(before);
  await bar.getByRole('button', {name: 'Save'}).click();
  await bar.getByText('No unsaved changes').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});
test('Schedules reads when each runs in words and filters by state, chat and name', async () => {
  const {page, problems} = await open('schedules');
  const table = page.getByRole('table', {name: 'Schedules', exact: true});
  const row = name => table.getByRole('row').filter({hasText: name});
  await page.getByText(/^1 on, next (today|tomorrow) at \d+:\d\d\s[AP]M\.$/).waitFor();
  await row('Morning brief')
    .getByText(/^Weekdays at 8:00\sAM$/)
    .last()
    .waitFor();
  await row('Weekly review')
    .getByText(/^Fridays at 5:00\sPM$/)
    .last()
    .waitFor();
  await row('Open tasks').getByText('Not saved').last().waitFor();
  await row('Open tasks').getByText('Ask again in its chat').last().waitFor();
  // A schedule that is not saved shows first; a finished one is folded away under the table.
  const names = await table.locator('tbody tr > td:first-child > div:first-child').allTextContents();
  assert.deepEqual(names, ['Open tasks', 'Morning brief', 'Weekly review']);
  const finished = page.getByRole('table', {name: 'Finished schedules'});
  assert.equal(await finished.isVisible(), false);
  await page.getByRole('button', {name: 'Finished (1)'}).click();
  await finished.getByText('Once', {exact: true}).last().waitFor();
  await finished.getByRole('link', {name: 'Private chat of Mira Chen'}).last().waitFor();
  // Its results' chat is a link to that chat, and its name opens its runs in place.
  assert.equal(
    await row('Morning brief').getByRole('link', {name: 'Your private chat'}).last().getAttribute('href'),
    '#chats?chat=42',
  );
  await table.getByRole('button', {name: 'Morning brief'}).click();
  await page.getByRole('table', {name: 'Runs of Morning brief'}).waitFor();
  await table.getByRole('button', {name: 'Morning brief'}).click();
  const states = page.getByRole('radiogroup', {name: 'State'});
  await states.getByRole('radio', {name: /^Paused/}).click();
  await page.waitForURL(/#schedules\?state=paused$/);
  await page.getByText('Showing 1 of 4 schedules.').waitFor();
  assert.equal(await table.locator('tbody tr').count(), 1);
  await row('Weekly review').waitFor();
  await states.getByRole('radio', {name: /^All/}).click();
  await page.getByLabel('Chat', {exact: true}).selectOption({label: 'Your private chat'});
  await page.getByText('Showing 2 of 4 schedules.').waitFor();
  assert.equal(await table.locator('tbody tr').count(), 2);
  await page.getByLabel('Search schedules').fill('morning');
  await page.getByText('Showing 1 of 4 schedules.').waitFor();
  assert.equal(await table.locator('tbody tr').count(), 1);
  // A finished one shows when it is searched for or chosen.
  await page.getByLabel('Chat', {exact: true}).selectOption({label: 'All chats'});
  await page.getByLabel('Search schedules').fill('plants');
  await finished.getByRole('button', {name: 'Water the plants'}).waitFor();
  await page.getByLabel('Search schedules').fill('nothing like it');
  await page.getByRole('button', {name: 'Show all schedules'}).click();
  await settles(table.locator('tbody tr'), 3);
  await states.getByRole('radio', {name: /^Finished/}).click();
  await row('Water the plants').waitFor();
  assert.equal(await table.locator('tbody tr').count(), 1);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a schedule whose last run failed says so on a phone, and its row fits every width', async () => {
  const {page, problems} = await open('home', {width: 390, height: 844});
  await page.route('**/api/nocheh/schedules', async route => {
    const response = await route.fetch();
    const answer = await response.json();
    answer.schedules.find(item => item.name === 'Morning brief').last_status = 'error';
    await route.fulfill({response, json: answer});
  });
  await page.goto(origin + '/#schedules');
  await page.getByText(/^1 on, next .*\. 1 failed last time\.$/).waitFor();
  const table = page.getByRole('table', {name: 'Schedules', exact: true});
  const row = table.getByRole('row').filter({hasText: 'Morning brief'});
  await row.getByText('Failed last time').waitFor();
  for (const width of [360, 820, 1024, 1280]) {
    await page.setViewportSize({width, height: 844});
    const box = await row.getByRole('button', {name: 'Delete'}).boundingBox();
    assert.ok(box.x + box.width <= width, `${width}: ${box.x + box.width}`);
    assert.equal(
      await table.evaluate(element => element.parentElement.scrollWidth - element.parentElement.clientWidth),
      0,
    );
  }
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app lists the member’s own schedules in Settings, which they pause, resume, run now and delete', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  await memberGo(page, 'Settings');
  const list = page.getByRole('list', {name: 'Schedules'});
  await settles(list.getByRole('listitem'), 2);
  await page.getByText('2 of 5 schedules').waitFor();
  await page
    .getByText('Ask Nocheh in your private chat to set one, such as a morning brief.', {exact: false})
    .waitFor();
  const brief = list.getByRole('listitem').filter({hasText: 'Morning brief'});
  const wrap = list.getByRole('listitem').filter({hasText: 'Friday wrap-up'});
  await wrap.getByText('Paused', {exact: false}).waitFor();
  await brief.getByRole('button', {name: 'Pause'}).click();
  await page.getByText('Schedule paused.').waitFor();
  await brief.getByRole('button', {name: 'Resume'}).click();
  await page.getByText('Schedule resumed.').waitFor();
  await brief.getByRole('button', {name: 'Run now'}).click();
  await page.getByText('Running now. The result comes to your private chat.').waitFor();
  // Delete asks once more on the same button.
  await wrap.getByRole('button', {name: 'Delete'}).click();
  await wrap.getByRole('button', {name: 'Tap again to delete'}).click();
  await page.getByText('Schedule deleted.').waitFor();
  await settles(list.getByRole('listitem'), 1);
  const posted = answers
    .filter(answer => answer.path.startsWith('/api/member/schedules/'))
    .map(answer => [answer.path, JSON.parse(answer.request).action]);
  assert.deepEqual(posted, [
    ['/api/member/schedules/a1b2c3d4e5f6', 'pause'],
    ['/api/member/schedules/a1b2c3d4e5f6', 'resume'],
    ['/api/member/schedules/a1b2c3d4e5f6', 'run'],
    ['/api/member/schedules/f6e5d4c3b2a1', 'delete'],
  ]);
  // Their own time zone for new schedules: one from the list, this phone's, or the owner's again.
  const zone = page.getByLabel('Time zone for new schedules');
  assert.equal(await zone.inputValue(), '');
  await zone.selectOption('Asia/Tokyo');
  await page.getByText('Time zone saved. New schedules use it.').waitFor();
  assert.equal(await zone.inputValue(), 'Asia/Tokyo');
  const phone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await page.getByRole('button', {name: 'Use this phone’s time zone'}).click();
  await page.waitForFunction(() => document.querySelector('#member-time-zone')?.value !== 'Asia/Tokyo');
  assert.equal(await zone.inputValue(), phone);
  await zone.selectOption('');
  await page.waitForFunction(() => document.querySelector('#member-time-zone')?.value === '');
  // The response listener stores each answer a moment after the page has it.
  const zones = () =>
    answers
      .filter(answer => answer.path === '/api/member/time-zone')
      .map(answer => JSON.parse(answer.request).time_zone);
  for (let tries = 0; tries < 50 && zones().length < 3; tries++) await new Promise(done => setTimeout(done, 100));
  assert.deepEqual(zones(), ['Asia/Tokyo', phone, null]);
  assert.deepEqual(problems, []);
  await page.close();
  // A member without Personal assistant sees no Schedules card.
  const other = await openMember(202);
  await memberGo(other.page, 'Settings');
  await other.page.getByRole('heading', {name: 'Reminders', exact: true}).waitFor();
  assert.equal(await other.page.getByRole('heading', {name: 'Schedules'}).count(), 0);
  assert.ok(!other.answers.some(answer => answer.path === '/api/member/schedules'));
  await other.page.close();
  await resetMembers();
});

test('the members’ app finishes a to-do with the tick on its line, and reopens it from Done', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  const list = page.getByRole('list', {name: 'To-do list'});
  await settles(list.getByRole('listitem'), 5);
  await list.getByRole('checkbox', {name: 'Finish “Pick the paper”'}).click();
  await page.getByText('Finished.').waitFor();
  await settles(list.getByRole('listitem'), 4);
  const sent = answers.find(({path, request}) => /^\/api\/member\/tasks\/[a-f0-9]{64}$/.test(path) && request);
  assert.deepEqual(JSON.parse(sent.request).patch, {state: 'done'});
  await page.getByRole('radio', {name: 'Done'}).click();
  const done = page.getByRole('list', {name: 'Done'}).getByRole('checkbox', {name: 'Reopen “Pick the paper”'});
  assert.equal(await done.getAttribute('aria-checked'), 'true');
  await done.click();
  await page.getByText('Reopened.').waitFor();
  await page.getByRole('radio', {name: 'Open'}).click();
  await settles(list.getByRole('listitem'), 5);
  // The trash has no tick and no Add to-dos.
  await memberGo(page, 'Trash');
  await page.getByText('Old flyer draft').waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 0);
  assert.equal(await page.getByRole('button', {name: 'Add to-dos'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('the members’ app moves a to-do by its handle or from its sheet, keeps the order, and hands the turn on there', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  const list = page.getByRole('list', {name: 'To-do list'});
  await settles(list.getByRole('listitem'), 5);
  await page.getByText('Hold a to-do by its handle and drag it to change the order.').waitFor();
  // Hold and drag: Proof the banner up to the second place (ADR-0452).
  await dragLine(page, 'Proof the banner', list.getByRole('button', {name: 'Move “Pick the paper”'}));
  const seed = '<img src=x onerror=alert(1)> Label the seed trays';
  assert.deepEqual(await memberTitles(list), [
    'Print the launch posters',
    'Proof the banner',
    'Pick the paper',
    'Book the venue',
    seed,
  ]);
  // The arrow keys on a handle move it too.
  await list.getByRole('button', {name: 'Move “Book the venue”'}).press('ArrowUp');
  assert.deepEqual((await memberTitles(list)).slice(2, 4), ['Book the venue', 'Pick the paper']);
  // From its sheet: its place, and Move down.
  await list.getByText('Print the launch posters', {exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'Print the launch posters'});
  await sheet.getByText('P1 of 5').waitFor();
  await sheet.getByRole('button', {name: 'Move down'}).click();
  await sheet.getByText('P2 of 5').waitFor();
  // Whose turn: Lena's own now. Only the token the list names her by is sent.
  const turns = sheet.getByRole('radiogroup', {name: 'Whose turn'});
  assert.deepEqual(await turns.getByRole('radio').allInnerTexts(), ['Me', 'Ravi', 'Sana', 'Mira', 'Nobody yet']);
  await turns.getByRole('radio', {name: 'Me', exact: true}).click();
  await page.getByText('It’s Lena’s turn now.').waitFor();
  const handed = answers
    .filter(({request}) => request?.includes('"assignees"'))
    .map(({request}) => JSON.parse(request));
  assert.deepEqual(
    handed.map(item => item.patch.assignees.map(token => /^[a-f0-9]{32}$/.test(token))),
    [[true]],
  );
  // Its stage, by the owner's names.
  await sheet.getByRole('radiogroup', {name: 'Stage'}).getByRole('radio', {name: 'Not started'}).click();
  await page.getByText('Stage is now Not started.').waitFor();
  await sheet.getByRole('button', {name: 'Close'}).click();
  await page.getByText('One to-do waits on you.', {exact: true}).waitFor();
  await page.getByRole('radio', {name: 'My turn'}).click();
  const mine = page.getByRole('list', {name: 'My turn'});
  await settles(mine.getByRole('listitem'), 1);
  await mine.getByLabel('Whose turn: Me').waitFor();
  // On her own turn the line hands it on, to someone else or to nobody yet (ADR-0454).
  await mine.getByRole('button', {name: 'Hand on “Print the launch posters”'}).click();
  const hand = page.getByRole('menu');
  assert.deepEqual(await hand.getByRole('menuitem').allInnerTexts(), ['Ravi', 'Sana', 'Mira', 'Nobody yet']);
  await hand.getByRole('menuitem', {name: 'Sana'}).click();
  await page.getByText('It’s Sana’s turn now.').waitFor();
  await page.getByText('Nothing is on your turn.').waitFor();
  await page.getByText('Nothing waits on you. 5 to-dos are open.', {exact: true}).waitFor();
  await page.getByRole('radio', {name: 'Open'}).click();
  assert.equal(await page.getByRole('button', {name: /^Hand on/}).count(), 0, 'only on the member’s own turn');
  // Each move sent the whole list's order, and the list opens in it again.
  const orders = answers.filter(({path, request}) => path === '/api/member/tasks/order' && request);
  assert.deepEqual(
    orders.map(({request}) => JSON.parse(request).tasks.length),
    [5, 5, 5],
  );
  await openMember(201, {page});
  assert.deepEqual(await memberTitles(page.getByRole('list', {name: 'To-do list'})), [
    'Proof the banner',
    'Print the launch posters',
    'Book the venue',
    'Pick the paper',
    seed,
  ]);
  // Quick moves are saved one after another, so the last one holds also where the first one is slow.
  await page.route(
    url => url.pathname === '/api/member/tasks/order',
    async route => (await page.waitForTimeout(400), route.continue()),
    {times: 1},
  );
  const down = page.getByRole('button', {name: 'Move “Proof the banner”'});
  const saved = orders.length;
  const ordered = () => answers.filter(({path, request}) => path === '/api/member/tasks/order' && request);
  for (let times = 0; times < 3; times++) await down.press('ArrowDown');
  for (let tries = 0; tries < 50 && ordered().length < saved + 3; tries++) await page.waitForTimeout(100);
  assert.equal(ordered().length, saved + 3);
  await openMember(201, {page});
  assert.deepEqual(await memberTitles(page.getByRole('list', {name: 'To-do list'})), [
    'Print the launch posters',
    'Book the venue',
    'Pick the paper',
    'Proof the banner',
    seed,
  ]);
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('the members’ app keeps the last move where the list is read again while it is saved', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  const list = page.getByRole('list', {name: 'To-do list'});
  await settles(list.getByRole('listitem'), 5);
  const seed = '<img src=x onerror=alert(1)> Label the seed trays';
  // The first of three quick moves is slow, and finishing a to-do reads the list again meanwhile.
  await page.route(
    url => url.pathname === '/api/member/tasks/order',
    async route => (await page.waitForTimeout(400), route.continue()),
    {times: 1},
  );
  const posters = list.getByRole('button', {name: 'Move “Print the launch posters”'});
  for (let times = 0; times < 3; times++) await posters.press('ArrowDown');
  const moved = (await memberTitles(list)).filter(title => title !== 'Pick the paper');
  assert.equal(moved.indexOf('Print the launch posters'), 2);
  await list.getByRole('checkbox', {name: 'Finish “Pick the paper”'}).click();
  await page.getByText('Finished.').waitFor();
  await settles(list.getByRole('listitem'), 4);
  assert.deepEqual(await memberTitles(list), moved);

  // A move made after the list was asked for isn't in the answer.
  let go,
    asked = 0;
  const held = new Promise(done => (go = done));
  await page.route(
    url => url.pathname === '/api/member/tasks',
    async route => {
      const response = await route.fetch();
      asked++;
      await held;
      await route.fulfill({response});
    },
    {times: 2},
  );
  await list.getByRole('checkbox', {name: 'Finish “Book the venue”'}).click();
  for (let tries = 0; tries < 50 && asked < 2; tries++) await page.waitForTimeout(100);
  const orders = () => answers.filter(({path, request}) => path === '/api/member/tasks/order' && request);
  assert.equal(orders().length, 3);
  await posters.press('ArrowUp');
  for (let tries = 0; tries < 50 && orders().length < 4; tries++) await page.waitForTimeout(100);
  const last = (await memberTitles(list)).filter(title => title !== 'Book the venue');
  go();
  await settles(list.getByRole('listitem'), 3);
  assert.deepEqual(await memberTitles(list), last);
  assert.deepEqual([...last].sort(), [seed, 'Print the launch posters', 'Proof the banner'].sort());
  await openMember(201, {page});
  await settles(list.getByRole('listitem'), 3);
  assert.deepEqual(await memberTitles(list), last);
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('the members’ app opens on one group’s to-dos from Groups, and the chip takes the filter off', async () => {
  await resetMembers();
  const {page, problems} = await openMember(201);
  await memberGo(page, 'Groups');
  await page
    .getByRole('list', {name: 'Groups'})
    .getByRole('button', {name: /Aurora planning/})
    .click();
  const list = page.getByRole('list', {name: 'To-do list'});
  await list.getByText('Print the launch posters').waitFor();
  // The group tapped is the filter, shown under the switch.
  const chip = page.getByRole('button', {name: 'Remove the filter Aurora planning'});
  await chip.waitFor();
  assert.equal(await list.getByText('Book the venue').count(), 0);
  assert.equal(await list.getByText('Proof the banner').count(), 0);
  // Part of the list never moves: the order is the whole list's (ADR-0452).
  assert.equal(await list.getByRole('button', {name: /^Move “/}).count(), 0);
  await chip.click();
  await list.getByText('Book the venue').waitFor();
  await list.getByText('Proof the banner').waitFor();
  await list.getByRole('button', {name: 'Move “Proof the banner”'}).waitFor();
  assert.equal(await page.getByRole('button', {name: /^Remove the filter/}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app follows only http(s) links and shows the rest as text', async () => {
  await resetMembers();
  const {page, problems} = await openMember(201);
  const drawer = await memberDetails(page, 'Book the venue');
  assert.equal(await drawer.getByRole('link', {name: 'Venue page'}).getAttribute('href'), 'https://example.com/venue');
  await drawer.getByText('Not a web link').waitFor();
  assert.equal(await drawer.getByRole('link', {name: 'Not a web link'}).count(), 0);
  assert.equal(await page.locator('a[href^="javascript:"]').count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a group’s “Open board” button opens the members’ app on that project’s Board, once', async () => {
  await resetMembers();
  const garden = memberProjectId('garden');
  // The Board of the project the button names, not the first project the app would open on.
  const {page, problems} = await openMember(201, {start: boardStart('b', garden)});
  assert.equal(await memberPlace(page), 'board');
  // This project tracks no topic, so its Board shows its open tasks by stage.
  await page
    .getByRole('region', {name: 'Garden redesign'})
    .getByRole('listitem')
    .filter({hasText: 'Measure the beds'})
    .waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nocheh.member-ui')).project), garden);
  assert.equal(new URL(page.url()).hash, '', 'the address is left bare');
  // Only that launch asks for the board: the page loaded again opens on the list, on the project it remembers.
  await page.reload();
  await memberProject(page, 'Garden redesign').waitFor();
  assert.equal(await memberPlace(page), 'list');
  // A button pinned before the Board showed plain tasks asks for the project's tasks, and still gets them.
  await openMember(201, {page, start: boardStart('t', memberProjectId('studio'))});
  await memberProject(page, 'Studio launch').waitFor();
  assert.equal(await memberPlace(page), 'list');
  await page.getByRole('list', {name: 'To-do list'}).getByText('Print the launch posters').waitFor();
  // A project that is not one of the member's boards, or a value Nocheh never wrote, opens the app as the menu does.
  for (const start of [boardStart('b', memberProjectId('hidden')), 'b' + 'A'.repeat(42), 'board']) {
    await openMember(201, {page, start});
    await memberProject(page, 'Studio launch').waitFor();
    assert.equal(await memberPlace(page), 'list', start);
  }
  assert.deepEqual(problems, []);
  await page.close();
});

test('the owner who presses a group’s “Open board” button is passed on to their own page, on that project', async () => {
  await resetMembers();
  const project = '8'.repeat(64);
  const {page, problems} = await openPhone(
    '/mini/m/#tgWebAppData=' + encodeURIComponent(memberLaunch(42, {start: boardStart('b', project)})) + lightTelegram,
  );
  // The members' page shows the owner nothing and keeps nothing; the owner's page signs the phone in as it always does.
  await page.locator('#mini-password').fill('preview-password');
  await page.getByRole('button', {name: 'Sign in'}).click();
  const nav = page.getByRole('navigation', {name: 'Main'});
  await nav.waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).hash, '/mini/#tasks?view=board&list=' + project);
  await page.getByRole('button', {name: 'List: Studio launch. Change list'}).waitFor();
  assert.equal(
    await page.getByRole('radiogroup', {name: 'View'}).getByRole('radio', {name: 'Board'}).getAttribute('aria-checked'),
    'true',
  );
  assert.deepEqual(
    await page.evaluate(() => [
      sessionStorage.getItem('nocheh.member-launch'),
      localStorage.getItem('nocheh.member-ui'),
    ]),
    [null, null],
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('a member who lands on the owner’s page is passed on to the members’ app, once, on the project the button named', async () => {
  await resetMembers();
  const garden = memberProjectId('garden');
  // The bot's main Mini App may be the owner's address: a group's "Open board" button then opens this page for everyone.
  const address =
    '/mini/#tgWebAppData=' + encodeURIComponent(memberLaunch(201, {start: boardStart('b', garden)})) + lightTelegram;
  const {page, problems} = await openPhone(address);
  await page.waitForURL(url => url.pathname === '/mini/m/');
  assert.equal(await memberPlace(page), 'board');
  await page
    .getByRole('region', {name: 'Garden redesign'})
    .getByRole('listitem')
    .filter({hasText: 'Measure the beds'})
    .waitFor();
  // The owner's page kept nothing of the member's launch, and no sign-in.
  assert.deepEqual(
    await page.evaluate(() => [
      sessionStorage.getItem('nocheh.telegram-launch'),
      localStorage.getItem('nocheh.mini-session'),
    ]),
    [null, null],
  );
  // The same launch is handed on once: opened on the owner's page again, the page says whose it is.
  await page.goto('about:blank');
  await page.goto(origin + address);
  await page.getByText('This page is for the owner').waitFor();
  assert.equal(await page.locator('#mini-password').count(), 0);
  assert.deepEqual(
    problems.filter(problem => !/403/.test(problem)),
    [],
  );
  await page.close();
});

test('the members’ app is closed to strangers and paused members, asks for a new launch, and stops for the owner', async () => {
  await resetMembers();
  for (const [who, options, heading] of [
    [204, {}, 'This app is closed for you'],
    [999, {}, 'This app is closed for you'],
    [201, {auth: Math.floor(Date.now() / 1000) - 2 * 3600}, 'Open me again from the menu button'],
  ]) {
    const {page, problems} = await openMember(who, options);
    await page.getByRole('heading', {name: heading}).waitFor();
    await page.getByRole('button', {name: 'Close'}).waitFor();
    // Nothing of the visit is kept, and nothing about tasks is shown.
    assert.deepEqual(
      await page.evaluate(() => [
        sessionStorage.getItem('nocheh.member-launch'),
        localStorage.getItem('nocheh.member-ui'),
      ]),
      [null, null],
      String(who),
    );
    assert.equal(await page.getByRole('navigation', {name: 'Main'}).count(), 0);
    assert.deepEqual(problems, [], String(who));
    await page.close();
  }
  // Opened outside Telegram: no launch at all.
  const page = await browser.newPage({viewport: {width: 390, height: 844}});
  await page.goto(origin + '/m/');
  await page.getByRole('heading', {name: 'Open this from Telegram'}).waitFor();
  // The owner is never shown the members' page: a launch Telegram just gave is handed to the owner's own page, one
  // folder up (the preview's dashboard, here), and nothing of it is kept (ADR-0398).
  await page.goto('about:blank');
  await page.goto(origin + '/m/#tgWebAppData=' + encodeURIComponent(memberLaunch(42)));
  await page.waitForURL(url => url.pathname === '/' && url.hash.startsWith('#tgWebAppData='));
  assert.deepEqual(
    await page.evaluate(() => [
      sessionStorage.getItem('nocheh.member-launch'),
      localStorage.getItem('nocheh.member-ui'),
    ]),
    [null, null],
  );
  await page.close();
});

test('Saved secrets lists each secret without its value, and keeps one to the sites and tools picked', async () => {
  const {page, problems} = await open('keys?view=secrets');
  const posts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/nocheh/secrets'))
      posts.push({path: new URL(request.url()).pathname.replace('/api/nocheh', ''), body: request.postDataJSON()});
  });
  const table = page.getByRole('table', {name: 'Saved secrets'});
  await table.waitFor();
  const rows = async () =>
    table.locator('tbody tr').evaluateAll(found => found.map(row => [...row.cells].map(cell => cell.innerText.trim())));
  const listed = await rows();
  assert.deepEqual(
    listed.map(row => [row[0], row[2]]),
    [
      ['shop login\n<pass_k3f9qa>', 'Anywhere you approve'],
      ['deploy token\n<key_m7tz4c>', 'Commands'],
      ['Password\n<pass_wq82hn>', 'example.com'],
    ],
  );
  // The filter keeps to those sent with #credential.
  await page.getByLabel('Show', {exact: true}).selectOption('check');
  await table.locator('tbody tr').nth(1).waitFor({state: 'detached'});
  assert.deepEqual(
    (await rows()).map(row => row[0]),
    ['Password\n<pass_wq82hn>'],
  );
  await page.getByLabel('Show', {exact: true}).selectOption('');
  await table.locator('tbody tr').nth(2).waitFor();
  // A secret opens with the chat it was sent from, by its name.
  await table.getByText('shop login').click();
  const drawer = page.getByRole('dialog', {name: 'shop login'});
  await drawer.getByRole('link', {name: 'Aurora planning'}).waitFor();
  // A wrong site is refused in place; a right one and a tool are kept as unsaved until Save.
  await drawer.getByLabel('Sites').fill('not a site');
  await drawer.getByRole('button', {name: 'Add'}).click();
  await drawer.getByText('Type a site’s address, such as login.example.com.').waitFor();
  await drawer.getByLabel('Sites').fill('https://Login.Example.com/path');
  await drawer.getByRole('button', {name: 'Add'}).click();
  await drawer.getByRole('button', {name: 'Take off login.example.com'}).waitFor();
  await drawer.getByRole('checkbox', {name: 'GitHub'}).click();
  await drawer.getByText('Not saved yet. Save at the top of the page.').waitFor();
  assert.deepEqual(posts, []);
  // Closing the secret keeps its edit for the Save bar.
  await escape(page);
  await drawer.waitFor({state: 'hidden'});
  await table.getByText('Not saved').waitFor();
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await table.getByText('Not saved').waitFor({state: 'detached'});
  assert.deepEqual(posts, [{path: '/secrets/pass_k3f9qa', body: {allowed: ['github', 'login.example.com']}}]);
  assert.equal((await rows())[0][2], 'GitHub, login.example.com');
  assert.ok(!(await page.locator('body').innerText()).match(/Quartz|Tulip/));
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app signs out on every phone, clears only its own keys and never reads the owner’s', async () => {
  await resetMembers();
  // The owner's own mini app keys on the same phone, and a record of every key the page touches.
  const init = () => {
    if (location.protocol !== 'http:') return;
    if (!sessionStorage.getItem('test.seeded')) {
      localStorage.setItem('nocheh.mini-session', 'owner-phone-token');
      sessionStorage.setItem('nocheh.telegram-launch', 'owner-launch');
      sessionStorage.setItem('test.seeded', '1');
    }
    window.__touched = [];
    for (const name of ['getItem', 'setItem', 'removeItem']) {
      const real = Storage.prototype[name];
      Storage.prototype[name] = function (key, ...rest) {
        window.__touched.push(key);
        return real.call(this, key, ...rest);
      };
    }
  };
  // Opened on this phone ten minutes ago; another phone opened the app five minutes ago.
  const auth = Math.floor(Date.now() / 1000) - 600;
  const {page, problems} = await openMember(201, {auth, init});
  await page.getByRole('heading', {name: 'To-do list', level: 1}).waitFor();
  assert.ok(await page.evaluate(() => sessionStorage.getItem('nocheh.member-launch')));
  await memberGo(page, 'Settings');
  await page.getByText('Signs you out on every phone. Opening the app from the menu signs you in again.').waitFor();
  await page.getByRole('button', {name: 'Sign out'}).click();
  await page.getByRole('heading', {name: 'You are signed out'}).waitFor();
  const touched = await page.evaluate(() => window.__touched.filter(key => key !== 'test.seeded'));
  assert.deepEqual([...new Set(touched)].sort(), ['nocheh.member-launch', 'nocheh.member-ui']);
  assert.deepEqual(
    await page.evaluate(() => [
      sessionStorage.getItem('nocheh.member-launch'),
      localStorage.getItem('nocheh.member-ui'),
      localStorage.getItem('nocheh.mini-session'),
      sessionStorage.getItem('nocheh.telegram-launch'),
    ]),
    [null, null, 'owner-phone-token', 'owner-launch'],
  );
  // The same launch is refused now, and so is the other phone's, opened after it; one opened from the menu now works.
  await openMember(201, {page, auth});
  await page.getByRole('heading', {name: 'Open me again from the menu button'}).waitFor();
  await openMember(201, {page, auth: auth + 300});
  await page.getByRole('heading', {name: 'Open me again from the menu button'}).waitFor();
  await openMember(201, {page, auth: auth + 600});
  await page.getByRole('heading', {name: 'To-do list', level: 1}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('the members’ app is in English only, whatever Telegram’s language, with no language setting', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201, {language: 'fa'});
  await page.getByRole('heading', {name: 'To-do list', level: 1}).waitFor();
  assert.deepEqual(await page.evaluate(() => [document.documentElement.dir, document.documentElement.lang]), [
    'ltr',
    'en',
  ]);
  await memberGo(page, 'Settings');
  await page.getByRole('heading', {name: 'Settings', level: 1}).waitFor();
  assert.equal(await page.getByText('Language', {exact: true}).count(), 0);
  assert.equal(await page.getByText('Follow Telegram').count(), 0);
  // The only choice on the page is the look.
  assert.deepEqual(
    await page.getByRole('radiogroup').evaluateAll(groups => groups.map(group => group.getAttribute('aria-label'))),
    ['Look'],
  );
  // Only the eight routes: nothing asks for or saves a language.
  assert.equal(answers.filter(({path}) => /\/prefs/.test(path)).length, 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Memory opens on the facts replies use, newest first with their sources, by chat or person', async () => {
  const {page, problems} = await open('memory');
  const card = page.getByRole('region', {name: 'Facts in use'});
  await card.getByRole('heading', {name: '515 facts, newest first'}).waitFor();
  await card.getByText('412 exact · 96 learned with other messages · 7 none').waitFor();
  const facts = card.getByRole('table', {name: 'Facts', exact: true});
  const texts = async () =>
    (await facts.locator('tbody > tr > td:first-child').allTextContents()).map(text => text.trim());
  await facts.getByText('Mira took photos from the ridge.').waitFor();
  assert.deepEqual(await texts(), [
    'The aurora tour leaves from the harbour car park.',
    'You booked the 21:30 aurora tour for Friday.',
    'Mira wants to check the Kp forecast before the trip.',
    'Mira took photos from the ridge.',
  ]);
  const photo = facts.getByRole('row').filter({hasText: 'Mira took photos from the ridge.'}).first();
  await photo.getByText('Hidden from assistant', {exact: false}).waitFor();
  assert.equal(await linksTo(photo, sourceIds.photo), 0, 'a retired original is never linked');
  const forecast = facts.getByRole('row').filter({hasText: 'Mira wants to check the Kp forecast'}).first();
  await forecast.getByText('“Mira Chen” in “Aurora planning” › Iceland planning', {exact: false}).waitFor();
  assert.equal(await linksTo(forecast, sourceIds.forecast), 1);
  // About one person, then within one group and its topics.
  await page.getByLabel('About person', {exact: true}).click();
  const people = page.getByRole('listbox', {name: 'About person'});
  await people.getByRole('option', {name: 'Mira Chen'}).getByRole('button').click();
  await card.getByRole('heading', {name: 'Facts about Mira Chen, newest first'}).waitFor();
  await facts.getByText('Mira wants to check the Kp forecast before the trip.').waitFor();
  await facts.getByText('You booked the 21:30 aurora tour for Friday.').waitFor({state: 'detached'});
  assert.equal((await texts()).length, 2);
  await page.goto(origin + '/#memory?view=longterm&chat=-10042');
  await facts.getByText('Mira took photos from the ridge.').waitFor();
  assert.deepEqual(await texts(), [
    'Mira wants to check the Kp forecast before the trip.',
    'Mira took photos from the ridge.',
  ]);
  await page.goto(origin + '/#memory?view=longterm&chat=42');
  await facts.getByText('You booked the 21:30 aurora tour for Friday.').waitFor();
  assert.equal((await texts()).length, 2);
  // An older link to one chat's facts, under Long-term memory, opens them here.
  await page.getByRole('tab', {name: 'Facts', selected: true}).waitFor();
  assert.match(page.url(), /#memory\?view=facts&chat=42$/);
  await card.getByRole('heading', {name: 'Facts from Owner, newest first'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app shows assignees by Telegram name with the rest counted, and statuses and columns by name', async () => {
  await resetMembers();
  const {page, problems} = await openMember(201);
  const list = page.getByRole('list', {name: 'To-do list'});
  const row = title => list.getByRole('listitem').filter({hasText: title});
  // Each line says whose turn it is, by Telegram name with the rest counted, and its stage by the owner's name.
  await row('Print the launch posters').getByLabel('Whose turn: Ravi, Sana, 2 other people').waitFor();
  await row('Print the launch posters').getByText('At the printer').waitFor();
  await row('Book the venue').getByLabel('Whose turn: 1 other person').waitFor();
  assert.equal(
    await row('Label the seed trays')
      .getByLabel(/^Whose turn/)
      .count(),
    0,
    'nobody: nothing shown',
  );
  // The drawer names each shared column and its choices, never their ids.
  const drawer = await memberDetails(page, 'Print the launch posters');
  const facts = async () =>
    Object.fromEntries(
      await drawer
        .locator('dl')
        .first()
        .evaluate(list =>
          [...list.querySelectorAll('dt')].map(term => [
            term.textContent.trim(),
            term.nextElementSibling.textContent.trim(),
          ]),
        ),
    );
  await drawer.getByText('Use the matte paper.').waitFor();
  const before = await facts();
  assert.equal(before.Assignees, 'Ravi, Sana and 2 other people');
  assert.equal(before['Paper size'], 'A2');
  assert.equal(before.Rooms, 'Hall, Yard');
  assert.equal(before['Signed off'], '✓');
  assert.equal(before.Budget, undefined, 'an empty column is left out');
  assert.equal(await drawer.getByText(/\b[co]-[a-z0-9]+\b/).count(), 0, 'no column or choice id');
  await drawer.getByText('At the printer').waitFor();
  // Edit: the owner's statuses and the shared columns, and only what changed is sent.
  const sent = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/member/tasks/'))
      sent.push(JSON.parse(request.postData() ?? '{}'));
  });
  await drawer.getByRole('button', {name: 'Edit'}).click();
  assert.deepEqual(
    (await drawer.getByLabel('Status').locator('option').allInnerTexts()).map(text => text.trim()),
    ['Not started', 'At the printer', 'Wrapped up', 'Shelved'],
  );
  assert.deepEqual(
    (await drawer.getByLabel('Paper size').locator('option').allInnerTexts()).map(text => text.trim()),
    ['None', 'A2', 'A3'],
  );
  await drawer.getByLabel('Status').selectOption({label: 'Wrapped up'});
  await drawer.getByLabel('Paper size').selectOption({label: 'A3'});
  await drawer.getByLabel('Budget').fill('300');
  await drawer.getByRole('group', {name: 'Rooms'}).getByLabel('Yard').uncheck();
  await drawer.getByRole('button', {name: 'Save'}).click();
  await drawer.getByText('Wrapped up').waitFor();
  assert.deepEqual(sent.at(-1).patch, {
    status: 's-done',
    properties: {'c-budget': 300, 'c-size': 'o-a3', 'c-rooms': ['o-hall']},
  });
  const after = await facts();
  assert.deepEqual([after['Paper size'], after.Rooms, after.Budget], ['A3', 'Hall', '300']);
  await drawer.getByRole('button', {name: 'Close'}).click();
  assert.deepEqual(problems, []);
  await page.close();
  await resetMembers();
});

test('a to-do in the members’ app shows the chat it comes from', async () => {
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  const list = page.getByRole('list', {name: 'To-do list'});
  await list.getByText('Print the launch posters', {exact: true}).click();
  const sheet = page.getByRole('dialog', {name: 'Print the launch posters'});
  const messages = sheet.getByRole('list', {name: 'Messages'}).locator(':scope > li');
  await settles(messages, 9);
  await messages.first().getByRole('button', {name: 'Open the photo'}).locator('img').waitFor();
  await messages.first().getByRole('button', {name: 'Open the photo'}).click();
  const viewer = page.getByRole('dialog', {name: 'Photo'});
  await viewer.getByText('1 of 4').waitFor();
  await viewer.getByRole('button', {name: 'Close the photo'}).click();
  await viewer.waitFor({state: 'detached'});
  await sheet.getByRole('button', {name: 'Show the chat around these messages'}).click();
  await settles(messages, 11);
  // All details shows it too.
  await sheet.getByRole('button', {name: 'All details'}).click();
  await sheet.locator('[data-task]').waitFor();
  await settles(messages, 9);
  // The chat and its files come from the members' own API, with the launch.
  const asked = answers.filter(({path}) => /\/(?:messages|files)\b/.test(path));
  assert.ok(
    asked.some(({path}) => path.endsWith('/messages/around')) && asked.some(({path}) => /\/files\//.test(path)),
  );
  for (const {headers} of asked) assert.ok(headers['x-telegram-init-data']?.includes('auth_date='));
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app says when there is no board yet and no group', async () => {
  await resetMembers();
  const {page, problems} = await openMember(205);
  await page
    .getByText('No to-do lists yet. When the owner puts one of your groups in a project, its to-dos show here.')
    .waitFor();
  await memberGo(page, 'Groups');
  await page.getByText('You are not in any group that Nocheh serves.').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('Notes shows the day each note names and links its original messages, never a retired one', async () => {
  const {page, problems} = await open('memory?view=notes');
  const notes = page.locator('section', {has: page.getByRole('heading', {name: 'General notes'})});
  const own = notes.getByRole('row').filter({hasText: 'Synthetic memory: interested in astronomy.'}).first();
  const day = await page.evaluate(() =>
    new Date(2026, 10, 12).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'}),
  );
  await own.getByText(day, {exact: true}).waitFor();
  const links = own.getByRole('list', {name: 'Original messages'});
  await links.getByRole('link', {name: 'Original message 1'}).waitFor();
  assert.equal(await linksTo(links, sourceIds.tour), 1);
  assert.equal(await linksTo(links, sourceIds.packing), 1);
  const forward = notes.getByRole('row').filter({hasText: 'Alice is planning a trip to Iceland.'}).first();
  await forward.getByText('Original message 2 · Hidden from assistant', {exact: true}).waitFor();
  assert.equal(await linksTo(forward, sourceIds.photo), 0);
  assert.equal(await linksTo(forward, sourceIds.booking), 1);
  // A note's words are shown without the ids of Nocheh's own records it carries.
  await notes.getByText('The lunch poll now offers tacos on Friday.', {exact: true}).waitFor();
  assert.equal(await notes.getByText(/nocheh:event:|conv 4200042/).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('Facts, People and Inbox review name each original next to its link', async () => {
  const label = 'you in your private chat';
  const {page: facts, problems: factProblems} = await open('memory?view=facts&entry=' + 'e1'.repeat(32));
  const from = panelSection(facts, 'Where it came from');
  await from.getByText(label, {exact: false}).waitFor();
  assert.equal(await linksTo(from, 'a'.repeat(64)), 1);
  await facts.close();
  const {page: people, problems: peopleProblems} = await open('memory?view=people&person=' + '1'.repeat(64));
  const claim = people.getByRole('listitem').filter({hasText: 'Mira prefers quiet aurora viewpoints'}).first();
  await claim.getByText(label, {exact: false}).waitFor();
  assert.equal(await linksTo(claim, 'a'.repeat(64)), 1);
  // A source that names no message the archive holds has no link, only why.
  const unlinked = people
    .getByRole('listitem')
    .filter({hasText: 'Mira and Devon are planning the Iceland trip'})
    .first();
  await unlinked.getByText('Source not recorded', {exact: true}).waitFor();
  assert.equal(await unlinked.locator('a[href^="#messages?source="]').count(), 0);
  const learned = people.getByRole('link', {name: 'Everything long-term memory learned about Mira Chen'});
  assert.equal(await learned.getAttribute('href'), '#memory?view=facts&about=' + '1'.repeat(64));
  await people.close();
  const {page: inbox, problems: inboxProblems} = await open('inbox?kind=memory_access&decision=' + '4'.repeat(64));
  const drawer = inbox.getByRole('dialog');
  await drawer.getByRole('button', {name: 'Why Nocheh suggested this'}).click();
  await drawer.getByRole('link', {name: 'Open the original message'}).waitFor();
  await drawer.getByText(label, {exact: false}).waitFor();
  assert.deepEqual([...factProblems, ...peopleProblems, ...inboxProblems], []);
  await inbox.close();
});

test('People says a name the owner set is shown to everyone, and keeps a private note only the owner reads', async () => {
  const {page, problems} = await open('memory?view=people');
  const notice = page.getByRole('status').filter({hasText: 'Names you set are shown to everyone'});
  await notice.getByText('Mira Chen', {exact: false}).waitFor();
  const people = page.getByRole('table', {name: 'People'});
  const mira = people.getByRole('row', {name: /Mira Chen/});
  const devon = people.getByRole('row', {name: /Devon/});
  await mira.getByText('Name you set', {exact: true}).waitFor();
  assert.equal(await devon.getByText('Name you set').count(), 0);
  // The owner's own person comes first with a You badge.
  await devon.getByText('You', {exact: true}).waitFor();
  assert.equal(await mira.getByText('You', {exact: true}).count(), 0);
  assert.match(await people.locator('tbody tr').first().innerText(), /Devon/);
  await notice.getByRole('button', {name: 'Got it'}).click();
  await notice.waitFor({state: 'detached'});
  const drawer = page.getByRole('dialog');
  // Their panel says others hear the name Telegram gave (ADR-0328).
  await devon.click();
  await drawer.getByText('Others hear this name.', {exact: false}).waitFor();
  await escape(page);
  await drawer.waitFor({state: 'detached'});
  await mira.click();
  await drawer.getByText('Everyone sees this name', {exact: false}).waitFor();
  const note = drawer.getByLabel('Private note');
  await note.fill('Prefers calls after six.');
  await drawer.getByRole('button', {name: 'Save note'}).click();
  await page.getByText('Note saved.').waitFor();
  await page.reload();
  await page.getByRole('dialog').getByLabel('Private note').waitFor();
  assert.equal(await page.getByRole('dialog').getByLabel('Private note').inputValue(), 'Prefers calls after six.');
  // Dismissed once, the notice stays away.
  assert.equal(await page.getByRole('status').filter({hasText: 'Names you set are shown to everyone'}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

/** A page opened with every dashboard request it makes counted by path, the query left out. */
async function counted(hash) {
  const page = await newPage({viewport: {width: 1440, height: 900}});
  const problems = [],
    asked = new Map();
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/nocheh/')) {
      const path = url.pathname.slice('/api/nocheh'.length);
      asked.set(path, (asked.get(path) ?? 0) + 1);
    }
  });
  await page.goto(origin + '/#' + hash);
  await page.locator('main h1').first().waitFor();
  await page.waitForLoadState('networkidle');
  return {page, problems, asked: path => asked.get(path) ?? 0};
}

test('what a message taught long-term memory is asked when its panel opens and when you check again, never on a live update', async () => {
  const {page, problems, asked} = await counted('messages?source=' + sourceIds.tour);
  const learned = panelSection(page, 'Learned into memory');
  await learned.getByText('You booked the 21:30 aurora tour for Friday.').waitFor();
  const thread = '/events/' + sourceIds.tour + '/thread';
  assert.equal(asked('/memory/message-facts'), 1);
  // Live updates are paused in the preview, so Messages refreshes what it shows every 10 seconds: the thread, never this.
  await page.getByText('Live updates paused', {exact: true}).waitFor();
  const before = asked(thread);
  await page.waitForTimeout(11000);
  assert.ok(asked(thread) > before, 'the thread follows live updates');
  assert.equal(asked('/memory/message-facts'), 1, 'long-term memory is not asked again on a live update');
  await learned.getByRole('button', {name: 'Check again'}).click();
  await page.waitForLoadState('networkidle');
  assert.equal(asked('/memory/message-facts'), 2);
  assert.deepEqual(problems, []);
  await page.close();
});

test('an Inbox proposal names every original of its new projects and moved chats with one lookup', async () => {
  const {page, problems, asked} = await counted('inbox?kind=knowledge&decision=' + 'f'.repeat(64));
  const drawer = page.getByRole('dialog');
  await drawer.getByText('Iceland trip 2027', {exact: true}).waitFor();
  await drawer.getByText('an audio file you sent in your private chat', {exact: false}).waitFor();
  await drawer.getByText('you in your private chat', {exact: false}).first().waitFor();
  assert.equal(asked('/memory/originals'), 1, 'one lookup for the whole panel');
  assert.deepEqual(problems, []);
  await page.close();
});

test('Facts’ filters: the chosen person stays chosen while searching, and other people’s private chats aren’t offered', async () => {
  const {page, problems} = await open('memory?view=longterm&about=' + '1'.repeat(64));
  const facts = page.getByRole('table', {name: 'Facts', exact: true});
  await facts.getByText('Mira took photos from the ridge.').waitFor();
  const person = page.getByRole('list', {name: 'Chosen: About person'});
  await page.getByRole('searchbox', {name: 'About person'}).fill('Devon');
  const people = page.getByRole('listbox', {name: 'About person'});
  await people.getByRole('option', {name: 'Devon'}).waitFor();
  assert.equal((await person.textContent()).trim(), 'Mira Chen');
  assert.deepEqual(
    (await people.getByRole('option').allTextContents()).map(text => text.trim()),
    ['Devon', 'Mira Chen'],
  );
  assert.equal(
    await people.getByRole('option', {name: 'Mira Chen'}).getAttribute('aria-selected'),
    'true',
    'the chosen one is marked',
  );
  await escape(page);
  await people.waitFor({state: 'detached'});
  assert.equal(await page.getByRole('searchbox', {name: 'About person'}).inputValue(), '');
  // Taking the person out again shows everyone's facts.
  await person.getByRole('button', {name: 'Remove Mira Chen'}).click();
  await facts.getByText('You booked the 21:30 aurora tour for Friday.').waitFor();
  assert.match(page.url(), /#memory\?view=facts$/);
  // Mira's private chat with Nocheh is hers: long-term memory never learns from it, so it isn't a choice here.
  // The chats open under the search box only while it is in use, so the list takes no room on the page.
  const chats = page.getByRole('listbox', {name: 'In chat'});
  assert.equal(await chats.count(), 0);
  await page.getByPlaceholder('Search by name or Telegram ID').click();
  await chats
    .getByRole('option', {name: /^Aurora planning/})
    .first()
    .waitFor();
  assert.equal(await chats.getByRole('option', {name: /Mira Chen/}).count(), 0);
  await page.getByPlaceholder('Search by name or Telegram ID').fill('Mira');
  await page.getByText('Other people’s private chats aren’t learned from, so they aren’t listed here.').waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the owner sees Reminders to themselves under Tasks, and where the members’ app is', async () => {
  const {page, problems} = await open('members?member=' + MIRA);
  const posts = memberPosts(page);
  await page.getByRole('heading', {name: 'Mira Chen', level: 2}).waitFor();
  const toast = text => page.getByRole('status').filter({hasText: text}).last().waitFor();
  const tasks = page.getByRole('radiogroup', {name: 'Tasks'});
  if (await tasks.getByRole('radio', {name: 'Read only', checked: true}).count()) {
    await tasks.getByRole('radio', {name: 'Read and write'}).click();
    await toast('Mira Chen can read and change tasks.');
  }
  await page.getByText('The whole task list of each project with a group they joined', {exact: false}).waitFor();
  await readMore(page, 'Tasks');
  await page.getByText('Members open the app from the menu button in their private chat with Nocheh.').waitFor();
  const reminders = 'Reminders to themselves';
  await page.getByRole('switch', {name: reminders, checked: true}).click();
  await toast('Mira Chen can’t set reminders now.');
  await page.getByRole('switch', {name: reminders, checked: false}).click();
  await toast('Mira Chen can set reminders to themselves.');
  // Read only: reminders can't be set, and the switch keeps its setting.
  await tasks.getByRole('radio', {name: 'Read only'}).click();
  await toast('Mira Chen can only read tasks now.');
  assert.equal(await page.getByRole('switch', {name: reminders}).isDisabled(), true);
  assert.equal(await page.getByRole('switch', {name: reminders}).getAttribute('aria-checked'), 'true');
  await tasks.getByRole('radio', {name: 'Read and write'}).click();
  await page.getByRole('switch', {name: reminders, checked: true}).waitFor();
  assert.deepEqual(
    posts.map(({body}) => body.changes).filter(changes => 'reminders' in changes),
    [{reminders: false}, {reminders: true}],
  );
  assert.deepEqual(problems, []);
  await page.close();
});

test('the Mini app card shows the owner’s and the members’ addresses and who gets the menu button', async () => {
  const {page, problems} = await open('settings?view=telegram&tab=miniapp');
  const card = page.locator('section', {has: page.getByRole('heading', {name: 'Mini app', exact: true})});
  await card.getByText('Your members get their own small app at its own address.', {exact: false}).waitFor();
  await card.locator('#mini-app-url').fill('https://nocheh.example.com/');
  const addresses = card.getByRole('definition');
  assert.deepEqual(await addresses.allInnerTexts(), ['https://nocheh.example.com/', 'https://nocheh.example.com/m/']);
  await card
    .getByText(
      'Every private chat with Nocheh gets the menu button. Only active members can open the app. Others see a closed page.',
    )
    .waitFor();
  await card.locator('#mini-app-url').fill('');
  assert.equal(await card.getByRole('definition').count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the dashboard from anywhere names the tunnel service and marks each of its three settings unsaved', async () => {
  const {page, problems} = await open('settings?view=telegram&tab=miniapp');
  const card = page.locator('section', {
    has: page.getByRole('heading', {name: 'Dashboard from anywhere', exact: true}),
  });
  await card.getByText('Cloudflare Access asks for a code sent to your email', {exact: false}).waitFor();
  const port = new URL(page.url()).port;
  await card.getByText(`with the service http://nocheh-dashboard:${port}.`, {exact: false}).waitFor();
  await card.locator('#outside-url').fill('https://dashboard.example.com');
  await card.locator('#access-team').fill('my-team');
  await card.locator('#access-aud').fill('a1'.repeat(32));
  assert.equal(await card.getByText('Not saved').count(), 3);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a task from the members’ app says so on its row, its comments and its history', async () => {
  const {page, problems} = await open('tasks');
  await page
    .getByRole('radiogroup', {name: 'List'})
    .getByRole('radio', {name: /Studio launch/})
    .click();
  const title = 'Label the seed trays';
  const row = page.getByRole('row').filter({hasText: title});
  await row.getByTitle('Added in the members’ app').waitFor();
  await row.getByRole('button', {name: `Edit “${title}”`}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('list', {name: 'Comments'}).getByText('in the members’ app', {exact: false}).waitFor();
  await dialog
    .getByRole('list', {name: 'History'})
    .getByText('Mira Chen in the members’ app', {exact: false})
    .waitFor();
  await openMoreFields(dialog);
  await dialog.getByText('Yours are sent to your private chat with Nocheh', {exact: false}).first().waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a note Nocheh wrote while answering names its day once, in its own words', async () => {
  const {page, problems} = await open('memory?view=notes&tab=about');
  const turn = page.getByRole('row').filter({hasText: 'Prefers short answers.'}).first();
  await turn.getByText('Nocheh’s note from your private chat on 2026-11-12', {exact: true}).waitFor();
  const day = await page.evaluate(() =>
    new Date(2026, 10, 12).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'}),
  );
  assert.equal(await turn.getByText(day, {exact: true}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

/** The search's own list of pages and settings (dashboard/lib/search.ts). */
async function searchItems() {
  const compiled = await build({
    entryPoints: ['dashboard/lib/search.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  });
  const {staticItems} = await import(
    'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
  );
  return staticItems();
}
/** Opens the search with the keyboard and types into it. */
async function search(page, text) {
  await page.keyboard.press('Control+k');
  const box = page.getByRole('combobox', {name: 'Search the dashboard'});
  await box.fill(text);
  return box;
}
const results = (page, group) => page.getByRole('listbox', {name: 'Results'}).getByRole('group', {name: group});

test('Cmd+K search finds pages, settings, chats, members, people, projects, tasks and schedules and opens them', async () => {
  const {page, problems} = await open('home');
  // Before anything is typed it lists every page; Escape closes it, and the sidebar button opens it too.
  await page.keyboard.press('Control+k');
  assert.equal(await page.getByRole('option').count(), pages.length);
  await escape(page);
  await page.getByRole('dialog').waitFor({state: 'detached'});
  await page.getByRole('button', {name: /^Search/}).click();
  await escape(page);
  const cases = [
    ['mira', 'Chats', 'Mira Chen', /#chats\?chat=73$/],
    ['mira', 'Members', 'Mira Chen', new RegExp('#members\\?member=' + MIRA + '$')],
    ['mira', 'People', 'Mira Chen', /#memory\?view=people&person=\w+$/],
    ['aurora', 'Projects', 'Aurora field guide', /#projects\?project=\w+$/],
    ['rent', 'Tasks', 'Pay the rent', /#tasks\?task=\w+$/],
    ['brief', 'Schedules', 'Morning brief', /#schedules$/],
    ['backups', 'Pages', 'Backups', /#system\?view=backups$/],
    ['aurora', 'Messages', 'Search messages for “aurora”', /#messages\?q=aurora$/],
  ];
  for (const [text, group, title, address] of cases) {
    await search(page, text);
    const option = results(page, group).getByRole('option').filter({hasText: title}).first();
    await option.waitFor();
    await option.click();
    await page.getByRole('dialog', {name: 'Search the dashboard'}).waitFor({state: 'detached'});
    assert.match(page.url(), address, `${group}: ${title}`);
    // A schedule has no page of its own: its row is shown.
    if (group === 'Schedules') await page.locator('tr[data-search-found]', {hasText: title}).waitFor();
    // A person opens in a side panel; the next search must still open over it. A project has a page of its own.
    if (group === 'People') await page.getByRole('dialog', {name: title}).getByRole('heading', {name: title}).waitFor();
    if (group === 'Projects') await page.getByRole('main').getByRole('heading', {name: title}).waitFor();
  }
  // A name finds the thing itself first and says what it is; its topics are on its own page.
  await search(page, 'aurora planning');
  const chats = results(page, 'Chats').getByRole('option');
  await chats.first().waitFor();
  assert.match(await chats.first().textContent(), /^Aurora planning\s*Group in Aurora field guide/);
  assert.equal(await chats.filter({hasText: 'Topic in Aurora planning'}).count(), 0);
  await escape(page);
  await search(page, 'old apartment');
  await results(page, 'Projects')
    .getByRole('option', {name: /Old apartment move\s*Archived project/})
    .waitFor();
  await escape(page);
  // The arrow keys and Enter pick a result.
  const box = await search(page, 'speed');
  await results(page, 'Settings').getByRole('option').first().waitFor();
  assert.match(await page.getByRole('option', {selected: true}).textContent(), /^Chats answered at once/);
  await box.press('ArrowDown');
  assert.match(await page.getByRole('option', {selected: true}).textContent(), /^Assistant runs at once/);
  await box.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'NOCHEH_PARALLEL_RUNS');
  assert.match(page.url(), /#settings\?view=advanced$/);
  assert.deepEqual(problems, []);
  await page.close();
});

test('a panel that finishes opening after the search stays under it', async () => {
  const {page, problems} = await open('home');
  // The person's panel waits for its details; the search is opened again before they arrive.
  await page.route('**/api/nocheh/entities/**', async route => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    await route.continue().catch(() => {});
  });
  await search(page, 'mira');
  await results(page, 'People')
    .getByRole('option', {name: /Mira Chen/})
    .click();
  const box = await search(page, 'aurora');
  // The panel opens under the search, which hides it from screen readers while it is open.
  await page.locator('[role="dialog"] h2', {hasText: 'Mira Chen'}).waitFor({state: 'attached'});
  // The search is still on top: it keeps what was typed and the cursor, and its results take clicks.
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search the dashboard');
  assert.equal(await box.inputValue(), 'aurora');
  await results(page, 'Projects')
    .getByRole('option', {name: /Aurora field guide/})
    .click({timeout: 5000});
  await page.waitForURL(/#projects\?project=\w+$/);
  assert.deepEqual(problems, []);
  await page.close();
});

test('every setting the search lists opens its tab and shows that setting', async () => {
  // Off-site and backup settings show only when the installation has them; the preview has no backup schedule.
  const notInPreview = ['Automatic backups'];
  // The rest of WhatsApp shows once it is on; until then the search marks its switch.
  const settings = (await searchItems()).filter(item => item.group === 'Settings');
  const {page, problems} = await open('home');
  for (const item of settings) {
    await search(page, item.title);
    const first = page.getByRole('option').first();
    await first.waitFor();
    assert.equal((await first.locator('span').first().textContent()).trim(), item.title, 'best match: ' + item.title);
    await page.keyboard.press('Enter');
    assert.ok(page.url().endsWith(item.href), item.title);
    if (notInPreview.includes(item.title)) continue;
    const shown = await page.waitForFunction(
      target => {
        const found = document.querySelector('main [data-search-found]');
        if (!found) return false;
        const holds = id => found.id === id || !!found.querySelector('[id="' + CSS.escape(id) + '"]');
        return 'id' in target
          ? holds(target.id) || (!!target.or && holds(target.or))
          : found.textContent.includes(target.text);
      },
      item.target,
      {timeout: 5000},
    );
    assert.ok(await shown.jsonValue(), item.title);
  }
  assert.deepEqual(problems, []);
  await page.close();
});

test('the theme is found by searching "dark" and the sidebar and Settings › General show the same choice', async () => {
  const {page, problems} = await open('home');
  const html = page.locator('html');
  const sidebar = page.getByRole('button', {name: /^Theme: /});
  await search(page, 'dark');
  await results(page, 'Settings').getByRole('option', {name: /Theme/}).click();
  assert.match(page.url(), /#settings$/);
  const choice = page.getByRole('radiogroup', {name: 'Theme'});
  await choice.getByRole('radio', {name: 'Dark'}).click();
  assert.match(await html.getAttribute('class'), /\bdark\b/);
  assert.equal(await sidebar.getAttribute('aria-label'), 'Theme: Dark. Change theme');
  // The sidebar button moves on to the next choice, and Settings shows it at once.
  await sidebar.click();
  assert.equal(await choice.getByRole('radio', {name: 'Match device'}).getAttribute('aria-checked'), 'true');
  await choice.getByRole('radio', {name: 'Light'}).click();
  assert.doesNotMatch((await html.getAttribute('class')) ?? '', /\bdark\b/);
  await page.reload();
  await page.locator('main h1').first().waitFor();
  assert.equal(await choice.getByRole('radio', {name: 'Light'}).getAttribute('aria-checked'), 'true');
  assert.deepEqual(problems, []);
  await page.close();
});

test('a table with many columns stacks its rows on a tablet, so what each is about can be read', async () => {
  for (const [route, table] of [
    ['tasks', 'Tasks'],
    ['tasks?view=updates', 'Updates'],
    ['messages', 'Messages'],
    ['inbox?view=history', 'Actions'],
  ]) {
    const {page} = await open(route, {width: 820, height: 1000});
    const shown = page.getByRole('table', {name: table});
    await shown.getByRole('row').nth(1).waitFor();
    const sizes = await shown.evaluate(element => ({
      over: element.scrollWidth - element.parentElement.clientWidth,
      // Every row's words are at least as wide as a short name; before, the columns beside them took all the room. A row
      // with nothing beside its name, such as a list's own in the tree of tasks, is as short as that name.
      names: [...element.querySelectorAll('tbody tr:has(td + td:not(:empty))')].map(row =>
        Math.max(...[...row.querySelectorAll('a, button, p, span')].map(item => item.getBoundingClientRect().width)),
      ),
    }));
    assert.ok(sizes.over <= 0, `${route} runs ${sizes.over} px over its card`);
    assert.ok(Math.min(...sizes.names) > 60, `${route}: ${sizes.names}`);
    await page.close();
  }
});

test('a choice with long names stays inside its window on a narrow phone', async () => {
  for (const [route, opener, choice] of [
    ['members', 'Add member', 'Who to add'],
    ['chats?view=rules', 'New rule', 'How facts are shared'],
  ]) {
    const {page} = await open(route, {width: 320, height: 700});
    await page.getByRole('button', {name: opener}).first().click();
    const options = page.getByRole('dialog').getByRole('radiogroup', {name: choice});
    await options.waitFor();
    const over = await options.evaluate(group => {
      const edge = group.getBoundingClientRect().right;
      const box = group.closest('[role=dialog]').getBoundingClientRect();
      return Math.max(edge - box.right, ...[...group.children].map(item => item.getBoundingClientRect().right - edge));
    });
    assert.ok(over <= 0, `${choice} runs ${over} px past its edge`);
    await page.close();
  }
});

test('a filter’s All is a choice like the others, and the open tab of a page leads back to its start', async () => {
  const {page, problems} = await open('messages');
  const filter = page.getByRole('radiogroup', {name: 'Direction'});
  const all = filter.getByRole('radio', {name: 'All'});
  assert.equal(await all.isChecked(), true);
  await filter.getByRole('radio', {name: 'Incoming'}).click();
  await page.waitForURL(/dir=incoming/);
  assert.equal(await all.isChecked(), false);
  await all.click();
  await page.waitForURL(url => !url.hash.includes('dir='));
  assert.equal(await all.isChecked(), true);
  await page.goto(origin + '/#messages?view=import&job=11111111-1111-4111-8111-111111111111');
  await page.getByRole('tab', {name: /^Import/}).click();
  await page.waitForURL(url => url.hash === '#messages?view=import');
  // An open chat has no page tabs over it: its path leads back.
  await page.goto(origin + '/#chats?chat=-10042');
  await above(page).getByRole('link', {name: 'All chats'}).click();
  await page.waitForURL(url => url.hash === '#chats');
  await page.getByRole('table', {name: 'Chats'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a question longer than the screen scrolls, with its answer in view', async () => {
  const {page} = await open('settings?view=privacy', {width: 320, height: 180});
  await page.getByRole('button', {name: 'Sign out everywhere else'}).click();
  const question = page.getByRole('alertdialog');
  await question.getByRole('button', {name: 'Cancel'}).waitFor();
  await page.waitForFunction(() => {
    const box = document.querySelector('[role=alertdialog]').getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight;
  });
  const box = await question.getByRole('button', {name: 'Cancel'}).boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 180, JSON.stringify(box));
  await question.getByRole('button', {name: 'Cancel'}).click();
  await question.waitFor({state: 'detached'});
  await page.close();
});

test('the folded menu reaches its last page on a short screen', async () => {
  const {page} = await open('home', {width: 1366, height: 560});
  await page.getByRole('button', {name: 'Collapse navigation'}).click();
  const settings = page.getByRole('navigation', {name: 'Main'}).getByRole('link', {name: 'Settings'});
  await page.getByRole('navigation', {name: 'Main'}).getByRole('link', {name: 'Inbox'}).hover();
  await page.mouse.wheel(0, 600);
  await page.waitForFunction(
    element => element.getBoundingClientRect().bottom <= innerHeight,
    await settings.elementHandle(),
  );
  await settings.click();
  await page.waitForURL(/#settings/);
  await page.close();
});

test('on a phone a search from the menu lands on the setting, and the bar says what waits to be saved', async () => {
  const {page, problems} = await open('home', {width: 390, height: 844});
  await page.getByRole('button', {name: 'Open navigation'}).click();
  await page
    .getByRole('dialog')
    .getByRole('button', {name: /Search/})
    .click();
  await page.keyboard.type('quiet hours');
  await page
    .getByRole('option', {name: /Quiet hours/})
    .first()
    .waitFor();
  await page.keyboard.press('Enter');
  const quiet = page.getByRole('switch', {name: 'Quiet hours'});
  await quiet.waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'quiet-hours');
  assert.equal(await page.getByRole('dialog').count(), 0, 'the menu is closed');
  await quiet.click();
  const bar = page.getByRole('region', {name: 'Save changes'});
  const words = bar.getByText('1 unsaved change', {exact: true});
  await words.waitFor();
  const whole = element => element.scrollWidth <= element.clientWidth;
  assert.equal(await words.evaluate(whole), true, 'its words are not cut');
  // The two times go under what they are for, not beside it.
  const row = page.locator('[data-setting-row]').filter({has: quiet});
  const [text, times] = await row.evaluate(element => [...element.children].map(item => item.getBoundingClientRect()));
  assert.ok(text.width > 280 && times.top >= text.bottom, JSON.stringify([text, times]));
  await bar.getByRole('button', {name: 'Discard'}).click();
  await words.waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
});

test('the search opens from the phone header', async () => {
  const {page, problems} = await open('home', {width: 390, height: 844});
  await page.getByRole('main').getByRole('button', {name: 'Search'}).click();
  await page.getByRole('combobox', {name: 'Search the dashboard'}).fill('quiet');
  await results(page, 'Settings')
    .getByRole('option', {name: /Quiet hours/})
    .click();
  await page.waitForFunction(() => document.activeElement?.id === 'quiet-hours');
  assert.match(page.url(), /#settings\?view=telegram&tab=activity$/);
  assert.deepEqual(problems, []);
  await page.close();
});

/**
 * The look of the two phone apps: light unless this phone chose otherwise, whatever Telegram's theme and the device's.
 * The page also tells Telegram which colours to draw around it; the test stands in for Telegram and records them.
 */
const darkTelegram = '&tgWebAppThemeParams=' + encodeURIComponent(JSON.stringify({bg_color: '#17212b'}));
const lightTelegram = '&tgWebAppThemeParams=' + encodeURIComponent(JSON.stringify({bg_color: '#ffffff'}));
async function openPhone(address) {
  const page = await browser.newPage({viewport: {width: 390, height: 844}, colorScheme: 'dark'});
  const problems = [];
  page.on('pageerror', error => problems.push('page error: ' + error.message));
  page.on('console', message => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text()))
      problems.push('console: ' + message.text());
  });
  await page.addInitScript(() => {
    window.__telegram = [];
    window.TelegramWebviewProxy = {postEvent: (type, data) => window.__telegram.push(type + ' ' + data)};
  });
  await page.goto(origin + address);
  return {page, problems};
}
const isDark = page => page.evaluate(() => document.documentElement.classList.contains('dark'));
const lastColours = page =>
  page.evaluate(() =>
    ['header', 'background', 'bottom_bar'].map(
      part =>
        window.__telegram
          .filter(event => event.startsWith(`web_app_set_${part}_color `))
          .pop()
          ?.split(' ')[1],
    ),
  );

test('the mini app is light by default, and keeps the look chosen on this phone', async () => {
  const {page, problems} = await openPhone('/mini/#tgWebAppData=preview-launch' + darkTelegram);
  // Light even while signed out, with Telegram and the device both dark.
  await page.locator('#mini-password').fill('preview-password');
  assert.equal(await isDark(page), false);
  await page.getByRole('button', {name: 'Sign in'}).click();
  const more = page.getByRole('navigation', {name: 'Main'}).getByRole('link', {name: 'More'});
  await more.click();
  const look = page.getByRole('radiogroup', {name: 'Look'});
  assert.equal(await look.getByRole('radio', {name: 'Light'}).getAttribute('aria-checked'), 'true');
  assert.deepEqual(await lastColours(page), ['{"color":"#ffffff"}', '{"color":"#ffffff"}', '{"color":"#ffffff"}']);
  await look.getByRole('radio', {name: 'Dark'}).click();
  assert.equal(await isDark(page), true);
  assert.deepEqual(await lastColours(page), ['{"color":"#0a0a0a"}', '{"color":"#0a0a0a"}', '{"color":"#0a0a0a"}']);
  // The choice is kept on this phone.
  await page.reload();
  await look.getByRole('radio', {name: 'Dark'}).waitFor();
  assert.equal(await isDark(page), true);
  assert.equal(await look.getByRole('radio', {name: 'Dark'}).getAttribute('aria-checked'), 'true');
  // Match Telegram follows the theme Telegram opened the app with.
  await look.getByRole('radio', {name: 'Match Telegram'}).click();
  assert.equal(await isDark(page), true);
  await page.goto('about:blank');
  await page.goto(origin + '/mini/#tgWebAppData=preview-launch' + lightTelegram);
  await more.click();
  await look.getByRole('radio', {name: 'Match Telegram'}).waitFor();
  assert.equal(await isDark(page), false);
  await look.getByRole('radio', {name: 'Light'}).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('nocheh.mini-look')), 'light');
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app is light by default, and keeps the look chosen on this phone', async () => {
  await resetMembers();
  const launch = '/m/#tgWebAppData=' + encodeURIComponent(memberLaunch(201));
  const {page, problems} = await openPhone(launch + darkTelegram);
  await page.getByRole('heading', {name: 'To-do list', level: 1}).waitFor();
  assert.equal(await isDark(page), false);
  // Telegram's bars take the members' app's own page colour (ADR-0454).
  assert.deepEqual(await lastColours(page), ['{"color":"#ffffff"}', '{"color":"#ffffff"}', '{"color":"#ffffff"}']);
  await memberGo(page, 'Settings');
  const look = page.getByRole('radiogroup', {name: 'Look'});
  assert.equal(await look.getByRole('radio', {name: 'Light'}).getAttribute('aria-checked'), 'true');
  // Match Telegram follows the theme this launch came with.
  await look.getByRole('radio', {name: 'Match Telegram'}).click();
  assert.equal(await isDark(page), true);
  await look.getByRole('radio', {name: 'Light'}).click();
  assert.equal(await isDark(page), false);
  await look.getByRole('radio', {name: 'Dark'}).click();
  assert.equal(await isDark(page), true);
  assert.deepEqual(await lastColours(page), ['{"color":"#0a0a0a"}', '{"color":"#0a0a0a"}', '{"color":"#0a0a0a"}']);
  // The choice is kept on this phone, beside the project last opened, in the page's own key.
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nocheh.member-ui')).look), 'dark');
  await page.goto('about:blank');
  await page.goto(origin + launch + lightTelegram);
  await page.getByRole('heading', {name: 'To-do list', level: 1}).waitFor();
  assert.equal(await isDark(page), true);
  assert.deepEqual(problems, []);
  await page.close();
});

/** The owner's mini app, signed in on a phone-sized page. It opens on Tasks. */
async function openMini() {
  const {page, problems} = await openPhone('/mini/#tgWebAppData=preview-launch' + lightTelegram);
  await page.locator('#mini-password').fill('preview-password');
  await page.getByRole('button', {name: 'Sign in'}).click();
  const nav = page.getByRole('navigation', {name: 'Main'});
  await nav.waitFor();
  return {page, problems, nav};
}

test('the mini app opens on Tasks: one list picker, short rows, a tick to finish and an add box that needs only a title', async () => {
  const {page, problems, nav} = await openMini();
  assert.deepEqual(await nav.getByRole('link').allInnerTexts(), ['Tasks', 'Inbox', 'Schedules', 'More']);
  assert.equal(await nav.getByRole('link', {name: 'Tasks'}).getAttribute('aria-current'), 'page');
  const show = page.getByRole('radiogroup', {name: 'Show'});
  assert.deepEqual(
    (await show.getByRole('radio').allInnerTexts()).map(text => text.replace(/\s*\d+$/, '')),
    ['Open', 'Today', 'Upcoming', 'Done'],
  );
  // One picker chooses the list; the add form, the second row of chips and the table switch are gone.
  await page.getByRole('button', {name: /Change list$/}).click();
  const lists = page.getByRole('dialog', {name: 'Show tasks from'}).getByRole('radiogroup', {name: 'List'});
  assert.equal(await lists.getByRole('radio', {name: /^All lists/}).getAttribute('aria-checked'), 'true');
  await lists.getByRole('radio', {name: /^Personal/}).click();
  await page.getByRole('button', {name: 'List: Personal. Change list'}).waitFor();
  assert.match(page.url(), /#tasks\?list=personal$/);

  // Adding needs only a title; the box stays open for the next one.
  const title = 'Phone task ' + Date.now();
  await page.getByRole('button', {name: /^Add a task/}).click();
  const add = page.getByRole('dialog', {name: 'New task'});
  assert.equal(await add.getByRole('button', {name: 'Add', exact: true}).isDisabled(), true);
  await add.getByRole('textbox', {name: 'Task', exact: true}).fill(title);
  await add.getByRole('button', {name: 'Add', exact: true}).click();
  await page.getByText('Added to Personal.').waitFor();
  assert.equal(await add.getByRole('textbox', {name: 'Task', exact: true}).inputValue(), '');
  await escape(page);
  const row = page.getByRole('listitem').filter({hasText: title});
  await row.waitFor();

  // The task opens as its own page: a tap on a status changes it.
  await row.getByRole('button', {name: new RegExp('^' + title)}).click();
  const task = page.getByRole('dialog', {name: title});
  const status = task.getByRole('radiogroup', {name: 'Status'});
  await status.getByRole('radio', {name: 'In progress'}).click();
  await page.getByText('Moved to In progress.').waitFor();
  await status.getByRole('radio', {name: 'In progress', checked: true}).waitFor();
  // Every other field is one tap away, in the dashboard's own form.
  await task.getByRole('button', {name: 'All fields'}).click();
  await page.getByRole('dialog', {name: 'Task', exact: true}).getByLabel('Repeat').waitFor();
  await escape(page);
  await task.getByRole('button', {name: 'Back'}).click();
  await row.getByText('In progress').waitFor();

  // The tick finishes it; Done lists it and the tick there reopens it.
  await row.getByRole('checkbox', {name: `Mark “${title}” done`}).click();
  await page.getByText('Task done.').waitFor();
  await row.waitFor({state: 'detached'});
  await show.getByRole('radio', {name: /^Done/}).click();
  await row.getByRole('checkbox', {name: `Reopen “${title}”`}).click();
  await page.getByText('Task reopened.').waitFor();
  await show.getByRole('radio', {name: /^Open/}).click();
  await row.waitFor();

  // The same sheet lists each project's groups under it, by name. A group says which project holds it, a step back up.
  await page.getByRole('button', {name: /Change list$/}).click();
  await lists.getByRole('radio', {name: 'Aurora planning'}).click();
  await page.getByRole('button', {name: 'List: Aurora planning. Change list'}).waitFor();
  assert.match(page.url(), /#tasks\?list=8{64}&group=-10042$/);
  await page.getByRole('listitem').filter({hasText: 'Label the seed trays'}).waitFor();
  await row.waitFor({state: 'detached'});
  // A task added here is about this group.
  const sign = 'Phone sign ' + Date.now();
  await page.getByRole('button', {name: /^Add a task/}).click();
  await add.getByRole('textbox', {name: 'Task', exact: true}).fill(sign);
  await add.getByRole('button', {name: 'Add', exact: true}).click();
  await page.getByText('Added to Aurora planning.').waitFor();
  await escape(page);
  await page
    .getByRole('listitem')
    .filter({hasText: sign})
    .getByRole('button', {name: new RegExp('^' + sign)})
    .click();
  const steps = page
    .getByRole('dialog', {name: sign})
    .getByRole('navigation', {name: 'Where this is'})
    .getByRole('link');
  await steps.nth(1).waitFor();
  assert.deepEqual(await steps.allInnerTexts(), ['Studio launch', 'Aurora planning']);
  await steps.first().click();
  await page.getByRole('button', {name: 'List: Studio launch. Change list'}).waitFor();
  // It stands under its group there, and the group's name leads back to it.
  const group = page.getByRole('region', {name: 'Aurora planning', exact: true});
  await group.getByRole('listitem').filter({hasText: sign}).waitFor();
  await group.getByRole('link', {name: 'Aurora planning'}).click();
  await page.getByRole('button', {name: 'List: Aurora planning. Change list'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('a task in the mini app shows its chat, a long one from how it began, and opens a message in Telegram', async () => {
  const {page, problems} = await openMini();
  await page
    .getByRole('listitem')
    .filter({hasText: 'Label the seed trays'})
    .getByRole('button', {name: /^Label the seed trays/})
    .click();
  const task = page.getByRole('dialog', {name: 'Label the seed trays'});
  const messages = task.getByRole('list', {name: 'Messages'}).locator(':scope > li');
  // The message it began with, the line that says what is left out, and the last six.
  await settles(messages, 8);
  await messages.first().getByText('The seed trays have no labels, who can write them?').waitFor();
  await messages.nth(1).getByText('4 messages are left out here').waitFor();
  await messages.nth(1).getByRole('button', {name: 'Show 17 more messages'}).click();
  await settles(messages, 25);
  await messages.nth(1).getByText('4 messages are left out here').waitFor();
  // The app stays open under the chat that Telegram opens.
  await messages.first().getByRole('link', {name: 'Open in Telegram'}).click();
  assert.deepEqual(
    await page.evaluate(() => window.__telegram.filter(event => event.startsWith('web_app_open_tg_link '))),
    [
      'web_app_open_tg_link ' +
        JSON.stringify({
          path_full: await messages
            .first()
            .getByRole('link', {name: 'Open in Telegram'})
            .evaluate(link => new URL(link.href).pathname),
        }),
    ],
  );
  await task.waitFor();
  // A phone can't save a file from inside Telegram, so none is offered.
  assert.equal(await task.getByRole('button', {name: /^Download/}).count(), 0);
  assert.deepEqual(problems, []);
  await page.close();
});

test('the mini app shows the same open tasks as a list by place or as a board by stage, and moves, tracks and stops', async () => {
  const {page, problems, nav} = await openMini();
  const view = page.getByRole('radiogroup', {name: 'View'});
  const row = (within, text) => within.getByRole('listitem').filter({hasText: text});
  // The list: each project with its groups inside it. A task about no group stands right under the project.
  const studio = page.getByRole('region', {name: 'Studio launch', exact: true});
  const group = studio.getByRole('region', {name: 'Aurora planning'});
  await row(group, 'Label the seed trays').waitFor();
  await row(studio, 'Check the booking page works').waitFor();
  assert.equal(await row(group, 'Check the booking page works').count(), 0);
  await row(page.getByRole('region', {name: 'Personal', exact: true}), 'Pay the rent').waitFor();

  // Tracking is one tap in a tree of projects, their groups and the topics nothing tracks yet.
  await page.getByRole('button', {name: /^Add a task/}).click();
  await page.getByRole('dialog', {name: 'New task'}).getByRole('button', {name: 'Track a topic instead'}).click();
  const track = page.getByRole('dialog', {name: 'Track a topic'});
  await track
    .getByRole('region', {name: 'Studio launch'})
    .getByRole('button', {name: 'Track Iceland planning'})
    .click();
  await page.getByText('Iceland planning is tracked.').waitFor();
  await track.getByRole('button', {name: 'Track Iceland planning'}).waitFor({state: 'detached'});
  await track.getByRole('button', {name: 'Close'}).click();
  // It is one more task of its group, and the others stay.
  const tracked = page.getByRole('listitem').filter({hasText: 'tracked topic'}).filter({hasText: 'Iceland planning'});
  await row(group, 'tracked topic').waitFor();
  await row(group, 'Label the seed trays').waitFor();

  // The board: the same tasks, a card for each stage, and each line says where it is.
  const lines = async () =>
    (await page.getByRole('main').getByRole('listitem').getByRole('button', {name: /./}).allInnerTexts())
      .map(text => text.split('\n')[0])
      .filter(Boolean)
      .sort();
  const listed = await lines();
  await view.getByRole('radio', {name: 'Board'}).click();
  assert.match(page.url(), /#tasks\?view=board$/);
  const todo = page.getByRole('region', {name: 'To do', exact: true});
  const doing = page.getByRole('region', {name: 'In progress', exact: true});
  await row(todo, 'Label the seed trays').getByText('Aurora planning').waitFor();
  assert.deepEqual(await lines(), listed);
  // Everything on the board is open, so the numbers that choose what shows are the list's.
  assert.equal(await page.getByRole('radiogroup', {name: 'Show'}).count(), 0);
  // The handle of a line, tapped, offers the other stages.
  await row(todo, 'tracked topic').getByRole('button', {name: 'Move “Iceland planning”'}).click();
  const stage = page.getByRole('dialog', {name: 'Move “Iceland planning”'});
  await stage.getByRole('radio', {name: 'In progress'}).click();
  await page.getByText('Moved to In progress.').waitFor();
  await row(doing, 'tracked topic').waitFor();

  // One project's board, and the same place as a list. Back from another page Tasks is as it was left.
  await page.getByRole('button', {name: /Change list$/}).click();
  await page
    .getByRole('dialog', {name: 'Show tasks from'})
    .getByRole('radio', {name: /^Studio launch/})
    .click();
  await row(todo, 'Pay the rent').waitFor({state: 'detached'});
  await nav.getByRole('link', {name: /^Inbox/}).click();
  await page.getByRole('heading', {name: 'Inbox', level: 1}).waitFor();
  await nav.getByRole('link', {name: 'Tasks'}).click();
  await row(doing, 'tracked topic').waitFor();
  assert.match(page.url(), /#tasks\?view=board&list=8{64}$/);
  // The line is an ordinary task: it opens with its history, and a step above it shows that place on the board.
  await row(doing, 'tracked topic')
    .getByRole('button', {name: /^Iceland planning/})
    .click();
  const task = page.getByRole('dialog', {name: 'Iceland planning', exact: true});
  await task.getByText('Status: To do → In progress').waitFor();
  await task.getByRole('navigation', {name: 'Where this is'}).getByRole('link', {name: 'Aurora planning'}).click();
  await page.getByRole('button', {name: 'List: Aurora planning. Change list'}).waitFor();
  assert.match(page.url(), /#tasks\?view=board&list=8{64}&group=-10042$/);

  // Stopping keeps the task and only takes the mark away.
  await row(doing, 'tracked topic')
    .getByRole('button', {name: /^Move /})
    .click();
  await stage.getByRole('button', {name: 'Stop tracking'}).click();
  await page.getByText('“Iceland planning” is no longer tracked. Its task stays in its list.').waitFor();
  await tracked.waitFor({state: 'detached'});
  await row(doing, 'Iceland planning')
    .first()
    .getByRole('button', {name: /^Move /})
    .click();
  await stage.getByRole('radio', {name: 'In progress', checked: true}).waitFor();
  assert.equal(await stage.getByRole('button', {name: /^Stop tracking/}).count(), 0);
  await escape(page);
  await view.getByRole('radio', {name: 'List'}).click();
  assert.match(page.url(), /#tasks\?list=8{64}&group=-10042$/);
  // Tasks tapped while it shows goes back to every list.
  await nav.getByRole('link', {name: 'Tasks'}).click();
  await page.getByRole('button', {name: 'List: All lists. Change list'}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

/** Three tasks of your own under a tag of their own: One, Two and Three. */
async function threeTasks(tag) {
  const {page} = await open('tasks');
  const post = (path, body) =>
    page.evaluate(
      async ([path, body]) => {
        const headers = {'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? '', 'Content-Type': 'application/json'};
        const answer = await fetch('/api/nocheh' + path, {
          method: 'POST',
          headers,
          body: JSON.stringify({...body, operation_id: crypto.randomUUID()}),
        });
        if (!answer.ok) throw Error(await answer.text());
        return answer.json();
      },
      [path, body],
    );
  const ids = {};
  for (const name of ['One', 'Two', 'Three'])
    ids[name] = (await post('/tasks', {title: `${name} of ${tag}`, scope: 'personal', tags: [tag]})).id;
  /** Changes one of them from another page than the one a test looks at. */
  const change = async (name, body) => {
    const {revision} = await page.evaluate(
      async id =>
        (await fetch('/api/nocheh/tasks/' + id, {headers: {'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''}})).json(),
      ids[name],
    );
    await post('/tasks/' + ids[name], {expected_revision: revision, ...body});
  };
  /** Puts them in the trash, so no other test finds them. */
  const away = async () => {
    await page.reload();
    for (const name of Object.keys(ids)) await change(name, {trashed: true});
    await page.close();
  };
  return {ids, away, change, names: (...some) => some.map(name => `${name} of ${tag}`)};
}
/** What each change of a task asked the server for. */
function changesOf(page) {
  const sent = [];
  page.on('request', request => {
    if (request.method() !== 'POST' || !/\/api\/nocheh\/tasks\/[a-f0-9]{64}$/.test(request.url())) return;
    const {operation_id, expected_revision, ...change} = request.postDataJSON();
    sent.push(change);
  });
  return sent;
}

test('on the phone a task is dragged to its place in its list or into another stage, and its handle offers that too', async () => {
  const {ids, away, names} = await threeTasks('phone drag');
  const {page, problems} = await openMini();
  const sent = changesOf(page);
  await page.evaluate(() => (location.hash = '#tasks?view=board&list=personal&tag=phone+drag'));
  const card = name => page.getByRole('region', {name, exact: true});
  const line = name => page.getByRole('listitem').filter({hasText: `${name} of phone drag`});
  await reads(card('To do'), names('One', 'Two', 'Three'));
  // Up in its stage. The order is the list's, and holds when the page opens again.
  await dragLine(page, 'Three of phone drag', line('One'));
  await reads(card('To do'), names('Three', 'One', 'Two'));
  // Into an empty stage, then into one with a task: its stage and its place there in one change.
  await card('In progress').getByText('Drag a task here').waitFor();
  await dragLine(page, 'One of phone drag', card('In progress'));
  await page.getByText('Moved to In progress.').waitFor();
  await reads(card('In progress'), names('One'));
  await dragLine(page, 'Two of phone drag', line('One'));
  await reads(card('In progress'), names('Two', 'One'));
  assert.deepEqual(sent, [{place: {before: ids.One}}, {status: 'doing'}, {status: 'doing', place: {before: ids.One}}]);
  await page.reload();
  await reads(card('To do'), names('Three'));
  await reads(card('In progress'), names('Two', 'One'));
  // Escape gives a drag up, and nothing of it stays on the page.
  await dragLine(page, 'Two of phone drag', card('Done'), {drop: false});
  assert.equal(await page.locator('body > [inert]').count(), 1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await page.locator('body > [inert]').count(), 0);
  await reads(card('In progress'), names('Two', 'One'));
  assert.equal(await page.getByRole('dialog').count(), 0, 'the end of a drag is no tap');
  // So does a mouse that comes back with its button up: the page did not see it let go.
  await dragLine(page, 'Two of phone drag', card('Done'), {drop: false});
  assert.equal(await page.locator('body > [inert]').count(), 1);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove', {pointerId: 1, buttons: 0})));
  assert.equal(await page.locator('body > [inert]').count(), 0);
  await page.mouse.up();
  await reads(card('In progress'), names('Two', 'One'));
  // The same without dragging: a tap on the handle, or the arrow keys on it.
  await page.getByRole('button', {name: 'Move “Two of phone drag”'}).click();
  await page
    .getByRole('dialog', {name: 'Move “Two of phone drag”'})
    .getByRole('button', {name: 'To the bottom'})
    .click();
  await reads(card('In progress'), names('One', 'Two'));
  await page.getByRole('button', {name: 'Move “Two of phone drag”'}).press('ArrowUp');
  await reads(card('In progress'), names('Two', 'One'));
  // The list shows that order too, and changes it.
  await page.getByRole('radio', {name: 'List'}).click();
  await card('In progress').waitFor({state: 'detached'});
  const main = page.getByRole('main');
  await reads(main, names('Three', 'Two', 'One'));
  await dragLine(page, 'One of phone drag', line('Three'));
  await reads(main, names('One', 'Three', 'Two'));

  // With every list shown, each list's name stands over its tasks, and a task stays among those of its list.
  await page.route(/\/api\/nocheh\/tasks\?/, async route => {
    const response = await route.fetch();
    const json = await response.json();
    const stages = json.settings.statuses.filter(status => status.id !== 'waiting');
    json.settings.project_statuses = {['9'.repeat(64)]: stages};
    await route.fulfill({response, json});
  });
  await page.evaluate(() => (location.hash = '#tasks?view=board'));
  const todo = card('To do');
  await todo.getByRole('link', {name: 'Garden redesign'}).waitFor();
  const before = sent.length;
  const supplier = 'Send the garden supplier the measurements';
  await dragLine(page, supplier, todo.getByRole('link', {name: 'Personal'}));
  // Finished by dragging: it leaves the board.
  await dragLine(page, 'Three of phone drag', card('Done'));
  await page.getByText('Moved to Done.').waitFor();
  await line('Three').waitFor({state: 'detached'});
  // Garden redesign has no Waiting stage here: over that card its task goes back, not on into Done below it.
  await page.evaluate(() => (location.hash = '#tasks?view=board&tag=Suppliers'));
  await todo.getByRole('link', {name: 'Personal'}).waitFor({state: 'detached'});
  await dragLine(page, supplier, card('In progress'));
  await page.getByText('Moved to In progress.').waitFor();
  await dragLine(page, supplier, card('Waiting'), {part: 0.8});
  await reads(card('In progress'), [supplier]);
  await page.getByRole('button', {name: `Move “${supplier}”`}).click();
  await page.getByRole('dialog').getByRole('radio', {name: 'To do'}).click();
  await page.getByText('Moved to To do.').waitFor();
  assert.deepEqual(sent.slice(before), [{status: 'done'}, {status: 'doing'}, {status: 'todo'}]);
  assert.deepEqual(problems, []);
  await page.unrouteAll({behavior: 'wait'});
  await page.close();
  await away();
});

test('moves made while an earlier one is still being saved all hold, and one beside a task that is gone reads the list again', async () => {
  const {ids, away, change, names} = await threeTasks('slow drag');
  const {page, problems} = await openMini();
  const sent = changesOf(page);
  await page.evaluate(() => (location.hash = '#tasks?view=board&list=personal&tag=slow+drag'));
  const card = name => page.getByRole('region', {name, exact: true});
  const line = name => page.getByRole('listitem').filter({hasText: `${name} of slow drag`});
  await reads(card('To do'), names('One', 'Two', 'Three'));
  // The first move takes its time; the page shows all three at once, and the server gets one after another.
  let go;
  const held = new Promise(done => (go = done));
  await page.route(
    url => url.pathname.endsWith('/tasks/' + ids.Three),
    async route => (await held, route.continue()),
    {times: 1},
  );
  await dragLine(page, 'Three of slow drag', card('In progress'));
  await dragLine(page, 'Two of slow drag', line('Three'));
  await dragLine(page, 'Three of slow drag', line('Two'));
  await reads(card('In progress'), names('Three', 'Two'));
  assert.deepEqual(sent, [{status: 'doing'}]);
  go();
  await page.getByText('Moved to In progress.').first().waitFor();
  for (let tries = 0; tries < 50 && sent.length < 3; tries++) await page.waitForTimeout(100);
  await page.waitForLoadState('networkidle');
  await page.reload();
  await reads(card('In progress'), names('Three', 'Two'));
  assert.deepEqual(sent.slice(1), [{status: 'doing', place: {before: ids.Three}}, {place: {before: ids.Two}}]);

  // A list asked for before a move was saved lacks that move, so it is not shown. Nor does a move that was saved look
  // undone where reading the list again fails.
  const reading = [];
  let holding = true;
  await page.route(
    url => url.pathname.endsWith('/api/nocheh/tasks'),
    async route => {
      if (!holding) return route.continue();
      const response = await route.fetch();
      const answer = await new Promise(done => reading.push(done));
      await (answer ? route.fulfill({response}) : route.abort());
    },
  );
  const asks = async count => {
    for (let tries = 0; tries < 50 && reading.length < count; tries++) await page.waitForTimeout(100);
    assert.equal(reading.length, count);
  };
  await dragLine(page, 'Two of slow drag', line('Three'));
  await asks(1);
  const second = page.waitForResponse(answer => answer.request().method() === 'POST');
  await dragLine(page, 'Three of slow drag', line('Two'));
  await (await second).finished();
  reading[0](true);
  await asks(2);
  await reads(card('In progress'), names('Three', 'Two'));
  reading[1](false);
  await page.waitForLoadState('networkidle');
  await reads(card('In progress'), names('Three', 'Two'));

  // Someone finished One since the page was read. Of two quick moves only the one beside it is taken back, also where
  // reading the list again fails.
  await change('One', {state: 'done'});
  let later;
  const waits = new Promise(done => (later = done));
  await page.route(
    url => url.pathname.endsWith('/tasks/' + ids.Two),
    async route => (await waits, route.continue()),
    {times: 1},
  );
  await dragLine(page, 'Two of slow drag', card('Waiting'));
  await dragLine(page, 'Three of slow drag', line('One'));
  await reads(card('In progress'), []);
  later();
  await page.getByText('This list changed in the meantime. Here is the latest.').waitFor();
  await asks(3);
  const kept = async () => {
    await reads(card('In progress'), names('Three'));
    await reads(card('Waiting'), names('Two'));
  };
  await kept();
  reading[2](false);
  await page.waitForLoadState('networkidle');
  await kept();
  holding = false;
  await dragLine(page, 'Three of slow drag', line('One'));
  await line('One').waitFor({state: 'detached'});
  await kept();

  // A task can be finished right after its stage changed, before the list was read again.
  await page.getByRole('radio', {name: 'List'}).click();
  await card('In progress').waitFor({state: 'detached'});
  await line('Two').waitFor();
  holding = true;
  await page.getByRole('button', {name: 'Move “Two of slow drag”'}).click();
  await page.getByRole('dialog').getByRole('radio', {name: 'In progress'}).click();
  await asks(4);
  await page.getByRole('checkbox', {name: 'Mark “Two of slow drag” done'}).click();
  await page.getByText('Task done.').waitFor();
  holding = false;
  reading[3](true);
  await line('Two').waitFor({state: 'detached'});
  assert.deepEqual(
    problems.filter(text => !/400|ERR_FAILED/.test(text)),
    [],
  );
  await page.unrouteAll({behavior: 'wait'});
  await page.close();
  await away();
});

test('the open tasks and the board of the Tasks page show and change the order of a list', async () => {
  const {ids, away, names} = await threeTasks('desk drag');
  const {page, problems} = await open('tasks?list=personal&tag=desk+drag');
  const sent = changesOf(page);
  const tree = page.getByRole('table', {name: 'Tasks'});
  const row = name => tree.getByRole('row').filter({hasText: `${name} of desk drag`});
  await reads(tree, names('One', 'Two', 'Three'));
  await dragLine(page, 'Three of desk drag', row('Two'));
  await reads(tree, names('One', 'Three', 'Two'));
  await page.getByRole('button', {name: 'Move “One of desk drag”'}).press('ArrowDown');
  await reads(tree, names('Three', 'One', 'Two'));
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Move “One of desk drag”',
    'the handle keeps the focus, to go on with',
  );
  // The board's columns stand in that order, and dropping a card changes it.
  await page.getByRole('tab', {name: 'Board'}).click();
  const cards = name => page.getByLabel('Board').getByRole('list', {name: `${name} tasks`});
  const titles = async name =>
    (await cards(name).getByRole('listitem').allInnerTexts()).map(text => text.trim().split('\n')[0]);
  await cards('To do').getByRole('listitem').nth(2).waitFor();
  assert.deepEqual(await titles('To do'), names('Three', 'One', 'Two'));
  await cards('To do').getByRole('listitem').nth(2).dragTo(cards('To do').getByRole('listitem').nth(0));
  await settles(cards('To do').getByRole('listitem').first().getByText('Two of desk drag'), 1);
  await cards('To do').getByRole('listitem').nth(2).dragTo(cards('Waiting'));
  await cards('Waiting').getByText('One of desk drag').waitFor();
  await cards('To do').getByRole('listitem').nth(1).dragTo(cards('Waiting').getByRole('listitem').first());
  await settles(cards('Waiting').getByRole('listitem'), 2);
  assert.deepEqual(await titles('Waiting'), names('Three', 'One'));
  assert.deepEqual(sent, [
    {place: {before: ids.Two}},
    {place: {before: ids.Two}},
    {place: {before: ids.Three}},
    {status: 'waiting'},
    {status: 'waiting', place: {before: ids.One}},
  ]);
  await page.reload();
  await settles(cards('Waiting').getByRole('listitem'), 2);
  assert.deepEqual(await titles('Waiting'), names('Three', 'One'));
  // What a search finds stands in no order to change.
  await page.getByRole('tab', {name: /^Open/}).click();
  await page.getByRole('searchbox', {name: 'Search tasks'}).fill('desk drag');
  await page
    .getByRole('button', {name: /^Move “/})
    .first()
    .waitFor({state: 'detached'});
  assert.deepEqual(problems, []);
  await page.close();
  await away();
});

test('the mini app folds the tasks of archived projects away, names a project’s own stage and waits for the names of groups', async () => {
  const {page, problems} = await openMini();
  const [studio, garden] = ['8'.repeat(64), '9'.repeat(64)];
  // Studio launch is archived here, and Garden redesign calls the stage of its one task something else.
  await page.route(/\/api\/nocheh\/tasks\?/, async route => {
    const response = await route.fetch();
    const json = await response.json();
    for (const scope of json.scopes ?? []) if (scope.id === studio) scope.state = 'archived';
    const stages = json.settings.statuses.map(status => ({...status, name: 'Garden: ' + status.name}));
    json.settings.project_statuses = {[garden]: stages};
    await route.fulfill({response, json});
  });
  let answer = () => {};
  const held = new Promise(resolve => (answer = resolve));
  await page.route(/\/api\/nocheh\/conversations\?/, async route => {
    await held;
    await route.continue();
  });
  await page.reload();
  const view = page.getByRole('radiogroup', {name: 'View'});
  await view.getByRole('radio', {name: 'Board'}).click();
  await page.getByText(/\d+ (is|are) open\.$/).waitFor();
  // Until the chats are here nothing is drawn under a made-up name.
  assert.equal(await page.getByRole('main').getByRole('listitem').count(), 0);
  answer();
  const row = (within, text) => within.getByRole('listitem').filter({hasText: text});
  const todo = page.getByRole('region', {name: 'To do', exact: true});
  await row(todo, 'Send the garden supplier the measurements').getByText('Garden: To do').waitFor();
  const label = row(page, 'Label the seed trays');
  assert.equal(await label.isVisible(), false, 'an archived project’s task is not among those in use');
  await page.getByRole('button', {name: /^Tasks of archived projects \(\d+\)$/}).click();
  await label.getByText('Aurora planning').waitFor();
  await view.getByRole('radio', {name: 'List'}).click();
  await page.getByRole('region', {name: 'Garden redesign', exact: true}).waitFor();
  assert.equal(await label.isVisible(), false);
  await page.getByRole('button', {name: 'Archived projects (1)'}).click();
  await label.waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the mini app keeps Health, the archive and trash, the look and signing out under More', async () => {
  const {page, problems, nav} = await openMini();
  // A task to throw away, made and trashed from its own page.
  const title = 'Phone trash ' + Date.now();
  await page.getByRole('button', {name: /^Add a task/}).click();
  await page.getByRole('dialog', {name: 'New task'}).getByRole('textbox', {name: 'Task', exact: true}).fill(title);
  await page.keyboard.press('Enter');
  await page.getByText(/^(Added to .+|Task added)\.$/).waitFor();
  await escape(page);
  const row = page.getByRole('listitem').filter({hasText: title});
  await row.getByRole('button', {name: new RegExp('^' + title)}).click();
  await page.getByRole('dialog', {name: title}).getByRole('button', {name: 'More actions'}).click();
  await page.getByRole('menuitem', {name: 'Move to trash'}).click();
  await page.getByText('Task moved to the trash.').waitFor();
  await row.waitFor({state: 'detached'});

  const more = nav.getByRole('link', {name: /^More/});
  await more.click();
  await page.getByRole('heading', {name: 'More', level: 1}).waitFor();
  assert.equal(await nav.getByRole('link', {name: 'Home'}).count(), 0);
  await page.getByRole('radiogroup', {name: 'Look'}).waitFor();
  await page.getByRole('button', {name: 'Sign out of this phone'}).waitFor();
  // Health is the dashboard's list, one tap in and one back.
  await page.getByRole('link', {name: /^Health/}).click();
  await page.getByRole('heading', {name: 'Health', level: 1}).waitFor();
  assert.equal(await more.getAttribute('aria-current'), 'page');
  await page.getByRole('link', {name: 'Back to More'}).click();
  // The backlog and the dropped, archived and deleted tasks live here, not on the Tasks page.
  await page.getByRole('link', {name: /^Backlog, archive and trash/}).click();
  await page.getByRole('heading', {name: 'Backlog, archive and trash', level: 1}).waitFor();
  assert.equal(await more.getAttribute('aria-current'), 'page');
  assert.equal(await nav.getByRole('link', {name: 'Tasks'}).getAttribute('aria-current'), null);
  const kept = page.getByRole('radiogroup', {name: 'Show'});
  assert.deepEqual(
    (await kept.getByRole('radio').allInnerTexts()).map(text => text.replace(/\s*\d+$/, '')),
    ['Backlog', 'Dropped', 'Archive', 'Trash'],
  );
  assert.equal(await page.getByRole('button', {name: /^Add a task/}).count(), 0);
  await kept.getByRole('radio', {name: /^Trash/}).click();
  await row.getByRole('button', {name: 'Restore'}).click();
  await row.waitFor({state: 'detached'});
  await page.getByRole('link', {name: 'Back to More'}).click();
  await nav.getByRole('link', {name: 'Tasks'}).click();
  await row.waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('the members’ app shows a task’s branches with their last push and merge request, and links one with a tap', async () => {
  // ADR-0400: the branches a task names, what the project’s repository last said of each, and the ones no task names yet.
  await resetMembers();
  const {page, problems, answers} = await openMember(201);
  const drawer = await memberDetails(page, 'Print the launch posters');
  const branches = drawer.getByRole('region', {name: 'Branches'});
  const named = branches.getByRole('listitem').filter({hasText: 'feature/launch-posters'});
  await named.getByRole('link', {name: 'Merge request !42'}).waitFor();
  assert.equal(
    await named.getByRole('link', {name: 'Merge request !42'}).getAttribute('href'),
    'https://gitlab.example/shop/site/-/merge_requests/42',
  );
  await named.getByText('Open', {exact: true}).waitFor();
  await named.getByText('Launch posters: print-ready files').waitFor();
  await named.getByText(/Last push .+ by Mira Chen: Set the poster bleed to 3 mm/).waitFor();
  // The branches pushed lately that no task names are one tap away; any other name can be typed.
  await branches.getByText('Pushed lately and on no task yet. Tap one to put it on this task.').waitFor();
  await branches.getByRole('button', {name: 'chore/update-fonts'}).waitFor();
  await branches.getByRole('button', {name: 'fix/seed-labels'}).click();
  await page.getByText('Saved.').first().waitFor();
  const picked = branches.getByRole('listitem').filter({hasText: 'fix/seed-labels'});
  await picked.getByText(/Last push .+ by Sam Reed: Escape label text/).waitFor();
  assert.equal(await branches.getByRole('button', {name: 'fix/seed-labels', exact: true}).count(), 0);
  assert.ok(answers.some(({body}) => body.includes('"branches":["feature/launch-posters","fix/seed-labels"]')));
  const add = branches.getByRole('button', {name: 'Add'});
  await branches.getByLabel('Branch name').fill('not a branch');
  assert.equal(await add.isDisabled(), true);
  await branches.getByLabel('Branch name').fill('spike/new-idea');
  await add.click();
  await branches
    .getByRole('listitem')
    .filter({hasText: 'spike/new-idea'})
    .getByText('Nothing pushed yet, as far as GitLab said.')
    .waitFor();
  await branches.getByRole('button', {name: 'Remove branch spike/new-idea'}).click();
  await branches.getByRole('listitem').filter({hasText: 'spike/new-idea'}).waitFor({state: 'detached'});
  await drawer.getByRole('list', {name: 'History'}).getByText('Changed branches', {exact: false}).first().waitFor();
  await page.close();
  // With read access the branches show, and nothing can be changed.
  const reader = await openMember(202);
  const seen = (await memberDetails(reader.page, 'Print the launch posters')).getByRole('region', {name: 'Branches'});
  await seen.getByText('feature/launch-posters').waitFor();
  assert.equal(await seen.getByRole('button').count(), 0);
  assert.deepEqual([...problems, ...reader.problems], []);
  await reader.page.close();
  await resetMembers();
});

test('a project’s GitLab is turned on with an address and a secret shown once, and a task then shows its branches', async () => {
  // ADR-0400: GitLab calls Nocheh on the mini app’s public address; the owner pastes the address and the secret there.
  const aurora = 'ab'.repeat(32),
    studio = '8'.repeat(64);
  const {page, problems} = await open('projects?tab=connections&service=gitlab&project=' + aurora);
  const card = page.getByRole('dialog', {name: 'GitLab for Aurora field guide'});
  // Without a saved public address there is nowhere for GitLab to call.
  await card.getByText('Not connected', {exact: true}).waitFor();
  await card.getByText('none is saved yet', {exact: false}).waitFor();
  assert.equal(await card.getByRole('button', {name: 'Turn on'}).isDisabled(), true);
  await page.close();

  // With one saved (answered here for this page only, so no setting is left changed).
  const withAddress = async hash => {
    const opened = await newPage({viewport: {width: 1440, height: 900}});
    await opened.route('**/api/nocheh/settings', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch(),
        body = await response.json();
      for (const field of body.fields)
        if (field.key === 'NOCHEH_MINI_APP_URL') field.value = 'https://mini.example/app/';
      await route.fulfill({response, json: body});
    });
    opened.on('pageerror', error => problems.push('page error: ' + error.message));
    await opened.goto(origin + '/#' + hash);
    await opened.locator('main h1').first().waitFor();
    return opened;
  };
  const post = (on, path, body) =>
    on.evaluate(
      ([path, body]) =>
        fetch('/api/nocheh' + path, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'X-Nocheh-CSRF': window.__NOCHEH_CSRF__ ?? ''},
          body: JSON.stringify(body),
        }).then(answer => answer.json()),
      [path, body],
    );
  const settings = await withAddress('projects?tab=connections&service=gitlab&project=' + aurora);
  const gitlab = settings.getByRole('dialog', {name: 'GitLab for Aurora field guide'});
  await gitlab.getByRole('button', {name: 'Turn on'}).click();
  await gitlab.getByText('Waiting for GitLab').waitFor();
  await gitlab.getByText('Copy the secret now').waitFor();
  assert.equal(
    await gitlab.getByLabel('Webhook address').innerText(),
    'https://mini.example/app/hooks/gitlab/' + aurora,
  );
  const secret = await gitlab.getByLabel('Secret', {exact: true}).innerText();
  assert.match(secret, /^[A-Za-z0-9_-]{32}$/);
  await gitlab.getByText('Tick Push events and Merge request events', {exact: false}).waitFor();
  await gitlab.getByText('None yet').waitFor();
  // Closing the panel does not lose the secret; it is there again until the page is left.
  await gitlab.getByRole('button', {name: 'Close'}).click();
  await gitlab.waitFor({state: 'detached'});
  await settings.getByRole('link', {name: 'Manage GitLab for Aurora field guide'}).click();
  await gitlab.getByText('Copy the secret now').waitFor();
  assert.equal(await gitlab.getByLabel('Secret', {exact: true}).innerText(), secret);
  // After a reload the secret is gone for good; the address stays.
  await settings.reload();
  await gitlab.getByText('Hidden. It was shown once, when it was made.').waitFor();
  assert.equal(await gitlab.getByText(secret).count(), 0);
  await gitlab.getByLabel('Webhook address').waitFor();
  // GitLab's first call shows on the card and on the Connections page, and folds the steps away.
  await post(settings, '/preview/gitlab-call', {project: aurora});
  await settings.reload();
  await gitlab.getByText('On', {exact: true}).waitFor();
  assert.equal(await gitlab.getByText('None yet').count(), 0);
  assert.equal(await gitlab.getByLabel('Webhook address').isVisible(), false);
  await gitlab.getByRole('button', {name: 'Add it to a GitLab project'}).click();
  await gitlab.getByLabel('Webhook address').waitFor();
  // A project’s code may be in several GitLab projects: the card names each one that called.
  await gitlab.getByText(/^shop\/site \(.+\), shop\/sensors \(.+\)$/).waitFor();
  // ADR-0401: the group hears of merge requests and pushes only once the owner turns each on; a turn is saved at once.
  const merges = gitlab.getByRole('switch', {name: 'Tell the group about merge requests'}),
    pushes = gitlab.getByRole('switch', {name: 'Tell the group about pushes'});
  assert.deepEqual([await merges.isChecked(), await pushes.isChecked()], [false, false]);
  await merges.click();
  await settings.getByText('Saved.').first().waitFor();
  await settings.reload();
  await gitlab.getByText('On. When a merge request of a branch is opened', {exact: false}).waitFor();
  assert.deepEqual([await merges.isChecked(), await pushes.isChecked()], [true, false]);
  await settings.goto(origin + '/#connections');
  const row = settings
    .getByRole('table', {name: 'Connections'})
    .getByRole('row')
    .filter({has: settings.getByRole('link', {name: 'Manage GitLab for Aurora field guide'})});
  await row.getByText('2 GitLab projects').first().waitFor();
  await row.getByText('On', {exact: true}).waitFor();
  // A new secret replaces the old one, and Disconnect ends it.
  await settings.goto(origin + '/#projects?tab=connections&service=gitlab&project=' + aurora);
  await gitlab.getByRole('button', {name: 'New secret'}).click();
  await settings
    .getByRole('alertdialog', {name: 'Make a new secret?'})
    .getByRole('button', {name: 'Make a new secret'})
    .click();
  await gitlab.getByText('Copy the secret now').waitFor();
  assert.notEqual(await gitlab.getByLabel('Secret', {exact: true}).innerText(), secret);
  await gitlab.getByRole('button', {name: 'Disconnect'}).click();
  await settings
    .getByRole('alertdialog', {name: 'Disconnect GitLab?'})
    .getByRole('button', {name: 'Disconnect'})
    .click();
  await gitlab.getByText('Not connected', {exact: true}).waitFor();
  await settings.close();

  // A task of a connected project offers the branches GitLab named; one tap puts one on the task.
  const tasks = await withAddress('tasks?list=' + studio);
  const made = await post(tasks, '/tasks', {
    operation_id: crypto.randomUUID(),
    title: 'Fit the greenhouse door sensor',
    scope: studio,
  });
  await post(tasks, '/tasks/code', {project: studio, on: true});
  await post(tasks, '/preview/gitlab-call', {project: studio});
  await tasks.reload();
  await tasks
    .getByRole('row')
    .filter({hasText: 'Fit the greenhouse door sensor'})
    .getByRole('button', {name: 'Edit “Fit the greenhouse door sensor”'})
    .click();
  await openMoreFields(tasks.getByRole('dialog'));
  const branches = tasks.getByRole('dialog').getByRole('region', {name: 'Branches'});
  await branches.getByText('Pushed lately and on no task yet. Tap one to put it on this task.').waitFor();
  assert.deepEqual(
    await branches
      .getByRole('button', {name: /\//})
      .allInnerTexts()
      .then(names => names.map(name => name.trim())),
    ['feature/seed-labels', 'fix/greenhouse-door', 'chore/update-fonts'],
  );
  await branches.getByRole('button', {name: 'feature/seed-labels'}).click();
  const named = branches.getByRole('list', {name: 'Branches of this task'}).getByRole('listitem');
  await named.getByRole('link', {name: 'Merge request !42'}).waitFor();
  await named.getByText('Seed tray labels').waitFor();
  await named.getByText(/3 commits by Mira Chen .+: Print the tray labels in two columns/).waitFor();
  assert.equal(await branches.getByRole('button', {name: 'feature/seed-labels', exact: true}).count(), 0);
  await tasks.getByRole('dialog').getByRole('list', {name: 'History'}).getByText('Changed branches').waitFor();
  // Unsaved edits in the form make the branches wait, so the two never mix.
  await tasks.locator('#task-panel-title').fill('Fit the door sensor');
  await branches.getByText('Save or discard your edits to change the branches.').waitFor();
  assert.equal(await branches.getByRole('button', {name: 'fix/greenhouse-door'}).isDisabled(), true);
  await tasks.locator('#task-panel-title').fill('Fit the greenhouse door sensor');
  await branches.getByRole('button', {name: 'Remove branch feature/seed-labels'}).click();
  await named.waitFor({state: 'detached'});
  // Left as it was found: the connection off and the task gone.
  await post(tasks, '/tasks/code', {project: studio, on: false});
  await post(tasks, '/tasks/' + made.id + '/delete', {});
  assert.deepEqual(problems, []);
  await tasks.close();
});

test('Facts learning turns off and on at once from Long-term memory, and Facts says when it is off (ADR-0422)', async () => {
  const {page, problems} = await open('memory?view=longterm');
  const toggle = page.getByRole('switch', {name: 'Learn Facts and People facts'});
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true', 'on by default');
  const saved = page.waitForRequest(
    request => request.method() === 'POST' && request.url().endsWith('/memory/facts-learning'),
  );
  await toggle.click();
  const body = (await saved).postDataJSON();
  assert.deepEqual([body.enabled, body.expected_revision], [false, 0]);
  await page.getByText('New messages are learned by long-term memory only.', {exact: true}).waitFor();
  await page.getByText(/^Off since .*: new messages are learned by long-term memory only\./).waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  if (process.env.NOCHEH_SCREENSHOT_DIR)
    await page
      .locator('[aria-labelledby="memory-learning-title"]')
      .screenshot({path: process.env.NOCHEH_SCREENSHOT_DIR + '/facts-learning-off.png'});
  // The list it filled stays under Facts while it holds something, and says since when it doesn't grow.
  await page.getByRole('tab', {name: 'Facts', exact: true}).click();
  await page.getByRole('radio', {name: 'Saved by Nocheh itself'}).click();
  assert.match(page.url(), /#memory\?list=saved$/);
  await page.getByText(/^Off since /).waitFor();
  const cabin = page.getByRole('row').filter({hasText: 'the rented cottage near Vík'});
  assert.equal(
    await cabin.getByRole('link', {name: 'Aurora planning'}).getAttribute('href'),
    '#chats?chat=-10042',
    'the chat it was learned in is a link to that chat',
  );
  await cabin.getByRole('button', {name: /The cabin/}).click();
  await page.getByRole('dialog').getByRole('button', {name: 'Retire'}).waitFor();
  await escape(page);
  await page.getByRole('dialog').waitFor({state: 'detached'});
  await page.getByRole('radio', {name: 'Saved by Nocheh itself', checked: true}).waitFor();
  await page.getByRole('link', {name: 'Turn it on'}).click();
  await toggle.click();
  await page.getByText('New messages are learned into Facts and People facts again.', {exact: true}).waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  assert.deepEqual(problems, []);
  await page.close();
});

test('A long-term fact can be hidden or corrected, and both come back from Hidden (ADR-0423)', async () => {
  const {page, problems} = await open('memory?view=facts');
  const facts = page.getByRole('table', {name: 'Facts', exact: true});
  const tour = 'You booked the 21:30 aurora tour for Friday.';
  const harbour = 'The aurora tour leaves from the harbour car park.';
  await facts.getByText(tour).waitFor();
  // Hide: gone from the list at once, kept under Facts › Hidden.
  const hidden = page.waitForRequest(
    request => request.method() === 'POST' && request.url().endsWith('/memory/facts/hide'),
  );
  await page.getByRole('button', {name: 'Hide: ' + tour}).click();
  assert.deepEqual((await hidden).postDataJSON().ids, ['f1'.repeat(32)]);
  await page.getByText('Hidden. Replies don’t use it. Bring it back from Facts › Hidden.', {exact: true}).waitFor();
  await facts.getByText(tour).waitFor({state: 'detached'});
  // Correct: the owner's words replace the fact; the old words are kept hidden too.
  await page.getByRole('button', {name: 'Correct: ' + harbour}).click();
  const dialog = page.getByRole('dialog', {name: 'Correct this fact'});
  const box = dialog.getByRole('textbox', {name: 'Fact'});
  assert.equal(await box.inputValue(), harbour);
  assert.equal(
    await dialog.getByRole('button', {name: 'Save correction'}).isDisabled(),
    true,
    'unchanged words save nothing',
  );
  await box.fill('The aurora tour leaves from the old harbour gate.');
  await dialog.getByRole('button', {name: 'Save correction'}).click();
  await page.getByText('Corrected. Replies use your words from now on.', {exact: true}).waitFor();
  await facts.getByText('The aurora tour leaves from the old harbour gate.').waitFor();
  await facts.getByText(harbour).waitFor({state: 'detached'});
  // Both wait beside the list with why, and Bring back returns the hidden one.
  const which = page.getByRole('radiogroup', {name: 'Which facts'});
  await which.getByRole('radio', {name: 'Hidden'}).click();
  const list = page.getByRole('table', {name: 'Hidden facts'});
  await list.getByRole('row').filter({hasText: tour}).getByText('You hid it').waitFor();
  await list.getByRole('row').filter({hasText: harbour}).getByText('You corrected it').waitFor();
  await list.getByRole('row').filter({hasText: tour}).getByRole('button', {name: 'Bring back'}).click();
  await list.getByText(tour).waitFor({state: 'detached'});
  await which.getByRole('radio', {name: 'In use'}).click();
  await facts.getByText(tour).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});

test('A person on People shows what long-term memory learned, with Hide, and says when Facts learning is off (ADR-0423)', async () => {
  const {page, problems} = await open('memory?view=people&person=' + '1'.repeat(64));
  const learned = page.getByRole('list', {name: 'Long-term facts'});
  const photo = 'Mira took photos from the ridge.';
  await learned.getByText(photo).waitFor();
  assert.deepEqual(
    (await learned.locator('li p[dir="auto"]').allTextContents()).sort(),
    ['Mira took photos from the ridge.', 'Mira wants to check the Kp forecast before the trip.'],
    'only facts about this person',
  );
  assert.equal(await page.getByText('Facts learning is off', {exact: false}).count(), 0, 'no note while it is on');
  const hidden = page.waitForRequest(
    request => request.method() === 'POST' && request.url().endsWith('/memory/facts/hide'),
  );
  await learned.getByRole('button', {name: 'Hide: ' + photo}).click();
  assert.deepEqual((await hidden).postDataJSON().ids, ['f4'.repeat(32)]);
  await learned.getByText(photo).waitFor({state: 'detached'});
  // Bring it back, so later pages see the preview as it was.
  await page.goto(origin + '/#memory?list=hidden');
  const list = page.getByRole('table', {name: 'Hidden facts'});
  await list.getByRole('row').filter({hasText: photo}).getByRole('button', {name: 'Bring back'}).click();
  await list.getByText(photo).waitFor({state: 'detached'});
  // With Facts learning off, what Nocheh saved itself is folded under what is in use, and says it no longer grows.
  await page.goto(origin + '/#memory?view=longterm');
  const toggle = page.getByRole('switch', {name: 'Learn Facts and People facts'});
  await toggle.click();
  await page.getByText('New messages are learned by long-term memory only.', {exact: true}).waitFor();
  await page.goto(origin + '/#memory?view=people&person=' + '1'.repeat(64));
  const saved = page.getByRole('button', {name: 'Saved by Nocheh itself (1 fact, 1 relationship)'});
  await saved.waitFor();
  assert.equal(await saved.getAttribute('aria-expanded'), 'false');
  await saved.click();
  await page
    .getByText('Facts learning is off, so this list doesn’t grow. Long-term memory keeps learning.', {exact: true})
    .waitFor();
  if (process.env.NOCHEH_SCREENSHOT_DIR)
    await page.getByRole('dialog').screenshot({path: process.env.NOCHEH_SCREENSHOT_DIR + '/person-long-term.png'});
  await page.goto(origin + '/#memory?view=longterm');
  await toggle.click();
  await page.getByText('New messages are learned into Facts and People facts again.', {exact: true}).waitFor();
  assert.deepEqual(problems, []);
  await page.close();
});
