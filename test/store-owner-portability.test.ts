import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {randomUUID} from 'node:crypto';
import {storeSchemas} from '../src/stores/schema.js';
import {OwnerPortabilityRepository,portableOwnerTables,type OwnerRecord} from '../src/stores/owner-portability.js';
import type {StorePools} from '../src/stores/connections.js';
import {canonical,digest} from '../src/archive.js';

// Two empty schemas in the fixture's control database: one to export from, one to import into.
test('owner data travels with its types, and nothing imported acts by itself',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const schemas=['owner_source_'+randomUUID().replaceAll('-',''),'owner_target_'+randomUUID().replaceAll('-','')];
  // The repositories run as a role with the control store's grants, never as the owner of the tables.
  const role='owner_fixture_'+randomUUID().replaceAll('-',''),config:pg.PoolConfig={user:process.env.PGUSER??'nocheh',database:process.env.PGDATABASE??'nocheh'},setup=new pg.Pool(config);
  const pools=schemas.map(schema=>new pg.Pool({...config,options:'-c search_path='+schema+',pg_catalog -c TimeZone='+(schema===schemas[0]?'UTC':'Asia/Tokyo')}));
  const app=schemas.map(schema=>new pg.Pool({...config,options:'-c search_path='+schema+',pg_catalog -c role='+role}));
  try {
    await setup.query(`CREATE ROLE ${role} NOLOGIN`);
    for(const schema of schemas)await setup.query(`CREATE SCHEMA ${schema}`);
    for(const [i,pool] of pools.entries()) {
      await pool.query(storeSchemas.control);
      await pool.query(`GRANT USAGE ON SCHEMA ${schemas[i]} TO ${role}`);
      await pool.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${schemas[i]} TO ${role}`);
      await pool.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA ${schemas[i]} TO ${role}`);
    }
    const [source,target]=pools as [pg.Pool,pg.Pool],owner={admin:true,scope:null};
    const from=new OwnerPortabilityRepository({control:app[0]} as unknown as StorePools),to=new OwnerPortabilityRepository({control:app[1]} as unknown as StorePools);
    const project='9'.repeat(64),person='1'.repeat(64),parent='a'.repeat(64),child='0'.repeat(64);
    for(const pool of pools) {
      await pool.query("INSERT INTO projects(id,name,state,revision) VALUES($1,'Garden redesign','active',1)",[project]);
      await pool.query("INSERT INTO memory_entities(id,kind,name,state) VALUES($1,'person','Mira Chen','active')",[person]);
    }
    await source.query(`INSERT INTO owner_tasks(id,title,status_id,state,priority,start_on,start_time,due_on,due_time,position,project_id,tags,origin,created_at)
      VALUES($1,'Plan the beds','todo','open',2,'2026-12-01','08:30','2026-12-03','17:00',2.75,$2,'{garden,spring}','dashboard','2026-11-01T10:00:00Z')`,[parent,project]);
    // The child sorts first by key, so the parent arrives after it.
    await source.query("INSERT INTO owner_tasks(id,title,status_id,origin,parent_id) VALUES($1,'Buy seeds','todo','chat',$2)",[child,parent]);
    await source.query("INSERT INTO owner_task_people(task_id,entity_id,role) VALUES($1,$2,'assignee')",[parent,person]);
    await source.query("INSERT INTO owner_task_reminders(id,task_id,remind_at,state,set_by) VALUES($1,$2,'2020-01-01T00:00:00Z','pending','owner'),($3,$2,'2099-01-01T00:00:00Z','pending','owner')",['c'.repeat(64),parent,'d'.repeat(64)]);
    // A person's reminder in a merged message being sent, and who last wrote the title (ADR-0255). The merged messages
    // themselves stay with the installation that sent them.
    await source.query(`INSERT INTO owner_task_reminders(id,task_id,remind_at,state,set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id,batch_id,tries)
      VALUES($1,$2,'2099-01-02T00:00:00Z','pending','person',$3,'Mira','-10042/topic/7','-10042',$4,3)`,['e'.repeat(64),parent,'f'.repeat(64),'b'.repeat(64)]);
    await source.query("INSERT INTO owner_task_writers(task_id,field,by,account_id,name,chat_id,group_id) VALUES($1,'title','person',$2,'Mira','-10042','-10042')",[parent,'f'.repeat(64)]);
    // The order somebody put a list in (ADR-0525), without the name a member has here.
    await source.query(`INSERT INTO task_list_orders(project_id,tasks,ordered_by) VALUES($1,$2,'{"kind":"member","name":"Mira"}')`,[project,[parent]]);
    await source.query('INSERT INTO personal_task_order(tasks) VALUES($1)',[[child]]);
    // One that a newer to-do list of its project ended stays behind.
    const shed='8'.repeat(64),roof='7'.repeat(64);
    for(const pool of pools)await pool.query("INSERT INTO projects(id,name,state,revision) VALUES($1,'Shed','active',1)",[shed]);
    await source.query("INSERT INTO owner_tasks(id,title,status_id,origin,project_id) VALUES($1,'Mend the roof','todo','chat',$2)",[roof,shed]);
    await source.query("INSERT INTO task_checklists(group_id,message_id,items) VALUES('-10042','90',$1)",[JSON.stringify({x:{task:roof,n:1}})]);
    await source.query('INSERT INTO task_list_orders(project_id,tasks) VALUES($1,$2)',[shed,[roof]]);
    await source.query("INSERT INTO owner_task_reminder_batches(id,group_id,message) VALUES($1,'-10042','Two reminders')",['b'.repeat(64)]);
    await source.query("INSERT INTO owner_task_activity(task_id,actor,origin,changes) VALUES($1,'{\"kind\":\"owner\"}','dashboard','{\"title\":\"Plan the beds\"}')",[parent]);
    // Twelve history entries: as text, 10 would sort before 2.
    for(let step=2;step<=12;step++)await source.query("INSERT INTO owner_task_activity(task_id,actor,origin,changes) VALUES($1,'{\"kind\":\"owner\"}','dashboard',$2)",[parent,JSON.stringify({step})]);
    await source.query("INSERT INTO sharing_rules(id,name,sources,destination,enabled,mode,revision) VALUES('rule-1','Garden to studio','[\"-10042\"]','-10073',true,'filtered',1)");
    await source.query("UPDATE background_settings SET cost_limit_usd=7.5,revision=1");
    await source.query("INSERT INTO chat_tool_settings(space_id,shell,browser,mcp) VALUES('*',false,null,null),('-10042',null,true,false)");
    await source.query("UPDATE owner_prompts SET texts='{\"greeting\":\"Hello there\"}',revision=2");
    await target.query("UPDATE owner_prompts SET texts='{\"greeting\":\"Target wording\"}',revision=1");

    const records:OwnerRecord[]=[];
    for(const table of portableOwnerTables) {
      let after:string|null=null;
      do {const page=await from.page(owner,table,after,1);records.push(...page.records);after=page.next;} while(after);
    }
    assert.equal(records.filter(r=>r.table==='owner_tasks').length,3);
    // Import the way the Python side does: tasks whose parent is missing wait for another pass.
    let waiting=records;
    while(waiting.length) {
      const next:OwnerRecord[]=[];
      for(const record of waiting) {
        try{await to.restore(owner,[record]);}
        catch(error){if((error as {message?:string}).message==='portable_parent_pending'&&record.table==='owner_tasks'){next.push(record);continue;}throw error;}
      }
      assert.ok(next.length<waiting.length,'no progress');waiting=next;
    }
    const task=(await target.query("SELECT to_char(start_on,'YYYY-MM-DD') AS start_on,to_char(due_time,'HH24:MI') AS due_time,position,tags,created_at FROM owner_tasks WHERE id=$1",[parent])).rows[0];
    assert.deepEqual({...task,created_at:task.created_at.toISOString()},{start_on:'2026-12-01',due_time:'17:00',position:2.75,tags:['garden','spring'],created_at:'2026-11-01T10:00:00.000Z'});
    assert.equal((await target.query('SELECT parent_id FROM owner_tasks WHERE parent_id IS NOT NULL')).rows[0].parent_id,parent);
    assert.equal((await target.query('SELECT role FROM owner_task_people')).rows[0].role,'assignee');
    // Sharing comes back switched off; a missed reminder does not fire late; a future one still does.
    assert.equal((await target.query('SELECT enabled FROM sharing_rules')).rows[0].enabled,false);
    assert.deepEqual((await target.query('SELECT state FROM owner_task_reminders ORDER BY id')).rows.map(r=>r.state),['skipped','pending','pending']);
    // A person's reminder keeps who set it and where, but not the name they wrote for themselves, nor this send's id and tries.
    assert.deepEqual((await target.query('SELECT set_by,set_by_account_id,set_by_name,set_in_chat_id,set_in_group_id,batch_id,tries FROM owner_task_reminders WHERE id=$1',['e'.repeat(64)])).rows,
      [{set_by:'person',set_by_account_id:'f'.repeat(64),set_by_name:null,set_in_chat_id:'-10042/topic/7',set_in_group_id:'-10042',batch_id:null,tries:0}]);
    assert.deepEqual((await target.query('SELECT task_id,field,by,account_id,name,chat_id,group_id FROM owner_task_writers')).rows,
      [{task_id:parent,field:'title',by:'person',account_id:'f'.repeat(64),name:null,chat_id:'-10042',group_id:'-10042'}]);
    assert.deepEqual((await target.query('SELECT project_id,tasks,ordered_by FROM task_list_orders')).rows,[{project_id:project,tasks:[parent],ordered_by:{kind:'member'}}]);
    assert.deepEqual((await target.query('SELECT tasks FROM personal_task_order')).rows,[{tasks:[child]}]);
    assert.ok(!records.some(r=>r.table==='owner_task_reminder_batches'));
    assert.equal((await target.query('SELECT count(*)::int AS count FROM owner_task_reminder_batches')).rows[0].count,0);
    // A changed setting on the target wins; an untouched one takes the imported value.
    assert.equal((await target.query('SELECT texts FROM owner_prompts')).rows[0].texts.greeting,'Target wording');
    assert.equal(Number((await target.query('SELECT cost_limit_usd FROM background_settings')).rows[0].cost_limit_usd),7.5);
    // The owner's tool switches come along, chat by chat; one that was on arrives inherited, so an import never turns a tool on.
    assert.deepEqual((await target.query('SELECT space_id,shell,browser,mcp FROM chat_tool_settings ORDER BY space_id')).rows,
      [{space_id:'*',shell:false,browser:null,mcp:null},{space_id:'-10042',shell:null,browser:null,mcp:false}]);
    // A hand-edited file cannot turn a tool on with values the database reads as true, nor pin a revision nothing can follow.
    const edited={space_id:'-10073',shell:'t',browser:1,mcp:'on',revision:2147483647};
    await to.restore(owner,[{format:'nocheh-owner-record-v1',table:'chat_tool_settings',key:['-10073'],row:edited,
      sha256:digest(canonical({table:'chat_tool_settings',key:['-10073'],row:edited}))}]);
    assert.deepEqual((await target.query("SELECT shell,browser,mcp,revision FROM chat_tool_settings WHERE space_id='-10073'")).rows,[{shell:null,browser:null,mcp:null,revision:1}]);
    // History keeps its order.
    const steps=async(pool:pg.Pool)=>(await pool.query('SELECT changes FROM owner_task_activity ORDER BY id')).rows.map(r=>JSON.stringify(r.changes));
    assert.deepEqual(await steps(target),await steps(source));
    // New activity keeps counting after the imported rows.
    const next=(await target.query("INSERT INTO owner_task_activity(task_id,actor,origin,changes) VALUES($1,'{}','dashboard','{}') RETURNING id",[parent])).rows[0].id;
    assert.ok(Number(next)>1);
    // A second import changes nothing.
    let unchanged=0;for(const record of records)unchanged+=(await to.restore(owner,[record])).unchanged;
    assert.equal(unchanged,records.length-1);
    // A changed record is refused.
    await assert.rejects(to.restore(owner,[{...records[1]!,row:{...records[1]!.row,title:'Edited'}}]),/owner_record_integrity/);
    // A record exported before projects stopped sharing comes back as starting the stores converts its rows (ADR-0247):
    // the share box's fields go, a rule a project's share box kept is not brought at all, never as the owner's own, and
    // a topic's own project choice becomes "follows its group".
    const sealed=(table:string,key:string[],row:Record<string,unknown>):OwnerRecord=>({format:'nocheh-owner-record-v1',table,key,row,sha256:digest(canonical({table,key,row}))});
    // A reminder exported before reminders named who set them was the owner's.
    const older={id:'5'.repeat(64),task_id:parent,remind_at:'2099-02-01T00:00:00.000Z',state:'pending',sent_at:null,created_at:'2026-11-01T10:00:00.000Z'};
    await to.restore(owner,[sealed('owner_task_reminders',[older.id],older)]);
    assert.deepEqual((await target.query('SELECT set_by,state FROM owner_task_reminders WHERE id=$1',[older.id])).rows,[{set_by:'owner',state:'pending'}]);
    const rule={id:'rule-owner',name:'Owner rule',sources:['-10042'],destination:'-10073',enabled:true,mode:'filtered',instructions:'',revision:1,project_id:null};
    const shareBox={...rule,id:'rule-project',name:'Project share box',project_id:project};
    const before=await to.restore(owner,[sealed('sharing_rules',[rule.id],rule),sealed('sharing_rules',[shareBox.id],shareBox),
      sealed('project_assignments',['-10042'],{space_id:'-10042',project_id:project,mode:'assigned',share_into:true,revision:1}),
      sealed('project_assignments',['-10042/topic/7'],{space_id:'-10042/topic/7',project_id:project,mode:'assigned',share_into:false,revision:1})]);
    assert.deepEqual([before.added,before.unchanged,before.kept],[3,1,0]);
    assert.deepEqual((await target.query("SELECT id,enabled FROM sharing_rules WHERE id LIKE 'rule-%' ORDER BY id")).rows,[{id:'rule-1',enabled:false},{id:'rule-owner',enabled:false}],
      'the owner\'s rule comes back switched off; the project\'s rule does not come back');
    assert.deepEqual((await target.query("SELECT space_id,project_id,mode FROM project_assignments WHERE space_id LIKE '-10042%' ORDER BY space_id")).rows,
      [{space_id:'-10042',project_id:project,mode:'assigned'},{space_id:'-10042/topic/7',project_id:null,mode:'inherit'}]);
    // Any other column a store no longer has is still refused.
    await assert.rejects(to.restore(owner,[sealed('project_assignments',['-10073'],{space_id:'-10073',project_id:null,mode:'none',revision:1,unknown:true})]),/invalid_owner_record_fields/);

    // The owner's Notion setting from before connections comes back as the owner's own connection (ADR-0268), only
    // while nobody here changed it; a project's connection travels as itself.
    const notion=sealed('owner_notion',['true'],{singleton:true,enabled:true,approval:'everything',revision:3,updated_at:'2026-10-01T00:00:00Z'});
    assert.equal((await to.restore(owner,[notion])).added,1);
    assert.deepEqual((await target.query("SELECT enabled,approval,revision FROM connections WHERE id='notion:own'")).rows[0],{enabled:true,approval:'everything',revision:3});
    assert.equal((await to.restore(owner,[notion])).unchanged,1);
    assert.equal((await to.restore(owner,[sealed('owner_notion',['true'],{singleton:true,enabled:false,approval:'changes',revision:4,updated_at:'2026-10-02T00:00:00Z'})])).kept,1);

    // Chats (ADR-0252): every chat a record names has its row here, keeping its id, off until this installation serves it.
    const chatRows=async(pool:pg.Pool)=>(await pool.query('SELECT id,kind,parent_id,topic_key,title,title_source,state FROM chats')).rows
      .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    assert.deepEqual((await chatRows(target)).map(row=>[row.id,row.kind,row.parent_id,row.state]),
      [['-10042','group',null,'off'],['-10042/topic/7','topic','-10042','off'],['-10073','group',null,'off']]);
    assert.deepEqual((await target.query('SELECT external_id,chat_id,state FROM chat_ids')).rows.map(row=>[row.external_id,row.chat_id,row.state]).sort(),
      [['-10042','-10042','current'],['-10073','-10073','current']]);
    // A topic name exported before step 2b names its topic, already here or not, and comes again unchanged.
    const registration=(topic:number,name:string)=>sealed('telegram_topic_registrations',['-10042',String(topic)],
      {chat_id:'-10042',topic_id:topic,name,created_at:'2026-10-01T00:00:00Z',updated_at:'2026-10-01T00:00:00Z'});
    const named=await to.restore(owner,[registration(7,'Seed beds'),registration(9,'Watering')]);
    assert.deepEqual([named.added,named.unchanged,named.kept],[2,0,0]);
    assert.deepEqual((await chatRows(target)).filter(row=>row.kind==='topic').map(row=>[row.id,row.title,row.title_source]),
      [['-10042/topic/7','Seed beds','owner'],['-10042/topic/9','Watering','owner']]);
    const again=await to.restore(owner,[registration(7,'Seed beds'),registration(9,'Watering')]);
    assert.deepEqual([again.added,again.unchanged,again.kept],[0,2,0]);
    assert.equal((await to.restore(owner,[registration(9,'Another name')])).kept,1,'the owner\'s name here stays');
    // An export carries the chats and their app ids, parents first; importing it elsewhere gives the same chats, off.
    // Only the owner's own names travel: a name Telegram showed was written by the chat's people.
    await target.query(`UPDATE chats SET state='active',title='Shown by Telegram',title_source='observed' WHERE id='-10042'`);
    const chatRecords:OwnerRecord[]=[];
    for(const table of ['chats','chat_ids']){let after:string|null=null;do{const page=await to.page(owner,table,after,2);chatRecords.push(...page.records);after=page.next;}while(after);}
    assert.deepEqual(chatRecords.map(record=>record.table+':'+record.key.join('/')),['chats:group/-10042','chats:group/-10073','chats:topic/-10042/topic/7',
      'chats:topic/-10042/topic/9','chat_ids:'+chatRecords.find(record=>record.table==='chat_ids')!.key[0]+'/-10042','chat_ids:'+chatRecords.find(record=>record.table==='chat_ids')!.key[0]+'/-10073']);
    assert.equal(chatRecords[0]!.row.state,'active');
    const moved=await from.restore(owner,chatRecords);assert.equal(moved.added,chatRecords.length);
    assert.deepEqual((await chatRows(source)).map(row=>[row.id,row.title,row.state]),
      [['-10042',null,'off'],['-10042/topic/7','Seed beds','off'],['-10042/topic/9','Watering','off'],['-10073',null,'off']]);
    let same=0;for(const record of chatRecords)same+=(await from.restore(owner,[record])).unchanged;
    assert.equal(same,chatRecords.length,'a second import changes nothing');
    // A record that would break the directory every process loads (a topic of a topic, an app id on a topic) is refused,
    // and nothing of it stays.
    const connection=(await source.query('SELECT id FROM chat_connections')).rows[0].id as string,revision=async()=>Number((await source.query('SELECT revision FROM chat_directory_state')).rows[0].revision);
    const at=await revision(),nested={id:'c'.repeat(64),connection_id:connection,kind:'topic',parent_id:'-10042/topic/7',topic_key:'3',title:null,title_source:null,is_forum:false,state:'off'};
    await assert.rejects(from.restore(owner,[sealed('chats',['topic',nested.id],nested)]),/invalid_owner_record_value/);
    const onTopic={connection_id:connection,external_id:'-10099',chat_id:'-10042/topic/7',state:'current',reason:null,changed_at:'2026-10-01T00:00:00Z'};
    await assert.rejects(from.restore(owner,[sealed('chat_ids',[connection,'-10099'],onTopic)]),/invalid_owner_record_value/);
    assert.equal(Number((await source.query(`SELECT count(*) FROM chats WHERE id=$1`,[nested.id])).rows[0].count),0);
    assert.equal(Number((await source.query(`SELECT count(*) FROM chat_ids WHERE external_id='-10099'`)).rows[0].count),0);
    assert.equal(await revision(),at);
  } finally {
    for(const pool of [...pools,...app])await pool.end();
    for(const schema of schemas)await setup.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await setup.query(`DROP ROLE IF EXISTS ${role}`);
    await setup.end();
  }
});
