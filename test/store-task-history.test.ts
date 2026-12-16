import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {installChatsForTest} from '../src/chats.js';
import {legacyDirectory} from './fixture-groups.js';

// A task's history keeps what each change replaced, so one change can be undone and an earlier version restored
// (ADR-0390). The members' app side is in store-member-app.test.ts.

test('a task change is undone, and an earlier version restored, from its history; a move is never put back',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-task-history-')),key='task-history:'+Date.now(),group='-'+Date.now();
  const owner:Reader={admin:true,scope:null};
  const restore=installChatsForTest(legacyDirectory([group],{owner:'123',served:[group]}));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let op=0;const next=()=>key+':'+(++op);
  const add=(body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:next(),...body});
  const edit=(task:any,body:Record<string,unknown>)=>s.tasks.update(owner,task.id,{operation_id:next(),expected_revision:task.revision,...body});
  const revert=(task:any,activity:string,mode:string,operation=next())=>s.tasks.revert(owner,task.id,{operation_id:operation,expected_revision:task.revision,activity,mode});
  // The newest entry that changed a field.
  const entry=(task:any,field:string)=>task.activity.find((item:any)=>field in item.changes);
  const shown=(task:any)=>[task.title,task.notes,task.status,task.state,task.priority,task.start_on,task.due_on,task.due_time,task.repeat,task.tags,task.properties,
    task.assignees.map((person:any)=>person.name),task.people.map((person:any)=>person.name),task.blocked_by.map((link:any)=>link.id),
    task.attachments.map((item:any)=>item.kind==='link'?item.url:item.id),!!task.archived_at,!!task.deleted_at];
  try {
    await stores.control.query('DELETE FROM owner_tasks');await stores.control.query("UPDATE owner_task_settings SET settings='{}'::jsonb");
    const settings=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:settings.revision,properties:[{id:'effort',name:'Effort',type:'number'},{id:'area',name:'Area',type:'select',options:[{id:'home',name:'Home'},{id:'work',name:'Work'}]}]});
    const sara=digest(key+':sara'),omid=digest(key+':omid');
    for(const [id,name] of [[sara,'Sara'],[omid,'Omid']])await stores.control.query("INSERT INTO memory_entities(id,kind,name,state) VALUES($1,'person',$2,'active')",[id,name]);
    const launch=digest(key+':launch');
    await stores.control.query("INSERT INTO projects(id,name,state,revision) VALUES($1,'Launch','active',1)",[launch]);

    const other=await add({title:'Buy paper'});
    let task:any=await add({title:'Write the report',status:'todo',priority:'low',due_on:'2030-01-04',tags:['Work'],properties:{Effort:2,Area:'Home'},people:[omid]});
    const first=shown(await s.tasks.get(owner,task.id));
    task=await edit(task,{title:'Write the long report'});
    task=await edit(task,{priority:'high',due_on:'2030-01-09',due_time:'09:30',start_on:'2030-01-02'});
    const second=shown(await s.tasks.get(owner,task.id));
    task=await edit(task,{notes:'Draft first',tags:['Work','Urgent'],assignees:[sara],people:[],properties:{Effort:3,Area:null},blocked_by:[other.id],repeat:{every:1,unit:'week'},
      attachments:[{kind:'link',url:'https://example.com/brief',title:'Brief'},{kind:'message',id:digest('m')}]});
    task=await edit(task,{status:'doing'});
    let seen:any=await s.tasks.get(owner,task.id);
    const latest=shown(seen);

    // Every entry says whether it can be undone or restored to; what a change replaced never leaves the store.
    assert.ok(!JSON.stringify(seen).includes('"before"'),'what a change replaced is not sent');
    assert.deepEqual(seen.activity.map((item:any)=>[Object.keys(item.changes).sort().join(),item.undo,item.restore]),[
      ['status_id',true,false],
      ['assignees,attachments,blocked_by,notes,people,properties,repeat,tags',true,true],
      ['due_on,due_time,priority,start_on',true,true],
      ['title',true,true],
      ['created',false,true]],'the newest entry is the task as it is, and making a task is not undone');
    const list=(await s.tasks.list(owner,{})).tasks.find((item:any)=>item.id===task.id);
    assert.equal(list.activity,undefined,'a list holds no history');

    // Undo: only what that entry replaced goes back, as one more change in the history, by whoever asked.
    const dates=entry(seen,'priority');
    const operation=next(),undone:any=await revert(seen,dates.id,'undo',operation);
    assert.deepEqual([undone.title,undone.priority,undone.start_on,undone.due_on,undone.due_time,undone.status,undone.notes],['Write the long report',1,null,'2030-01-04',null,'doing','Draft first']);
    assert.deepEqual(undone.activity[0].changes.undone,{mode:'undo',entry:dates.id});
    assert.deepEqual([undone.activity[0].actor,undone.activity[0].origin,undone.activity[0].changes.priority],[{kind:'owner'},'dashboard',{from:3,to:1}]);
    assert.equal(undone.revision,seen.revision+1);
    // The same request again changes nothing more; the same operation for another entry is refused.
    assert.equal((await revert(seen,dates.id,'undo',operation)).revision,undone.revision);
    await assert.rejects(revert(seen,entry(seen,'title').id,'undo',operation),{status:409,code:'task_operation_conflict'});
    // An entry whose fields changed again since cannot be undone on its own; the undo itself can.
    assert.deepEqual([entry(undone,'start_on').undo,undone.activity[0].undo],[true,true]);
    assert.equal(undone.activity.find((item:any)=>item.id===dates.id).undo,false);
    await assert.rejects(revert(undone,dates.id,'undo'),{status:409,code:'task_changed_since'});
    const redone:any=await revert(undone,undone.activity[0].id,'undo');
    assert.deepEqual(shown(redone),latest,'undoing the undo brings the change back');
    assert.deepEqual(redone.activity[0].changes.undone,{mode:'undo',entry:undone.activity[0].id});

    // Undo of an older entry leaves later changes to other fields alone.
    const titled:any=await revert(redone,entry(seen,'title').id,'undo');
    assert.deepEqual([titled.title,titled.status,titled.priority],['Write the report','doing',3]);

    // Restore: the task as it was right after an entry, every field, people, links, columns and attachments too.
    const restored:any=await revert(titled,dates.id,'restore');
    assert.deepEqual(shown(restored),second);
    assert.deepEqual(restored.activity[0].changes.undone,{mode:'restore',entry:dates.id});
    const made=seen.activity.at(-1);
    const original:any=await revert(restored,made.id,'restore');
    assert.deepEqual(shown(original),first,'back to the task as it was made');
    // A restore is one change, so one undo takes it back.
    const forward:any=await revert(original,original.activity[0].id,'undo');
    assert.deepEqual(shown(forward),second);
    const rich:any=await revert(forward,entry(seen,'notes').id,'restore');
    assert.deepEqual(shown(rich),[...latest.slice(0,2),'todo',...latest.slice(3)],'the version before the status changed');

    // Done, archive and trash go back the same way.
    let closed:any=await edit(rich,{state:'done'});closed=await edit(closed,{archived:true});closed=await edit(closed,{trashed:true});
    closed=await s.tasks.get(owner,task.id);
    const open:any=await revert(closed,entry(closed,'state').id,'undo').catch(error=>error);
    assert.equal(open.code,'task_in_trash','a task in the trash is taken out first');
    const out:any=await revert(closed,entry(closed,'trashed').id,'undo');
    assert.equal(out.deleted_at,null);
    const reopened:any=await revert(out,entry(seen,'notes').id,'restore');
    assert.deepEqual([reopened.state,reopened.status,reopened.archived_at,reopened.done_at],['open','todo',null,null]);

    // Bad requests, a stale copy, and entries of another task.
    await assert.rejects(revert(reopened,made.id,'redo'),{status:400,code:'invalid_task_revert'});
    await assert.rejects(revert(reopened,'abc','undo'),{status:400,code:'invalid_task_revert'});
    await assert.rejects(revert(reopened,made.id,'undo'),{status:409,code:'task_version_unavailable'});
    await assert.rejects(revert(seen,entry(seen,'title').id,'restore'),{status:409,code:'task_revision_conflict'});
    const foreign=(await s.tasks.get(owner,other.id)).activity[0].id;
    await assert.rejects(revert(reopened,foreign,'undo'),{status:404,code:'task_change_not_found'});
    await assert.rejects(revert({...reopened,id:digest('no task')},made.id,'undo'),{status:404,code:'task_not_found'});
    await assert.rejects(s.tasks.revert({admin:false,scope:null} as Reader,task.id,{operation_id:next(),expected_revision:reopened.revision,activity:made.id,mode:'restore'}),{status:403});

    // A reminder change is not part of a version: it neither goes back nor stands in the way.
    let timed:any=await add({title:'Call the venue',due_on:'2030-02-01'});
    timed=await edit(timed,{title:'Call the venue again'});
    timed=await edit(timed,{reminders:['2030-01-31T08:00:00Z']});
    timed=await s.tasks.get(owner,timed.id);
    assert.deepEqual(timed.activity.map((item:any)=>[Object.keys(item.changes).join(),item.undo,item.restore]),[['reminders',false,false],['title',true,false],['created',false,true]]);
    const plain:any=await revert(timed,timed.activity.at(-1).id,'restore');
    assert.deepEqual([plain.title,plain.reminders.length],['Call the venue',1]);

    // A move to another list changes who sees the task: it is not undone here, and no version before it is restored.
    let moved:any=await add({title:'Book the hall'});
    moved=await edit(moved,{priority:'high'});moved=await edit(moved,{scope:launch});moved=await edit(moved,{title:'Book the big hall'});
    moved=await s.tasks.get(owner,moved.id);
    assert.deepEqual(moved.activity.map((item:any)=>[Object.keys(item.changes)[0],item.undo,item.restore]),[['title',true,false],['project_id',false,true],['priority',true,false],['created',false,false]]);
    await assert.rejects(revert(moved,entry(moved,'project_id').id,'undo'),{status:409,code:'task_version_unavailable'});
    await assert.rejects(revert(moved,entry(moved,'priority').id,'restore'),{status:409,code:'task_version_unavailable'});
    const inList:any=await revert(moved,entry(moved,'project_id').id,'restore');
    assert.deepEqual([inList.title,inList.project_id,inList.priority],['Book the hall',launch,3]);
    const calm:any=await revert(inList,entry(moved,'priority').id,'undo');
    assert.equal(calm.priority,0);

    // What was kept may no longer fit: a status removed since.
    let staged:any=await add({title:'Print the tickets',status:'waiting'});
    staged=await edit(staged,{status:'doing'});
    const now=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:now.revision,statuses:now.statuses.filter((status:any)=>status.id!=='waiting')});
    staged=await s.tasks.get(owner,staged.id);
    await assert.rejects(revert(staged,entry(staged,'status_id').id,'undo'),{status:409,code:'task_version_unavailable'});

    // Or a task it waited on, deleted for good since.
    let gone:any=await add({title:'Order the paper'}),waits:any=await add({title:'Print the posters',blocked_by:[gone.id]});
    waits=await edit(waits,{blocked_by:[]});
    gone=await edit(gone,{trashed:true});await s.tasks.remove(owner,gone.id);
    waits=await s.tasks.get(owner,waits.id);
    await assert.rejects(revert(waits,entry(waits,'blocked_by').id,'undo'),{status:409,code:'task_version_unavailable'});
    assert.equal((await s.tasks.get(owner,waits.id)).revision,waits.revision,'a refused put-back changes nothing');

    // What a change replaced is kept beside its entry, as the request that puts it back; making a task keeps nothing.
    const stored=(await stores.control.query('SELECT before FROM owner_task_activity WHERE task_id=$1 ORDER BY id LIMIT 2',[task.id])).rows;
    assert.deepEqual(stored,[{before:null},{before:{title:'Write the report'}}]);
  } finally {restore();await stores.close();await rm(root,{recursive:true,force:true});}
});
