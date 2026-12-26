import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const compiled = await build({
  stdin: {
    contents:
      "export * from './dashboard/lib/system-health.ts'; export * from './dashboard/lib/system-format.ts'; export * from './dashboard/lib/system-services.ts';",
    resolveDir: '.',
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const {
  issues,
  needLook,
  reason,
  reasonHeading,
  sendIssue,
  sendSummary,
  sendReason,
  sendState,
  sendWhat,
  serviceTree,
} = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));

// Storage /v1/status reaches the dashboard whole, under monitoring's archive key.
const row = (state, kind, error_code) => ({
  id: '7',
  at: '2026-01-01T00:00:00.000Z',
  channel: 'telegram',
  kind,
  state,
  error_code,
});
const monitoring = chat_sends => ({archive: {archive: {spool_failures: [], workflows: []}, chat_sends}});
const sends = (extra = {}) => ({
  window_hours: 24,
  sent: 120,
  failed: 2,
  uncertain: 1,
  not_sent: 3,
  problems: 0,
  problem_kinds: {},
  last_problem_at: null,
  latest_problems: [],
  ...extra,
});

test('files a locked-down reader could not read say why and how to read them again', () => {
  const found = issues({
    reader_problems: [
      {day: '2026-11-14', reader: 'document', label: 'Documents', failure: 'temp_full', failed: 2, ok: 0},
      {day: '2026-11-14', reader: 'voice', label: 'Voice notes', failure: 'read_only', failed: 1, ok: 3},
    ],
  });
  assert.deepEqual(found, [
    {
      tone: 'warn',
      text: 'Documents: 2 files couldn’t be read today',
      detail:
        'Hermes’s temporary space was full. Restarting Hermes empties it. The originals are kept: Make a new version on a message’s page reads one again.',
      link: '#messages',
      action: 'Messages',
    },
    {
      tone: 'warn',
      text: 'Voice notes: 1 recording couldn’t be transcribed today',
      detail:
        'Hermes’s locked-down container refused a file write. The originals are kept: Make a new version on a message’s page transcribes one again.',
      link: '#messages',
      action: 'Messages',
    },
  ]);
});

test('failed attempts at telling where notes came from and memory read in part are counted today', () => {
  const found = issues({
    note_problems: [
      {day: '2026-11-14', kind: 'notes', failed: 3, ok: 9},
      {day: '2026-11-14', kind: 'memory_read', failed: 1, ok: 4},
    ],
  });
  assert.deepEqual(found, [
    {
      tone: 'warn',
      text: 'Telling where notes came from failed 3 times today',
      detail:
        'Notes written while it failed show “Source not recorded” or a less exact source, and replies may have seen “source not available”. The notes themselves are kept.',
      link: '#memory?view=notes',
      action: 'Notes',
    },
    {
      tone: 'warn',
      text: 'Long-term memory couldn’t be read in full 1 time today',
      detail: 'Your forwards and files, or your memory context, were left out; replies used the rest of your memory.',
    },
  ]);
  // Attempts, not notes: one failed lookup while 40 notes were listed is one time.
  assert.equal(
    issues({note_problems: [{day: '2026-11-14', kind: 'notes', failed: 1, ok: 0}]})[0].text,
    'Telling where notes came from failed 1 time today',
  );
});

test("the stores' label lookups and recall's ask of forwards and files are lines of their own", () => {
  // Beside Hermes's own lines, so one side working never hides the other's failure.
  const found = issues({
    note_problems: [
      {day: '2026-11-14', kind: 'notes', failed: 1, ok: 0},
      {day: '2026-11-14', kind: 'note_labels', failed: 2, ok: 7},
      {day: '2026-11-14', kind: 'forwards_read', failed: 1, ok: 0},
    ],
  });
  assert.deepEqual(found, [
    {
      tone: 'warn',
      text: 'Telling where notes came from failed 1 time today',
      detail:
        'Notes written while it failed show “Source not recorded” or a less exact source, and replies may have seen “source not available”. The notes themselves are kept.',
      link: '#memory?view=notes',
      action: 'Notes',
    },
    {
      tone: 'warn',
      text: 'Looking up where notes came from failed 2 times today',
      detail:
        'Recall and the Notes page showed those notes as “source not available right now” or without their chat, and replies may have seen them without their chat. The notes and what was recorded about them are kept.',
      link: '#memory?view=notes',
      action: 'Notes',
    },
    {
      tone: 'warn',
      text: 'Recall couldn’t ask your forwards and files 1 time today',
      detail: 'Recall answered from the rest of your memory.',
    },
  ]);
});

test('source tags that could not be built are a stores line of their own (ADR-0261)', () => {
  // Without its own row, a failed tag would read as a failed note label, which it is not.
  assert.deepEqual(
    issues({
      note_problems: [
        {day: '2026-11-14', kind: 'source_tags', failed: 3, ok: 1},
        {day: '2026-11-14', kind: 'note_labels', failed: 1, ok: 0},
      ],
    }).map(row => [row.text, row.detail]),
    [
      [
        'Labelling where facts and search results came from failed 3 times today',
        'Those showed “source not available right now”. The messages and what was learned from them are kept.',
      ],
      [
        'Looking up where notes came from failed 1 time today',
        'Recall and the Notes page showed those notes as “source not available right now” or without their chat, and replies may have seen them without their chat. The notes and what was recorded about them are kept.',
      ],
    ],
  );
});

test('note refs that could not be kept are a stores line of their own (ADR-0261)', () => {
  // Their labels went out; only the refs were lost, which a note labels line would misreport.
  assert.deepEqual(
    issues({note_problems: [{day: '2026-11-14', kind: 'note_refs', failed: 2, ok: 0}]}).map(row => [
      row.text,
      row.detail,
      row.link,
    ]),
    [
      [
        'Keeping note refs failed 2 times today',
        'Those notes went out with their sources named but could not be opened by ref. The notes are kept.',
        undefined,
      ],
    ],
  );
});

test('a task that ended shows its recorded reason as a note, and only an open one is waiting for something', () => {
  // A memory step that completed without learning Nocheh's own card waits for nothing.
  assert.deepEqual(
    [reasonHeading('completed'), reason('nocheh_message')],
    ['Note', 'Nocheh’s own card, notice or reminder: kept, not learned'],
  );
  for (const state of ['failed', 'skipped', 'cancelled', 'denied']) assert.equal(reasonHeading(state), 'Note', state);
  // A notes review the agent confirmed changed nothing ended as skipped and says why (ADR-0344).
  assert.deepEqual(
    [reason('native_review_not_started'), reason('native_review_failed')],
    ['The notes review never started, so nothing changed', 'The notes review failed without changing your notes'],
  );
  for (const state of ['queued', 'waiting', 'running', 'retryable_failed', 'ambiguous'])
    assert.equal(reasonHeading(state), 'Waiting for', state);
});

test('failed sends to chat apps need a look and open the Problems list', () => {
  const one = issues(
    monitoring(
      sends({problems: 1, problem_kinds: {reply: 1}, latest_problems: [row('failed', 'reply', 'bot_blocked')]}),
    ),
  );
  assert.deepEqual(one, [
    {
      tone: 'bad',
      text: '1 send to chat apps failed in the last day',
      detail: 'Reply: 1',
      link: '#system?view=sends&filter=problems',
      action: 'Review',
    },
  ]);
  const three = sendIssue(
    monitoring(
      sends({
        problems: 3,
        problem_kinds: {reaction: 1, reply: 2},
        latest_problems: [row('uncertain', 'reply', 'timed_out'), row('failed', 'reaction', 'reaction_not_allowed')],
      }),
    ),
  );
  assert.equal(three.text, '3 sends to chat apps failed in the last day');
  assert.equal(three.detail, 'Reaction: 1 · Reply: 2');
});

test('a leave Telegram refused is a problem named as the request', () => {
  const item = sendIssue(
    monitoring(
      sends({problems: 1, problem_kinds: {leave: 1}, latest_problems: [row('failed', 'leave', 'no_permission')]}),
    ),
  );
  assert.deepEqual(
    [item.tone, item.text, item.detail],
    ['bad', '1 send to chat apps failed in the last day', 'Leave a group: 1'],
  );
});

test('sends that may still have arrived warn instead of failing', () => {
  const item = sendIssue(
    monitoring(
      sends({problems: 2, problem_kinds: {reply: 2}, latest_problems: [row('uncertain', 'reply', 'timed_out')]}),
    ),
  );
  assert.equal(item.tone, 'warn');
});

test('no problem, no answer from storage or an older storage adds nothing', () => {
  // Failed counts may hold expected no-ops (already up to date); only problems count.
  assert.deepEqual(issues(monitoring(sends({failed: 4}))), []);
  assert.deepEqual(issues({archive: {unavailable: true}}), []);
  assert.deepEqual(issues({archive: {archive: {}}}), []);
  assert.equal(sendIssue(null), null);
});

test('the last day reads as one plain line', () => {
  assert.equal(sendSummary(sends()), 'Last day: 120 sent, 2 failed, 1 uncertain, 3 not sent');
});

test('each send reads in plain words, and what storage doesn’t count as a problem never looks like a failure', () => {
  assert.equal(sendWhat({kind: 'reaction', detail: '👀'}), 'Reaction 👀');
  assert.equal(sendWhat({kind: 'reaction', detail: 'clear'}), 'Reaction cleared');
  assert.equal(sendWhat({kind: 'refusal', detail: null}), 'Not-allowed reply');
  assert.deepEqual(sendState({state: 'failed', problem: false}), {label: 'Failed', tone: 'neutral'});
  assert.deepEqual(sendState({state: 'uncertain', problem: false}), {label: 'Uncertain', tone: 'neutral'});
  assert.deepEqual(sendState({state: 'failed', problem: true}), {label: 'Failed', tone: 'bad'});
  assert.deepEqual(sendState({state: 'uncertain', problem: true}), {label: 'Uncertain', tone: 'warn'});
  assert.deepEqual(sendState({state: 'sent', problem: false}), {label: 'Sent', tone: 'good'});
  assert.equal(sendReason({state: 'failed', error_code: 'rate_limited'}), 'Telegram asked to slow down');
  assert.equal(sendReason({state: 'not_sent', error_code: 'rate_limited'}), 'Held back: too many at once');
  assert.equal(sendReason({state: 'failed', error_code: 'something_new'}), 'something_new');
  assert.equal(sendReason({state: 'sent', error_code: null}), '');
  // Skipped members' app reminders show storage's own line for the day, or a plain reason without one.
  const line = '2 reminders “Mira” set in the members’ app were not sent: their private chat with Nocheh is off.';
  assert.equal(sendReason({state: 'failed', error_code: 'reminder_skipped', detail: line}), line);
  assert.equal(
    sendReason({state: 'failed', error_code: 'reminder_skipped'}),
    'Reminders set in the members’ app could not reach the member',
  );
  // A leave is named as the request, so a refused one never reads as done; one that found Nocheh gone says so, in
  // words that also fit a group that was deleted or that removed Nocheh.
  assert.equal(sendWhat({kind: 'leave', detail: null}), 'Leave a group');
  assert.equal(sendReason({state: 'failed', error_code: 'already_left'}), 'Nocheh was no longer in the chat');
  assert.equal(
    sendReason({state: 'failed', error_code: 'formatting_rejected', recovered: true}),
    'Formatting rejected; sent on a retry',
  );
  // A leave the stage settled as left from Telegram's own update was never retried, so it says Nocheh left.
  assert.equal(
    sendReason({state: 'uncertain', kind: 'leave', error_code: 'timed_out', recovered: true}),
    'No answer in time; Nocheh left',
  );
  // A reaction a later one on the same message replaced was not retried, so it says so (ADR-0344).
  assert.equal(
    sendReason({state: 'uncertain', kind: 'reaction', error_code: 'timed_out', recovered: true}),
    'No answer in time; a later reaction replaced it',
  );
  // A card or notice edit is recovered by its own retry or by a later edit of the same message (ADR-0347).
  assert.deepEqual(
    ['card_update', 'notice_update'].map(kind =>
      sendReason({state: 'uncertain', kind, error_code: 'network_error', recovered: true}),
    ),
    ['Network problem; a later edit went through', 'Network problem; a later edit went through'],
  );
});

test('backups and off-site copies that did not happen need a look and open System › Backups', () => {
  const counts = {
    failed: 0,
    reason: null,
    unreadable: 0,
    skipped_days: 0,
    offsite_failed: 0,
    offsite_reason: null,
    offsite_skipped: 0,
  };
  assert.deepEqual(issues({backups: counts}), []);
  assert.deepEqual(issues({backups: {unavailable: true}}), []);
  const found = issues({
    backups: {
      ...counts,
      failed: 2,
      reason: 'backup_unsupported_link',
      unreadable: 1,
      skipped_days: 1,
      offsite_failed: 1,
      offsite_reason: 'offsite_low_disk',
      offsite_skipped: 3,
    },
  });
  assert.deepEqual(
    found.map(issue => [issue.tone, issue.text, issue.link, issue.action]),
    [
      ['bad', 'The last 2 backups didn’t finish', '#system?view=backups', 'Backups'],
      ['warn', 'The newest backup left out 1 file or folder', '#system?view=backups', 'Backups'],
      ['warn', 'The automatic backup was skipped', '#system?view=backups', 'Backups'],
      ['bad', 'The off-site copy failed', '#system?view=backups', 'Backups'],
      ['warn', 'Off-site copies of 3 backups were skipped', '#system?view=backups', 'Backups'],
    ],
  );
  assert.match(
    found[0].detail,
    /^A file link outside a command workspace stopped the backup\..* Older backups are kept\.$/,
  );
  assert.equal(found[3].detail, 'Not enough free disk space to make the copy. Free some space, then try again.');
});

test('a GitHub app GitHub refused and machine programs Nocheh could not end need a look, as their notices say', () => {
  assert.deepEqual(issues({github: {reconnect: false}, machines: {cleanup_failed: 0}}), []);
  assert.deepEqual(issues({github: {unavailable: true}, machines: {unavailable: true}}), []);
  assert.deepEqual(
    issues({github: {reconnect: true}, machines: {cleanup_failed: 2}}).map(issue => [
      issue.tone,
      issue.text,
      issue.link,
    ]),
    [
      ['bad', 'GitHub refused Nocheh’s app', '#connections?view=github'],
      ['bad', 'Nocheh couldn’t end the programs of 2 stopped jobs in the last 7 days', '#system?view=machines'],
    ],
  );
});

test('code the dashboard cannot read needs a look and names a few files, as its notice says', () => {
  assert.deepEqual(issues({unreadable_code: {count: 0, examples: []}}), []);
  assert.deepEqual(issues({unreadable_code: {unavailable: true}}), []);
  assert.deepEqual(
    issues({
      unreadable_code: {
        count: 61,
        examples: ['tools/operations/provider/problems.py', 'tools/operations/provider/usage.py'],
      },
    }),
    [
      {
        tone: 'bad',
        text: 'The dashboard can’t read 61 files of Nocheh’s own code',
        detail:
          'Pages that need them, such as Usage, and some problem checks fail. Make them readable to everyone, then rebuild with ./bin/nocheh up. For example: tools/operations/provider/problems.py, tools/operations/provider/usage.py.',
      },
    ],
  );
  assert.equal(
    issues({unreadable_code: {count: 1, examples: ['tools/a.py']}})[0].text,
    'The dashboard can’t read 1 file of Nocheh’s own code',
  );
});

test('a disk or memory near its end needs a look, with the same limits as the problem notice', () => {
  const GB = 1024 ** 3;
  const with_ = resources => issues({archive: {archive: {spool_failures: []}}, resources});
  const room = {
    disk_total: 60 * GB,
    disk_free: 27 * GB,
    memory_total: 4 * GB,
    memory_available: 1.6 * GB,
    swap_total: 3 * GB,
    swap_free: 2.5 * GB,
  };
  assert.deepEqual(with_(room), []);
  assert.deepEqual(with_({unavailable: true}), []);
  const disk = with_({...room, disk_free: 5.5 * GB});
  assert.equal(disk.length, 1);
  assert.equal(disk[0].text, 'The disk is 90% full');
  assert.match(disk[0].detail, /^5\.5 GB of 60 GB left\. Backups stop/);
  assert.equal(disk[0].link, '#system?tab=storage');
  // A small disk warns under 5 GB even when that is over a tenth of it.
  assert.equal(with_({...room, disk_total: 20 * GB, disk_free: 4 * GB}).length, 1);
  const memory = with_({...room, memory_available: 0.2 * GB, swap_free: 0.1 * GB});
  assert.equal(memory.length, 1);
  assert.equal(memory[0].text, 'Memory is nearly used up');
  assert.equal(memory[0].link, '#system?tab=services');
  // Little free memory with plenty of swap left is normal for a small machine.
  assert.deepEqual(with_({...room, memory_available: 0.2 * GB}), []);
});

test('failed and uncertain task lines offer Mark as seen for the tasks that may be marked', () => {
  const work = counts => ({workflows: {counts, seen: {failed: 1, ambiguous: 0}}});
  const [failed, uncertain] = issues(
    work([
      {family: 'telegram', state: 'failed', count: 2},
      {family: 'telegram', state: 'retryable_failed', count: 1},
      {family: 'memory_review', state: 'ambiguous', count: 3},
    ]),
  );
  assert.deepEqual(failed.seen, {state: 'failed', count: 2});
  assert.equal(failed.text, '3 background tasks failed');
  assert.deepEqual(uncertain.seen, {state: 'ambiguous', count: 3});
  // Tasks that will retry clear on their own, so their line has nothing to mark.
  assert.equal(issues(work([{family: 'telegram', state: 'retryable_failed', count: 1}]))[0].seen, undefined);
});

test('learning long-term memory gave up on stays on Health until it is learned or seen', () => {
  const found = memory_learning => issues({archive: {archive: {}, memory_learning}});
  for (const none of [undefined, null, {failed: 0, again: 0}]) assert.deepEqual(found(none), []);
  const [mixed] = found({failed: 202, again: 5});
  assert.equal(mixed.text, 'Long-term memory couldn’t finish 202 learning tasks');
  assert.equal(
    mixed.detail,
    'Nocheh tries 5 of them again by itself. Run the rest again in Memory. The messages are kept.',
  );
  assert.deepEqual(mixed.seen, {state: 'learning', count: 202});
  assert.equal(found({failed: 1, again: 1})[0].text, 'Long-term memory couldn’t finish 1 learning task');
  assert.equal(found({failed: 1, again: 1})[0].detail, 'Nocheh tries again by itself. The messages are kept.');
  assert.equal(found({failed: 2, again: 0})[0].detail, 'Run them again in Memory. The messages are kept.');
});

const service = (name, state = 'running') => ({service: name, state});
const noAgent = {data: null, error: ''};

test('a service that stopped opens the services, where it is checked and restarted', () => {
  assert.deepEqual(issues({services: [service('honcho-api', 'unhealthy'), service('hermes')]}), [
    {
      tone: 'bad',
      text: 'Long-term memory needs a look',
      detail: 'It isn’t running as expected.',
      link: '#system?tab=services',
      action: 'Services',
    },
  ]);
  for (const broken of [
    {application: {ok: false}},
    {workflows: {unavailable: true}},
    {archive: {archive: {spool_failures: [{}]}}},
  ])
    assert.deepEqual(
      issues(broken).map(row => [row.link, row.action]),
      [['#system?tab=services', 'Services']],
      JSON.stringify(broken),
    );
});

test('each service sits under what it is a part of, and a group is as well as its worst part', () => {
  const tree = serviceTree(
    {
      services: [
        service('pgweb-archive', 'optional-stopped'),
        service('honcho-redis'),
        service('honcho-api', 'unhealthy'),
        service('honcho-deriver', 'unhealthy'),
        service('nocheh-db'),
        service('made-up-service'),
        service('nocheh-tunnel', 'optional-stopped'),
        service('nocheh-telegram'),
        service('inngest-server'),
      ],
    },
    noAgent,
  );
  assert.deepEqual(
    tree.map(group => [group.name, group.state, group.tone, group.parts.map(part => part.name)]),
    [
      // Telegram is turned off in Settings: its container runs, but that is no news.
      ['Chat apps', 'Off', 'neutral', ['Telegram bot', 'Mini app tunnel']],
      ['Long-term memory', '2 need a look', 'bad', ['Main service', 'Learning', 'Cache']],
      ['Background work', 'Running', 'good', ['Scheduler']],
      // One with no known place still shows, and what is switched off comes last.
      ['Nocheh itself', 'Running', 'good', ['Database', 'made up service', 'Archive viewer']],
    ],
  );
  assert.deepEqual(tree[1].trouble, ['honcho-api', 'honcho-deriver']);
  assert.equal(serviceTree({services: null}, noAgent), null, 'Docker couldn’t be asked');
});

test('a running container says how its work goes: the bot, the agent and the workers', () => {
  const monitoring = {
    telegram_enabled: true,
    services: ['nocheh-telegram', 'hermes', 'inngest-server', 'nocheh-app'].map(name => service(name)),
    application: {workers: {capture: 'ready', workflows: 'reconnecting'}},
    runtime: {
      status: {
        telegram: 'recovering',
        telegram_details: {
          bot_username: 'example_nocheh_bot',
          error_code: 'telegram_polling_conflict',
          off_record_skipped: 2,
        },
      },
    },
  };
  const parts = agent =>
    Object.fromEntries(
      serviceTree(monitoring, agent)
        .flatMap(group => group.parts)
        .map(part => [part.id, [part.state, part.tone, part.detail]]),
    );
  const good = parts({data: {status: {ok: true, model: 'example-model'}, agent: {name: 'Hermes'}}, error: ''});
  assert.deepEqual(good['nocheh-telegram'], [
    'Reconnecting',
    'warn',
    '@example_nocheh_bot · Another program may be using this bot token. · 2 off the record, skipped since start',
  ]);
  assert.deepEqual(good.hermes, ['Running', 'good', 'Agent: Hermes · Model: example-model']);
  assert.deepEqual(good['inngest-server'].slice(0, 2), ['Reconnecting', 'warn']);
  assert.deepEqual(good['nocheh-app'].slice(0, 2), ['Running', 'good']);
  assert.deepEqual(parts({data: {status: {ok: false}}, error: ''}).hermes.slice(0, 2), ['Not answering', 'bad']);
  // Not asked yet is no problem.
  assert.deepEqual(parts(noAgent).hermes.slice(0, 2), ['Running', 'good']);
});

test('a problem names the Get started step that clears it, and leads to where it is fixed', () => {
  const found = issues({
    application: {ok: false},
    telegram_enabled: true,
    runtime: {status: {telegram: 'disconnected'}},
    services: [{name: 'caddy', state: 'unhealthy'}],
    workflows: {unavailable: true},
    routes: [{part: 'embedding', label: 'Memory search', configured: false}],
    archive: {archive: {spool_failures: [{}], workflows: []}},
    resources: {disk_total: 100e9, disk_free: 1e9},
  });
  assert.deepEqual(
    found.filter(issue => issue.step).map(issue => [issue.text, issue.step]),
    [
      ['Telegram isn’t receiving messages', 'token'],
      ['No model is set up for memory search', 'key'],
    ],
  );
  const link = text => found.find(issue => issue.text.includes(text))?.link;
  assert.equal(link('main service'), '#system?tab=services');
  assert.equal(link('needs a look'), '#system?tab=services');
  assert.equal(link('Background work couldn’t be checked'), '#system?tab=services');
  assert.equal(link('couldn’t be saved'), '#system?tab=services');
  assert.equal(link('The disk is'), '#system?tab=storage');
  assert.equal(needLook(1), '1 thing needs a look');
  assert.equal(needLook(6), '6 things need a look');
  assert.equal(issues({routes: [{part: 'default', label: 'Replies', configured: false}]})[0].step, 'model');
});
