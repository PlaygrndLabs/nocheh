import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {canonical,digest,type Envelope} from '../src/archive.js';
import type {Interpretation} from '../src/interpretations.js';
import {notesReviewRunning} from '../src/stores/automatic-publication.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import type {GuardBinding} from '../src/stores/guards.js';
import {fixtureServices} from './fixture-agent.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {grantMembers} from './fixture-member-grants.js';

test('a reaction or a learning revision waits for a running notes review, while a first learned publication does not (ADR-0387)',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-review-quiet-')),key='review-quiet:'+Date.now(),group='-100555',other='-100777';
  const policy=()=>({enabled:true,owner_id:'123',group_ids:[group,other],topic_memory:'group' as const});
  const people=grantMembers({[group]:{granted:['9']}},{owner:'123',groups:[other]});
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy,
    runtime:async operation=>{assert.equal(operation,'guard.detect');return {literals:[]};},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  let updates=0,sent=100,reactions=0,learned=0,revision=0;
  const capture=async(chat:string,payload:Record<string,any>)=>{
    const update=++updates,event:Envelope={version:1,key:key+':'+update,origin:'live',kind:'telegram_update',bot_id:key,scope:chat,
      source_id:String(payload.message?.message_id??payload.message_reaction?.message_id),revision:String(update),occurred_at:null,text:payload.message?.text??null,payload:{update_id:update,...payload}};
    return (await s.capture.capture(event)).source.reference;
  };
  const message=async(chat:string,text:string)=>{
    const source=await capture(chat,{message:{message_id:++sent,date:1700000000+sent,chat:{id:Number(chat),type:'supergroup'},from:{id:9,first_name:'Person'},text}});
    await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  const epoch=async()=>(await s.guards.state()).epoch;
  /** A reaction change in the other group: it starts a quiet epoch unless something holds it. */
  const react=async(noted:string)=>{
    const emoji=++reactions%2?'👍':'❤️';
    await capture(other,{message_reaction:{chat:{id:Number(other),type:'supergroup'},message_id:Number(noted),date:1700000500+reactions,user:{id:7},
      old_reaction:reactions===1?[]:[{type:'emoji',emoji:emoji==='👍'?'❤️':'👍'}],new_reaction:[{type:'emoji',emoji}]}});
  };
  /** One learned entry staged and published under the current binding, as the learning engine does; a revision moves the epoch. */
  const learn=async(note:{id:string})=>{
    const binding=await s.guards.state(),prepared=await s.guards.read('events:'+note.id,binding),id=key+':learning-'+(++learned),entry=digest(key+':entry');
    const dependencies=[{source_id:'events:'+note.id,revision:prepared.revision,value_hash:digest(canonical(prepared.value))}];
    await stores.control.query(`INSERT INTO interpretation_jobs(id,source_reference,workspace,audience,input_reference,binding,context_hash,state)
      VALUES($1,$2,'fixture','fixture',$2,$3,$4,'running')`,[id,note,binding,digest(id)]);
    const value:Interpretation={kind:'meaning',subject:'blue mark',text:'A blue mark means made-up step '+learned+' is done.',scope:{kind:'conversation',id:other},
      uncertainty:'supported',evidence:[note as any],conflicts:[]};
    const version=await s.learned.stageAutomatic(entry,value,revision||null,id+':0',dependencies,binding,'fixture',s.detect);
    await s.learned.activateBatch([version],binding,id,digest(id+':result'),[entry]);
    await s.learned.finish(version.operation_id);revision=version.revision;return version;
  };
  /** A notes review of the owner's notes, in the given state, bound to `binding`. */
  const review=async(binding:GuardBinding,state='running',paused=false)=>{
    const id=digest(key+':review:'+(++sent)),source={store:'archive',id:digest(key+':source:'+sent)};
    await stores.control.query(`INSERT INTO native_review_jobs(id,source_reference,input_reference,binding,state,attempts,paused) VALUES($1,$2,$3,$4,$5,1,$6)`,
      [id,source,{id:digest(id+':input'),input_hash:digest(id+':hash')},binding,state,paused]);
    return id;
  };
  const running=async()=>{
    const db=await stores.control.connect();
    try{await db.query('BEGIN');try{return await notesReviewRunning(db,await s.guards.state());}finally{await db.query('ROLLBACK');}}finally{db.release();}
  };
  try {
    await s.guards.reconcile();await s.guards.setMode('on');await s.configuration.configure(policy(),'on');
    const note=await message(other,'A made-up note in the other group');
    await learn(note);
    const before=await s.guards.state();

    // Only a running, unpaused review of the current epoch that the agent was asked about lately counts.
    assert.equal(await running(),false);
    const waiting=await review(before,'pending'),paused=await review(before,'running',true),older=await review({...before,epoch:before.epoch-1});
    const lost=await review(before);await stores.control.query("UPDATE native_review_jobs SET updated_at=now()-interval '6 minutes' WHERE id=$1",[lost]);
    assert.equal(await running(),false,'a waiting, paused, older-epoch or long-unobserved review holds nothing');
    const active=await review(before);
    assert.equal(await running(),true);

    // Its credential would not carry across a new epoch: that is what cut it after its first note.
    const reviewer={admin:false,scope:null,space:'123',turnEvent:note.id,generation:before.generation,guard_epoch:before.epoch,revision:before.epoch,purpose:'memory-review' as const};
    await s.prepared.audience.assert(reviewer);

    // A reaction waits for it, and so does a learning revision; the revision keeps its staged result for the next try.
    await react(String(sent));assert.equal(await epoch(),before.epoch,'a reaction waits for a running notes review');
    await assert.rejects(learn(note),{code:'learning_publication_pending'},'a learning revision waits for a running notes review');
    assert.equal(await epoch(),before.epoch);
    // A first publication moves no epoch, so it does not wait.
    const fresh=await message(other,'Another made-up note');
    const first=await (async()=>{
      const binding=await s.guards.state(),prepared=await s.guards.read('events:'+fresh.id,binding),id=key+':first',entry=digest(key+':first-entry');
      const dependencies=[{source_id:'events:'+fresh.id,revision:prepared.revision,value_hash:digest(canonical(prepared.value))}];
      await stores.control.query(`INSERT INTO interpretation_jobs(id,source_reference,workspace,audience,input_reference,binding,context_hash,state)
        VALUES($1,$2,'fixture','fixture',$2,$3,$4,'running')`,[id,fresh,binding,digest(id)]);
      const value:Interpretation={kind:'meaning',subject:'red mark',text:'A red mark means a made-up step waits.',scope:{kind:'conversation',id:other},
        uncertainty:'supported',evidence:[fresh as any],conflicts:[]};
      const version=await s.learned.stageAutomatic(entry,value,null,id+':0',dependencies,binding,'fixture',s.detect);
      await s.learned.activateBatch([version],binding,id,digest(id+':result'),[entry]);await s.learned.finish(version.operation_id);return version;
    })();
    assert.equal(first.revision,1);assert.equal(await epoch(),before.epoch,'a first learned publication goes through and moves no epoch');
    await s.prepared.audience.assert(reviewer);

    // Once the review is no longer running, the change goes through.
    await stores.control.query("UPDATE native_review_jobs SET state='done' WHERE id=$1",[active]);
    assert.equal(await running(),false);
    await react(String(sent));assert.equal(await epoch(),before.epoch+1,'the reaction publishes once the review ended');
    await assert.rejects(s.prepared.audience.assert(reviewer),{code:'audience_context_changed'},'a review credential of the earlier epoch is refused');
    assert.deepEqual((await stores.control.query('SELECT count(*)::int AS n FROM native_review_jobs WHERE id=ANY($1::text[])',[[waiting,paused,older,lost]])).rows[0].n,4);
  } finally {
    people();
    await stores.close();await rm(root,{recursive:true,force:true});
  }
});
