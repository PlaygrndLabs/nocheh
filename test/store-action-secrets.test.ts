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
import {claimHostWorkflow} from '../src/workflows/host-coordinator.js';
import {storageWorkflowOperations} from '../src/stores/workflow-operations.js';
import {policySnapshot,savePolicy} from '../src/security/store.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {setOwnerGroupToolsForTest} from '../src/stores/controlled-actions.js';
import {attachVault,detachVault,flushVault,placeholder,resetVaultKey,vaultValues} from '../src/vault.js';
import {saveCredential} from '../src/stores/credentials.js';
import {listSecrets,setSecretPlaces} from '../src/stores/secrets.js';

test('a saved secret goes into an action only on the owner\'s approval, and an unknown one stops it (ADR-0519)',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:180000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),root=await mkdtemp(join(tmpdir(),'nocheh-secrets-')),key='secrets:'+Date.now(),group='-100'+Date.now(),token=digest(key);
  const owner:Reader={admin:true,scope:null},cards:any[]=[],answers:string[]=[];
  const policy=()=>({enabled:true,owner_id:'123',group_ids:[group]});
  // The owner asks in the group, with the switch for the owner's own web page and outside tool requests there off, so each
  // gets its card as before step 3: a member's runs under the group's tools permission instead, which a rule comes before.
  const ownerTools=setOwnerGroupToolsForTest(false);
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',serviceToken:token,policy,
    runtime:async(operation,input)=>{
      if(operation==='guard.detect')return {literals:[]};
      if(operation==='telegram.approval'){
        if(input.kind==='card')cards.push(input);
        if(input.kind==='answer')answers.push(String(input.text));
        return input.kind==='card'?{state:'done',chat_id:input.chat_id,message_id:String(cards.length)}:{state:'done'};
      }
      return {state:'done'};
    },memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const bot=String(Date.now()).slice(-8)+'3';let updates=0;
  const capture=async(label:string,payload:Record<string,unknown>,scope=group)=>{
    const event:Envelope={version:1,key:`telegram:${bot}:update:${payload.update_id}`,origin:'live',kind:'telegram_update',bot_id:bot,scope,source_id:String(payload.update_id),revision:'1',occurred_at:null,text:label,payload};
    const source=(await s.capture.capture(event)).source.reference;await s.guards.prepare(source,'fixture',s.detect);return source;
  };
  // The owner's request in a topic of a forum group.
  const message=(label:string,topic=17)=>capture(label,{update_id:++updates,message:{message_id:100+updates,date:1700000000,
    chat:{id:Number(group),type:'supergroup',is_forum:true},from:{id:123,first_name:'Owner'},text:'Please check '+label,message_thread_id:topic,is_topic_message:true}});
  const press=(label:string,data:string,from=123)=>capture(label,{update_id:++updates,callback_query:{id:'query-'+label,from:{id:from},chat_instance:'1',data,
    message:{message_id:5,date:1700000000,chat:{id:123,type:'private'}}}},'123');
  const actor=async(source:SourceReference):Promise<Reader>=>{
    const binding=await s.guards.state(),space=(await s.access.space(source))!;
    return {admin:false,scope:group,space,turnEvent:source.id,generation:binding.generation,guard_epoch:binding.epoch,revision:binding.epoch};
  };
  const ask=async(source:SourceReference,kind:'browser'|'shell'|'mcp',args:Record<string,unknown>,summary?:string)=>{
    const before=cards.length,result=await s.actionCommands.offer('controlled',await s.controlledActions.propose(await actor(source),{kind,arguments:args,...(summary?{summary}:{})}));
    return {...result,card:cards.length>before?cards.at(-1):null};
  };
  const choices=(card:any)=>card.buttons.map(([,data]:[string,string])=>data.slice(0,2));
  const tap=async(asked:{id:string;fingerprint:string},choice:string,from=123)=>{
    assert.equal(await s.actionCommands.callback(await press(choice+'-'+asked.id.slice(0,12)+'-'+updates,choice+asked.id.slice(0,40)+asked.fingerprint.slice(0,16),from)),true);
    return answers.at(-1)!;
  };
  const run=async(id:string)=>{
    const row=(await stores.control.query("SELECT * FROM workflow_registry WHERE family='tools' AND job_id=$1",[id])).rows[0];
    const lease=await claimHostWorkflow(stores.control,{workflow_id:row.id,dispatch:row.dispatch,family:'tools',run_id:'fixture-'+row.id+'-'+updates++});
    const b={id,actor:'wf-'+row.id,workflow_id:row.id,workflow_token:lease.token},claim=await s.controlledExecution.claim(b);
    if(!claim.claimed)return {claim,state:(await s.controlledActions.row(id)).state};
    const start=await s.controlledExecution.start(b);
    // As the executor does: one refused at its start ends failed.
    await s.controlledExecution.finish({...b,...start.started?{state:'done',result:{exit_code:0,output:'ran'}}:{state:'failed',result:{exit_code:1,error:'security_start_denied'}}});
    return {claim,start,state:(await s.controlledActions.row(id)).state};
  };
  const before=process.env.NOCHEH_VAULT_KEY;
  process.env.NOCHEH_VAULT_KEY='synthetic-vault-key-'.padEnd(64,'x');resetVaultKey();attachVault(stores.derived);
  try {
    await s.guards.reconcile();await s.guards.setMode('on');
    await stores.control.query(`UPDATE owner_prompts SET texts='{}'::jsonb WHERE singleton`);
    const name=placeholder('Tulip-Harbor-58');await flushVault();
    // Its card shows the placeholder, never the value, and says a secret goes in as it runs.
    const asked=await ask(await message('login'),'shell',{command:`login --password ${name}`});
    assert.ok(asked.card,'a card');assert.ok(asked.card.text.includes(name));assert.ok(!asked.card.text.includes('Tulip-Harbor-58'));
    assert.match(asked.card.text,/🔑 It uses a secret you shared/);
    assert.match(await tap(asked,'na'),/./);
    const ran=await run(asked.id);
    assert.deepEqual([ran.state,(ran.start as any).secrets],['done',{[name]:'Tulip-Harbor-58'}]);
    // A command without one gets no values.
    const plain=await ask(await message('plain'),'shell',{command:'printf made-up'});await tap(plain,'na');
    const none=await run(plain.id);assert.equal(none.state,'done');assert.equal((none.start as any).secrets,undefined);
    // A placeholder the vault does not hold stops it before it runs.
    const unknown=await ask(await message('unknown'),'shell',{command:'login --password <pass_zzzzzz>'});await tap(unknown,'na');
    const stopped=await run(unknown.id);
    assert.deepEqual([(stopped.start as any)?.started,(stopped.start as any)?.reason,stopped.state],[false,'unknown_secret','failed']);
    // Approved by a press that was not the owner's own, it does not get the value: only the owner's decision or rule lets
    // it in.
    const other=await ask(await message('other'),'shell',{command:`deploy --token ${name}`});await tap(other,'na');
    await stores.control.query('UPDATE controlled_actions SET owner_decided=false WHERE id=$1',[other.id]);
    const refused=await run(other.id);
    assert.deepEqual([(refused.start as any)?.started,(refused.start as any)?.reason],[false,'secret_needs_owner_approval']);

    // #credential (ADR-0520): the owner or a member saves a secret in a served group or the owner's private chat, and
    // gets its placeholder; anyone else gets no reply, and words that tell no secret get a reply that says how.
    const save=(chat:string,user:string,values:string[],label:string|null=null)=>saveCredential(stores.control,stores.derived,s.access.policy(),{chat_id:chat,user_id:user,values,label});
    const saved=await save(group,'123',['Quartz-Lantern-77'],'shop login');
    assert.match(saved.reply!,/^🔑 Saved as <pass_[a-km-np-z2-9]{6}>: shop login\. The AI sees only this name/);
    const shop=saved.reply!.match(/<pass_\w{6}>/)![0];
    assert.equal(shop,placeholder('Quartz-Lantern-77'));
    assert.deepEqual([(await save(group,'999',['Other-Value-12'])).reply,(await save('-100999','123',['Other-Value-12'])).reply,(await save('999','999',['Other-Value-12'])).reply],[null,null,null]);
    assert.match((await save('123','123',[])).reply!,/Nothing was saved: I could not tell which words are the secret/);
    assert.match((await save('123','123',['Night-Owl-31'])).reply!,/^🔑 Saved as <pass_\w{6}>\. /);
    await assert.rejects(save(group,'123',['x'.repeat(4097)]),{code:'invalid_credential'});
    // Its value goes only to that chat's actions and the owner's own; the secret the check found anywhere has no chat.
    const place=(chat:string)=>vaultValues(stores.derived,{command:shop},{chat,owner:'123'});
    assert.deepEqual([await place(group),await place('123'),await place('-100999'),await vaultValues(stores.derived,{command:shop})],
      [{values:{[shop]:'Quartz-Lantern-77'}},{values:{[shop]:'Quartz-Lantern-77'}},{elsewhere:shop},{elsewhere:shop}]);
    assert.deepEqual(await vaultValues(stores.derived,{command:name},{chat:'-100999',owner:'123'}),{values:{[name]:'Tulip-Harbor-58'}});
    const night=placeholder('Night-Owl-31');
    const elsewhere=await ask(await message('elsewhere'),'shell',{command:`login --password ${night}`});await tap(elsewhere,'na');
    const kept=await run(elsewhere.id);
    assert.deepEqual([(kept.start as any)?.started,(kept.start as any)?.reason],[false,'secret_other_chat'],'saved in the owner\'s chat, it is not the group\'s');

    // The Keys page (ADR-0526): the saved secrets with their names and chats, never a value, and where each may be used.
    const listed=await listSecrets(stores.derived,new URLSearchParams());
    assert.ok(!JSON.stringify(listed).includes('Quartz-Lantern-77')&&!JSON.stringify(listed).includes('Tulip-Harbor-58'),'no value');
    const row=listed.secrets.find(item=>item.placeholder===shop)!;
    assert.deepEqual([row.label,row.kind,row.allowed,row.chats.length],['shop login','pass',[],1]);
    assert.deepEqual((await listSecrets(stores.derived,new URLSearchParams({from:'credential'}))).secrets.map(item=>item.placeholder).sort(),[shop,night].sort());
    assert.deepEqual((await listSecrets(stores.derived,new URLSearchParams({from:'check'}))).secrets.map(item=>item.placeholder),[name]);
    assert.deepEqual((await listSecrets(stores.derived,new URLSearchParams({q:'SHOP'}))).secrets.map(item=>item.placeholder),[shop]);
    await assert.rejects(listSecrets(stores.derived,new URLSearchParams({after:'nope'})),{code:'invalid_secret_query'});
    const first=await listSecrets(stores.derived,new URLSearchParams());assert.equal(first.next,null);
    // A list lets the secret only into actions on it: here commands and one site with its own subdomains.
    const set=await setSecretPlaces(stores.derived,name.slice(1,-1),{allowed:['https://Shop.Example.com/login','commands','commands']});
    assert.deepEqual(set.allowed,['commands','shop.example.com']);
    await assert.rejects(setSecretPlaces(stores.derived,name.slice(1,-1),{allowed:['localhost']}),{code:'invalid_secret_place'});
    await assert.rejects(setSecretPlaces(stores.derived,'pass_zzzzzz',{allowed:[]}),{code:'secret_not_found'});
    await assert.rejects(setSecretPlaces(stores.derived,name.slice(1,-1),{allowed:[],other:1}),{code:'invalid_secret_places'});
    const at=(where:string)=>vaultValues(stores.derived,{x:name},{chat:group,owner:'123',where});
    assert.deepEqual([await at('commands'),await at('pay.shop.example.com'),await at('example.com'),await at('notion'),await vaultValues(stores.derived,{x:name})],
      [{values:{[name]:'Tulip-Harbor-58'}},{values:{[name]:'Tulip-Harbor-58'}},{notHere:name},{notHere:name},{notHere:name}]);
    await setSecretPlaces(stores.derived,name.slice(1,-1),{allowed:['notion']});
    const notHere=await ask(await message('not here'),'shell',{command:`login --password ${name}`});await tap(notHere,'na');
    const away=await run(notHere.id);
    assert.deepEqual([(away.start as any)?.started,(away.start as any)?.reason,away.state],[false,'secret_not_allowed_here','failed']);
    // An empty list lets it in anywhere the owner approves again.
    await setSecretPlaces(stores.derived,name.slice(1,-1),{allowed:[]});
    const back=await ask(await message('back'),'shell',{command:`login --password ${name}`});await tap(back,'na');
    assert.equal((await run(back.id)).state,'done');
  } finally {
    detachVault();if(before===undefined)delete process.env.NOCHEH_VAULT_KEY;else process.env.NOCHEH_VAULT_KEY=before;resetVaultKey();
    ownerTools();await stores.close();await rm(root,{recursive:true,force:true});
  }
});
