import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/*
 * Messages › Import (ADR-0352): which chosen files the page uploads. A file over 50 MB is left out and named, so one long
 * video doesn't stop the import; a messages file or ZIP over its limit, or more than 4 GB in all, stops it before upload.
 */
const load = async entry => {
  const compiled = await build({entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node'});
  return import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
};
const {planUpload, sizeLabel, problemText} = await load('dashboard/lib/messages-format.ts');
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

test('sizes read in MB or GB, and a full disk is said plainly', () => {
  assert.equal(sizeLabel(60 * MB), '60 MB');
  assert.equal(sizeLabel(1536 * MB), '1.5 GB');
  assert.match(problemText(new Error('not_enough_disk_space')), /^Not enough free disk space/);
  assert.match(problemText(new Error('upload_size_limit')), /4 GB/);
});
