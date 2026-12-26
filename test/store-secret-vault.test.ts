import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {digest} from '../src/archive.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {literalSpans,mask} from '../src/guard.js';
import {countRemask,countUndo,remask,undoRemask} from '../src/stores/placeholder-remask.js';
import {ArchiveRepository} from '../src/stores/archive.js';
import {GuardRepository} from '../src/stores/guards.js';
import {attachVault,detachVault,flushVault,placeholder,resetVaultKey,vaultValue,PLACEHOLDER} from '../src/vault.js';

test('the vault keeps each placeholder named in this process, sealed, and gives its value back',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,port:Number(process.env.PGPORT??5432),user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const admin=new pg.Pool(config);
  try {assert.equal((await admin.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await admin.end();}
  const passwords:StorePasswords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
  await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),before=process.env.NOCHEH_VAULT_KEY;
  process.env.NOCHEH_VAULT_KEY='synthetic-vault-key-'.padEnd(64,'x');resetVaultKey();
  try {
    attachVault(stores.derived);
    const text='wifi password=Kx9mPq22, otp 4821, again Kx9mPq22';
    const masked=mask(text,literalSpans(text,['Kx9mPq22','4821'])).text,names=[...new Set(masked.match(PLACEHOLDER))];
    assert.equal(names.length,2);
    await flushVault();
    assert.deepEqual(await Promise.all(names.map(name=>vaultValue(stores.derived,name))),['Kx9mPq22','4821']);
    // Only the sealed value is stored.
    const rows=(await stores.derived.query('SELECT placeholder,sealed,kind FROM secret_vault ORDER BY placeholder')).rows;
    assert.deepEqual(rows.map(row=>row.kind),['pass','pass']);
    assert.ok(rows.every(row=>!row.sealed.includes(Buffer.from('Kx9mPq22'))&&!row.sealed.includes(Buffer.from('4821'))));
    // Named again, a placeholder is kept once.
    mask(text,literalSpans(text,['Kx9mPq22']));await flushVault();
    assert.equal((await stores.derived.query('SELECT count(*)::int AS n FROM secret_vault')).rows[0].n,2);
    assert.equal(await vaultValue(stores.derived,'<pass_aaaaaa>'),null);
    // The count of copies made before placeholders (ADR-0522) reads the derived store as its own login may.
    await stores.derived.query(`INSERT INTO guard_sources(id,kind,source_id,reference,input_hash,input,active_revision,state) VALUES('s1','events','e1','{}','h',$1,1,'ready')`,
      [Buffer.from(JSON.stringify({text:'pin 4821',payload:{}}))]);
    await stores.derived.query(`INSERT INTO guard_revisions(id,source_id,revision,content,search_text,input_hash,author,preparation_version,operation_id) VALUES('r1','s1',1,$1,'','h','automatic','fixture','o1')`,
      [Buffer.from(JSON.stringify({text:'pin ***',payload:{}}))]);
    const copy=async(id:string,input:unknown,content:unknown,author='automatic')=>{
      await stores.derived.query(`INSERT INTO guard_sources(id,kind,source_id,reference,input_hash,input,active_revision,state) VALUES($1,'events',$1,'{}','h',$2,1,'ready')`,
        [id,Buffer.from(JSON.stringify(input))]);
      await stores.derived.query(`INSERT INTO guard_revisions(id,source_id,revision,content,search_text,input_hash,author,preparation_version,operation_id) VALUES($1,$1,1,$2,'','h',$3,'fixture',$1)`,
        [id,Buffer.from(JSON.stringify(content)),author]);
    };
    await copy('s2',{text:'pin 4821',payload:{caption:'key Mq7-Lantern-90 ok'}},{text:'pin ***',payload:{caption:'key *** ok'}});
    await copy('s3',{text:'pin 4821'},{text:'my own words'},'owner');
    await copy('s4',{text:'a *** b 77',payload:{}},{text:'a *** b ***',payload:{}});
    // An install that removed messages off the record (ADR-0456): emptied originals and copies, and the owner's edit of one.
    const emptied=async(id:string,content:unknown,author='automatic')=>{
      await stores.derived.query(`INSERT INTO guard_sources(id,kind,source_id,reference,input_hash,input,active_revision,state) VALUES($1,'events',$1,'{}','h',''::bytea,1,'ready')`,[id]);
      await stores.derived.query(`INSERT INTO guard_revisions(id,source_id,revision,content,search_text,input_hash,author,preparation_version,operation_id) VALUES($1,$1,1,$2,'','h',$3,'fixture',$1)`,
        [id,content===null?Buffer.alloc(0):Buffer.from(JSON.stringify(content)),author]);
    };
    await emptied('s5',null);
    await emptied('s6',{text:'pin ***',payload:{}});
    await emptied('s7',null,'owner');
    // A source still waiting for its first copy has no current one.
    await stores.derived.query(`INSERT INTO guard_sources(id,kind,source_id,reference,input_hash,input,active_revision,state) VALUES('s8','events','s8','{}','h',$1,NULL,'pending')`,
      [Buffer.from(JSON.stringify({text:'pin 4821',payload:{}}))]);
    const counted=await countRemask(stores.derived);
    assert.deepEqual(counted,{copies:7,owner_edits:2,with_secrets:4,ready:2,not_lined_up:2,unsure_only:0,unsure:0,secrets:2,code:counted.code});
    assert.match(counted.code!,/^[a-f0-9]{12}$/);

    // The rebuild (ADR-0527): only with the count's code, in one batch with one epoch move, no memory refresh and every
    // chat's notes kept; the originals, the owner's edit and the copy that does not line up stay as they are.
    const guards=new GuardRepository(stores,new ArchiveRepository(stores.archive));
    const state=async()=>({epoch:Number((await stores.control.query('SELECT epoch FROM guard_state')).rows[0].epoch),
      refresh:(await stores.control.query("SELECT count(*)::int AS n FROM workflow_registry WHERE family IN ('honcho','memory_review')")).rows[0].n});
    const active=async(id:string)=>JSON.parse((await stores.derived.query('SELECT r.content FROM guard_sources s JOIN guard_revisions r ON r.source_id=s.id AND r.revision=s.active_revision WHERE s.id=$1',[id])).rows[0].content.toString());
    const inputs=async()=>(await stores.derived.query('SELECT id,input FROM guard_sources ORDER BY id')).rows.map(row=>row.input.toString());
    const start=await state(),originals=await inputs();
    await assert.rejects(remask(stores.derived,guards,'0'.repeat(12)),{code:'placeholders_changed'});
    await assert.rejects(remask(stores.derived,guards,'nope'),{code:'invalid_placeholders_code'});
    const done=await remask(stores.derived,guards,counted.code);
    assert.deepEqual([done.published,done.changed,done.secrets,done.vault_before,done.vault_after,done.left.ready,done.left.not_lined_up],[2,0,2,2,3,0,2]);
    assert.deepEqual(await state(),{epoch:start.epoch+1,refresh:start.refresh});
    assert.equal((await stores.control.query('SELECT keeps FROM guard_notes_epochs WHERE epoch=$1',[start.epoch+1])).rows[0].keeps,'all');
    assert.equal((await stores.control.query("SELECT count(*)::int AS n FROM guard_publications WHERE state<>'done'")).rows[0].n,0);
    assert.deepEqual(await active('s1'),{text:`pin ${placeholder('4821')}`,payload:{}});
    assert.deepEqual(await active('s2'),{text:`pin ${placeholder('4821')}`,payload:{caption:`key ${placeholder('Mq7-Lantern-90')} ok`}});
    assert.deepEqual([await active('s3'),await active('s4'),await active('s6')],[{text:'my own words'},{text:'a *** b ***',payload:{}},{text:'pin ***',payload:{}}]);
    assert.deepEqual(await inputs(),originals);
    assert.equal(await vaultValue(stores.derived,placeholder('Mq7-Lantern-90')),'Mq7-Lantern-90');
    // Run again, it finds nothing left to do.
    assert.equal((await countRemask(stores.derived)).code,undefined);
    await assert.rejects(remask(stores.derived,guards,counted.code),{code:'placeholders_changed'});

    // Undo puts the earlier copies back, in one batch too.
    const undo=await countUndo(stores.derived);
    assert.equal(undo.rebuilt,2);
    const undone=await undoRemask(stores.derived,guards,undo.code);
    assert.deepEqual([undone.published,undone.changed],[2,0]);
    assert.deepEqual([await active('s1'),await active('s2')],[{text:'pin ***',payload:{}},{text:'pin ***',payload:{caption:'key *** ok'}}]);
    assert.deepEqual(await state(),{epoch:start.epoch+2,refresh:start.refresh});
    assert.equal((await countUndo(stores.derived)).rebuilt,0);
    assert.equal((await countRemask(stores.derived)).ready,2,'and the copies can be rebuilt again');
  } finally {
    detachVault();
    if(before===undefined)delete process.env.NOCHEH_VAULT_KEY;else process.env.NOCHEH_VAULT_KEY=before;resetVaultKey();
    await stores.close();
  }
});
