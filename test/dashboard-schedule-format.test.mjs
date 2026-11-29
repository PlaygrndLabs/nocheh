import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
const {code}=await transform(await readFile(new URL('../dashboard/lib/schedule-format.ts',import.meta.url),'utf8'),{loader:'ts',format:'esm'});
const {scheduleWhen,scheduleStateKey,nextRunText}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const at=(hour,minute=0)=>new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit',timeZone:'UTC'}).format(Date.UTC(2000,0,1,hour,minute));

test('a schedule\'s cron reads as words, and one it does not read stays as written',()=>{
  const cases=[
    ['0 8 * * 1-5','Weekdays at '+at(8)],
    ['30 9 * * *','Every day at '+at(9,30)],
    ['0 9 * * 0,6','Weekends at '+at(9)],
    ['0 17 * * 5','Fridays at '+at(17)],
    ['0 17 * * fri','Fridays at '+at(17)],
    ['0 7 * * 1,3,5','Mon, Wed, Fri at '+at(7)],
    ['0 8,20 * * *','Every day at '+at(8)+', '+at(20)],
    ['0 9 1 * *','Monthly on the 1st at '+at(9)],
    ['*/15 * * * *','Every 15 minutes'],
    ['5 * * * *','Every hour at :05'],
    ['0 */2 * * *','Every 2 hours'],
    ['0 8 * 1 *','0 8 * 1 *'],
    ['0 8 1 * 1','0 8 1 * 1'],
    ['every 60m','Every hour'],
    ['every 90m','Every 90 minutes'],
    ['every 2h','Every 2 hours'],
    ['every 1d','Every day'],
    ['once in 10m','Once'],
    ['once at 2026-11-29 09:00','Once'],
    ['','—'],
  ];
  for(const [cron,words] of cases)assert.equal(scheduleWhen(cron,'en-US'),words,cron);
});

test('a schedule\'s state: finished before not saved, then on or paused',()=>{
  assert.equal(scheduleStateKey({state:'scheduled',enabled:true,saved:true}),'on');
  assert.equal(scheduleStateKey({state:'paused',enabled:false,saved:true}),'paused');
  assert.equal(scheduleStateKey({state:'completed',enabled:false,saved:false}),'finished');
  assert.equal(scheduleStateKey({state:'not_saved',enabled:false,saved:false}),'not_saved');
  assert.equal(scheduleStateKey({state:'scheduled',enabled:true}),'on','an older list without saved');
});

test('the next run reads as today, tomorrow, or its day',()=>{
  const now=new Date(2026,10,29,10,0);
  assert.match(nextRunText(new Date(2026,10,29,18,0).toISOString(),now,'en-US'),/^Today, 6:00\sPM$/);
  assert.match(nextRunText(new Date(2026,10,30,8,0).toISOString(),now,'en-US'),/^Tomorrow, 8:00\sAM$/);
  assert.match(nextRunText(new Date(2026,11,3,8,0).toISOString(),now,'en-US'),/^Thu, Dec 3, 8:00\sAM$/);
  assert.match(nextRunText(new Date(2027,0,4,8,0).toISOString(),now,'en-US'),/2027/);
});
