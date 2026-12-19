import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/* The import preview's line for voice notes and videos: what transcribing their speech costs, or that it waits for a key. */
const load = async entry => {
  const compiled = await build({entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node'});
  return import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const {voiceCostLabel, summariesCostLabel} = await load('dashboard/lib/messages-format.ts');

test('the import line counts voice notes and videos, each with its minutes', () => {
  const voice = {
    configured: true,
    notes: 3,
    minutes: 5,
    videos: 4,
    video_minutes: 12.5,
    cost_usd: 0.08,
    model: 'gpt-transcribe',
  };
  assert.equal(
    voiceCostLabel(voice),
    '3 voice notes (5 minutes) and 4 videos (12.5 minutes) are transcribed, about $0.08.',
  );
  assert.equal(
    voiceCostLabel({...voice, notes: 0, minutes: 0}),
    '4 videos (12.5 minutes) are transcribed, about $0.08.',
    'an export with videos only still shows its line',
  );
  assert.equal(
    voiceCostLabel({configured: true, notes: 2, minutes: 1, cost_usd: null}),
    '2 voice notes (1 minute) are transcribed.',
  );
  assert.equal(
    voiceCostLabel({configured: false, notes: 0, minutes: 0, videos: 1, video_minutes: 2, cost_usd: null}),
    '1 video (2 minutes) is archived without text, because Voice notes in Settings › Models has no key.',
  );
  assert.equal(voiceCostLabel({configured: true, notes: 0, minutes: 0, videos: 0, video_minutes: 0, cost_usd: 0}), '');
  assert.equal(voiceCostLabel(null), '');
});

test('the import line for file summaries names the rule and the most it costs', () => {
  assert.equal(
    summariesCostLabel({files: 12, model: 'guard-model', cost_usd: 0.01}),
    'Files with more than 2,000 characters of text get a short summary, at most $0.01 for these 12 files.',
  );
  assert.equal(
    summariesCostLabel({files: 1, model: 'guard-model', cost_usd: null}),
    'Files with more than 2,000 characters of text get a short summary.',
  );
  assert.equal(summariesCostLabel({files: 0, model: 'guard-model', cost_usd: 0}), '');
  assert.equal(summariesCostLabel(null), '');
});
