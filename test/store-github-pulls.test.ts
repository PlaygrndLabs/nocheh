import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {digest} from '../src/archive.js';
import type {Reader} from '../src/access.js';
import type {Envelope} from '../src/archive.js';
import {installChatsForTest} from '../src/chats.js';
import {installMembersForTest} from '../src/members.js';
import {honchoEngine} from '../src/memory/honcho.js';
import {connectStores,initializeStoreDatabases} from '../src/stores/connections.js';
import {PULLS_SHOWN,pullAt} from '../src/stores/github-pulls.js';
import {OwnerStorageApi} from '../src/stores/owner-api.js';
import {fixtureServices} from './fixture-agent.js';
import {GP1,GP_GROUP_IDS,NG_GROUP_IDS,OWNER,P1,fixtureChats,fixtureDirectory,memberAppMembers,seedChats,seedGroups,seedMembers} from './fixture-groups.js';

const owner:Reader={admin:true,scope:null},served=[...GP_GROUP_IDS,...NG_GROUP_IDS];
const at=(day:number,hour=10)=>new Date(Date.UTC(2026,9,day,hour)).toISOString();

// ADR-0450: a pull request as it stood at one moment, from its review and merge events.
test('a pull request reads as it stood at a moment: its review asks, reviews, draft, merge and close up to then',()=>{
  const events=[
    {k:'ready' as const,at:at(2)},
    {k:'requested' as const,at:at(3),who:'sara-example',by:'ali-example'},
    {k:'requested' as const,at:at(3,11),who:'team:core-team',by:'ali-example'},
    {k:'review' as const,at:at(4),by:'sara-example',said:'changes_requested' as const},
    {k:'requested' as const,at:at(5),who:'sara-example',by:'ali-example'},
    {k:'unrequested' as const,at:at(5,11),who:'team:core-team'},
    {k:'review' as const,at:at(6),by:'sara-example',said:'approved' as const},
    {k:'merged' as const,at:at(7),by:'sara-example'},
    {k:'closed' as const,at:at(7),by:'sara-example'}];
  const pull={state:'merged',draft:false,opened_at:at(1),closed_at:at(7),merged_at:at(7),events};
  // Opened as a draft: its first change made it ready.
  assert.deepEqual(pullAt(pull,at(1,12)),{state:'draft',ended:null,waiting:[],reviews:[],last:at(1)});
  assert.deepEqual(pullAt(pull,at(3,12)),{state:'open',ended:null,waiting:['sara-example','team:core-team'],reviews:[],last:at(3,11)});
  // A review answers its ask; asked again, the reviewer waits again, and the newest review is the one kept.
  assert.deepEqual(pullAt(pull,at(4,12)).waiting,['team:core-team']);
  assert.deepEqual(pullAt(pull,at(5,12)).waiting,['sara-example']);
  assert.deepEqual(pullAt(pull,at(6,12)),{state:'open',ended:null,waiting:[],reviews:[{by:'sara-example',said:'approved',at:at(6)}],last:at(6)});
  assert.deepEqual(pullAt(pull,at(8)),{state:'merged',ended:at(7),waiting:[],reviews:[{by:'sara-example',said:'approved',at:at(6)}],last:at(7)});
  // Closed, then opened again.
  const reopened={...pull,state:'open',closed_at:null,merged_at:null,events:[{k:'closed' as const,at:at(2)},{k:'reopened' as const,at:at(4)}]};
  assert.deepEqual([pullAt(reopened,at(3)).state,pullAt(reopened,at(5)).state],['closed','open']);
  // Events not read yet: the list's own times tell a merge.
  const unread={state:'merged',draft:false,opened_at:at(1),closed_at:at(7),merged_at:at(7),events:null};
  assert.deepEqual([pullAt(unread,at(6)).state,pullAt(unread,at(8)).state],['open','merged']);
  assert.equal(pullAt(unread,at(8)).last,at(7),'its merge is its newest activity');
});

test('the store keeps what management read of linked repositories, answers what to read next, and a read sees the pull requests as they stood',
 {skip:process.env.NOCHEH_STORES_FIXTURE!=='1',timeout:300000},async()=>{
  const config:pg.PoolConfig={host:process.env.PGHOST!,user:'nocheh',database:'nocheh',password:process.env.PGPASSWORD!};
  const check=new pg.Client(config);await check.connect();try{assert.equal((await check.query("SELECT current_setting('cluster_name') AS name")).rows[0].name,'nocheh-stores-fixture');}finally{await check.end();}
  const passwords={archive:digest('archive-fixture'),derived:digest('derived-fixture'),control:digest('control-fixture')};await initializeStoreDatabases(config,passwords);
  const stores=connectStores(config,passwords),db=stores.control,root=await mkdtemp(join(tmpdir(),'nocheh-github-pulls-')),key='github-pulls:'+Date.now();
  const policy={enabled:true,owner_id:OWNER,owner_chat:OWNER,group_ids:served};
  const restoreChats=installChatsForTest(fixtureDirectory(served)),restoreMembers=installMembersForTest(memberAppMembers());
  const s=fixtureServices(stores,{dataDir:root,detectorVersion:'fixture',policy:()=>policy,runtime:async operation=>{assert.equal(operation,'guard.detect');return {literals:[]};},
    memoryEngine:honchoEngine(async()=>{throw Error('no memory provider');})});
  const repo='example-org/widgets',pulls=s.githubPulls;
  const save=(body:Record<string,unknown>)=>pulls.save(owner,body);
  const row=(number:number,updated:string,more:Record<string,unknown>={})=>({number,title:'Change '+number,author:'ali-example',branch:'feature/change-'+number,base:'main',
    draft:false,state:'open',opened_at:at(1),closed_at:null,merged_at:null,updated_at:updated,...more});
  try {
    await seedChats(db,fixtureChats(served));await seedMembers(db,memberAppMembers());await seedGroups(db);
    // The first message of the project's groups, sent on October 10: its pull requests matter from a week before.
    const first=Math.floor(Date.parse(at(10))/1000);
    const envelope:Envelope={version:1,key:key+':1',origin:'live',bot_id:key,kind:'telegram_update',scope:GP1,source_id:'1',revision:'1',occurred_at:String(first),text:'Hello',
      payload:{update_id:1,message:{message_id:1,date:first,chat:{id:Number(GP1),type:'supergroup',title:'Fixture group'},from:{id:Number(OWNER),is_bot:false,first_name:'Owner'},text:'Hello'}}};
    await s.capture.capture(envelope);

    // Nothing linked: nothing to read.
    assert.deepEqual(await pulls.plan(owner),{repos:[]});
    await assert.rejects(pulls.plan({admin:false,scope:GP1}),{status:403});
    await db.query(`INSERT INTO github_projects(repo,project_id) VALUES($1,$2)`,[repo,P1]);
    const plan=await pulls.plan(owner);
    assert.deepEqual(plan,{repos:[{repo,since:at(3),cursor:null,phase:'all',page:1,filled:false,stale:[]}]});

    // Only what the route takes, for a planned repository.
    for(const bad of [{repo:'not a repo'},{repo,extra:1},{repo,pulls:[{...row(1,at(9)),body:'A description'}]},{repo,pulls:[row(0,at(9))]},
      {repo,pulls:[{...row(1,at(9)),state:'merged'}]},{repo,events:[{number:1,updated_at:at(9),events:[{k:'review',at:at(9),by:'sara-example'}]}]},
      {repo,events:[{number:1,updated_at:at(9),events:[{k:'requested',at:at(9),who:'not a login!'}]}]},{repo,people:[{login:'a b',name:'X'}]},
      {repo,state:{problem:'Not A Code'}},{repo,state:{page:0}}])
      await assert.rejects(save(bad),{status:400,code:'invalid_github_pulls'},JSON.stringify(bad));
    await assert.rejects(save({repo:'example-org/gadgets',pulls:[row(1,at(9))]}),{status:409,code:'github_repo_not_linked'});

    // A page of pull requests: each one new or changed needs its events read; people come back by login until named.
    assert.deepEqual(await save({repo,pulls:[row(1,at(9)),row(2,at(9),{author:'Omid-Example',state:'merged',closed_at:at(8),merged_at:at(8)})]}),
      {stale:[1,2],unnamed:['ali-example','omid-example']});
    await save({repo,events:[{number:1,updated_at:at(9),events:[{k:'requested',at:at(5),who:'sara-example',by:'ali-example'},{k:'requested',at:at(5),who:'team:core-team'},
      {k:'review',at:at(6),by:'helper[bot]',said:'commented'}]}]});
    assert.deepEqual(await save({repo,pulls:[row(1,at(9))]}),{stale:[],unnamed:['ali-example','omid-example','sara-example']},'teams and bots get no name');
    // An older look at a pull request never replaces a newer one, nor do its events.
    await save({repo,pulls:[row(1,at(4),{title:'Old title'})],events:[{number:1,updated_at:at(4),events:[]}]});
    assert.deepEqual((await db.query('SELECT title,jsonb_array_length(events) AS n FROM github_pulls WHERE repo=$1 AND number=1',[repo])).rows[0],{title:'Change 1',n:3});
    assert.deepEqual(await save({repo,people:[{login:'Ali-Example',name:'Ali  Example'},{login:'omid-example',name:null}]}),{stale:[],unnamed:['sara-example']});
    // How far the reads got: the cursor only moves forward, and a problem is kept until a read goes well.
    await save({repo,state:{cursor:at(9),phase:'open',page:3,problem:null}});
    await save({repo,state:{cursor:at(2),problem:'github_pulls_unavailable'}});
    let status=(await pulls.status()).get(repo)!;
    assert.deepEqual([status.pulls,status.filled,status.problem],[2,false,'github_pulls_unavailable']);
    await save({repo,state:{phase:null,page:null,filled:true,problem:null}});
    assert.deepEqual((await pulls.plan(owner)).repos[0],{repo,since:at(3),cursor:at(9),phase:null,page:null,filled:true,stale:[{number:2,updated_at:at(9)}]});
    status=(await pulls.status()).get(repo)!;assert.deepEqual([status.filled,status.problem],[true,null]);
    // The dashboard's list of linked repositories says how their reads stand.
    const linked=await new OwnerStorageApi(s).request(owner,'GET',new URL('http://store/v1/github-projects')) as {repos:Record<string,any>[]};
    assert.deepEqual(linked.repos,[{repo,project_id:P1,pulls:{pulls:2,read_at:linked.repos[0]!.pulls.read_at,filled:true,problem:null}}]);
    assert.ok(new OwnerStorageApi(s).owns('/v1/github/pulls'),'reached only with the service token');

    // A read of a message: the pull requests open then, or merged, closed or reviewed in the week before.
    const shown=(seconds:number)=>new Date(seconds*1000).toISOString().slice(0,16).replace('T',' ');
    const look=async(day:number)=>pulls.pullsAt(P1,Date.parse(at(day,12)),shown);
    assert.deepEqual(await look(5),[
      {repo:'widgets',number:1,title:'Change 1',branch:'feature/change-1',by:'Ali Example (ali-example)',opened:'2026-10-01 10:00',state:'open',
        review_from:['sara-example','team core-team']},
      // A login GitHub shows no name for goes as GitHub writes it.
      {repo:'widgets',number:2,title:'Change 2',branch:'feature/change-2',by:'Omid-Example',opened:'2026-10-01 10:00',state:'open'}]);
    const later=await look(8);
    // The newest activity first: a merge this morning before a review two days ago.
    assert.deepEqual(later.map(pull=>[pull.number,pull.state,pull.merged??null]),[[2,'merged','2026-10-08 10:00'],[1,'open',null]]);
    assert.deepEqual(later[1]!.reviews,[{by:'helper[bot]',said:'commented',at:'2026-10-06 10:00'}]);
    // A week after its merge, a merged one is gone; before it was opened, nothing is.
    assert.deepEqual((await look(16)).map(pull=>pull.number),[1]);
    assert.deepEqual(await pulls.pullsAt(P1,Date.parse(at(1,9)),shown),[]);
    // At most PULLS_SHOWN, the newest activity first.
    await save({repo,pulls:Array.from({length:30},(_,index)=>row(100+index,at(9),{opened_at:new Date(Date.parse(at(8))+index*60000).toISOString()}))});
    const many=await look(9);
    assert.equal(many.length,PULLS_SHOWN);assert.equal(many[0]!.number,129);

    // A repository no longer linked keeps nothing; Disconnect clears everything.
    await db.query('DELETE FROM github_projects WHERE repo=$1',[repo]);
    assert.deepEqual(await pulls.plan(owner),{repos:[]});
    assert.equal(Number((await db.query('SELECT count(*) AS n FROM github_pulls')).rows[0].n),0);
    await db.query(`INSERT INTO github_projects(repo,project_id) VALUES($1,$2)`,[repo,P1]);await pulls.plan(owner);await save({repo,pulls:[row(1,at(9))]});
    assert.deepEqual(await save({clear:true}),{cleared:true});
    assert.equal(Number((await db.query('SELECT (SELECT count(*) FROM github_pulls)+(SELECT count(*) FROM github_pull_reads)+(SELECT count(*) FROM github_people) AS n')).rows[0].n),0);
  } finally {
    restoreMembers();restoreChats();await stores.archive.end();await stores.derived.end();await stores.control.end();await rm(root,{recursive:true,force:true});
  }
});
