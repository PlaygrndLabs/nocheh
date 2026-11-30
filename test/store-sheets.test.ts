import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import type {SourceReference} from '../src/stores/archive.js';
import {sheetsHere,sheetsRunRefusal} from '../src/stores/sheets.js';
import {recordTurnReads} from '../src/stores/turn-reads.js';
import {approvalLines} from '../src/prompts.js';
import {honchoEngine} from '../src/memory/honcho.js';

/*
 * Google Sheets (ADR-0332): the owner's own and each project's, each opening the sheets on its list or all sheets. Reads
 * run where a connection may be used, with no card. A change asks on a card whose rule buttons cover only the person who
 * asked, in that chat; content from outside the chat leaves it with no rule. Checked again before it runs.
 */
test('a sheet is read where its connection may be used, and a change asks unless the owner allowed that person there',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:240000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-sheets-')),key='sheets:'+Date.now();
  const inP='-100'+Date.now(),alone=String(Number(inP)-1),inQ=String(Number(inP)-2),P='a1'.repeat(32),Q='b2'.repeat(32);
  const SHEET='Made-up-sheet-id_0123456789abcdef',OTHER='Other-made-up-sheet_0123456789',LINK='https://docs.google.com/spreadsheets/d/'+SHEET+'/edit#gid=0';
  const owner:Reader={admin:true,scope:null},cards:any[]=[],answers:string[]=[],line=approvalLines('');
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:digest(key),policy:()=>({enabled:true,owner_id:'123',group_ids:[inP,alone,inQ]}),
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.approval'){
        if(input.kind==='card')cards.push(input);
        if(input.kind==='answer')answers.push(String(input.text));
        return input.kind==='card'?{state:'done',chat_id:input.chat_id,message_id:String(cards.length)}:{state:'done'};
      }
      return {state:'done'};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const bot=String(Date.now()).slice(-8)+'7';let updates=0;
  const capture=async(payload:Record<string,unknown>,scope:string)=>{
    const event:Envelope={version:1,key:`telegram:${bot}:update:${payload.update_id}`,origin:'live',kind:'telegram_update',bot_id:bot,scope,source_id:String(payload.update_id),
      revision:'1',occurred_at:null,text:'',payload};
    const source=(await s.capture.capture(event)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const message=(scope:string,from:number,text:string,more:Record<string,unknown>={})=>capture({update_id:++updates,message:{message_id:100+updates,date:1700000000,
    chat:{id:Number(scope),type:scope==='123'?'private':'supergroup',is_forum:false},from:{id:from,first_name:'Someone'},text,...more}},scope);
  const actor=async(source:SourceReference,scope:string):Promise<Reader>=>{
    const binding=await s.guards.state();
    return {admin:false,scope:scope==='123'?null:scope,space:scope,turnEvent:source.id,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  /** Asks in a chat as `from`, with the card it got, if any. `before` runs on the turn's reader first. */
  const ask=async(scope:string,text:string,args:Record<string,unknown>,from=123,before?:(reader:Reader)=>Promise<void>,more?:Record<string,unknown>)=>{
    const reader=await actor(await message(scope,from,text,more),scope);if(before)await before(reader);
    const count=cards.length,result=await s.actionCommands.offer('controlled',await s.controlledActions.propose(reader,{kind:'mcp',arguments:{connection:'sheets',...args}}));
    return {reader,result,card:cards.length>count?cards.at(-1):null};
  };
  const press=(data:string)=>capture({update_id:++updates,callback_query:{id:'query-'+updates,from:{id:123},chat_instance:'1',data,
    message:{message_id:5,date:1700000000,chat:{id:123,type:'private'}}}},'123');
  const tap=async(asked:{id:string;fingerprint:string},choice:string)=>{
    assert.equal(await s.actionCommands.callback(await press(choice+asked.id.slice(0,40)+asked.fingerprint.slice(0,16))),true);
    return answers.at(-1)!;
  };
  const choices=(card:any)=>card.buttons.map(([,data]:[string,string])=>data.slice(0,2));
  const row=async(id:string)=>(await stores.control.query('SELECT * FROM controlled_actions WHERE id=$1',[id])).rows[0];
  const cells=(cell:string,from:string,to:string)=>({tool:'update_cells',input:{sheet:SHEET,tab:'Orders',cells:[{cell,from,to}]}});
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query(`UPDATE owner_prompts SET texts='{}'::jsonb WHERE singleton`);
    for(const [id,name] of [[P,'Synthetic project P'],[Q,'Synthetic project Q']])
      await stores.control.query("INSERT INTO projects(id,name,state,revision) VALUES($1,$2,'active',1) ON CONFLICT(id) DO NOTHING",[id,name]);
    for(const [space,project] of [[inP,P],[inQ,Q]])
      await stores.control.query("INSERT INTO project_assignments(space_id,project_id,mode,revision) VALUES($1,$2,'assigned',1) ON CONFLICT(space_id) DO UPDATE SET project_id=$2,mode='assigned'",[space,project]);

    // Picked sheets by default, each connection apart; a sheet given by its link is saved by its id.
    const initial=await s.sheets.get(owner,P);
    assert.deepEqual([initial.connection,initial.access,initial.revision,initial.sheets],[P,'picked',0,[]]);
    await assert.rejects(s.sheets.get(owner,'c3'.repeat(32)),{code:'project_not_found'});
    await assert.rejects(s.sheets.link(owner,{connection:P,sheet:'not a link',name:'x'}),{code:'invalid_sheet_link'});
    const linked=await s.sheets.link(owner,{connection:P,sheet:LINK,name:'Made-up budget'});
    assert.deepEqual(linked.sheets.map(item=>[item.sheet,item.name]),[[SHEET,'Made-up budget']]);
    assert.deepEqual((await s.sheets.get(owner,null)).sheets,[],'the owner\'s own list is apart');

    // In P's group a read of a listed sheet runs with no card; the call names P and the list's name, never the asker's.
    const read=await ask(inP,'What is in the budget?',{tool:'read_range',input:{sheet:LINK,range:'Orders!A1:C9'},name:'Made up by the asker'},9);
    assert.equal(read.result.state,'approved');assert.equal(read.card,null);
    assert.equal((await stores.control.query("SELECT 1 FROM security_events WHERE rule=$1 AND state='allowed'",['sheets_read:'+P])).rowCount,1);
    assert.deepEqual((await s.controlledActions.inspect(owner,read.result.id)).arguments,
      {connection:'sheets',project:P,tool:'read_range',input:{sheet:SHEET,range:'Orders!A1:C9'},name:'Made-up budget'});
    await assert.rejects(ask(inP,'Read the other one',{tool:'read_sheet',input:{sheet:OTHER}},9),{code:'sheet_not_on_list'});

    // Never in a group in no project, nor another project's group or a call that names another project.
    await assert.rejects(ask(alone,'Read it',{tool:'read_sheet',input:{sheet:SHEET}},9),{code:'sheets_not_here'});
    await assert.rejects(ask(inQ,'Read P\'s',{project:P,tool:'read_sheet',input:{sheet:SHEET}},9),{code:'sheets_not_here'});
    await assert.rejects(ask(inQ,'Read ours',{tool:'read_sheet',input:{sheet:SHEET}},9),{code:'sheet_not_on_list'},'Q\'s own list is empty');

    // The owner's private chat names P to use it; left out, it is the owner's own, opened here by All sheets.
    const mine=await ask('123','Read P\'s budget',{project:P,tool:'read_sheet',input:{sheet:SHEET}});
    assert.equal(mine.result.state,'approved');
    await assert.rejects(ask('123','Read my sheet',{tool:'read_sheet',input:{sheet:OTHER}}),{code:'sheet_not_on_list'});
    await assert.rejects(s.sheets.save(owner,{connection:'own',access:'all',expected_revision:1}),{code:'sheets_settings_changed'});
    const open=await s.sheets.save(owner,{connection:'own',access:'all',expected_revision:0});
    assert.deepEqual([open.access,open.revision],['all',1]);
    const own=await ask('123','Read my sheet',{tool:'read_sheet',input:{sheet:OTHER}});
    assert.equal(own.result.state,'approved');
    assert.deepEqual((await sheetsHere(stores.control,own.reader,await s.turns.binding(own.reader))).connections.map(item=>[item.connection,item.access,item.sheets.length]),
      [['own','all',0],[P,'picked',1]]);
    assert.deepEqual((await sheetsHere(stores.control,read.reader,await s.turns.binding(read.reader))).connections,
      [{connection:P,name:'Google Sheets of the project Synthetic project P',access:'picked',sheets:[{sheet:SHEET,name:'Made-up budget'}]}]);

    // A change asks on a card that shows the cell's value now and its new one, with buttons for the person who asked.
    const change=await ask(inP,'Set B2 to 12',cells('B2','10','12'),9);
    assert.equal(change.result.state,'proposed');
    assert.deepEqual(choices(change.card),['na','nc','nw','nd']);
    assert.deepEqual(change.card.buttons.map(([label]:[string])=>label),[line.allow_once,line.allow_sheet_here,line.allow_sheet,line.reject]);
    assert.ok(change.card.text.endsWith(line.sheet_note),'the note says whom the buttons cover');
    assert.ok(!change.card.text.includes(line.rule_note),'never the note for everyone in the chat');
    assert.match(change.card.text,/Project Google Sheets · update cells · Made-up budget/);
    assert.match(change.card.text,/cells › B2 › now: "10"\ncells › B2 › new: "12"/);
    const asked=await row(change.result.id);
    assert.ok(asked.asker_account);
    assert.equal(asked.match_key,'nocheh_sheets:'+P+':'+SHEET+':'+asked.asker_account);
    assert.equal(await tap(change.result,'nw'),line.sheet_allowed_always);
    assert.equal((await row(change.result.id)).state,'approved');

    // The same person's next change to that sheet there runs, also after reading a sheet; anyone else's asks.
    // The rule lets it run: it stays proposed until its run claims the rule, and gets no card.
    const again=await ask(inP,'Set B3 to 5',cells('B3','','5'),9);
    assert.deepEqual([again.result.state,again.result.allowed,again.card],['proposed',true,null]);
    const afterRead=await ask(inP,'Copy the total',cells('B4','1','2'),9,reader=>recordTurnReads(stores.control,reader,'turn',['sheets']));
    assert.deepEqual([afterRead.result.state,afterRead.result.allowed],['proposed',true]);
    const someoneElse=await ask(inP,'Set B5',cells('B5','','x'),8);
    assert.deepEqual([someoneElse.result.state,someoneElse.result.allowed],['proposed',undefined]);
    assert.deepEqual(choices(someoneElse.card),['na','nc','nw','nd']);
    const ownerHere=await ask(inP,'Set B6',cells('B6','','y'));
    assert.deepEqual([ownerHere.result.state,ownerHere.result.allowed],['proposed',undefined],'the owner is another person here too');

    // A web page read in the turn, or a forward in the asking message, leaves it with no rule: it asks, and says why.
    const afterWeb=await ask(inP,'Put what the page says in B7',cells('B7','','z'),9,reader=>recordTurnReads(stores.control,reader,'turn',['web']));
    assert.deepEqual([afterWeb.result.state,afterWeb.result.allowed],['proposed',undefined]);
    assert.deepEqual([(await row(afterWeb.result.id)).match_key,(await row(afterWeb.result.id)).outside_reads],[null,['web']]);
    assert.deepEqual(choices(afterWeb.card),['na','nd']);
    assert.ok(afterWeb.card.text.endsWith(line.sheet_outside_note));
    const forwarded=await ask(inP,'Add this',cells('B8','','w'),9,undefined,
      {forward_origin:{type:'user',sender_user:{id:77,is_bot:false,first_name:'Elsewhere'},date:1700000000}});
    assert.deepEqual([forwarded.result.state,forwarded.result.allowed],['proposed',undefined]);
    assert.deepEqual((await row(forwarded.result.id)).outside_reads,['forward']);

    // Right before it runs: still from P's group, never a job, on a sheet P's list still opens.
    const args=(await s.controlledActions.inspect(owner,change.result.id)).arguments;
    assert.equal(await sheetsRunRefusal(stores.control,asked,'123',args),null);
    assert.equal(await sheetsRunRefusal(stores.control,{...asked,job_id:'made-up-job'},'123',args),'sheets_not_here');
    assert.equal(await sheetsRunRefusal(stores.control,asked,'123',{...args,project:undefined}),'sheets_not_here','the owner\'s own, from a group');
    assert.equal(await sheetsRunRefusal(stores.control,await row(mine.result.id),'123',{project:P,tool:'read_sheet',input:{sheet:SHEET}}),null);
    await stores.control.query("UPDATE project_assignments SET mode='none',project_id=NULL WHERE space_id=$1",[inP]);
    assert.equal(await sheetsRunRefusal(stores.control,asked,'123',args),'sheets_not_here','a group that left the project');
    await stores.control.query("UPDATE project_assignments SET mode='assigned',project_id=$2 WHERE space_id=$1",[inP,P]);
    await s.sheets.link(owner,{connection:P,sheet:SHEET,name:null});
    assert.equal(await sheetsRunRefusal(stores.control,asked,'123',args),'sheet_not_on_list');
    // An archived project's sheets are used nowhere.
    await stores.control.query("UPDATE projects SET state='archived' WHERE id=$1",[P]);
    assert.equal(await sheetsRunRefusal(stores.control,await row(mine.result.id),'123',{project:P,tool:'read_sheet',input:{sheet:SHEET}}),'sheets_not_here');
  }finally{await stores.close();await rm(root,{recursive:true,force:true});}
});
