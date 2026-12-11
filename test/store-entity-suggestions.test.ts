import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {digest,type Envelope} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import {EntityRepository,mentionedUsernames,nameKey,nameMatch,nameWords} from '../src/stores/entities.js';
import {initializeStoreDatabases,connectStores} from '../src/stores/connections.js';
import {fixtureServices} from './fixture-agent.js';
import {OwnerSupervisionRepository} from '../src/stores/owner-supervision.js';
import {honchoEngine} from '../src/memory/honcho.js';

test('a name compares without case, a leading @ or a trailing "(…)"',()=>{
  assert.equal(nameKey('Atlas (اطلس)'),'atlas');
  assert.equal(nameKey('@Atlas'),'atlas');
  assert.equal(nameKey('Atlas project'),'atlas project');
});

test('a person’s name matches the same words, or the one name that holds part of it, and never guesses between two',()=>{
  assert.deepEqual(nameWords(' Dana  Whitfield. 🌟 (VIP)'),['dana','whitfield'],'case, dots, emoji and a trailing "(…)" are no part of a name');
  assert.deepEqual(nameWords('علي‌رضا'),nameWords('علی رضا'),'Arabic and Persian letters fold, and a half-space parts words as a space does');
  const people=[{key:'dana',name:'Dana Whitfield'},{key:'dana',name:'Dana W.'},{key:'lee',name:'Lee'},{key:'kim',name:'Kim Park'},{key:'kim2',name:'Kim Ortiz'}];
  assert.deepEqual(nameMatch('@dana whitfield',people),{match:'same',key:'dana'});
  assert.deepEqual(nameMatch('dana w',people),{match:'same',key:'dana'},'any of a person’s names counts');
  assert.deepEqual(nameMatch('Dana',people),{match:'part',key:'dana'},'part of one person’s names');
  assert.deepEqual(nameMatch('Whitfield',people),{match:'part',key:'dana'},'any of a person’s names may hold it');
  assert.equal(nameMatch('Whitfield',people,'every'),null,'or, for a waiting card, every name on it');
  assert.deepEqual(nameMatch('Lee Chandra',people),{match:'part',key:'lee'},'a name that holds all of one person’s name');
  assert.equal(nameMatch('Kim',people),null,'two people hold that part, so neither is guessed');
  assert.equal(nameMatch('Danielle',people),null,'only whole words count');
  assert.equal(nameMatch('Dana',people,'none'),null,'without part matches only the same words count');
  assert.equal(nameMatch('🌟',people),null,'a name with no words matches no one');
});

test('learning joins a waiting card only by a listed card of the same kind, and never re-suggests a known project',async()=>{
  const source={id:digest('waiting-source'),kind:'event',store:'archive',revision:'1',input_hash:digest('waiting-input')} as any;
  const card=digest('waiting-project-card'),personCard=digest('waiting-person-card'),seen:{name:string;sameAs:string|undefined}[]=[];
  const entities=Object.create(EntityRepository.prototype) as EntityRepository;
  (entities as any).suggest=async(_kind:string,name:string,_source:unknown,_reason:string,_candidate?:string,sameAs?:string)=>{seen.push({name,sameAs});return {name};};
  const context:any={source,evidence:[{reference:source,text:'synthetic evidence',space:'synthetic'}],
    entities:{speaker:null,project:{id:digest('known-project'),kind:'project',name:'Beacon'},mentioned_projects:[],mentioned_people:[],
      waiting:[{id:card,kind:'project',name:'Atlas',also_called:[]},{id:personCard,kind:'person',name:'Jordan',also_called:[]}]}};
  const project=(name:string,same_as?:unknown)=>({kind:'project',name,reason:'synthetic',evidence_ids:[source.id],...(same_as===undefined?{}:{same_as})});
  const result=await entities.publishDiscoveries(context,{entity_suggestions:[project('Atlas project',card),project('Atlas app',personCard),
    project('Atlas web',digest('unlisted-card')),project('Atlas mobile','Atlas'),project('Beacon (بیکن)')],entity_claims:[]},'waiting:same-as');
  assert.deepEqual(seen,[{name:'Atlas project',sameAs:card},{name:'Atlas app',sameAs:undefined},{name:'Atlas web',sameAs:undefined},{name:'Atlas mobile',sameAs:undefined}],
    'only a listed card of the same kind is joined; anything else stays its own card');
  assert.deepEqual(result.rejected,[{section:'entity_suggestions',code:'entity_already_known'}],'a known project under another spelling is not suggested');
});

test('an @username names a Telegram username, never an email address, and a person it names takes facts by ID',async()=>{
  assert.deepEqual(mentionedUsernames('@Alex_Sun and @robin_k, ask @alex_sun. mail kim@robin_k.example or x.@robin_k; @abc @9lives @'+'a'.repeat(33)),
    ['alex_sun','robin_k'],'lower-cased once each; an email, a name after a dot, too short, a leading digit or too long names no one');
  assert.deepEqual(mentionedUsernames('سلام @robin_k،'),['robin_k'],'Persian punctuation after it still ends it');
  const source={id:digest('named-source'),kind:'event',store:'archive',revision:'1',input_hash:digest('named-input')} as any,robin=digest('robin-entity'),claims:string[]=[];
  const entities=Object.create(EntityRepository.prototype) as EntityRepository;
  (entities as any).knownAccount=async()=>false;(entities as any).peopleNames=async()=>[];
  (entities as any).suggest=async(_kind:string,name:string)=>({name});
  (entities as any).publishClaim=async(input:{subject_id:string})=>{claims.push(input.subject_id);return input;};
  (entities as any).sameClaim=async()=>null;(entities as any).claimTarget=async()=>undefined;
  const context:any={source,evidence:[{reference:source,text:'@robin_k please send the deck',space:'synthetic'}],
    entities:{speaker:null,project:null,mentioned_projects:[],mentioned_people:[],owner:null,participants:[],usernames:[{username:'robin_k',id:robin,name:'Robin'}]}};
  const result=await entities.publishDiscoveries(context,{entity_suggestions:[{kind:'person',name:'Robin',reason:'synthetic',evidence_ids:[source.id]}],
    entity_claims:[{subject_id:robin,predicate:'asked',content:'Robin was asked to send the deck.',attribution:'inferred',uncertainty:'supported',evidence_ids:[source.id]}]},'named:claims');
  assert.deepEqual(claims,[robin],'a fact about the person the @username names is kept under their ID');
  assert.deepEqual(result.rejected,[{section:'entity_suggestions',code:'entity_already_known'}],'and their name is no new person');
});

test('a name already in People is no new person, and part of one person’s name asks whether it is them',async()=>{
  const source={id:digest('people-source'),kind:'event',store:'archive',revision:'1',input_hash:digest('people-input')} as any;
  const dana=digest('dana-entity'),card=digest('waiting-person'),seen:{name:string;candidate?:string;sameAs?:string}[]=[];
  const entities=Object.create(EntityRepository.prototype) as EntityRepository;
  (entities as any).knownAccount=async()=>false;
  (entities as any).peopleNames=async()=>[{key:dana,name:'Dana Whitfield'},{key:digest('kim-1'),name:'Kim Park'},{key:digest('kim-2'),name:'Kim Ortiz'}];
  (entities as any).suggest=async(_kind:string,name:string,_source:unknown,_reason:string,candidate?:string,sameAs?:string)=>{
    seen.push({name,...(candidate?{candidate}:{}),...(sameAs?{sameAs}:{})});return {name};};
  const context:any={source,evidence:[{reference:source,text:'synthetic evidence',space:'synthetic'}],
    entities:{speaker:null,project:null,mentioned_projects:[],mentioned_people:[],owner:null,participants:[],waiting:[{id:card,kind:'person',name:'Dee',also_called:[]}]}};
  const person=(name:string,same_as?:string)=>({kind:'person',name,reason:'synthetic',evidence_ids:[source.id],...(same_as?{same_as}:{})});
  const result=await entities.publishDiscoveries(context,{entity_suggestions:[person('dana whitfield'),person('Dana'),person('Kim'),person('Dana W.',card),
    {kind:'project',name:'Dana Whitfield',reason:'synthetic',evidence_ids:[source.id]}],entity_claims:[]},'people:known');
  assert.deepEqual(result.rejected,[{section:'entity_suggestions',code:'entity_already_known'}],'the same name as someone in People makes no card');
  assert.deepEqual(seen,[{name:'Dana',candidate:dana},{name:'Kim'},{name:'Dana W.',sameAs:card},{name:'Dana Whitfield'}],
    'part of one person’s name asks about them; a part two people share, a name learning joins to a waiting card, and a project ask nothing more');
});

test('repeat names for one project wait on one card, fold and split by hand, and one answer remembers every name',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
    const config={host:process.env.PGHOST!,port:Number(process.env.PGPORT??5432),user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
    const check=new pg.Pool(config);try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
    const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
    await initializeStoreDatabases(config,passwords);
    const stores=connectStores(config,passwords),stamp=String(Date.now()),group='-'+stamp,other='-'+String(Number(stamp)+1),owner:Reader={admin:true,scope:null};
    const services=fixtureServices(stores,{dataDir:'/tmp',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group,other]}),
      runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>{throw Error('suggestions never call Honcho');})});
    const {entities,guards,access}=services,view=new OwnerSupervisionRepository({...services,knowledge:{proposal:async()=>{throw Error('not used');}}});
    let index=0;
    const capture=async(text:string,scope=group)=>{
      index++;const event:Envelope={version:1,key:`suggestions:${stamp}:${index}`,origin:'live',kind:'telegram_update',bot_id:'fixture',scope,source_id:String(index),revision:'1',occurred_at:null,text,
        payload:{update_id:Number(stamp.slice(-8))+index,message:{message_id:index,date:1,chat:{id:Number(scope),type:'supergroup',title:'Synthetic group'},from:{id:500+index,first_name:'Sam'},text}}};
      return (await services.capture.capture(event)).source.reference;
    };
    const row=async(id:string)=>(await stores.control.query('SELECT * FROM memory_entity_suggestions WHERE id=$1',[id])).rows[0];
    const waitingCards=async()=>{
      const items=[];let after:string|undefined;
      do{const page=await view.decisions(owner,{kind:'entity',limit:100,...(after?{after}:{})});items.push(...page.items);after=page.next_cursor??undefined;}while(after);
      return items;
    };
    try {
      // The fixture database is shared across runs: only this run's names count.
      const name=(label:string)=>`${label} ${stamp}`;
      const atlas=await entities.suggest('project',name('Atlas'),await capture('first'),'A project the group plans.');
      const spelled=await entities.suggest('project',`${name('Atlas')} (اطلس)`,await capture('second'),'The same project, spelled in Persian.');
      assert.equal(spelled.merged_into,atlas.id,'the same name apart from a trailing "(…)" joins the waiting card');
      const longer=await entities.suggest('project',name('Atlas project'),await capture('third'),'Named with the word project.',undefined,atlas.id);
      assert.equal(longer.merged_into,atlas.id,'learning joins a card it names');
      assert.equal((await row(atlas.id)).revision,3,'every joined name changes the card, so a stale answer cannot skip it');
      const person=await entities.suggest('person',name('Atlas'),await capture('fourth'),'A person with the same name.');
      assert.equal(person.merged_into,null,'a person never joins a project card');
      const binding=await entities.suggest('binding',`${name('Atlas')} (@atlas)`,await capture('fifth'),'An account.');
      assert.equal(binding.merged_into,null,'an account link never joins a card');
      const again=await entities.suggest('project',name('atlas'),await capture('sixth'),'Repeated.');
      assert.equal(again.id,atlas.id,'the same name again is the same card');

      const cards=await waitingCards(),card=cards.find(item=>item.id===atlas.id) as any;
      assert.ok(card,'the card waits');assert.ok(!cards.some(item=>item.id===spelled.id||item.id===longer.id),'a folded name is not its own item');
      assert.equal(card.subject_kind,'project');assert.deepEqual(card.also_called,[`${name('Atlas')} (اطلس)`,name('Atlas project')]);
      const detail=(await view.decision(owner,'entity',atlas.id)).detail as any;
      assert.deepEqual(detail.also_called.map((item:any)=>item.id),[spelled.id,longer.id]);
      assert.equal(((await entities.suggestions(owner)).suggestions.find((item:any)=>item.id===atlas.id) as any).also_called.length,2);

      const binding0=await guards.state(),here=access.principal(group),elsewhere=access.principal(other);
      const seen=(await entities.waiting(here,binding0,100)).waiting.find(item=>item.id===atlas.id);
      assert.deepEqual(seen,{id:atlas.id,kind:'project',name:name('Atlas'),also_called:[`${name('Atlas')} (اطلس)`,name('Atlas project')]});
      assert.ok(!(await entities.waiting(elsewhere,binding0,100)).waiting.some(item=>item.id===atlas.id),'another chat never sees this chat’s waiting names');

      // The owner takes a name out, then folds a separate card in by hand.
      const split=await entities.split(owner,longer.id,{expected_revision:longer.revision,operation_id:`${stamp}:split`});
      assert.equal(split.merged_into,null);
      assert.deepEqual(await entities.split(owner,longer.id,{expected_revision:longer.revision,operation_id:`${stamp}:split`}),split,'a repeated request is answered the same');
      await assert.rejects(entities.split(owner,atlas.id,{expected_revision:(await row(atlas.id)).revision,operation_id:`${stamp}:split-card`}),{code:'entity_suggestion_split_invalid'});
      const separate=await row(longer.id);
      const folded=await entities.fold(owner,longer.id,{target_id:atlas.id,expected_revision:separate.revision,operation_id:`${stamp}:fold`});
      assert.equal(folded.merged_into,atlas.id);
      assert.deepEqual(await entities.fold(owner,longer.id,{target_id:atlas.id,expected_revision:separate.revision,operation_id:`${stamp}:fold`}),
        {...folded,revision:(await row(longer.id)).revision},'a repeated request is answered without a conflict');
      await assert.rejects(entities.fold(owner,person.id,{target_id:atlas.id,expected_revision:person.revision,operation_id:`${stamp}:fold-person`}),{code:'entity_suggestion_fold_invalid'});
      await assert.rejects(entities.fold(owner,atlas.id,{target_id:person.id,expected_revision:0,operation_id:`${stamp}:fold-stale`}),{code:'entity_suggestion_conflict'});
      await assert.rejects(entities.decide(owner,spelled.id,{decision:'confirm',expected_revision:(await row(spelled.id)).revision,operation_id:`${stamp}:decide-folded`}),
        {code:'entity_suggestion_folded'});
      await assert.rejects(entities.decide(owner,atlas.id,{decision:'confirm',expected_revision:atlas.revision,operation_id:`${stamp}:decide-stale`}),
        {code:'entity_suggestion_conflict'},'an answer given before a name joined does not cover it');

      // A second card folded in brings its own folded names along.
      const beacon=await entities.suggest('project',name('Beacon'),await capture('seventh'),'Another name.');
      const beaconSpelled=await entities.suggest('project',`${name('Beacon')} (بیکن)`,await capture('eighth'),'Spelled.');
      assert.equal(beaconSpelled.merged_into,beacon.id);
      await entities.fold(owner,beacon.id,{target_id:atlas.id,expected_revision:(await row(beacon.id)).revision,operation_id:`${stamp}:fold-card`});
      assert.equal((await row(beaconSpelled.id)).merged_into,atlas.id,'a card is never folded twice over');

      const answer=await entities.decide(owner,atlas.id,{decision:'confirm',expected_revision:(await row(atlas.id)).revision,operation_id:`${stamp}:confirm`}) as any;
      assert.equal(answer.status,'confirmed');assert.equal(answer.folded.length,4);
      for(const id of [spelled.id,longer.id,beacon.id,beaconSpelled.id])assert.equal((await row(id)).status,'confirmed');
      const entity=answer.entity;assert.equal(entity.kind,'project');
      const mentions=(await stores.control.query("SELECT mention_key FROM memory_entity_bindings WHERE entity_id=$1 AND binding_kind='mention' ORDER BY mention_key",[entity.id])).rows.map(item=>item.mention_key);
      for(const key of [name('atlas'),`${name('atlas')} (اطلس)`,name('atlas project'),name('beacon'),`${name('beacon')} (بیکن)`])assert.ok(mentions.includes(key),key);
      assert.ok(!(await waitingCards()).some(item=>item.id===atlas.id));
      assert.equal((await entities.suggest('project',`${name('Atlas')} (اطلس)`,await capture('ninth'),'Again.')).status,'confirmed','an answered name never asks again');

      // Learning later finds the confirmed project again, under any of its names.
      const project=(await stores.control.query('SELECT * FROM projects WHERE id=$1',[entity.project_id])).rows[0];
      const reused=await entities.ensureProject(project);
      assert.equal(reused.id,entity.id,'later learning reuses the confirmed project instead of failing on a second entity');
      const aliases=await entities.projectAliases([project.id]);
      assert.ok(aliases.get(project.id)?.includes(`${name('beacon')} (بیکن)`));
      const asked=await capture(`Any news on ${name('Beacon')}?`);await guards.prepare(asked,'fixture',services.detect);
      const prepared=await services.contexts.prepare(asked,await guards.state());
      assert.ok(prepared.projects.some(item=>item.id===project.id),'a message that uses only another confirmed name finds the project');
      assert.ok(Array.isArray(prepared.entities.waiting),'learning sees the cards still waiting');
      assert.ok(prepared.entities.waiting!.some(item=>item.id===person.id),'including other waiting cards from this chat');

      // "Not the same" locks the card before its folded name, as an answer does, so the two never deadlock.
      // Use a pair whose folded name sorts first, where locking both in ID order would take the name first.
      let top,alias,pair=0;
      do{top=await entities.suggest('project',name('Race '+pair),await capture('race card '+pair),'Raced.');
        alias=await entities.suggest('project',`${name('Race '+pair)} (alt)`,await capture('race name '+pair),'Raced.');pair++;}while(alias.id>top.id);
      assert.equal(alias.merged_into,top.id);
      const holder=await stores.control.connect();
      try {
        await holder.query('BEGIN');await holder.query('SELECT 1 FROM memory_entity_suggestions WHERE id=$1 FOR UPDATE',[top.id]);
        const splitting=entities.split(owner,alias.id,{expected_revision:alias.revision,operation_id:`${stamp}:race-split`});
        splitting.catch(()=>{});
        for(let tries=0;!(await stores.control.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()")).rows[0].count;tries++) {
          assert.ok(tries<250,'the split waits for the card');await new Promise(resolve=>setTimeout(resolve,20));
        }
        await holder.query('SELECT 1 FROM memory_entity_suggestions WHERE id=$1 FOR UPDATE NOWAIT',[alias.id]);
        await holder.query('COMMIT');
        assert.equal((await splitting).merged_into,null,'the split goes through once the card is free');
      } catch(error){await holder.query('ROLLBACK');throw error;} finally {holder.release();}
    } finally {await stores.close();}
  });

test('Nocheh never suggests itself, the owner or an account by its @username as a new person; other names still wait',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
    const config={host:process.env.PGHOST!,port:Number(process.env.PGPORT??5432),user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
    const check=new pg.Pool(config);try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
    const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
    await initializeStoreDatabases(config,passwords);
    const stores=connectStores(config,passwords),stamp=String(Date.now()),group='-'+stamp,base=Number(stamp.slice(-9)),bot=String(base+1),other=String(base+2),newcomer=String(base+3);
    const services=fixtureServices(stores,{dataDir:'/tmp',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
      runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>{throw Error('suggestions never call Honcho');})});
    try {
      // The owner adds Nocheh's own bot, another bot and a newcomer to the group; the update came to Nocheh's bot.
      const own=`Desk Helper ${stamp}`,handle=`desk_helper_${stamp}_bot`,otherBot=`Other Helper ${stamp}`,owner=`Alex ${stamp}`,ownerHandle=`alex_${stamp}`;
      const robin=`Robin ${stamp}`,robinHandle=`robin_${stamp}`;
      const event:Envelope={version:1,key:`known-accounts:${stamp}`,origin:'live',kind:'telegram_update',bot_id:bot,scope:group,source_id:'1',revision:'1',occurred_at:null,text:null,
        payload:{update_id:Number(stamp.slice(-8)),message:{message_id:1,date:1,chat:{id:Number(group),type:'supergroup',title:'Synthetic group'},
          from:{id:123,first_name:owner,username:ownerHandle},new_chat_members:[{id:Number(bot),is_bot:true,first_name:own,username:handle},
            {id:Number(other),is_bot:true,first_name:otherBot},{id:Number(newcomer),first_name:robin,username:robinHandle}]}}};
      const source=(await services.capture.capture(event)).source.reference;
      const context:any={source,evidence:[{reference:source,text:'synthetic evidence',space:group}],entities:{speaker:null,project:null,mentioned_projects:[],mentioned_people:[]}};
      const suggested=(name:string)=>({kind:'person',name,reason:'Named in the group.',evidence_ids:[source.id]});
      const result=await services.entities.publishDiscoveries(context,{entity_suggestions:[suggested(own),suggested('@'+handle),suggested(`${own} (bot)`),
        suggested(owner),suggested(ownerHandle.toUpperCase()),suggested('@'+robinHandle),suggested(`Rob ${stamp} (@${robinHandle})`),suggested(robin),suggested(otherBot),
        suggested(`Sam ${stamp}`)],entity_claims:[]},`known-accounts:${stamp}`);
      assert.deepEqual(result.rejected,Array(7).fill({section:'entity_suggestions',code:'entity_already_known'}),
        'Nocheh’s own name or username, the owner’s name or username, and anyone’s @username, also beside another name, are known accounts');
      assert.deepEqual(result.suggestions.map((item:any)=>item.name),[robin,otherBot,`Sam ${stamp}`],
        'a name another account only shows may be someone else, so it still waits for the owner, as do other bots and new people');
    } finally {await stores.close();}
  });

test('learning knows who a known @username is: the owner or anyone who wrote, never a bot, a quiet account or an unknown name',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
    const config={host:process.env.PGHOST!,port:Number(process.env.PGPORT??5432),user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
    const check=new pg.Pool(config);try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
    const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
    await initializeStoreDatabases(config,passwords);
    const stores=connectStores(config,passwords),stamp=String(Date.now()),group='-'+stamp,base=Number(stamp.slice(-9)),bot=String(base+1);
    const services=fixtureServices(stores,{dataDir:'/tmp',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group]}),
      runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>{throw Error('names never call Honcho');})});
    const said=async(id:number,from:Record<string,unknown>,fields:Record<string,unknown>)=>(await services.capture.capture({version:1,key:`named:${stamp}:${id}`,origin:'live',
      kind:'telegram_update',bot_id:bot,scope:group,source_id:String(id),revision:'1',occurred_at:null,text:typeof fields.text==='string'?fields.text:null,
      payload:{update_id:base+id,message:{message_id:id,date:1700000000+id,chat:{id:Number(group),type:'supergroup',title:'Synthetic group'},from,...fields}}} as Envelope)).source.reference;
    try {
      const owner={id:123,first_name:`Alex ${stamp}`,username:`Alex_${stamp}`},robin={id:base+3,first_name:`Robin ${stamp}`,username:`robin_${stamp}`};
      await said(1,owner,{new_chat_members:[{id:Number(bot),is_bot:true,first_name:'Helper',username:`helper_${stamp}_bot`},{id:base+4,first_name:'Sam',username:`sam_${stamp}`}]});
      await said(2,owner,{text:'Morning'});const robinSaid=await said(3,robin,{text:'Hi all'});
      // Someone who is not a member names the owner and Robin by their @usernames, with other @ words that name no one.
      const text=`@ALEX_${stamp} and @robin_${stamp}, please check. Also @helper_${stamp}_bot @sam_${stamp} @nobody_${stamp} and kim@robin_${stamp}.example`;
      const asked=await said(4,{id:base+5,first_name:'Kim'},{text});
      const speaker=await services.entities.ensureParticipant(asked),robinPerson=await services.entities.ensureParticipant(robinSaid);
      const people=await services.entities.knownPeople([asked],speaker,text.toLocaleLowerCase());
      assert.ok(people.owner&&robinPerson);
      assert.deepEqual([...people.usernames??[]].sort((a,b)=>a.username.localeCompare(b.username)),
        [{username:`alex_${stamp}`,id:people.owner.id,name:people.owner.name},{username:`robin_${stamp}`,id:robinPerson.id,name:robinPerson.name}],
        'the owner and Robin by ID; Nocheh\'s bot, an account that never wrote, an unknown name and an email name no one');
      assert.equal('usernames' in await services.entities.knownPeople([asked],speaker,'no handles here'),false,'a message naming no one asks what it asked before');
    } finally {await stores.close();}
  });

test('a name in People makes no card, part of one person’s name asks about them, and part of one waiting card’s name joins it from any chat',
  {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
    const config={host:process.env.PGHOST!,port:Number(process.env.PGPORT??5432),user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
    const check=new pg.Pool(config);try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
    const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};
    await initializeStoreDatabases(config,passwords);
    const stores=connectStores(config,passwords),stamp=String(Date.now()),group='-'+stamp,other='-'+String(Number(stamp)+1),owner:Reader={admin:true,scope:null};
    const services=fixtureServices(stores,{dataDir:'/tmp',detectorVersion:'fixture',policy:()=>({enabled:true,owner_id:'123',group_ids:[group,other]}),
      runtime:async()=>({literals:[]}),memoryEngine:honchoEngine(async()=>{throw Error('suggestions never call Honcho');})});
    const {entities}=services,view=new OwnerSupervisionRepository({...services,knowledge:{proposal:async()=>{throw Error('not used');}}});
    let index=0;
    const capture=async(text:string,scope=group)=>{
      index++;const event:Envelope={version:1,key:`people-cards:${stamp}:${index}`,origin:'live',kind:'telegram_update',bot_id:'fixture',scope,source_id:String(index),revision:'1',occurred_at:null,text,
        payload:{update_id:Number(stamp.slice(-8))+index,message:{message_id:index,date:1,chat:{id:Number(scope),type:'supergroup',title:'Synthetic group'},from:{id:700+index,first_name:'Writer'},text}}};
      return (await services.capture.capture(event)).source.reference;
    };
    const learn=async(source:any,names:string[],space=group)=>entities.publishDiscoveries({source,evidence:[{reference:source,text:'synthetic evidence',space}],
      entities:{speaker:null,project:null,mentioned_projects:[],mentioned_people:[]}} as any,
      {entity_suggestions:names.map(name=>({kind:'person',name,reason:'Named in the group.',evidence_ids:[source.id]})),entity_claims:[]},`people-cards:${stamp}:${index}`);
    try {
      // The fixture database is shared across runs: only this run's names count.
      const name=(label:string)=>`${label} ${stamp}`,dana=digest(`people-cards:dana:${stamp}`),pat=digest(`people-cards:pat:${stamp}`);
      await stores.control.query(`INSERT INTO memory_entities(id,kind,name,state) VALUES($1,'person',$2,'active'),($3,'person',$4,'active')`,
        [dana,name('Dana Whitfield'),pat,name('Pat')]);
      await stores.control.query(`INSERT INTO memory_entity_bindings(id,entity_id,binding_kind,mention_key,label,state) VALUES($1,$2,'mention',$3,$4,'confirmed')`,
        [digest(`people-cards:dee:${stamp}`),dana,name('dee'),name('Dee')]);

      const result=await learn(await capture('first'),[name('dana  whitfield.'),name('Dee'),name('Dana'),name('Pat Moreno'),name('Quinn')]);
      assert.deepEqual(result.rejected,Array(2).fill({section:'entity_suggestions',code:'entity_already_known'}),
        'a person’s People name, spelled another way, and another name the owner confirmed make no card');
      assert.deepEqual(result.suggestions.map((card:any)=>[card.name,card.candidate_entity_id]),[[name('Dana'),dana],[name('Pat Moreno'),pat],[name('Quinn'),null]],
        'part of one person’s name, or a name holding theirs, asks about that person; anyone else is new');
      const maybe=result.suggestions[0] as any,detail=(await view.decision(owner,'entity',maybe.id)).detail as any;
      assert.equal(detail.candidate_name,name('Dana Whitfield'),'the card names the person it may be');
      const linked=await entities.decide(owner,maybe.id,{decision:'confirm',entity_id:dana,expected_revision:maybe.revision,operation_id:`${stamp}:same`}) as any;
      assert.equal(linked.entity.id,dana,'Same person adds the name to them');
      assert.equal((await stores.control.query("SELECT count(*)::int AS count FROM memory_entities WHERE kind='person' AND name=$1",[name('Dana')])).rows[0].count,0,
        'and makes no second person');

      // A teammate named in full in one group and by first name in another waits on one card, spelled in Persian too.
      const full=(await learn(await capture('second',other),[name('Jules Ashby')],other)).suggestions[0] as any;
      const first=(await learn(await capture('third'),[name('Jules')])).suggestions[0] as any;
      assert.equal(first.merged_into,full.id,'part of one waiting card’s name joins it, whichever chat it came from');
      const persian=(await learn(await capture('fourth'),[`${name('Jules')} (ژول)`])).suggestions[0] as any;
      assert.equal(persian.merged_into,full.id,'the same name with a trailing "(…)" joins it too');
      const otherJules=(await learn(await capture('fifth'),[name('Jules Vale')])).suggestions[0] as any;
      assert.equal(otherJules.merged_into,null,'a name must fit every name on the card, so a short name never pulls in another Jules');
      const shared=(await learn(await capture('sixth'),[name('Jules')])).suggestions[0] as any;
      assert.equal(shared.id,first.id,'a name already waiting is the same card');
    } finally {await stores.close();}
  });
