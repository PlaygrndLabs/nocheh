import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TODO_LINES_MOST,todoLines} from '../src/todo-lines.js';

// A to-do list typed or pasted as text (ADR-0452): one to-do per line, without the marks people number or tick lines with.
test('a pasted list is one to-do per line, without its numbers, bullets, boxes or empty lines',()=>{
  assert.deepEqual(todoLines('P1. Book the hall\n\n  p2) Print the posters  \n3. Send the invites\n4) Buy tape\n- Sweep\n* Mop\n• Lock up\n[ ] Call Ana\n[x] Pay the deposit\n☐ Fold chairs\n- P5. Stack the tables'),
    ['Book the hall','Print the posters','Send the invites','Buy tape','Sweep','Mop','Lock up','Call Ana','Pay the deposit','Fold chairs','Stack the tables']);
  // Only a mark in front goes: a number inside a title, or one that is the title, stays.
  assert.deepEqual(todoLines('Order 2 tables\nP2P sync\n2024 budget\n1.5 hours of review\nv2. release notes'),['Order 2 tables','P2P sync','2024 budget','1.5 hours of review','v2. release notes']);
  assert.deepEqual(todoLines('P1\n1.\n- \n[ ]\n\r\n'),[],'a line that is only a mark has nothing to do');
  assert.deepEqual(todoLines('a\r\nb'),['a','b']);
  assert.equal(todoLines(Array.from({length:80},(_,index)=>'Task '+index).join('\n')).length,TODO_LINES_MOST);
  assert.equal(todoLines('x'.repeat(900))[0]!.length,500);
});
