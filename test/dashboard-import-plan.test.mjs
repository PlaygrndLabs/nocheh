import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/*
 * Messages › Import (ADR-0352): which chosen files the page uploads. A file over 50 MB is left out and named, so one long
 * video doesn't stop the import; a messages file or ZIP over its limit, or more than 4 GB in all, stops it before upload.
 * And which group an exported chat is, so that what Nocheh saved from it is not kept twice (ADR-0464).
 */
const load = async entry => {
  const compiled = await build({entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node'});
  return import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const {planUpload, sizeLabel, problemText, matchingGroup} = await load('dashboard/lib/messages-format.ts');
const MB = 1024 * 1024;

test('a file over 50 MB is left out of the upload; the messages file and the rest go', () => {
  const plan = planUpload([
    {name: 'Export/result.json', size: 100 * MB},
    {name: 'Export/photos/a.jpg', size: 3 * MB},
    {name: 'Export/video_files/long.MP4', size: 50 * MB + 1},
    {name: 'Export/files/exact.pdf', size: 50 * MB},
  ]);
  assert.deepEqual(plan, {upload: [0, 1, 3], leftOut: [{name: 'Export/video_files/long.MP4', size: 50 * MB + 1}], bytes: 153 * MB, problem: null});
  assert.deepEqual(planUpload([{name: 'export.ZIP', size: 4096 * MB}]), {upload: [0], leftOut: [], bytes: 4096 * MB, problem: null});
});

test('a messages file or ZIP over its limit, or more than 4 GB in all, stops the upload', () => {
  assert.equal(planUpload([{name: 'Export/result.json', size: 128 * MB + 1}]).problem, 'Export/result.json is bigger than 128 MB.');
  assert.equal(planUpload([{name: 'export.zip', size: 4096 * MB + 1}]).problem, 'The ZIP is bigger than 4 GB.');
  const many = Array.from({length: 82}, (_, index) => ({name: `Export/files/${index}.bin`, size: 50 * MB}));
  assert.equal(planUpload(many).problem, 'The export is bigger than 4 GB in all, not counting files over 50 MB.');
  assert.equal(planUpload(many.slice(1)).problem, null);
});

test('an exported chat is matched to the group Nocheh is on in, a basic group too', () => {
  const groups = ['-1001234567890', '-4567'];
  assert.equal(matchingGroup({id: '1234567890', type: 'private_supergroup'}, groups), '-1001234567890');
  assert.equal(matchingGroup({id: '4567', type: 'private_group'}, groups), '-4567');
  // Another chat, a private one with the same number, or an export that doesn't say what the chat is.
  for (const chat of [{id: '4567', type: 'private_supergroup'}, {id: '1234567890', type: 'private_group'}, {id: '4567', type: 'personal_chat'}, {id: '4567'}, {id: 'x', type: 'private_group'}])
    assert.equal(matchingGroup(chat, groups), null, JSON.stringify(chat));
});

test('an import that cannot go on says why in plain words', () => {
  assert.match(problemText(new Error('import_other_account')), /from the same account as before/);
  assert.match(problemText(new Error('import_mapped_elsewhere')), /choose the same chat as last time/);
});

test('sizes read in MB or GB, and a full disk is said plainly', () => {
  assert.equal(sizeLabel(60 * MB), '60 MB');
  assert.equal(sizeLabel(1536 * MB), '1.5 GB');
  assert.match(problemText(new Error('not_enough_disk_space')), /^Not enough free disk space/);
  assert.match(problemText(new Error('upload_size_limit')), /4 GB/);
});
