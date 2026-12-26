import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

/* The columns of a board, for tasks of lists with stages of their own (ADR-0392) and with every list shown (ADR-0525). */
const compiled = await build({
  entryPoints: ['dashboard/pages/tasks/model.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  tsconfig: 'tsconfig.dashboard.json',
});
const {boardColumns, listByList} = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

const stage = (id, category) => ({id, category, name: id});
const settings = {
  statuses: [
    stage('todo', 'not_started'),
    stage('doing', 'active'),
    stage('waiting', 'active'),
    stage('done', 'done'),
    stage('dropped', 'cancelled'),
  ],
  project_statuses: {
    garden: [
      stage('todo', 'not_started'),
      stage('digging', 'active'),
      stage('review', 'active'),
      stage('done', 'done'),
    ],
  },
};
const task = (status, project_id = 'garden') => ({status, project_id, state: status === 'done' ? 'done' : 'open'});

test('a task of a list with its own stages stands in the column of their kind, and a drop never takes its stage for nothing', () => {
  const {columns, columnOf, stageIn} = boardColumns(settings, 'all');
  assert.deepEqual(
    columns.map(column => column.id),
    ['todo', 'doing', 'waiting', 'done'],
  );
  assert.equal(columnOf(task('review')), 'doing');
  // Another kind: the first stage of that kind in its own list, or the same stage.
  assert.equal(stageIn(task('todo'), 'waiting'), 'digging');
  assert.equal(stageIn(task('review'), 'done'), 'done');
  // The same kind, and no such stage in its list: nowhere to go.
  assert.equal(stageIn(task('review'), 'waiting'), null);
  assert.equal(stageIn(task('digging'), 'waiting'), null);
  assert.equal(stageIn(task('doing', null), 'waiting'), 'waiting');
});

test('tasks of several lists stand list by list, each in the order it has, and closed ones at the end', () => {
  const some = [task('todo', 'shed'), task('done', null), task('todo'), task('todo', null), task('doing')];
  assert.deepEqual(
    listByList(some, [{id: 'personal'}, {id: 'garden'}, {id: 'shed'}]).map(item => [item.project_id, item.status]),
    [
      [null, 'todo'],
      ['garden', 'todo'],
      ['garden', 'doing'],
      ['shed', 'todo'],
      [null, 'done'],
    ],
  );
});
