import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {digest} from '../src/archive.js';
import {connectStores,initializeStoreDatabases,type StorePasswords} from '../src/stores/connections.js';
import {literalSpans,mask} from '../src/guard.js';
import {countRemask} from '../src/stores/placeholder-remask.js';
import {attachVault,detachVault,flushVault,resetVaultKey,vaultValue,PLACEHOLDER} from '../src/vault.js';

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
      [Buffer.from(JSON.stringify({text:'pin 4821'}))]);
    await stores.derived.query(`INSERT INTO guard_revisions(id,source_id,revision,content,search_text,input_hash,author,preparation_version,operation_id) VALUES('r1','s1',1,$1,'','h','automatic','fixture','o1')`,
      [Buffer.from(JSON.stringify({text:'pin ***'}))]);
    assert.deepEqual(await countRemask(stores.derived),{copies:1,owner_edits:0,with_secrets:1,ready:1,not_lined_up:0,secrets:1});
  } finally {
    detachVault();
    if(before===undefined)delete process.env.NOCHEH_VAULT_KEY;else process.env.NOCHEH_VAULT_KEY=before;resetVaultKey();
    await stores.close();
  }
});
