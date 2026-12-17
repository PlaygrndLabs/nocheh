import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';

test('the same message saved several times at once is kept once and every other save reads as a duplicate',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),archive=new ArchiveRepository(stores.archive),run=Date.now();
  try {
    // The race is a few microseconds wide, so many rounds make it show up on every run before the fix.
    for(let round=0;round<40;round++) {
      const value:Envelope={version:1,key:`capture-race:${run}:${round}`,origin:'live',kind:'telegram_update',bot_id:'123456',scope:'-1001',
        source_id:String(round),revision:String(round),occurred_at:'1762179120',text:'same message',
        payload:{update_id:round,message:{message_id:round,date:1762179120,chat:{id:-1001,type:'supergroup',title:'G'},text:'same message'}}};
      const saves=await Promise.allSettled(Array.from({length:8},()=>archive.capture(value)));
      const failed=saves.flatMap(save=>save.status==='rejected'?[String((save.reason as {constraint?:string}).constraint??save.reason)]:[]);
      assert.deepEqual(failed,[],`round ${round}: a save failed instead of reading as a duplicate`);
      assert.equal(saves.filter(save=>save.status==='fulfilled'&&!save.value.duplicate).length,1);
    }
    assert.equal((await stores.archive.query("SELECT count(*)::int AS n FROM events WHERE source_key LIKE $1",[`capture-race:${run}:%`])).rows[0].n,40);
  } finally {await Promise.all([stores.archive.end(),stores.derived.end(),stores.control.end()]);}
});
