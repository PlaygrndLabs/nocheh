import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rename,rm,unlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Settings} from '../src/config.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {spoolNews} from '../src/stores/capture.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {startStorageCapture} from '../src/stores/worker.js';
import {registerWorker,requestWorkflow} from '../src/workflows/store.js';
import {fixtureServices} from './fixture-agent.js';

test('a look at the spool tells of each original once: a file that stays because it failed is not news',async()=>{
  const root=await mkdtemp(join(tmpdir(),'nocheh-arrivals-')),pending=join(root,'spool','pending'),name=(key:string)=>digest(key)+'.json';
  try {
    const news=spoolNews(root);
    assert.equal(await news(),false,'a front door that has written nothing yet made no folder');
    await mkdir(pending,{recursive:true});assert.equal(await news(),false);
    // A front door writes a file under another name and then gives it its own.
    await writeFile(join(pending,name('one')+'.tmp'),'{}');assert.equal(await news(),false);
    await rename(join(pending,name('one')+'.tmp'),join(pending,name('one')));
    assert.equal(await news(),true);assert.equal(await news(),false);
    await writeFile(join(pending,name('two')),'{}');assert.equal(await news(),true,'one more beside the one that stayed');
    await unlink(join(pending,name('one')));assert.equal(await news(),false,'one taken in');
    await writeFile(join(pending,name('one')),'{}');assert.equal(await news(),true,'the same message written again');
  }finally{await rm(root,{recursive:true,force:true});}
});

test('new messages are captured and all their work published at the next look at the spool, long before the stages\' own interval',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:120000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-pickup-')),pending=join(root,'spool','pending'),key='pickup:'+Date.now();
  // A made-up work engine: it takes every event and starts nothing.
  const published=new Set<string>();let again=0,midway:(()=>Promise<void>)|undefined;const engine=createServer(async(req,res)=>{
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk as Buffer);
    const events=[JSON.parse(Buffer.concat(chunks).toString())].flat() as {id:string}[];for(const event of events){if(published.has(event.id)){again++;const work=midway;midway=undefined;await work?.();}published.add(event.id);}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ids:events.map(event=>event.id),status:200}));
  });
  await new Promise<void>(resolve=>engine.listen(0,'127.0.0.1',resolve));
  const env={INNGEST_BASE_URL:'http://127.0.0.1:'+(engine.address() as {port:number}).port,INNGEST_EVENT_KEY:digest('event'),INNGEST_SIGNING_KEY:digest('signing')};
  const before=Object.keys(env).map(name=>[name,process.env[name]] as const);Object.assign(process.env,env);
  const policy={enabled:true,owner_id:'123',group_ids:[]},token=digest(key);
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:token,policy:()=>policy,
    runtime:async()=>{throw Error('no runtime calls');},memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const interval=20000,started=Date.now();let worker:ReturnType<typeof startStorageCapture>|undefined;
  const until=async(what:string,done:()=>boolean|Promise<boolean>)=>{while(!await done()){if(Date.now()-started>interval)assert.fail('not before the next interval: '+what);await new Promise(resolve=>setTimeout(resolve,25));}};
  try {
    await mkdir(pending,{recursive:true});await registerWorker(stores.control,'pipeline',['preparation','memory_review','telegram','honcho']);
    worker=startStorageCapture(s,{service:'nocheh-app',dataDir:root,token,guardMode:'on',assistant:policy} as unknown as Settings,interval);
    await until('the first run of each stage',()=>['arrivals','capture','outbox'].every(stage=>worker!.status()[stage]==='ready'));
    const asked=async()=>(await stores.control.query('SELECT id,published_at FROM workflow_outbox')).rows as {id:string;published_at:Date|null}[];
    const first=(await asked()).length;
    const write=async(id:number)=>{
      const value:Envelope={version:1,key:key+':'+id,origin:'live',kind:'telegram_update',bot_id:key,scope:'123',source_id:String(id),revision:String(id),occurred_at:null,text:'hello '+id,
        payload:{update_id:id,message:{message_id:id,date:1700000000+id,chat:{id:123,type:'private'},from:{id:123,first_name:'Person'},text:'hello '+id}}};
      const name=join(pending,digest(value.key)+'.json');await writeFile(name+'.tmp',JSON.stringify(value));await rename(name+'.tmp',name);
    };
    const taken=(count:number)=>async()=>{const rows=await asked();return rows.length>=count&&rows.every(row=>row.published_at&&published.has(row.id));};
    // Twelve messages ask for more work than one look at the outbox publishes.
    for(let id=1;id<=12;id++)await write(id);
    await until('every message taken in and its work published',taken(first+36));
    // The engine accepted 120 more events but has not received one: they are sent again 25 at a look, and do not call for
    // the next look themselves.
    const request=async(name:string,count:number,accepted=false)=>{
      const client=await stores.control.connect(),events:string[]=[];
      try{await client.query('BEGIN');for(let n=0;n<count;n++)events.push(digest(await requestWorkflow(client,'telegram',digest(key+name+n))+':1'));
        if(accepted){await client.query("UPDATE workflow_outbox SET published_at=now()-interval '31 seconds' WHERE published_at IS NULL");for(const id of events)published.add(id);}
        await client.query('COMMIT');}finally{client.release();}
    };
    await request(':late:',120,true);
    // While the first of them is sent again, other work asks for 60 more, which no message brings.
    again=0;midway=()=>request(':more:',60);
    await write(13);await until('one more message, and the work asked for meanwhile',taken(first+36+120+3+60));await new Promise(resolve=>setTimeout(resolve,1500));
    assert.ok(again>0&&again<100,'sent again at one look, not all at once: '+again);
  }finally{
    await worker?.stop();for(const [name,value] of before)if(value===undefined)delete process.env[name];else process.env[name]=value;
    engine.closeAllConnections();await new Promise<void>(resolve=>engine.close(()=>resolve()));
    await stores.close();await rm(root,{recursive:true,force:true});
  }
});
