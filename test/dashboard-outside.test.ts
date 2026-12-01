import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,type KeyObject} from 'node:crypto';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {createServer,request as httpRequest} from 'node:http';
import {once} from 'node:events';
import {AccessKeys,outsideSettings,verifyAccess} from '../src/dashboard-outside.js';

const TEAM='fixture-team',AUD='a1'.repeat(32),HOST='dashboard.fixture.invalid';
const outside={origin:'https://'+HOST,host:HOST,team:TEAM,aud:AUD};
const pair=()=>generateKeyPairSync('rsa',{modulusLength:2048});
const jwk=(key:KeyObject,kid:string)=>({...key.export({format:'jwk'}),kid,alg:'RS256',use:'sig'});
const now=Date.now();
function token(key:KeyObject,kid:string,claims:Record<string,unknown>={},alg='RS256'):string {
  const part=(value:unknown)=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const body=part({alg,kid,typ:'JWT'})+'.'+part({iss:`https://${TEAM}.cloudflareaccess.com`,aud:[AUD],exp:Math.floor(now/1000)+600,
    iat:Math.floor(now/1000),email:'owner@example.com',type:'app',...claims});
  return body+'.'+sign('RSA-SHA256',Buffer.from(body),key).toString('base64url');
}

test('the outside address needs an https address, a team name and a 64-digit audience tag', () => {
  assert.deepEqual(outsideSettings({url:'https://'+HOST,team:TEAM,aud:AUD}),outside);
  assert.deepEqual(outsideSettings({url:'https://'+HOST+'/',team:TEAM,aud:AUD}),outside);
  for(const value of [{url:'',team:TEAM,aud:AUD},{url:'http://'+HOST,team:TEAM,aud:AUD},{url:'https://'+HOST+':8443',team:TEAM,aud:AUD},
    {url:'https://'+HOST+'/x',team:TEAM,aud:AUD},{url:'https://'+HOST,team:'',aud:AUD},{url:'https://'+HOST,team:'Bad.Team',aud:AUD},
    {url:'https://'+HOST,team:TEAM,aud:'short'},{url:'https://127.0.0.1',team:TEAM,aud:AUD}])assert.equal(outsideSettings(value),null,JSON.stringify(value));
});

test('only a token Cloudflare Access signed for this team and application passes', async () => {
  const {privateKey,publicKey}=pair(),other=pair();
  let loads=0,clock=now;
  const keys=new AccessKeys(TEAM,async url=>{loads++;assert.equal(url,`https://${TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`);return {keys:[jwk(publicKey,'k1')]};},()=>clock);
  await verifyAccess(token(privateKey,'k1'),outside,keys,now);
  await verifyAccess(token(privateKey,'k1',{aud:AUD}),outside,keys,now);
  const refused=async(value:string)=>assert.rejects(verifyAccess(value,outside,keys,now),{code:'access_required'});
  await refused('');
  await refused('a.b');
  await refused(token(other.privateKey,'k1'));
  await refused(token(privateKey,'k1',{aud:['b2'.repeat(32)]}));
  await refused(token(privateKey,'k1',{iss:'https://another.cloudflareaccess.com'}));
  await refused(token(privateKey,'k1',{exp:Math.floor(now/1000)-1}));
  await refused(token(privateKey,'k1',{exp:undefined}));
  await refused(token(privateKey,'k1',{nbf:Math.floor(now/1000)+3600}));
  await refused(token(privateKey,'k1',{},'none'));
  const [head,body]=token(privateKey,'k1').split('.');await refused(head+'.'+body+'.');
  assert.equal(loads,1);
  // An unknown key fetches the keys again, at most once a minute.
  await refused(token(other.privateKey,'k2'));await refused(token(other.privateKey,'k2'));
  assert.equal(loads,1);
  clock+=60_000;await refused(token(other.privateKey,'k2'));assert.equal(loads,2);
});

test('the dashboard answers its outside address only with a valid Access token, and never makes the first password there', {timeout:60000}, async () => {
  const state=await mkdtemp(join(tmpdir(),'nocheh-outside-'));
  const {privateKey,publicKey}=pair();
  const certs=createServer((_req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({keys:[jwk(publicKey,'k1')]}));});
  certs.listen(0,'127.0.0.1');await once(certs,'listening');
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const port=(probe.address() as {port:number}).port;await new Promise<void>(r=>probe.close(()=>r()));
  const ask=(path:string,headers:Record<string,string>,method='GET',body?:string)=>new Promise<{status:number;cookie:string;body:any}>((done,fail)=>{
    const req=httpRequest({host:'127.0.0.1',port,path,method,headers:{...headers,...(body?{'content-type':'application/json','content-length':String(Buffer.byteLength(body))}:{})}},res=>{
      let text='';res.setEncoding('utf8');res.on('data',part=>text+=part);
      res.on('end',()=>{let value:any=text;try{value=JSON.parse(text);}catch{}done({status:res.statusCode??0,cookie:String(res.headers['set-cookie']??''),body:value});});
    });req.on('error',fail);req.end(body);
  });
  const local={Host:`127.0.0.1:${port}`};
  const from=(extra:Record<string,string>={})=>({Host:HOST,'Cf-Ray':'8f0000000000000a-AMS','Cf-Connecting-Ip':'203.0.113.9',
    'Cf-Access-Jwt-Assertion':token(privateKey,'k1'),...extra});
  const configure=(values:Record<string,string>)=>{
    const run=spawnSync('python3',['-c',"import sys,json; from pathlib import Path; from tools.operations.installation.configuration import initialize,write_env,env_path,load; s=Path(sys.argv[1]); v=load(s) if env_path(s).exists() else initialize(s); v.update(json.loads(sys.argv[2])); write_env(env_path(s),v)",state,JSON.stringify(values)],{cwd:resolve('.')});
    assert.equal(run.status,0,run.stderr.toString());
  };
  let child:ChildProcess|undefined;
  try {
    configure({NOCHEH_MINI_APP_URL:'https://mini.fixture.invalid',NOCHEH_DASHBOARD_OUTSIDE_URL:'https://'+HOST,NOCHEH_ACCESS_TEAM:TEAM,NOCHEH_ACCESS_AUD:AUD});
    await mkdir(join(state,'admin/dashboard'),{recursive:true});await writeFile(join(state,'admin/dashboard/token'),'test-owner-token-'.repeat(4));
    child=spawn(process.execPath,[resolve('dist/src/management.js')],{env:{...process.env,NOCHEH_STATE_DIR:state,NOCHEH_DASHBOARD_PORT:String(port),
      NOCHEH_TEST_ACCESS_CERTS_URL:`http://127.0.0.1:${(certs.address() as {port:number}).port}/certs`},stdio:'ignore'});
    for(let i=0;;i++){try{if((await ask('/api/nocheh/login',local)).status===200)break;}catch{}if(i>300)throw new Error('timed out');await new Promise(r=>setTimeout(r,30));}
    assert.equal((await ask('/api/nocheh/login',from())).status,200);
    assert.deepEqual((await ask('/api/nocheh/login',from({'Cf-Access-Jwt-Assertion':''}))).body,{error:'access_required'});
    assert.deepEqual((await ask('/api/nocheh/login',from({Host:'other.fixture.invalid'}))).body,{error:'invalid_host'});
    assert.equal((await ask('/api/nocheh/login',{...from(),Host:`127.0.0.1:${port}`})).status,403,'Cloudflare traffic never counts as local');
    // The first password is made on the computer itself.
    const create=JSON.stringify({password:'river-lamp-42'});
    assert.deepEqual((await ask('/api/nocheh/login',from({Origin:'https://'+HOST}),'POST',create)).body,{error:'password_create_at_home'});
    assert.equal((await ask('/api/nocheh/login',{...local,Origin:`http://127.0.0.1:${port}`},'POST',create)).status,200);
    // Then the owner signs in from outside, with a cookie only https sends.
    const signedIn=await ask('/api/nocheh/login',from({Origin:'https://'+HOST}),'POST',create);
    assert.equal(signedIn.status,200);assert.match(signedIn.cookie,/; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000; Secure$/);
    const cookie=signedIn.cookie.split(';')[0]!;
    assert.equal((await ask('/api/nocheh/settings',from({Cookie:cookie}))).status,200);
    assert.equal((await ask('/api/nocheh/settings',from({Cookie:cookie,Origin:`http://127.0.0.1:${port}`}))).status,403);
    // The installation token and the mini app's routes never work from outside.
    assert.equal((await ask('/api/nocheh/settings',from({'X-Nocheh-Session-Token':'test-owner-token-'.repeat(4)}))).status,401);
    assert.equal((await ask('/api/nocheh/settings',{...local,'X-Nocheh-Session-Token':'test-owner-token-'.repeat(4)})).status,200);
    assert.equal((await ask('/api/nocheh/mini-app/check',from({Origin:'https://'+HOST}),'POST','{"token":"x"}')).status,404);
  } finally {
    if(child&&child.exitCode===null){const done=once(child,'exit');child.kill('SIGTERM');await done;}
    certs.close();
  }
});
