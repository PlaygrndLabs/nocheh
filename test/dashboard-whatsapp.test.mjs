import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/* Settings › WhatsApp and the Health page's WhatsApp lines, read without a browser. Synthetic numbers only. */
const load = async contents => {
  const compiled = await build({
    stdin: {contents, resolveDir: '.', loader: 'ts'},
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    tsconfig: 'tsconfig.dashboard.json',
    jsx: 'automatic',
    loader: {'.tsx': 'tsx'},
  });
  return import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const {issues, whatsappIssue, whatsappReason, sendApp} = await load(
  "export * from './dashboard/lib/system-health.ts'; export * from './dashboard/lib/system-format.ts';",
);
const {savedNumber, shownNumber, shownCode, linkSummary} = await load(
  "export * from './dashboard/pages/settings/whatsapp.tsx';",
);

test('the owner types their number as they know it and it is saved as the door writes it', () => {
  assert.equal(savedNumber('15550000001'), 'pn:15550000001');
  assert.equal(savedNumber('+1 (555) 000-0001'), 'pn:15550000001');
  assert.equal(savedNumber('0015550000001'), 'pn:15550000001');
  assert.equal(savedNumber(''), '');
  assert.equal(savedNumber('+'), '');
  assert.equal(shownNumber('pn:15550000001'), '+15550000001');
  // A private id or an empty setting is never shown as a number.
  assert.equal(shownNumber('lid:123'), '');
  assert.equal(shownNumber(''), '');
  assert.equal(shownCode('ABCD2345'), 'ABCD-2345');
});

const link = (state, more = {}) => ({
  state,
  error_code: null,
  account: null,
  account_name: null,
  pairing: null,
  retry_at: null,
  ...more,
});

test('the linked phone says where the link is in plain words', () => {
  assert.equal(linkSummary(null).label, 'Checking…');
  assert.equal(linkSummary(link('unlinked')).label, 'Not linked');
  assert.equal(linkSummary(link('pairing')).label, 'Waiting for code');
  assert.match(
    linkSummary(link('connected', {account: 'pn:15550000002', account_name: 'Spare phone'})).detail,
    /Linked as Spare phone · \+15550000002/,
  );
  assert.match(linkSummary(link('logged_out')).detail, /Link the spare phone again/);
  assert.match(
    linkSummary(link('paused', {retry_at: '2026-01-01T10:00:00.000Z'})).detail,
    /^WhatsApp couldn’t reconnect.*Paused until /,
  );
  const refused = linkSummary(link('failed', {error_code: 'whatsapp_restricted'}));
  assert.equal(refused.label, 'Refused');
  assert.match(refused.detail, /restricted the spare number.*doesn’t try again/);
  assert.equal(linkSummary(link('something_new')).label, 'Unknown');
});

const monitoring = (state, details = {}, enabled = true) => ({
  application: {ok: true},
  whatsapp_enabled: enabled,
  runtime: {status: {whatsapp: state, whatsapp_details: {state, error_code: null, ...details}}},
});

test('Health names a WhatsApp turned on that is not receiving, and what to do', () => {
  assert.equal(whatsappIssue(monitoring('connected')), null);
  // Off, or an app that does not report the door yet, is no problem.
  assert.equal(whatsappIssue(monitoring('unlinked', {}, false)), null);
  assert.equal(whatsappIssue({whatsapp_enabled: true, runtime: {status: {}}}), null);
  const unlinked = whatsappIssue(monitoring('unlinked'));
  assert.equal(unlinked.tone, 'bad');
  assert.match(unlinked.detail, /Link the spare phone in Settings › WhatsApp/);
  assert.match(unlinked.link, /view=whatsapp/);
  assert.match(
    whatsappIssue(monitoring('logged_out', {error_code: 'whatsapp_logged_out'})).detail,
    /WhatsApp ended the link/,
  );
  assert.match(
    whatsappIssue(monitoring('failed', {error_code: 'whatsapp_version_refused'})).detail,
    /refused this version.*doesn’t try again by itself/,
  );
  assert.match(whatsappIssue(monitoring('paused', {retry_at: '2026-01-01T10:00:00.000Z'})).detail, /tries again at /);
  assert.equal(whatsappIssue(monitoring('recovering')).tone, 'warn');
  assert.match(whatsappIssue(monitoring('unavailable')).detail, /can’t reach its WhatsApp door/);
  assert.ok(issues(monitoring('unlinked')).some(issue => issue.text === 'WhatsApp isn’t receiving messages'));
});

test('WhatsApp codes read as sentences and its sends name the app', () => {
  assert.match(whatsappReason('whatsapp_connection_replaced'), /Another copy of Nocheh/);
  assert.equal(whatsappReason(null), '');
  assert.equal(sendApp('whatsapp'), 'WhatsApp');
});
