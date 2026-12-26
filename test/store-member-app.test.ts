import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {installChatsForTest} from '../src/chats.js';
import {honchoEngine} from '../src/memory/honcho.js';
import type {MemberDetail,MemberTask} from '../src/member-app-wire.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {MEMBER_RECHECK_HOURS,joinedGroups} from '../src/stores/member-reads.js';
import {memberTaskViews} from '../src/stores/member-task-views.js';
import {TaskRepository,type MemberAppPrincipal} from '../src/stores/tasks.js';
import {moveGroupTasks} from '../src/stores/projects.js';
import {fixtureServices} from './fixture-agent.js';
import {ALI,CANARY_LABEL,GP1,GP1_TOPIC,GP1_TOPIC_KEY,GP2,GP3,GP4,GP_GROUP_IDS,GUS,MEMBER_GP,MEMBER_APP_REACH,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT,MEMBER_GP_ID,MEMBER_NG_ACCOUNT,MEMBER_NG_CHAT,MEMBER_NG_ID,
  NG1,NG2,NG_GROUP_IDS,OWNER,P1,P2,fixtureChats,fixtureDirectory,memberAppMembers,seedAssignee,seedChats,seedGroups,seedMembers} from './fixture-groups.js';

// The members' app's task methods (step 5, ADR-0265 D5-D8), called as the member listener calls them, with the member
// it checked: Mira (MEMBER_GP) with GP3 switched on is the "Bob" case, in GP1 and GP3 and gone from GP2, all three in P1,
// so her board is P1's whole list, GP2's tasks too (ADR-0276); Nils (MEMBER_NG) reads the other fixture family, P2. What
// the owner keeps to themselves, and the other project's tasks, are planted with marks, and no answer to the member may
// hold one.

const fixture={skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000};
const served=[...GP_GROUP_IDS,...NG_GROUP_IDS];
const owner:Reader={admin:true,scope:null};
const MARKS=['PERSONALMARK','OWNERCOLMARK','OWNERNAMEMARK','PREJOINMARK','OTHERPROJECTMARK'];
const later=(hours:number)=>new Date(Date.now()+hours*3600000);
/** An ISO time with an offset, as the page sends it from the phone's own zone. */
const atOffset=(date:Date)=>{const shifted=new Date(date.getTime()+5.5*3600000);shifted.setUTCSeconds(0,0);return shifted.toISOString().slice(0,16)+'+05:30';};
const minuteOf=(text:string)=>Math.floor(Date.parse(text)/60000);

async function open() {
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-member-app-'));
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  const restore=installChatsForTest(fixtureDirectory(served));
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest('member-app-tasks'),policy:()=>policy,
    runtime:async operation=>{if(operation==='guard.detect')return {literals:[]};throw Error('runtime_not_expected');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  // Mira with GP3 on; NG1 and NG2 both in P2, Nils switched off in NG2.
  await seedChats(stores.control,fixtureChats(served));await seedMembers(stores.control,memberAppMembers());await seedGroups(stores.control);
  await stores.control.query('UPDATE member_chats SET enabled=true WHERE member_id=$1 AND chat_id=$2',[MEMBER_GP_ID,GP3]);
  await stores.control.query(`INSERT INTO project_assignments(space_id,project_id,mode,revision) SELECT space,$1,'assigned',1 FROM unnest($2::text[]) space
    ON CONFLICT(space_id) DO NOTHING`,[P2,[NG1,NG2]]);
  await stores.control.query(`INSERT INTO member_chats(member_id,chat_id,enabled) VALUES($1,$2,false) ON CONFLICT(member_id,chat_id) DO UPDATE SET enabled=false`,[MEMBER_NG_ID,NG2]);
  await stores.control.query('UPDATE chat_memberships SET checked_at=now()');
  return {stores,s,close:async()=>{restore();await stores.close();await rm(root,{recursive:true,force:true});}};
}
/** The member as the member listener builds them: their joined groups confirmed within MEMBER_RECHECK_HOURS, one board
 * per active project, each the project's whole list (ADR-0276). */
async function principal(db:pg.Pool,member:string,account:string,chat:string,changes:Partial<MemberAppPrincipal>={}):Promise<MemberAppPrincipal> {
  const groups=(await joinedGroups(db,member,{owner:OWNER,freshHours:MEMBER_RECHECK_HOURS})).filter(group=>group.fresh).map(group=>group.chat);
  const views=await memberTaskViews(db,groups);
  return {member,account,accounts:[account],name:'Mira',mode:'write',reminders:{available:true},views,chat,...changes};
}
/** No owner's mark, private field or other project's group in what a member reads; `others` adds what this member's
 * boards never hold (another project's group ids, by default GP4, which is in no project of Mira's). */
const leaks=(value:unknown,why:string,others:readonly string[]=[GP4])=>{
  const text=JSON.stringify(value);
  for(const mark of MARKS)assert.ok(!text.includes(mark),`${why} shows ${mark}`);
  for(const word of ['time_zone','"revision"','"people"','CANARY-LABEL Lone','"origin"','"external"','"source_event"','"position"','created_by_account','Asia/Kolkata',...others])
    assert.ok(!text.includes(word),`${why} shows ${word}`);
};

test('the members\' app reads each board\'s whole project list, every group\'s tasks, from when each task joined, with no owner\'s names, private columns or time zone',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    const settings=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:settings.revision,time_zone:'Asia/Kolkata',properties:[{id:'effort',name:'Effort',type:'number',shared:true},
      {id:'secret',name:'Secret',type:'text'},{id:'lead',name:'Lead',type:'person',shared:true}]});
    const person=digest('member-app:person');
    await db.query("INSERT INTO memory_entities(id,kind,name,state) VALUES($1,'person','OWNERNAMEMARK','active')",[person]);
    const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:'member-app:'+name,...body});
    // A personal task with a comment, then put on GP1's board: the comment stays the owner's.
    const personal=await add('joined',{title:'Book the hall'});
    await s.tasks.comment(owner,personal.id,{operation_id:'member-app:prejoin',text:'PREJOINMARK'});
    const joined=await s.tasks.update(owner,personal.id,{operation_id:'member-app:join',expected_revision:personal.revision,scope:P1,group:GP1,
      assignees:[person],people:[person],properties:{Effort:3,Secret:'OWNERCOLMARK',Lead:[person]},reminders:[later(48).toISOString()]});
    const inGp3=await add('gp3',{title:'Print the flyers',scope:P1,group:GP3,tags:['Print']});
    const onP1=await add('p1',{title:'Plan the party',scope:P1,group:null,tags:['Plan']});
    // GP2, which she left, is still a group of P1: its task is on her board, labelled GP2 (ADR-0276).
    const inGp2=await add('gp2',{title:'Hire the band',scope:P1,group:GP2,tags:['Music']});
    const mine=await add('personal',{title:'PERSONALMARK renew the passport'});
    // A subtask labelled with another group than its parent's is on the board too, and counted.
    const otherSub=await add('other-sub',{title:'Order the cake',parent:onP1.id,group:GP2});
    const seenSub=await add('seen-sub',{title:'Buy candles',parent:onP1.id});
    const inGp4=await add('gp4',{title:'OTHERPROJECTMARK no board for this',scope:P2,group:GP4});
    // A task of P1 labelled with a group that is not one of P1's now: on the board, with no group.
    const strayLabel=await add('stray',{title:'Return the keys',scope:P1,group:GP4});

    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    assert.deepEqual(mira.views,[{project:P1,name:'P1',home:GP1}],'one board: P1, her first group its home; P2 is none of hers');
    const page=await s.tasks.memberList(mira,{project:P1});
    assert.deepEqual(page.tasks.map(task=>task.id).sort(),[joined.id,inGp3.id,onP1.id,inGp2.id,strayLabel.id].sort(),
      'every top task of P1, GP2\'s too; never a personal task, another project\'s or a subtask');
    assert.equal(page.tasks.find(task=>task.id===inGp2.id)!.group,GP2,'another group of P1 shows by its id, which /me names');
    assert.equal(page.tasks.find(task=>task.id===strayLabel.id)!.group,null,'a group outside P1 shows as none');
    assert.deepEqual(page.tags,['Music','Plan','Print'],'the tags of the board\'s tasks');
    assert.equal(page.next,null);
    assert.deepEqual(Object.keys(page).sort(),['columns','next','statuses','tags','tasks','turns']);
    assert.deepEqual(page.columns,[{id:'effort',name:'Effort',type:'number'}],'only shared columns, never a private or person one');
    assert.ok(page.statuses.length>0&&page.statuses.every(item=>typeof item.id==='string'&&typeof item.name==='string'&&['open','done','dropped'].includes(item.state)));
    assert.deepEqual(page.statuses.map(item=>item.id),settings.statuses.map(item=>item.id),'every status, in the owner\'s order');
    leaks(page,'the list');
    await assert.rejects(s.tasks.memberList(mira,{project:P2}),{status:403,code:'task_scope_denied'});
    await assert.rejects(s.tasks.memberList(mira,{project:P1,person} as any),{status:400,code:'task_filter_not_allowed'});
    for(const id of [mine.id,inGp4.id,digest('no such task')])await assert.rejects(s.tasks.memberGet(mira,id),{status:404,code:'task_not_found'},id);
    assert.equal((await s.tasks.memberGet(mira,otherSub.id)).parent_id,onP1.id);
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,group:GP3})).tasks.map(task=>task.id),[inGp3.id]);
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,group:GP2})).tasks.map(task=>task.id),[inGp2.id],'any group of P1 filters');
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,group:GP4})).tasks,[],'a group outside P1 finds nothing');
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,tag:'print'})).tasks.map(task=>task.id),[inGp3.id]);
    // ADR-0410: a task left alone for longer than the owner's days is under Backlog, and no longer on the open list.
    await db.query(`UPDATE owner_tasks SET updated_at=now()-interval '31 days' WHERE id=$1`,[inGp3.id]);
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,group:GP3})).tasks,[]);
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,state:'backlog'})).tasks.map(task=>task.id),[inGp3.id]);
    await assert.rejects(s.tasks.memberList(mira,{project:P1,state:'backlog',trash:true}),{status:400,code:'task_filter_not_allowed'});
    await db.query('UPDATE owner_tasks SET updated_at=now() WHERE id=$1',[inGp3.id]);

    // The joined task: no people, assignees or person column, only shared columns, no comment or history from before.
    const row=page.tasks.find(task=>task.id===joined.id)!,detail=await s.tasks.memberGet(mira,joined.id);
    leaks(detail,'the drawer');
    assert.deepEqual(row.properties,{effort:3});
    assert.deepEqual([row.assignees,row.assignees_other],[[],1],'an assignee bound to no Telegram account is only counted');
    assert.equal(row.comments,0,'the earlier comment is not counted');
    assert.deepEqual(detail.comment_list,[]);
    assert.deepEqual(detail.activity.map(item=>item.changes),[{project_id:{to:P1},group_id:{to:GP1},properties:true,reminders:true,assignees:true}],
      'history starts when it joined, shows only where it went, that assignees changed but never who, and never that people were named');
    assert.match(row.version,/^[a-f0-9]{32}$/);
    assert.deepEqual([row.created_at,row.created_by,row.on_board_since!==null],[undefined,undefined,true],'made elsewhere: when it joined, not when or by whom it was made');
    assert.ok(Date.parse(row.updated_at)>=Date.parse(row.on_board_since!));
    assert.deepEqual(row.reminders,{mine:[],others:1},'the owner\'s reminder counts, never whose');
    // Made on the board: when and by whom.
    const party=page.tasks.find(task=>task.id===onP1.id)!;
    assert.deepEqual([typeof party.created_at,party.created_by],['string',{kind:'owner'}]);
    assert.deepEqual(party.subtasks,{open:2,total:2},'every subtask, whatever its group');
    assert.deepEqual((await s.tasks.memberGet(mira,onP1.id)).children.map(item=>item.id).sort(),[otherSub.id,seenSub.id].sort());
    // Exactly the fields the contract names.
    const fields=['id','version','project','group','parent_id','title','status','state','priority','start_on','start_time','due_on','due_time','tags','branches','properties','subtasks',
      'assignees','assignees_other','comments','archived','trashed','mine','on_board_since','created_at','updated_at','done_at','created_by','finished_by','reminders'];
    for(const task of page.tasks)assert.deepEqual(Object.keys(task).filter(key=>!fields.includes(key)),[],task.title);
    assert.deepEqual(Object.keys(detail).filter(key=>![...fields,'notes','repeat','blocked_by','related','duplicate_of','children','attachments','comment_list','activity','code'].includes(key)),[]);

    // A group not confirmed within MEMBER_RECHECK_HOURS no longer brings a board; GP1 still does, with the whole list.
    await db.query(`UPDATE chat_memberships SET checked_at=now()-interval '7 hours' WHERE chat_id=$1 AND account_id=$2`,[GP3,MEMBER_GP_ACCOUNT]);
    const stale=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    assert.deepEqual((await s.tasks.memberList(stale,{project:P1})).tasks.map(task=>task.id).sort(),[joined.id,inGp3.id,onP1.id,inGp2.id,strayLabel.id].sort());
    await db.query(`UPDATE chat_memberships SET checked_at=now()-interval '7 hours' WHERE chat_id=$1 AND account_id=$2`,[GP1,MEMBER_GP_ACCOUNT]);
    const none=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    assert.deepEqual(none.views,[],'with no fresh group in P1, no board');
    await assert.rejects(s.tasks.memberGet(none,inGp3.id),{status:404});
    await db.query(`UPDATE chat_memberships SET checked_at=now() WHERE chat_id=ANY($1::text[]) AND account_id=$2`,[[GP1,GP3],MEMBER_GP_ACCOUNT]);
    // No board at all: every project is refused.
    await assert.rejects(s.tasks.memberList({...mira,views:[]},{project:P1}),{status:403,code:'task_scope_denied'});
    assert.deepEqual(await s.tasks.memberReminders({...mira,views:[]}),[]);

    // A task in one of GP1's topics shows under GP1, which her groups name.
    const inTopic=await add('topic',{title:'Topic task',scope:P1,group:GP1_TOPIC});
    assert.equal((await s.tasks.memberGet(mira,inTopic.id)).group,GP1);
    assert.ok((await s.tasks.memberList(mira,{project:P1,group:GP1})).tasks.some(task=>task.id===inTopic.id));

    // The other family: Nils, through NG1, reads P2's whole list: NG2's task too, where he is switched off, and the task
    // labelled GP4, which is in no project, with no group; never P1's.
    const inNg1=await add('ng1',{title:'Fix the gate',scope:P2,group:NG1}),inNg2=await add('ng2',{title:'Paint the wall',scope:P2,group:NG2});
    const nils=await principal(db,MEMBER_NG_ID,MEMBER_NG_ACCOUNT,MEMBER_NG_CHAT,{name:'Nils'});
    assert.deepEqual(nils.views.map(view=>[view.project,view.home]),[[P2,NG1]]);
    const ng=await s.tasks.memberList(nils,{project:P2});
    assert.deepEqual(ng.tasks.map(task=>task.id).sort(),[inNg1.id,inNg2.id,inGp4.id].sort());
    assert.deepEqual(ng.tasks.map(task=>[task.id,task.group]).sort(),[[inNg1.id,NG1],[inNg2.id,NG2],[inGp4.id,null]].sort());
    leaks(ng.tasks.filter(task=>task.id!==inGp4.id),'the other family',[GP1,GP2,GP3,GP4,'Hire the band','Print the flyers']);
    for(const id of [inGp2.id,inGp3.id,mine.id])await assert.rejects(s.tasks.memberGet(nils,id),{status:404},'never P1\'s or a personal task');
  } finally {await close();}
});

test('the members\' app writes as the member: read refuses every write, write changes any task they see, refused fields, conflicts, replays, trash and reminders',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    const settings=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:settings.revision,properties:[{id:'effort',name:'Effort',type:'number',shared:true},{id:'lead',name:'Lead',type:'person',shared:true},
      {id:'client',name:'Client',type:'person'},{id:'secret',name:'Secret',type:'text'}]});
    const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:'member-app-writes:'+name,...body});
    const theirs=await add('theirs',{title:'Paint the door',scope:P1,group:GP3});
    const inGp2=await add('gp2',{title:'Hire the band',scope:P1,group:GP2});
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const reader={...mira,mode:'read' as const,reminders:{available:false as const,reason:'read_only' as const}};
    const op=(name:string)=>'op-'+name+'-0000';
    const version=async(id:string)=>(await s.tasks.memberGet(mira,id)).version;

    // Read only: every write is refused and nothing changes.
    const before=await s.tasks.get(owner,theirs.id);
    await assert.rejects(s.tasks.memberCreate(reader,{operation_id:op('read-add'),project:P1,title:'Nope'}),{status:403,code:'task_read_only'});
    await assert.rejects(s.tasks.memberUpdate(reader,theirs.id,{operation_id:op('read-edit'),expected_version:await version(theirs.id),patch:{state:'done'}}),{status:403,code:'task_read_only'});
    await assert.rejects(s.tasks.memberUpdate(reader,theirs.id,{operation_id:op('read-trash'),expected_version:await version(theirs.id),patch:{trashed:true}}),{status:403,code:'task_read_only'});
    await assert.rejects(s.tasks.memberComment(reader,theirs.id,{operation_id:op('read-comment'),text:'Hi'}),{status:403,code:'task_read_only'});
    assert.deepEqual(await s.tasks.get(owner,theirs.id),before);
    assert.equal((await s.tasks.memberGet(reader,theirs.id)).title,'Paint the door','read still reads');

    // Add: by default in her first group on the board, made by her, in the app.
    const made=await s.tasks.memberCreate(mira,{operation_id:op('add'),project:P1,title:'Bring chairs',tags:['Setup'],properties:{Effort:2}});
    assert.deepEqual([made.group,made.created_by,made.mine,made.properties,made.reminders],[GP1,{kind:'member',name:'Mira'},true,{effort:2},{mine:[],others:0}]);
    const stored=(await db.query('SELECT origin,created_by_account,group_id FROM owner_tasks WHERE id=$1',[made.id])).rows[0];
    assert.deepEqual(stored,{origin:'app',created_by_account:MEMBER_GP_ACCOUNT,group_id:GP1});
    assert.deepEqual((await db.query('SELECT field,by,account_id,chat_id,group_id,via FROM owner_task_writers WHERE task_id=$1',[made.id])).rows,
      [{field:'title',by:'person',account_id:MEMBER_GP_ACCOUNT,chat_id:null,group_id:null,via:'app'}],'her private chat is never stored as a place');
    assert.equal((await s.tasks.memberCreate(mira,{operation_id:op('add'),project:P1,title:'Bring chairs',tags:['Setup'],properties:{Effort:2}})).id,made.id,'the same operation again');
    await assert.rejects(s.tasks.memberCreate(mira,{operation_id:op('add'),project:P1,title:'Bring tables'}),{status:409,code:'task_operation_conflict'});
    const whole=await s.tasks.memberCreate(mira,{operation_id:op('whole'),project:P1,title:'Tell everyone',group:null});
    assert.equal(whole.group,null,'the whole project when she asks');
    const sweep=await s.tasks.memberCreate(mira,{operation_id:op('gp3'),project:P1,title:'Sweep',group:GP3});
    assert.equal(sweep.group,GP3);
    assert.equal((await s.tasks.memberCreate(mira,{operation_id:op('sub'),project:P1,title:'Count chairs',parent:theirs.id})).group,GP3,'a subtask takes its parent\'s group');
    assert.equal((await s.tasks.memberCreate(mira,{operation_id:op('sub-label'),project:P1,title:'Count cups',parent:theirs.id,group:GP1})).group,GP1,
      'or the group she names');
    // Any group of P1 labels a task, GP2 which she left too, and a task of GP2 takes subtasks (ADR-0276).
    const band=await s.tasks.memberCreate(mira,{operation_id:op('gp2'),project:P1,title:'Book the band',group:GP2});
    assert.equal(band.group,GP2);
    assert.equal((await s.tasks.memberCreate(mira,{operation_id:op('parent'),project:P1,title:'Pick the songs',parent:inGp2.id})).group,GP2);
    // A group outside P1 is refused; a private chat is never a task's group.
    await assert.rejects(s.tasks.memberCreate(mira,{operation_id:op('gp4'),project:P1,title:'Sneak',group:GP4}),{status:403,code:'task_group_denied'});
    await assert.rejects(s.tasks.memberCreate(mira,{operation_id:op('private'),project:P1,title:'Sneak',group:MEMBER_GP_CHAT}),{status:400,code:'invalid_task_group'});
    await assert.rejects(s.tasks.memberCreate(mira,{operation_id:op('p2'),project:P2,title:'Sneak'}),{status:403,code:'task_scope_denied'});
    for(const [field,value] of [['people',[]],['external',{notion:'x'}],['scope',P1],['position',1],['expected_revision',1],
      ['attachments',[{kind:'message',id:digest('m')}]]] as const)
      await assert.rejects(s.tasks.memberCreate(mira,{operation_id:op('field'),project:P1,title:'Sneak',[field]:value}),{status:403,code:'task_field_not_allowed'},field);
    // A column the page does not show answers as a name no column has: a person column, shared or private, a private
    // column, or none at all, so guessing tells no column's name.
    for(const properties of [{Lead:[]},{lead:[]},{Client:'x'},{client:'x'},{Secret:'x'},{Nobody:'x'}])
      await assert.rejects(s.tasks.memberCreate(mira,{operation_id:op('column'),project:P1,title:'Sneak',properties}),{status:400,code:'unknown_task_property'},JSON.stringify(properties));
    await assert.rejects(s.tasks.memberCreate(mira,{operation_id:op('unknown'),project:P1,title:'Sneak',origin:'dashboard'}),{status:400,code:'unknown_task_field'});
    await assert.rejects(s.tasks.memberCreate(mira,{operation_id:'x',project:P1,title:'Sneak'}),{status:400,code:'invalid_operation_id'});

    // Edit someone else's task; a stale version is a conflict; the same write again replays.
    const v1=await version(theirs.id);
    const renamed=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('rename'),expected_version:v1,patch:{title:'Paint the front door'}});
    assert.equal(renamed.title,'Paint the front door');assert.notEqual(renamed.version,v1);
    assert.equal((await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('rename'),expected_version:v1,patch:{title:'Paint the front door'}})).version,renamed.version,
      'a retry whose answer was lost replays');
    await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('stale'),expected_version:v1,patch:{title:'Paint it red'}}),{status:409,code:'conflict'});
    await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('forged'),expected_version:'1',patch:{title:'Paint it red'}}),{status:409,code:'conflict'});
    for(const patch of [{people:[]},{scope:P1},{expected_revision:1}])
      await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('refused'),expected_version:renamed.version,patch}),{status:403,code:'task_field_not_allowed'});
    for(const properties of [{Lead:[]},{Client:'x'},{Nobody:'x'}])
      await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('refused'),expected_version:renamed.version,patch:{properties}}),{status:400,code:'unknown_task_property'});
    await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('move'),expected_version:renamed.version,patch:{group:GP4}}),{status:403,code:'task_group_denied'});
    await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('move-private'),expected_version:renamed.version,patch:{group:MEMBER_GP_CHAT}}),
      {status:400,code:'invalid_task_group'});
    // GP2's task is hers to change, and so is its label.
    const band2=await s.tasks.memberUpdate(mira,inGp2.id,{operation_id:op('gp2-edit'),expected_version:await version(inGp2.id),patch:{title:'Hire the brass band',group:GP1}});
    assert.deepEqual([band2.title,band2.group],['Hire the brass band',GP1]);
    await s.tasks.memberUpdate(mira,inGp2.id,{operation_id:op('gp2-back'),expected_version:band2.version,patch:{group:GP2}});
    // Finish, reopen, trash someone else's task and restore it; archive.
    const done=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('finish'),expected_version:renamed.version,patch:{state:'done'}});
    assert.deepEqual([done.state,done.finished_by],['done',{kind:'member',name:'Mira'}]);
    const reopened=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('reopen'),expected_version:done.version,patch:{state:'open'}});
    const trashed=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('trash'),expected_version:reopened.version,patch:{trashed:true}});
    assert.equal(trashed.trashed,true);
    assert.ok((await s.tasks.memberList(mira,{project:P1,trash:true})).tasks.some(task=>task.id===theirs.id));
    assert.ok(!(await s.tasks.memberList(mira,{project:P1})).tasks.some(task=>task.id===theirs.id));
    await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('in-trash'),expected_version:trashed.version,patch:{title:'x'}}),{status:409,code:'task_in_trash'});
    const restored=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('restore'),expected_version:trashed.version,patch:{trashed:false}});
    assert.equal(restored.trashed,false);
    // A subtask trashed on its own, under a task that is not in the trash, is found in the trash and restored there.
    const step=await s.tasks.memberCreate(mira,{operation_id:op('step'),project:P1,title:'Sand the door',parent:theirs.id});
    const binned=await s.tasks.memberUpdate(mira,step.id,{operation_id:op('step-trash'),expected_version:step.version,patch:{trashed:true}});
    assert.ok((await s.tasks.memberList(mira,{project:P1,trash:true})).tasks.some(task=>task.id===step.id),'listed in the trash');
    assert.ok(!(await s.tasks.memberGet(mira,theirs.id)).children.some(item=>item.id===step.id));
    assert.equal((await s.tasks.memberUpdate(mira,step.id,{operation_id:op('step-restore'),expected_version:binned.version,patch:{trashed:false}})).trashed,false);
    assert.ok((await s.tasks.memberGet(mira,theirs.id)).children.some(item=>item.id===step.id));
    // A subtask trashed with its parent stays under it: only the parent is at the trash's top.
    const both=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('both-trash'),expected_version:(await s.tasks.memberGet(mira,theirs.id)).version,patch:{trashed:true}});
    const binList=(await s.tasks.memberList(mira,{project:P1,trash:true})).tasks.map(task=>task.id);
    assert.ok(binList.includes(theirs.id)&&!binList.includes(step.id));
    await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('both-restore'),expected_version:both.version,patch:{trashed:false}});
    const archived=await s.tasks.memberUpdate(mira,whole.id,{operation_id:op('archive'),expected_version:whole.version,patch:{archived:true}});
    assert.equal(archived.archived,true);
    assert.deepEqual((await db.query('SELECT DISTINCT origin FROM owner_task_activity WHERE task_id=$1 AND origin<>$2',[theirs.id,'dashboard'])).rows,[{origin:'app'}]);
    assert.equal((await s.tasks.memberList(mira,{project:P1,state:'done'})).tasks.length,0);

    // Comments: added as her; never removed; not on a task she does not see.
    const talked=await s.tasks.memberComment(mira,theirs.id,{operation_id:op('comment'),text:'Bought the paint'});
    assert.deepEqual(talked.comment_list.map(item=>[item.body,item.author]),[['Bought the paint',{kind:'member',name:'Mira'}]]);
    assert.equal((await db.query('SELECT origin FROM owner_task_comments WHERE task_id=$1',[theirs.id])).rows[0].origin,'app');
    await assert.rejects(s.tasks.memberComment(mira,theirs.id,{operation_id:op('remove'),remove:talked.comment_list[0]!.id}),{status:403,code:'task_field_not_allowed'});
    assert.equal((await s.tasks.memberComment(mira,inGp2.id,{operation_id:op('gp2-comment'),text:'Which band?'})).comment_list.length,1,'GP2\'s task takes her comment');
    assert.equal((await s.tasks.get(owner,theirs.id)).comments.length,1);

    // Reminders: her own only, with an offset; the owner's and another member's stay and show as a count.
    await db.query(`INSERT INTO owner_task_reminders(id,task_id,remind_at,set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id)
      VALUES($1,$2,now()+interval '3 days','person',$3,'Nils',$4,$4)`,[digest('other reminder'),theirs.id,MEMBER_NG_ACCOUNT,GP3]);
    const owned=await s.tasks.get(owner,theirs.id);
    await s.tasks.update(owner,theirs.id,{operation_id:'member-app-writes:owner-reminder',expected_revision:owned.revision,reminders:[...owned.reminders.map((item:any)=>item.at),later(80).toISOString()]});
    let current=await s.tasks.memberGet(mira,theirs.id);
    assert.deepEqual(current.reminders,{mine:[],others:2});
    const first=atOffset(later(24)),second=atOffset(later(30));
    await assert.rejects(s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('no-offset'),expected_version:current.version,patch:{reminders:[first.slice(0,16)]}}),
      {status:400,code:'invalid_task_reminder'},'never read in the owner\'s time zone');
    current=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('remind'),expected_version:current.version,patch:{reminders:[first,second]}});
    assert.deepEqual([current.reminders.mine.map(item=>minuteOf(item.at)),current.reminders.others,current.mine],[[minuteOf(first),minuteOf(second)],2,true]);
    assert.deepEqual((await db.query(`SELECT DISTINCT set_via,set_in_chat_id,set_in_group_id,set_by_account_id FROM owner_task_reminders WHERE task_id=$1 AND set_by_name='Mira'`,[theirs.id])).rows,
      [{set_via:'app',set_in_chat_id:null,set_in_group_id:null,set_by_account_id:MEMBER_GP_ACCOUNT}]);
    // Another's reminder at her minute never stands in for hers: Nils's, at a time she cannot see.
    const nilsAt=(await db.query('SELECT remind_at FROM owner_task_reminders WHERE id=$1',[digest('other reminder')])).rows[0].remind_at as Date;
    current=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('same-minute'),expected_version:current.version,patch:{reminders:[first,second,atOffset(nilsAt)]}});
    assert.deepEqual([current.reminders.mine.length,current.reminders.others],[3,2],'hers at Nils\'s minute is set, and his still counts');
    current=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('same-minute-off'),expected_version:current.version,patch:{reminders:[first,second]}});
    assert.equal((await db.query(`SELECT state FROM owner_task_reminders WHERE id=$1`,[digest('other reminder')])).rows[0].state,'pending','removing hers leaves his');
    const listed=await s.tasks.memberReminders(mira);
    assert.deepEqual(listed.map(item=>[item.task.id,item.task.title,item.task.project,minuteOf(item.at)]),
      [[theirs.id,'Paint the front door',P1,minuteOf(first)],[theirs.id,'Paint the front door',P1,minuteOf(second)]]);
    // One she set on GP2's task before she left GP2 is still hers: the task is on her board (ADR-0276).
    await db.query(`INSERT INTO owner_task_reminders(id,task_id,remind_at,set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id)
      VALUES($1,$2,now()+interval '1 day','person',$3,'Mira',$4,$4)`,[digest('gp2 reminder'),inGp2.id,MEMBER_GP_ACCOUNT,GP2]);
    assert.deepEqual((await s.tasks.memberReminders(mira)).map(item=>item.task.id).sort(),[inGp2.id,theirs.id,theirs.id].sort());
    // "Mine": made by her, or with her reminder.
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,mine:true})).tasks.map(task=>task.id).sort(),[made.id,sweep.id,band.id,theirs.id,inGp2.id].sort(),
      'made by her, or with her reminder');
    // Removing one leaves the others' reminders.
    current=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('unremind'),expected_version:current.version,patch:{reminders:[second]}});
    assert.deepEqual([current.reminders.mine.length,current.reminders.others],[1,2]);
    // One she set from another of her Telegram accounts is hers too: listed as hers, and she removes or changes it.
    const otherAccount=digest('mira second account'),both2={...mira,accounts:[MEMBER_GP_ACCOUNT,otherAccount]};
    await db.query(`INSERT INTO owner_task_reminders(id,task_id,remind_at,set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id)
      VALUES($1,$2,now()+interval '4 days','person',$3,'Mira',$4,$4)`,[digest('second account reminder'),theirs.id,otherAccount,GP3]);
    current=await s.tasks.memberGet(both2,theirs.id);
    assert.deepEqual([current.reminders.mine.length,current.reminders.others],[2,2]);
    assert.equal((await s.tasks.memberReminders(both2)).filter(item=>item.task.id===theirs.id).length,2);
    current=await s.tasks.memberUpdate(both2,theirs.id,{operation_id:op('other-account'),expected_version:current.version,patch:{reminders:[second]}});
    assert.deepEqual([current.reminders.mine.length,current.reminders.others],[1,2],'removed, though set from her other account');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM owner_task_reminders WHERE id=$1',[digest('second account reminder')])).rows[0].n,0);
    // A task in the trash: its reminders leave her list, and come back when it is restored.
    const trashedAgain=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('trash-reminders'),expected_version:current.version,patch:{trashed:true}});
    assert.deepEqual((await s.tasks.memberReminders(mira)).map(item=>item.task.id).filter(id=>id===theirs.id),[]);
    current=await s.tasks.memberUpdate(mira,theirs.id,{operation_id:op('restore-reminders'),expected_version:trashedAgain.version,patch:{trashed:false}});
    assert.equal((await s.tasks.memberReminders(mira)).filter(item=>item.task.id===theirs.id).length,1);
    // Reminders that cannot reach her: removing still works, adding does not.
    const away={...mira,chat:null,reminders:{available:false as const,reason:'private_chat_off' as const}};
    await assert.rejects(s.tasks.memberUpdate(away,theirs.id,{operation_id:op('away-add'),expected_version:current.version,patch:{reminders:[second,first]}}),
      {status:409,code:'member_reminders_unavailable'});
    const off={...mira,reminders:{available:false as const,reason:'reminders_off' as const}};
    await assert.rejects(s.tasks.memberUpdate(off,theirs.id,{operation_id:op('off-add'),expected_version:current.version,patch:{reminders:[second,first]}}),
      {status:403,code:'task_reminders_off'});
    current=await s.tasks.memberUpdate(off,theirs.id,{operation_id:op('off-remove'),expected_version:current.version,patch:{reminders:[]}});
    assert.deepEqual(current.reminders,{mine:[],others:2},'removing her own still works');

    // A repeating task keeps her app reminder, still set in the app, on its next one.
    const weekly=await s.tasks.memberCreate(mira,{operation_id:op('weekly'),project:P1,title:'Water the plants',due_on:later(48).toISOString().slice(0,10),
      repeat:{every:1,unit:'week'}});
    const reminded=await s.tasks.memberUpdate(mira,weekly.id,{operation_id:op('weekly-remind'),expected_version:weekly.version,patch:{reminders:[atOffset(later(40))]}});
    await s.tasks.memberUpdate(mira,weekly.id,{operation_id:op('weekly-done'),expected_version:reminded.version,patch:{state:'done'}});
    const next=(await db.query('SELECT repeated_to FROM owner_tasks WHERE id=$1',[weekly.id])).rows[0].repeated_to;
    assert.deepEqual((await db.query('SELECT set_via,set_in_chat_id FROM owner_task_reminders WHERE task_id=$1',[next])).rows,[{set_via:'app',set_in_chat_id:null}]);
    assert.deepEqual((await db.query('SELECT DISTINCT via FROM owner_task_writers WHERE task_id=$1',[next])).rows,[{via:'app'}]);
  } finally {await close();}
});

test('a member hands a task\'s turn only to someone in the board\'s groups, by token, and the turns they do not see stay (ADR-0452)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    const ali=await seedAssignee(db,CANARY_LABEL,ALI,'Ali T',[GP1]),gus=await seedAssignee(db,'CANARY-LABEL Gus (vendor)',GUS,'Gus T',[GP2]);
    const lone=await seedAssignee(db,'CANARY-LABEL Lone (friend)',null),her=await seedAssignee(db,'CANARY-LABEL Mira (helper)',MEMBER_GP,'Mira T');
    const lights=await s.tasks.create(owner,{operation_id:'member-app-turns:lights',title:'Hang the lights',scope:P1,group:GP1,assignees:[ali,lone]});
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const page=await s.tasks.memberList(mira,{project:P1});
    leaks(page,'the list');
    for(const id of [ali,gus,lone,her])assert.ok(!JSON.stringify(page).includes(id),'no person\'s id');
    assert.deepEqual(page.turns.map(person=>[person.name,person.me===true]),[['CANARY-LABEL Mira (helper)',true],[CANARY_LABEL,false],['CANARY-LABEL Gus (vendor)',false]],
      'the member first, then everyone in a group of P1 by name; someone bound to nobody is not offered');
    assert.ok(page.turns.every(person=>/^[a-f0-9]{32}$/.test(person.id)));
    const token=(name:string)=>page.turns.find(person=>person.name===name)!.id;
    const row=page.tasks.find(task=>task.id===lights.id)!;
    assert.deepEqual([row.assignees,row.assignees_other],[[{name:CANARY_LABEL,id:token(CANARY_LABEL)}],1],'each shown assignee carries the token the turns name them by');
    // Handing the turn to Gus takes it from Ali; Lone, whom she does not see, stays.
    const op=(name:string)=>'member-app-turns:'+name;
    const handed=await s.tasks.memberUpdate(mira,lights.id,{operation_id:op('gus'),expected_version:row.version,patch:{assignees:[token('CANARY-LABEL Gus (vendor)')]}});
    assert.deepEqual([handed.assignees.map(item=>item.name),handed.assignees_other],[['CANARY-LABEL Gus (vendor)'],1]);
    assert.deepEqual((await s.tasks.get(owner,lights.id)).assignees.map((item:any)=>item.id).sort(),[gus,lone].sort());
    // Nobody yet: only those she sees go.
    const none=await s.tasks.memberUpdate(mira,lights.id,{operation_id:op('none'),expected_version:handed.version,patch:{assignees:[]}});
    assert.deepEqual([none.assignees,none.assignees_other],[[],1]);
    assert.deepEqual((await s.tasks.get(owner,lights.id)).assignees.map((item:any)=>item.id),[lone]);
    // A new task can start on her own turn, and is hers.
    const cake=await s.tasks.memberCreate(mira,{operation_id:op('cake'),project:P1,title:'Order the cake',assignees:[token('CANARY-LABEL Mira (helper)')]});
    assert.deepEqual([cake.assignees.map(item=>item.name),cake.mine],[['CANARY-LABEL Mira (helper)'],true]);
    assert.deepEqual((await s.tasks.get(owner,cake.id)).assignees.map((item:any)=>item.id),[her]);
    // Anyone else, by a made-up token or by a person's real id, is refused before anything is written.
    for(const value of [['0'.repeat(32)],[gus],[lone]])
      await assert.rejects(s.tasks.memberUpdate(mira,lights.id,{operation_id:op('sneak'),expected_version:none.version,patch:{assignees:value}}),{status:403,code:'task_person_not_allowed'});
    await assert.rejects(s.tasks.memberUpdate(mira,lights.id,{operation_id:op('shape'),expected_version:none.version,patch:{assignees:'x'}}),{status:400,code:'invalid_task_assignees'});
    // Whose turn it was is never put back by a member: the entry may name someone they do not see.
    const seen=await s.tasks.memberGet(mira,lights.id),entry=seen.activity.find(item=>'assignees' in item.changes)!;
    assert.equal(entry.undo,false);
    // A reader sees the turns, and hands none.
    const reader=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT,{mode:'read'});
    assert.equal((await s.tasks.memberList(reader,{project:P1})).turns.length,3);
    await assert.rejects(s.tasks.memberUpdate(reader,lights.id,{operation_id:op('read'),expected_version:seen.version,patch:{assignees:[]}}),{status:403,code:'task_read_only'});
  } finally {await close();}
});

test('a member puts a board\'s list in an order that holds, with no task changed, until a group posts a newer to-do list (ADR-0452)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:'member-app-order:'+name,scope:P1,group:GP1,...body});
    const first=await add('a',{title:'Order A',priority:0}),second=await add('b',{title:'Order B',priority:3}),third=await add('c',{title:'Order C',priority:0});
    const other=await s.tasks.create(owner,{operation_id:'member-app-order:p2',title:'Elsewhere',scope:P2,group:null});
    // A to-do list GP1 posted before the order: older than it, it no longer orders the list once the order is saved.
    await db.query(`INSERT INTO task_checklists(group_id,message_id,items) VALUES($1,'90',$2::jsonb)`,[GP1,JSON.stringify({x:{task:first.id,n:1}})]);
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const ours=[first.id,second.id,third.id],order=async()=>(await s.tasks.memberList(mira,{project:P1})).tasks.map(task=>task.id).filter(id=>ours.includes(id));
    assert.deepEqual(await order(),[second.id,first.id,third.id],'by priority, then the to-do list');
    const op=(name:string)=>'member-app-order:'+name;
    assert.deepEqual(await s.tasks.memberOrder(mira,{operation_id:op('save'),project:P1,tasks:[third.id,first.id,second.id]}),{});
    assert.deepEqual(await order(),[third.id,first.id,second.id],'the order she put it in');
    assert.equal((await s.tasks.get(owner,third.id)).revision,third.revision,'no task changes: no revision, no history');
    // Done stays as it was; a task left out comes after.
    const fourth=await add('d',{title:'Order D',priority:4});
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1})).tasks.map(task=>task.id).filter(id=>[...ours,fourth.id].includes(id)),[third.id,first.id,second.id,fourth.id]);
    // Saving again replaces it.
    await s.tasks.memberOrder(mira,{operation_id:op('again'),project:P1,tasks:[first.id,third.id]});
    assert.deepEqual(await order(),[first.id,third.id,second.id]);
    // Another project's task, one twice, none, or a reader: refused.
    for(const tasks of [[first.id,other.id],[first.id,first.id],[],['x']])
      await assert.rejects(s.tasks.memberOrder(mira,{operation_id:op('bad'),project:P1,tasks}),{status:400,code:'invalid_task_order'},JSON.stringify(tasks));
    await assert.rejects(s.tasks.memberOrder(mira,{operation_id:op('p2'),project:P2,tasks:[other.id]}),{status:403,code:'task_scope_denied'});
    const reader=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT,{mode:'read'});
    await assert.rejects(s.tasks.memberOrder(reader,{operation_id:op('read'),project:P1,tasks:[first.id]}),{status:403,code:'task_read_only'});
    // A newer to-do list in any of the project's groups takes over: the list is in priority and list order again.
    await db.query(`INSERT INTO task_checklists(group_id,message_id,items) VALUES($1,'100',$2::jsonb)`,[GP2,JSON.stringify({x:{task:third.id,n:1}})]);
    assert.deepEqual(await order(),[second.id,first.id,third.id],'a newer list ends the order: by priority and to-do lists again');
  } finally {await close();}
});

test('the owner drags a task to its place in a list, and the members\' app, the group\'s list and the owner\'s pages show the same order (ADR-0525)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    const op=(name:string)=>'owner-order:'+name;
    const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:op(name),scope:P1,group:GP1,...body});
    const put=async(id:string,name:string,body:Record<string,unknown>)=>s.tasks.update(owner,id,{operation_id:op(name),expected_revision:(await s.tasks.get(owner,id)).revision,...body});
    const a=await add('a',{title:'Dragged A'}),b=await add('b',{title:'Dragged B',priority:3}),c=await add('c',{title:'Dragged C'}),d=await add('d',{title:'Dragged D'});
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    let ours=[a.id,b.id,c.id,d.id];
    const only=(tasks:{id:string}[])=>tasks.map(task=>task.id).filter(id=>ours.includes(id));
    const owned=async(scope:string)=>only((await s.tasks.list(owner,{scope,sort:'listed',parent:'top',limit:'200'})).tasks);
    const same=async(order:string[],why:string)=>{
      assert.deepEqual(await owned(P1),order,why);assert.deepEqual(await owned('all'),order,why+', with every list shown');
      assert.deepEqual(only((await s.tasks.memberList(mira,{project:P1})).tasks),order,why+', in the members\' app');
    };
    await same([b.id,a.id,c.id,d.id],'by priority until someone orders it');
    // Directly before or after another one; no other task moves, and no task gets a revision or history.
    await put(d.id,'1',{place:{before:a.id}});await same([b.id,d.id,a.id,c.id],'before');
    await put(b.id,'2',{place:{after:c.id}});await same([d.id,a.id,c.id,b.id],'after, to the end');
    const still=await s.tasks.get(owner,b.id);
    assert.equal(still.revision,b.revision);assert.equal(still.activity.length,(await s.tasks.get(owner,c.id)).activity.length);
    // The same request again changes nothing.
    await put(c.id,'3',{place:{before:d.id}});await put(b.id,'4',{place:{before:d.id}});
    await s.tasks.update(owner,c.id,{operation_id:op('3'),expected_revision:c.revision,place:{before:d.id}});
    await same([c.id,b.id,d.id,a.id],'each once');
    const kept=async()=>(await db.query('SELECT ordered_by,ordered_at FROM task_list_orders WHERE project_id=$1',[P1])).rows[0];
    const mine=await kept();assert.deepEqual(mine.ordered_by,{kind:'owner'});
    // To another stage at a place there: one change, one line of history for the stage.
    const moved=await put(a.id,'5',{status:'doing',place:{before:c.id}});
    assert.equal(moved.status,'doing');assert.equal(moved.revision,a.revision+1);await same([a.id,c.id,b.id,d.id],'with its new stage');
    // The last one to order the list wins, and it says who that was.
    await s.tasks.memberOrder(mira,{operation_id:op('member'),project:P1,tasks:[d.id,c.id,b.id,a.id]});
    await same([d.id,c.id,b.id,a.id],'as the member put it');
    const hers=await kept();assert.equal(hers.ordered_by.kind,'member');assert.ok(hers.ordered_at>mine.ordered_at);
    // A task in the backlog keeps its place too: the whole open list is kept.
    await db.query(`UPDATE owner_tasks SET updated_at=now()-interval '400 days' WHERE id=$1`,[c.id]);
    await put(a.id,'6',{place:{before:b.id}});await db.query('UPDATE owner_tasks SET updated_at=now() WHERE id=$1',[c.id]);
    await same([d.id,c.id,a.id,b.id],'with the backlog');
    // A member's order leaves out what their list does not show, and that stays where it stood.
    await s.tasks.memberOrder(mira,{operation_id:op('left-out'),project:P1,tasks:[b.id,a.id,d.id]});
    await same([b.id,c.id,a.id,d.id],'left out');
    await s.tasks.memberOrder(mira,{operation_id:op('back'),project:P1,tasks:[d.id,c.id,a.id,b.id]});
    // Refused, with nothing changed: itself, one of another list, a subtask, a finished one, no such field.
    const other=await s.tasks.create(owner,{operation_id:op('p2'),title:'Elsewhere',scope:P2,group:null}),part=await add('part',{title:'A part',parent:a.id}),shut=await add('shut',{title:'Finished',state:'done'});
    for(const place of [{before:a.id},{before:other.id},{after:part.id},{after:shut.id},{},{before:b.id,after:d.id},{over:b.id},{before:'x'},null,[b.id]])
      await assert.rejects(put(a.id,'bad',{place}),{status:400},JSON.stringify(place));
    for(const id of [part.id,shut.id])await assert.rejects(put(id,'bad',{place:{before:b.id}}),{status:400,code:'invalid_task_order'});
    await same([d.id,c.id,a.id,b.id],'refused');
    // The next of a repeating task stands where the finished one stood.
    await put(c.id,'7',{due_on:'2030-01-01',repeat:{every:1,unit:'week'}});await put(c.id,'8',{state:'done'});
    const next=(await s.tasks.list(owner,{scope:P1,sort:'listed',q:'Dragged C'})).tasks[0];
    assert.notEqual(next.id,c.id);ours=[a.id,b.id,next.id,d.id];await same([d.id,next.id,a.id,b.id],'the next one');
    // Your own list has an order of its own.
    const mineToo=[];for(const name of ['x','y','z'])mineToo.push(await s.tasks.create(owner,{operation_id:op(name),title:'Own '+name}));
    const [x,y,z]=mineToo as [any,any,any];ours=[x.id,y.id,z.id];
    await put(z.id,'9',{place:{before:x.id}});await put(x.id,'10',{place:{after:y.id}});
    assert.deepEqual(await owned('personal'),[z.id,y.id,x.id]);
    await assert.rejects(put(z.id,'11',{place:{before:d.id}}),{status:400,code:'invalid_task_order'},'never across lists');
    assert.deepEqual(only((await s.tasks.list(owner,{scope:'personal',sort:'manual'})).tasks),[z.id,y.id,x.id],'the order set by hand, as the agent asks for it');
  } finally {await close();}
});

test('an order holds a list of any length, two at once lose nothing, and each list gets its share where all of them show (ADR-0525)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  const fill=(project:string|null,name:string,count:number,age:string)=>db.query(`INSERT INTO owner_tasks(id,title,status_id,state,project_id,project_since,origin,created_by,position,created_at,updated_at)
    SELECT md5($2||n)||md5(n||$2),$2||' '||n,'todo','open',$1,now(),'dashboard','{"kind":"owner"}',n,now()-$4::interval,now()-$4::interval FROM generate_series(1,$3::int) n RETURNING id`,[project,name,count,age]);
  try {
    const op=(name:string)=>'long-order:'+name;
    // Far more in the backlog than one screen shows, all of it before the tasks people work on.
    await fill(P1,'Long quiet',700,'400 days');await fill(P1,'Long live',12,'1 minute');
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const live=async(scope=P1)=>(await s.tasks.list(owner,{scope,sort:'listed',parent:'top',focus:'current',limit:'200'})).tasks.filter((task:any)=>task.title.startsWith('Long live'));
    const titles=async()=>(await live()).map((task:any)=>Number(task.title.split(' ')[2]));
    const [first,,third]=await live();
    await s.tasks.update(owner,third.id,{operation_id:op('1'),expected_revision:third.revision,place:{before:first.id}});
    assert.deepEqual(await titles(),[3,1,2,4,5,6,7,8,9,10,11,12]);
    const now=await live();
    await s.tasks.memberOrder(mira,{operation_id:op('member'),project:P1,tasks:[...now].reverse().map((task:any)=>task.id)});
    assert.deepEqual(await titles(),[12,11,10,9,8,7,6,5,4,2,1,3]);
    // Six at once, each to the top: every one of them gets there.
    const moved=(await live()).slice(6),top=(await live())[0];
    await Promise.all(moved.map((task:any)=>s.tasks.update(owner,task.id,{operation_id:op('at-once:'+task.id),expected_revision:task.revision,place:{before:top.id}})));
    assert.deepEqual((await titles()).slice(0,6).sort((a:number,b:number)=>a-b),[1,2,3,4,5,6]);
    assert.deepEqual((await titles()).slice(6),[12,11,10,9,8,7]);
    // A list nobody put in order is not pushed off the first page by one with an order.
    await fill(null,'Long own',3,'1 minute');
    const page=(await s.tasks.list(owner,{scope:'all',sort:'listed',parent:'top',limit:'60'})).tasks;
    assert.equal(page.filter((task:any)=>task.title.startsWith('Long own')).length,3);
  } finally {await db.query(`DELETE FROM owner_tasks WHERE title LIKE 'Long %'`);await close();}
});

test('the members\' app names an assignee by their People name (ADR-0274) only when they are in a group of the board\'s project; every other is counted, never named',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    // Ali in GP1 (hers), Gus only in GP2 (which she left, still a group of P1), one card bound to nobody, and Mira's own card.
    const ali=await seedAssignee(db,CANARY_LABEL,ALI,'Ali T',[GP1]),gus=await seedAssignee(db,'CANARY-LABEL Gus (vendor)',GUS,'Gus T',[GP2]);
    const lone=await seedAssignee(db,'CANARY-LABEL Lone (friend)',null),her=await seedAssignee(db,'CANARY-LABEL Mira (helper)',MEMBER_GP,'Mira T');
    const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:'member-app-assignees:'+name,...body});
    const lights=await add('lights',{title:'Hang the lights',scope:P1,group:GP1,assignees:[ali,gus]});
    const cake=await add('cake',{title:'Order the cake',scope:P1,group:null,assignees:[lone]});
    const caterer=await add('caterer',{title:'Call the caterer',scope:P1,group:GP3,assignees:[her]});
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const page=await s.tasks.memberList(mira,{project:P1}),of=(id:string)=>page.tasks.find(task=>task.id===id)!;
    leaks(page,'the list');
    const token=(name:string)=>page.turns.find(person=>person.name===name)!.id;
    const both=[CANARY_LABEL,'CANARY-LABEL Gus (vendor)'].sort((a,b)=>a.localeCompare(b)).map(name=>({name,id:token(name)}));
    assert.deepEqual([of(lights.id).assignees,of(lights.id).assignees_other],[both,0],'Ali and Gus, each in a group of P1, by the name the owner set (ADR-0276)');
    assert.deepEqual([of(cake.id).assignees,of(cake.id).assignees_other],[[],1],'a card bound to nobody is counted');
    assert.deepEqual([of(caterer.id).assignees,of(caterer.id).assignees_other,of(caterer.id).mine],[[{name:'CANARY-LABEL Mira (helper)',id:token('CANARY-LABEL Mira (helper)')}],0,true],'assigned to her: hers');
    assert.deepEqual([of(lights.id).mine,of(cake.id).mine],[false,false]);
    const ours=[lights.id,cake.id,caterer.id];
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1,mine:true})).tasks.map(task=>task.id).filter(id=>ours.includes(id)),[caterer.id],
      '"Mine" holds what is assigned to her');
    const detail=await s.tasks.memberGet(mira,lights.id);
    leaks(detail,'the drawer');
    assert.deepEqual([detail.assignees,detail.assignees_other],[both,0]);
    // Ali leaves GP1, his only group of P1: he is counted, never named.
    await db.query(`UPDATE chat_memberships SET state='left' WHERE chat_id=$1 AND account_id=$2`,[GP1,(await db.query('SELECT id FROM chat_accounts WHERE external_id=$1',[ALI])).rows[0].id]);
    const after=await s.tasks.memberGet(mira,lights.id);
    assert.deepEqual([after.assignees,after.assignees_other],[[{name:'CANARY-LABEL Gus (vendor)',id:token('CANARY-LABEL Gus (vendor)')}],1]);
    // A version is keyed by the installation's stored key: another repository on the same database gives the same one.
    const again=new TaskRepository(db,async()=>{throw Error('no turn here');});
    assert.equal((await again.memberGet(mira,lights.id)).version,after.version);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM owner_task_version_key')).rows[0].n,1);
  } finally {await close();}
});

test('the members\' app board is the project\'s whole list whatever "Share group chats" says: every group\'s task is hers to change (ADR-0276)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    const add=(name:string,body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:'member-app-shared:'+name,...body});
    const mine=await add('gp1',{title:'Set the tables',scope:P1,group:GP1});
    const other=await add('gp2',{title:'Hire the band',scope:P1,group:GP2});
    const ownerOnly=await add('personal',{title:'PERSONALMARK pay rent'});
    const op=(name:string)=>'op-shared-'+name+'-0000';
    for(const share of [false,true,false]) {
      await db.query('UPDATE projects SET share_chats=$2 WHERE id=$1',[P1,share]);
      const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
      assert.deepEqual(mira.views,[{project:P1,name:'P1',home:GP1}],`sharing ${share}: one board, the same`);
      const page=await s.tasks.memberList(mira,{project:P1}),ids=page.tasks.map(task=>task.id);
      assert.ok(ids.includes(mine.id)&&ids.includes(other.id),`sharing ${share}: GP2's task is on her board`);
      assert.ok(!JSON.stringify(page).includes('PERSONALMARK'),'the owner\'s personal task never');
      await assert.rejects(s.tasks.memberGet(mira,ownerOnly.id),{status:404,code:'task_not_found'});
      // Hers to change, comment on and set reminders on, as any task of the board.
      const shown=await s.tasks.memberGet(mira,other.id);
      const changed=await s.tasks.memberUpdate(mira,other.id,{operation_id:op('edit-'+share+shown.version),expected_version:shown.version,
        patch:{title:'Hire the band '+ids.length,reminders:[atOffset(later(30))]}});
      assert.deepEqual([changed.group,changed.reminders.mine.length],[GP2,1]);
      await s.tasks.memberComment(mira,other.id,{operation_id:op('comment-'+share+shown.version),text:'Booked?'});
      const made=await s.tasks.memberCreate(mira,{operation_id:op('under-'+share+shown.version),project:P1,title:'Pick the songs',parent:other.id});
      assert.equal(made.group,GP2,'a subtask of GP2\'s task takes GP2');
    }
  } finally {await close();}
});

/** Only the shape: exported for the type checker. */
export type Shapes=[MemberTask,MemberDetail];

test('the members\' app undoes a change and restores a version: only fields a member sets, only columns the page shows, only from when the task joined (ADR-0390)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    const settings=await s.tasks.settings(owner);
    await s.tasks.saveSettings(owner,{revision:settings.revision,properties:[{id:'effort',name:'Effort',type:'number',shared:true},{id:'secret',name:'Secret',type:'text'}]});
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const reader={...mira,mode:'read' as const,reminders:{available:false as const,reason:'read_only' as const}};
    const nils=await principal(db,MEMBER_NG_ID,MEMBER_NG_ACCOUNT,MEMBER_NG_CHAT,{name:'Nils'});
    const op=(name:string)=>'op-revert-'+name+'-0000';
    let serial=0;
    const ownerEdit=async(id:string,body:Record<string,unknown>)=>s.tasks.update(owner,id,{operation_id:'member-app-revert:'+(++serial),expected_revision:(await s.tasks.get(owner,id)).revision,...body});
    const memberEdit=async(id:string,patch:Record<string,unknown>)=>s.tasks.memberUpdate(mira,id,{operation_id:op('edit-'+(++serial)),expected_version:(await s.tasks.memberGet(mira,id)).version,patch});
    const revert=async(who:MemberAppPrincipal,task:MemberDetail,activity:string,mode:string,name=String(++serial))=>
      s.tasks.memberRevert(who,task.id,{operation_id:op(name),expected_version:task.version,activity,mode});
    const entry=(task:MemberDetail,field:string)=>task.activity.find(item=>field in item.changes)!;
    const marks=(task:MemberDetail)=>task.activity.map(item=>[Object.keys(item.changes).sort().join(),item.undo,item.restore]);

    // A task that began as the owner's own, with a title and a private column the board never shows.
    const made=await s.tasks.create(owner,{operation_id:'member-app-revert:made',title:'PREJOINMARK door',properties:{Secret:'OWNERCOLMARK'}});
    await ownerEdit(made.id,{title:'Paint the door'});
    await ownerEdit(made.id,{scope:P1,group:GP3});
    await memberEdit(made.id,{title:'Paint the front door',priority:'high'});
    await memberEdit(made.id,{properties:{Effort:4},tags:['Paint'],attachments:[{kind:'link',url:'https://example.com/paint',title:'Paint'}]});
    await ownerEdit(made.id,{due_on:'2030-03-01'});
    let seen=await s.tasks.memberGet(mira,made.id);
    leaks(seen,'a task with history');
    assert.ok(!JSON.stringify(seen).includes('"before"'));
    assert.deepEqual(marks(seen),[['due_on',true,false],['attachments,properties,tags',true,true],['priority,title',true,true],['group_id,project_id',false,true]],
      'her history starts when the task joined, and the move that brought it is never undone');
    assert.ok(seen.activity.every(item=>typeof item.id==='string'&&/^[1-9]\d*$/.test(item.id)));

    // Read only: no undo. Another project's member: not found.
    await assert.rejects(revert(reader,seen,entry(seen,'title').id!,'undo'),{status:403,code:'task_read_only'});
    await assert.rejects(revert(nils,seen,entry(seen,'title').id!,'undo'),{status:404});
    await assert.rejects(revert(mira,seen,entry(seen,'title').id!,'again'),{status:400,code:'invalid_task_revert'});
    await assert.rejects(s.tasks.memberRevert(mira,made.id,{operation_id:op('extra'),expected_version:seen.version,activity:entry(seen,'title').id,mode:'undo',patch:{title:'x'}}),{status:400});

    // Undo, as her: the owner's change of the due day too, since a member sets that field.
    const undone=await revert(mira,seen,entry(seen,'title').id!,'undo','undo-title');
    assert.deepEqual([undone.title,undone.priority,undone.properties,undone.tags,undone.due_on],['Paint the door',0,{effort:4},['Paint'],'2030-03-01']);
    assert.deepEqual([undone.activity[0]!.actor,undone.activity[0]!.changes.undone],[{kind:'member',name:'Mira'},{mode:'undo',entry:entry(seen,'title').id}]);
    assert.equal((await db.query('SELECT origin FROM owner_task_activity WHERE task_id=$1 ORDER BY id DESC LIMIT 1',[made.id])).rows[0].origin,'app');
    assert.equal((await revert(mira,seen,entry(seen,'title').id!,'undo','undo-title')).version,undone.version,'the same request again');
    await assert.rejects(revert(mira,seen,entry(seen,'due_on').id!,'undo'),{status:409,code:'conflict'});
    const day=await revert(mira,undone,entry(seen,'due_on').id!,'undo');
    assert.equal(day.due_on,null);

    // Restore to the version the task joined with; nothing from before it joined comes back.
    const joined=seen.activity.at(-1)!;
    const restored=await revert(mira,day,joined.id!,'restore');
    assert.deepEqual([restored.title,restored.priority,restored.properties,restored.tags,restored.attachments,restored.due_on],['Paint the door',0,{},[],[],null]);
    assert.equal((await s.tasks.get(owner,made.id)).properties.secret,'OWNERCOLMARK','the owner\'s private column is untouched');
    leaks(restored,'a restored task');
    const early=(await db.query('SELECT id::text FROM owner_task_activity WHERE task_id=$1 ORDER BY id LIMIT 2',[made.id])).rows.map(row=>row.id);
    for(const id of early)for(const mode of ['undo','restore'])
      await assert.rejects(revert(mira,restored,id,mode),{status:404,code:'task_change_not_found'},'an entry from before it joined is not hers to name');
    assert.equal((await s.tasks.get(owner,made.id)).title,'Paint the door');

    // What a member may not set stands in the way: an assignee, a column the page does not show, a move.
    await ownerEdit(made.id,{title:'Paint the side door'});
    await ownerEdit(made.id,{assignees:[await seedAssignee(db,'Lone (friend)',null)]});
    await memberEdit(made.id,{priority:'low'});
    seen=await s.tasks.memberGet(mira,made.id);
    assert.deepEqual(marks(seen).slice(0,3),[['priority',true,false],['assignees',false,true],['title',true,false]]);
    await assert.rejects(revert(mira,seen,entry(seen,'assignees').id!,'undo'),{status:409,code:'task_version_unavailable'});
    await assert.rejects(revert(mira,seen,seen.activity[2]!.id!,'restore'),{status:409,code:'task_version_unavailable'});
    assert.equal((await revert(mira,seen,seen.activity[2]!.id!,'undo')).title,'Paint the door','a field she sets still goes back on its own');
    // The words of the chat that a title was made of go back with it, though a member never sets them (ADR-0530).
    const said=[{event:digest('member-app-revert:message'),from:0,to:14,hash:'0'.repeat(16)}],held=async()=>(await db.query('SELECT said FROM owner_tasks WHERE id=$1',[made.id])).rows[0].said;
    await ownerEdit(made.id,{title:'Paint the gate',said});
    seen=await s.tasks.memberGet(mira,made.id);
    assert.deepEqual([marks(seen)[0],seen.activity[0]!.changes.said,await held()],[['said,title',true,false],true,said]);
    await assert.rejects(memberEdit(made.id,{said:[]}),{status:400});
    assert.equal((await revert(mira,seen,seen.activity[0]!.id!,'undo')).title,'Paint the door');
    assert.deepEqual(await held(),[]);
    await ownerEdit(made.id,{properties:{Secret:'OWNERCOLMARK 2',Effort:7}});
    seen=await s.tasks.memberGet(mira,made.id);
    assert.deepEqual(marks(seen)[0],['properties',false,false]);
    await assert.rejects(revert(mira,seen,seen.activity[0]!.id!,'undo'),{status:409,code:'task_version_unavailable'});
    assert.equal((await s.tasks.get(owner,made.id)).properties.secret,'OWNERCOLMARK 2');
    // The owner undoes the same entry from the dashboard.
    const full:any=await s.tasks.get(owner,made.id);
    const back:any=await s.tasks.revert(owner,made.id,{operation_id:'member-app-revert:owner-undo',expected_revision:full.revision,activity:full.activity[0].id,mode:'undo'});
    assert.deepEqual(back.properties,{secret:'OWNERCOLMARK'});
    assert.deepEqual(marks(await s.tasks.memberGet(mira,made.id))[0],['properties,undone',false,false],'which she sees as a change, not as hers to undo');
  } finally {await close();}
});

test('a project with its own stages: its tasks pick from them, everywhere, and a task that changes list takes a stage of the same kind (ADR-0392)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    let serial=0;
    const add=(body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:'stages:'+(++serial),...body});
    const edit=async(id:string,body:Record<string,unknown>)=>s.tasks.update(owner,id,{operation_id:'stages:'+(++serial),expected_revision:(await s.tasks.get(owner,id)).revision,...body});
    const stage=(id:string,name:string,category:string)=>({id,name,category,color:'info'});
    const stages=[stage('backlog','Backlog','not_started'),stage('design','Design','active'),stage('build','Build','active'),stage('review','Review','active'),
      stage('shipped','Shipped','done'),stage('dropped','Dropped','cancelled')];
    let settings=await s.tasks.settings(owner);
    assert.deepEqual(settings.project_statuses,{},'no project has its own stages at first');
    const save=async(body:Record<string,unknown>)=>{settings=await s.tasks.saveSettings(owner,{revision:settings.revision,...body});return settings;};
    await assert.rejects(save({project_statuses:{[P1]:stages.filter(item=>item.category!=='done')}}),{code:'task_status_category_required'});
    await assert.rejects(save({project_statuses:{'not-a-project':stages}}),{code:'invalid_task_statuses'});
    await assert.rejects(save({project_statuses:{[P1]:[...stages,stage('design','Again','active')]}}),{code:'duplicate_task_status'});
    // Tasks already on the list take the stage of the same kind when the project gets its own.
    const old=await add({title:'Old task',scope:P1,status:'waiting'}),finished=await add({title:'Old done',scope:P1,state:'done'});
    await save({project_statuses:{[P1]:stages}});
    assert.deepEqual(settings.project_statuses,{[P1]:stages});
    assert.deepEqual([(await s.tasks.get(owner,old.id)).status,(await s.tasks.get(owner,finished.id)).status,(await s.tasks.get(owner,finished.id)).state],['design','shipped','done']);

    // A task of the project picks its status from the project's stages, by id or name; other lists keep the owner's.
    const first=await add({title:'Draw the poster',scope:P1});
    assert.deepEqual([first.status,first.state],['backlog','open']);
    const named=await add({title:'Print the poster',scope:P1,status:'Review'});
    assert.equal(named.status,'review');
    await assert.rejects(add({title:'Wrong list',scope:P1,status:'waiting'}),{status:400,code:'invalid_task_status'});
    await assert.rejects(add({title:'Wrong list',status:'review'}),{status:400,code:'invalid_task_status'});
    await assert.rejects(add({title:'Wrong list',scope:P2,status:'review'}),{status:400,code:'invalid_task_status'});
    assert.equal((await edit(first.id,{status:'build'})).status,'build');
    await assert.rejects(edit(first.id,{status:'doing'}),{status:400,code:'invalid_task_status'});
    const done=await edit(first.id,{state:'done'});
    assert.deepEqual([done.status,done.state],['shipped','done']);
    assert.deepEqual([(await edit(first.id,{state:'open'})).status],['backlog']);
    assert.deepEqual((await s.tasks.list(owner,{scope:P1,status:'review'})).tasks.map((task:any)=>task.id),[named.id]);

    // Changing list: the same status when the new list names it, else its first of the same kind; subtasks follow.
    const mine=await add({title:'Call the printer',status:'waiting'}),sub=await add({title:'Find the number',parent:mine.id,state:'done'});
    const joined=await edit(mine.id,{scope:P1});
    assert.deepEqual([joined.status,joined.state],['design','open']);
    assert.deepEqual((await s.tasks.get(owner,mine.id)).activity[0].changes.status_id,{from:'waiting',to:'design'},'the history says so');
    const under=await s.tasks.get(owner,sub.id);
    assert.deepEqual([under.project_id,under.status,under.state],[P1,'shipped','done']);
    const left=await edit(named.id,{scope:'personal'});
    assert.deepEqual([left.status,left.state],['doing','open'],'review is in progress, so it lands on the first in-progress status');
    const dropped=await add({title:'Skip the flyers',scope:P1,state:'dropped'});
    assert.deepEqual([(await edit(dropped.id,{scope:P2})).status,dropped.status],['dropped','dropped'],'a status both lists name is kept');
    // A group's tasks that move to another project with the group fit its list too.
    const grouped=await add({title:'Hang the lights',scope:P1,group:GP1,status:'review'});
    assert.equal(await moveGroupTasks(db,GP1,P1,P2)>=1,true);
    const moved=await s.tasks.get(owner,grouped.id);
    assert.deepEqual([moved.project_id,moved.status,moved.state],[P2,'doing','open']);
    await moveGroupTasks(db,GP1,P2,P1);
    assert.equal((await s.tasks.get(owner,grouped.id)).status,'design');

    // The members' app names the board's own stages, and a member picks from them.
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const page=await s.tasks.memberList(mira,{project:P1});
    assert.deepEqual(page.statuses.map(item=>[item.id,item.state]),[['backlog','open'],['design','open'],['build','open'],['review','open'],['shipped','done'],['dropped','dropped']]);
    const nils=await principal(db,MEMBER_NG_ID,MEMBER_NG_ACCOUNT,MEMBER_NG_CHAT,{name:'Nils'});
    assert.deepEqual((await s.tasks.memberList(nils,{project:P2})).statuses.map(item=>item.id),['todo','doing','waiting','done','dropped'],'another project keeps the owner\'s statuses');
    const hers=await s.tasks.memberCreate(mira,{operation_id:'op-stages-add-0000',project:P1,title:'Buy tape',status:'build'});
    assert.equal(hers.status,'build');
    await assert.rejects(s.tasks.memberUpdate(mira,hers.id,{operation_id:'op-stages-bad-0000',expected_version:hers.version,patch:{status:'waiting'}}),{status:400,code:'invalid_task_status'});
    assert.equal((await s.tasks.memberUpdate(mira,hers.id,{operation_id:'op-stages-done-0000',expected_version:hers.version,patch:{state:'done'}})).status,'shipped');

    // A finished repeating task's next copy starts at the project's first stage.
    const weekly=await add({title:'Sweep the yard weekly',scope:P1,due_on:'2030-01-04',repeat:{every:1,unit:'week'}});
    await edit(weekly.id,{state:'done'});
    const copy=(await db.query("SELECT status_id FROM owner_tasks WHERE origin='repeat' AND title='Sweep the yard weekly'")).rows;
    assert.deepEqual(copy,[{status_id:'backlog'}]);

    // Removing a stage sends its tasks to the project's first stage of that kind; the owner's statuses change on their own.
    const reviewing=await add({title:'Check the proofs',scope:P1,status:'review'}),waiting=await add({title:'Wait for paint',status:'waiting'});
    await save({project_statuses:{[P1]:stages.filter(item=>item.id!=='review')},statuses:settings.statuses.filter((item:any)=>item.id!=='waiting')});
    assert.deepEqual([(await s.tasks.get(owner,reviewing.id)).status,(await s.tasks.get(owner,waiting.id)).status],['design','doing']);
    assert.equal((await s.tasks.get(owner,joined.id)).status,'design','a project task is untouched by the owner\'s statuses');
    // A stage that becomes another kind moves its tasks' state.
    await save({project_statuses:{[P1]:stages.filter(item=>item.id!=='review').map(item=>item.id==='design'?{...item,category:'done'}:item.id==='build'?item:item)}});
    assert.equal((await s.tasks.get(owner,reviewing.id)).state,'done');
    // Giving the stages up puts every task back on the owner's statuses, by kind.
    await save({project_statuses:{}});
    const back=await s.tasks.get(owner,hers.id),open=await s.tasks.get(owner,first.id);
    assert.deepEqual([back.status,back.state,open.status,open.state],['done','done','todo','open']);
    assert.deepEqual((await s.tasks.memberList(mira,{project:P1})).statuses.map(item=>item.id),['todo','doing','done','dropped']);
  } finally {await close();}
});

test('a task tracks its topic: one a topic in a project, listed on its own, named in the members\' app, and put back like any change (ADR-0393)',fixture,async()=>{
  const {stores,s,close}=await open(),db=stores.control;
  try {
    let serial=0;
    const add=(body:Record<string,unknown>)=>s.tasks.create(owner,{operation_id:'topics:'+(++serial),...body});
    const edit=async(id:string,body:Record<string,unknown>)=>s.tasks.update(owner,id,{operation_id:'topics:'+(++serial),expected_revision:(await s.tasks.get(owner,id)).revision,...body});
    const tracked=async(scope:string)=>(await s.tasks.list(owner,{scope,topics:'1',state:'all'})).tasks.map((task:any)=>task.id).sort();
    // It is a project's task at the top of its list, labelled with the topic or group it tracks.
    await assert.rejects(add({title:'No list',tracks_topic:true}),{status:400,code:'task_topic_required'});
    await assert.rejects(add({title:'No topic',scope:P1,tracks_topic:true}),{status:400,code:'task_topic_required'});
    await assert.rejects(add({title:'Not a switch',scope:P1,group:GP1,tracks_topic:'yes'}),{status:400,code:'invalid_task_topic'});
    const login=await add({title:'Login page',scope:P1,group:GP1_TOPIC,tracks_topic:true});
    assert.equal(login.tracks_topic,true);
    await assert.rejects(add({title:'Login page step',parent:login.id,tracks_topic:true}),{status:400,code:'task_topic_required'});
    // One task a topic: a second is refused, and so is an ordinary task of the topic that asks to track it.
    const plain=await add({title:'Fix the login button',scope:P1,group:GP1_TOPIC});
    assert.equal(plain.tracks_topic,false);
    await assert.rejects(add({title:'Login page again',scope:P1,group:GP1_TOPIC,tracks_topic:true}),{status:409,code:'task_topic_tracked'});
    await assert.rejects(edit(plain.id,{tracks_topic:true}),{status:409,code:'task_topic_tracked'});
    // A whole group is tracked the same way, apart from its topics.
    const release=await add({title:'Spring release',scope:P1,group:GP1,tracks_topic:true});
    assert.deepEqual(await tracked(P1),[login.id,release.id].sort());
    assert.deepEqual(await tracked('personal'),[]);
    await assert.rejects(s.tasks.list(owner,{topics:'yes'}),{status:400,code:'invalid_task_filter'});
    // While it tracks, it keeps its topic, stays in a project and stays at the top.
    await assert.rejects(edit(login.id,{group:null}),{status:400,code:'task_topic_required'});
    await assert.rejects(edit(login.id,{scope:'personal'}),{status:400,code:'task_topic_required'});
    await assert.rejects(edit(login.id,{parent:release.id}),{status:400,code:'task_topic_required'});
    await assert.rejects(edit(login.id,{group:GP1}),{status:409,code:'task_topic_tracked'},'the group already has its task');
    // Its stage, who it waits on and its priority are the task's own status, assignees and priority.
    const person=await seedAssignee(db,'Topic Tester',null);
    const moved=await edit(login.id,{status:'doing',assignees:[person],priority:3});
    assert.deepEqual([moved.status,moved.priority,moved.assignees.map((item:any)=>item.name)],['doing',3,['Topic Tester']]);

    // Stopping is a change like any other: the history holds it, and undoing it tracks the topic again.
    const stopped=await edit(login.id,{tracks_topic:false});
    assert.equal(stopped.tracks_topic,false);
    assert.deepEqual(await tracked(P1),[release.id]);
    const history=(await s.tasks.get(owner,login.id)).activity;
    assert.deepEqual(history[0].changes,{tracks_topic:{from:true,to:false}});
    const again=await s.tasks.revert(owner,login.id,{operation_id:'topics:undo-1',expected_revision:stopped.revision,activity:history[0].id,mode:'undo'});
    assert.equal(again.tracks_topic,true);
    // A version whose topic another task tracks now can't be put back.
    const off=await edit(login.id,{tracks_topic:false}),entry=(await s.tasks.get(owner,login.id)).activity[0].id;
    await edit(plain.id,{tracks_topic:true});
    await assert.rejects(s.tasks.revert(owner,login.id,{operation_id:'topics:undo-2',expected_revision:off.revision,activity:entry,mode:'undo'}),{status:409,code:'task_version_unavailable'});

    // A task in the trash or the archive frees its topic; it comes back only while no other task tracks it.
    const gone=await edit(plain.id,{trashed:true});
    assert.equal(gone.tracks_topic,true);
    assert.equal((await edit(login.id,{tracks_topic:true})).tracks_topic,true);
    await assert.rejects(edit(plain.id,{trashed:false}),{status:409,code:'task_topic_tracked'});
    await edit(login.id,{archived:true});
    assert.equal((await edit(plain.id,{trashed:false})).tracks_topic,true);
    await assert.rejects(edit(login.id,{archived:false}),{status:409,code:'task_topic_tracked'});
    assert.deepEqual(await tracked(P1),[plain.id,release.id].sort());

    // The members' app lists a board's tracked topics on their own, each named by its chat title.
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    const board=await s.tasks.memberList(mira,{project:P1,topics:true});
    assert.deepEqual(board.tasks.map(task=>[task.id,task.topic]).sort(),[[plain.id,{id:GP1_TOPIC,name:null}],[release.id,{id:GP1,name:'GP1'}]].sort());
    assert.equal((await s.tasks.memberCreate(mira,{operation_id:'op-topics-own-0000',project:P1,title:'Buy stamps'})).topic,undefined,'an ordinary task names no topic');
    // A member starts tracking a topic of the board, and changes its stage, as any task they see.
    await edit(release.id,{tracks_topic:false});
    const hers=await s.tasks.memberCreate(mira,{operation_id:'op-topics-add-0000',project:P1,group:GP1,title:'Summer release',tracks_topic:true});
    assert.deepEqual(hers.topic,{id:GP1,name:'GP1'});
    assert.equal((await s.tasks.memberUpdate(mira,hers.id,{operation_id:'op-topics-move-000',expected_version:hers.version,patch:{status:'doing'}})).status,'doing');
    await assert.rejects(s.tasks.memberCreate(mira,{operation_id:'op-topics-two-0000',project:P1,group:GP1,title:'Twice',tracks_topic:true}),{status:409,code:'task_topic_tracked'});
    const nils=await principal(db,MEMBER_NG_ID,MEMBER_NG_ACCOUNT,MEMBER_NG_CHAT,{name:'Nils'});
    assert.deepEqual((await s.tasks.memberList(nils,{project:P2,topics:true})).tasks,[],'another project\'s board shows none of them');

    // A group that moves to another project takes its tracked task along; where that project already tracks the
    // group, the moved task stops tracking.
    await moveGroupTasks(db,GP1,P1,P2);
    assert.deepEqual(await tracked(P2),[hers.id,plain.id].sort());
    await moveGroupTasks(db,GP1,P2,P1);
    const rival=await add({title:'Rival',scope:P2,group:GP1,tracks_topic:true});
    await moveGroupTasks(db,GP1,P1,P2);
    assert.deepEqual(await tracked(P2),[plain.id,rival.id].sort());
    assert.equal((await s.tasks.get(owner,hers.id)).tracks_topic,false);
  } finally {await close();}
});

test('a tracked topic shows its stage at the end of its Telegram name, with no message: on a stage change, after a person\'s rename, and off again when tracking stops (ADR-0394)',fixture,async()=>{
  const {stores,close}=await open(),db=stores.control;
  try {
    // The chat directory as Telegram's updates fill it: the topic's name is what the last rename the bot saw said.
    const directory=fixtureChats(served);
    const named=(title:string)=>{directory.chats.find(chat=>chat.id===GP1_TOPIC)!.title=title;installChatsForTest(directory);};
    const calls:Record<string,unknown>[]=[];let answer:Record<string,unknown>|Error={state:'done'};
    const tasks=new TaskRepository(db,async()=>{throw Error('no turn here');},{owner:()=>OWNER,call:async(operation,input)=>{
      assert.equal(operation,'telegram.topic_name');calls.push(input);if(answer instanceof Error)throw answer;return answer;}});
    let serial=0;
    const add=(body:Record<string,unknown>)=>tasks.create(owner,{operation_id:'names:'+(++serial),...body});
    const edit=async(id:string,body:Record<string,unknown>)=>tasks.update(owner,id,{operation_id:'names:'+(++serial),expected_revision:(await tasks.get(owner,id)).revision,...body});
    const asked=async()=>{const before=calls.length;await tasks.showTopics();return calls.slice(before).map(call=>call.name);};
    // The tests above share this database: none of their tasks tracks a topic here.
    await db.query('UPDATE owner_tasks SET tracks_topic=false');
    named('Login page');
    assert.deepEqual(await asked(),[],'nothing is tracked, so nothing is asked');
    const login=await add({title:'Login page',scope:P1,group:GP1_TOPIC,tracks_topic:true});
    await add({title:'Whole group',scope:P1,group:GP1,tracks_topic:true});
    await add({title:'Not tracked',scope:P1,group:GP1_TOPIC});
    // The topic gets its stage; a whole group's name is never touched. The request names the topic as Telegram does.
    assert.deepEqual(await asked(),['Login page · To do']);
    assert.deepEqual([calls[0]!.chat_id,calls[0]!.topic,/^[a-f0-9]{64}$/.test(String(calls[0]!.id))],[GP1,GP1_TOPIC_KEY,true]);
    assert.deepEqual(await asked(),[],'the name stands until something changes');
    await edit(login.id,{status:'doing'});
    assert.deepEqual(await asked(),['Login page · In progress']);
    assert.notEqual(calls[1]!.id,calls[0]!.id);
    // Telegram tells the bot of its own rename, or never does: either way nothing more is asked.
    named('Login page · In progress');assert.deepEqual(await asked(),[]);
    // A person renames the topic: that is its own name now, and the stage goes back on its end.
    named('Sign-in page');assert.deepEqual(await asked(),['Sign-in page · In progress']);
    // A name that already ends with a stage keeps one stage, never two.
    named('Sign-in · Done');assert.deepEqual(await asked(),['Sign-in · In progress']);
    assert.deepEqual(await asked(),[],'the directory still holds the person\'s name; it is not asked again');
    // Telegram says no, such as a bot that may not manage topics: kept for the Topics tab, asked again ten minutes later,
    // then less and less often.
    answer={state:'failed',error_code:'no_permission'};
    await edit(login.id,{status:'done'});
    assert.deepEqual(await asked(),['Sign-in · Done']);
    assert.equal((await tasks.get(owner,login.id)).topic_problem,'no_permission');
    assert.deepEqual(await asked(),[],'not asked again at once');
    await db.query("UPDATE owner_tasks SET topic_asked_at=now()-interval '11 minutes' WHERE id=$1",[login.id]);
    assert.deepEqual(await asked(),['Sign-in · Done']);
    await db.query("UPDATE owner_tasks SET topic_asked_at=now()-interval '11 minutes' WHERE id=$1",[login.id]);
    assert.deepEqual(await asked(),[],'after a second no it waits twenty minutes');
    await db.query("UPDATE owner_tasks SET topic_asked_at=now()-interval '21 minutes' WHERE id=$1",[login.id]);
    answer={state:'done'};
    assert.deepEqual(await asked(),['Sign-in · Done']);
    assert.notEqual(calls.at(-1)!.id,calls.at(-2)!.id,'a new id, so the kept refusal does not answer');
    assert.equal((await tasks.get(owner,login.id)).topic_problem,null);
    // An answer that never came is asked again under the same id.
    answer=Error('telegram_unavailable');
    await edit(login.id,{status:'doing'});
    assert.deepEqual(await asked(),['Sign-in · In progress']);
    answer={state:'done'};
    assert.deepEqual(await asked(),['Sign-in · In progress']);
    assert.equal(calls.at(-1)!.id,calls.at(-2)!.id);
    // A long name is cut, never the stage; Telegram takes 128 characters.
    named('L'.repeat(128));
    const long=String((await asked())[0]);
    assert.deepEqual([long.length,long.endsWith(' · In progress')],[128,true]);
    named('Sign-in');assert.deepEqual(await asked(),['Sign-in · In progress']);
    // The owner turns the setting off: the topic gets its own name back; on again, the stage returns.
    let settings=await tasks.settings(owner);
    assert.equal(settings.topic_names,true,'on unless the owner turns it off');
    settings=await tasks.saveSettings(owner,{revision:settings.revision,topic_names:false});
    assert.deepEqual(await asked(),['Sign-in']);
    assert.deepEqual(await asked(),[]);
    await assert.rejects(tasks.saveSettings(owner,{revision:settings.revision,topic_names:'yes'}),{status:400,code:'invalid_task_settings'});
    settings=await tasks.saveSettings(owner,{revision:settings.revision,topic_names:true});
    assert.deepEqual(await asked(),['Sign-in · In progress']);
    // The task stops tracking: the stage comes off, and the task forgets the topic's names.
    await edit(login.id,{tracks_topic:false});
    assert.deepEqual(await asked(),['Sign-in']);
    assert.deepEqual(await asked(),[]);
    assert.deepEqual((await db.query('SELECT topic_base,topic_named,topic_seen,topic_problem FROM owner_tasks WHERE id=$1',[login.id])).rows,
      [{topic_base:null,topic_named:null,topic_seen:null,topic_problem:null}]);
    // A group Nocheh does not serve, and a topic whose name it never saw, are left alone.
    const other=await add({title:'Elsewhere',scope:P1,group:GP1_TOPIC,tracks_topic:true});
    directory.chats.find(chat=>chat.id===GP1_TOPIC)!.title=null;installChatsForTest(directory);
    assert.deepEqual(await asked(),[]);
    // Nobody but the owner reads why a rename failed.
    await db.query("UPDATE owner_tasks SET topic_problem='no_permission' WHERE id=$1",[other.id]);
    const mira=await principal(db,MEMBER_GP_ID,MEMBER_GP_ACCOUNT,MEMBER_GP_CHAT);
    assert.equal('topic_problem' in await tasks.memberGet(mira,other.id),false);
  } finally {await close();}
});
