import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const compiled = await build({
  entryPoints: ['dashboard/lib/github.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const {copyingRow, offersDisconnect, pullsLine} = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

const copy = {repo: 'example-org/widgets', missing: false};

test('Disconnect stays on offer after a failed Disconnect left copies without a key', () => {
  assert.equal(offersDisconnect({connected: true, reconnect: false, copies: []}), true);
  assert.equal(offersDisconnect({connected: false, reconnect: true, copies: []}), true);
  assert.equal(offersDisconnect({connected: false, reconnect: false, copies: [copy]}), true);
  assert.equal(offersDisconnect({connected: false, reconnect: false, copies: []}), false);
  assert.equal(offersDisconnect({connected: false, reconnect: false, copies: null}), false);
});

test('a running Copy shows in the row of its name in any case, and by the field while it has no row', () => {
  const names = ['example-org/gadgets', 'example-org/widgets'];
  assert.equal(copyingRow('example-org/widgets', names), 'example-org/widgets');
  assert.equal(copyingRow('Example-Org/Widgets', names), 'example-org/widgets');
  assert.equal(copyingRow('example-org/other', names), null);
  assert.equal(copyingRow(null, names), null);
});

test('a linked repository says how the reads of its pull requests stand, and what to fix on GitHub', () => {
  const ago = value => 'at ' + value;
  assert.deepEqual(pullsLine(null, ago), {
    text: 'Its pull requests are read for the task lists within a few minutes.',
    problem: false,
  });
  const read = {pulls: 1204, read_at: '2026-01-05T10:00:00.000Z', filled: true, problem: null};
  assert.deepEqual(pullsLine(read, ago), {
    text: '1,204 pull requests read for the task lists, checked at 2026-01-05T10:00:00.000Z.',
    problem: false,
  });
  assert.equal(
    pullsLine({...read, pulls: 1, filled: false}, ago).text,
    'Reading its pull requests for the task lists: 1 pull request so far.',
  );
  const refused = pullsLine({...read, problem: 'github_pulls_not_allowed'}, ago);
  assert.equal(refused.problem, true);
  assert.match(refused.text, /^GitHub refused its pull requests\. Allow Nocheh’s app to read pull requests on GitHub/);
  assert.match(pullsLine({...read, problem: 'github_pulls_unavailable'}, ago).text, /tries again every 5 minutes/);
});
