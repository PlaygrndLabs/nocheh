"""Nocheh's own GitHub App, and the repository copies that box jobs the owner approves may read (ADR-0209, ADR-0210).

The owner connects GitHub once from the dashboard: GitHub creates a private app for Nocheh from a manifest that asks
only to read code, then the owner picks the repositories it may read on GitHub's install page. The app's private key
is kept in the installation's admin folder with the other keys (ADR-0175), and no view returns it. For each call
Nocheh signs a short app token with that key, and asks GitHub for an installation key that expires within an hour:
one that reads only the repository being copied, or one that only lists what the app may read.

A copy is made only on the owner's press or by the hourly check: a fresh fetcher container from the box image, with
its own uid, no mounts and no environment, fetches the default branch with that one-repository key and sends back a
git bundle (tools/runtime/repo_fetch.py). The app's private key never leaves this process. Nothing here runs git on
repository data; this file only calls GitHub's API, docker and the store. A bundle is kept by its sha256 in
<state>/github/copies only at the commit GitHub's API named, and the store records it; a job pins it when it is asked
for.

github.json's flock guards the file and the copies folder. It is held only for short steps, such as a grant check
and a fetcher's `docker create`, never across a GitHub call or a fetcher's run. Remove and Disconnect never wait for
a copy: the store decides whether a finished copy may still be saved, by the copy_id the copy started from.
"""
import base64
import hashlib
import json
import os
import re
import secrets
import socket
import stat
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from tools.operations.connections import fixture as fixture_service, secret_file

# The bounds of a copy (ADR-0209 §0). Same numbers and patterns as repo_fetch.py, box_repo.py, security_launcher.py
# and background-jobs.ts; a parity test reads them.
MAX_REPOS=10
MAX_BUNDLE=64*1024**2
MAX_FILES=50000
MAX_FILE=64*1024**2
REPO_ROOM=256*1024**2
REPO_INODES=65536
REPO_RESERVE=8*1024**2
PAGE=4096
FETCH_SECONDS=150
FETCH_UID=65530
NAME=re.compile(r'[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}')
BRANCH=re.compile(r'[A-Za-z0-9._/-]{1,255}')
COMMIT=re.compile(r'[a-f0-9]{40}')
DIGEST=re.compile(r'[a-f0-9]{64}')
COPY_ID=re.compile(r'[a-f0-9]{32}')
PROJECT=re.compile(r'[a-z0-9][a-z0-9_-]{0,62}')
LOGIN=re.compile(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})')
# What GitHub sends back after creating the app, and what it names the app and its keys.
CODE=re.compile(r'[A-Za-z0-9_.-]{1,200}')
SLUG=re.compile(r'[a-z0-9][a-z0-9_-]{0,99}')
INSTALLATION_TOKEN=re.compile(r'[A-Za-z0-9_]{20,255}')
# Where GitHub sends the browser back: the dashboard's own return page (management.ts).
RETURN_PATH='/connect/github'
# How long a started Connect GitHub may take to come back; GitHub's own code lasts an hour.
PENDING_SECONDS=1800
MAX_INSTALLATIONS=10

API_URL='https://api.github.com'
GIT_URL='https://github.com'
# The tester's fake GitHub, used only in a fixture installation and only at this exact address (src/security/broker.ts).
FIXTURE_GITHUB_URL=fixture_service.HOST+'/github'
API_VERSION='2022-11-28'
JSON='application/vnd.github+json'
NETWORK='nocheh-repo-fetch'
FETCHER=re.compile(r'nocheh-repo-fetch-[a-f0-9]{24}')
BUNDLE=re.compile(r'[a-f0-9]{64}\.bundle')
COPIES='/v1/background-jobs/copies'
STORE_SECONDS=15
# A set is refused by the store past its not_after, so it never commits after this file stopped waiting for it.
NOT_AFTER_SECONDS=10
LIST_PAGES=3
# A refresh starts no copy after this, so it ends inside management's 15-minute kill.
REFRESH_SECONDS=600
OLD_FETCHER_SECONDS=600
INCOMING_SECONDS=3600


def repo_name(value):
    return type(value) is str and bool(NAME.fullmatch(value)) and value.split('/')[1] not in ('.','..') and not value.endswith('.git')


def repo_branch(value):
    # '@{' needs no check: neither character is in the class.
    return type(value) is str and bool(BRANCH.fullmatch(value)) and not re.search(r'\.\.|//|^[-/.]|[/.]$|\.lock$',value)


def need(bundle,pages,index,objects):
    """The bytes a copy needs in /repo: the bundle and the pack it becomes, or the pack and the checkout, plus the
    pack's .idx and .rev, and the reserve."""
    return bundle+max(bundle,pages+index)+4096+32*objects+REPO_RESERVE


def fingerprint(app):
    """The app's identity in a grant check: its id and private key, never shown."""
    return hashlib.sha256(('%s:%s'%(app.get('id'),app.get('pem'))).encode()).hexdigest()


def fixture():
    return fixture_service.on('NOCHEH_GITHUB_URL',FIXTURE_GITHUB_URL)


def api_base():return FIXTURE_GITHUB_URL+'/api' if fixture() else API_URL


def git_base():return FIXTURE_GITHUB_URL+'/git' if fixture() else GIT_URL


def web_base():return FIXTURE_GITHUB_URL+'/web' if fixture() else GIT_URL


def request(url,body=None,headers=None):
    """One GitHub API request, a GET or, with a body, a JSON POST: tool_execution's pinned public HTTPS, or the
    fixture's plain http without proxies or redirects. Answers (content, lowercased headers); raises
    RuntimeError('remote_unauthorized') on 401."""
    if not fixture():
        from tools.operations.security.tool_execution import https_request
        return https_request(url,body,headers)
    return fixture_service.request(url,body,headers)


def store(path,body=None):
    from tools.operations.archive.archive import API
    return API().call(path,body,timeout=STORE_SECONDS)


def resolve():
    """github.com's IPv4 address, every one of them public; the fetcher's git connects only there."""
    from tools.operations.security.tool_execution import public_target
    try:return public_target(GIT_URL+'/',resolver=lambda host,port,type=0:socket.getaddrinfo(host,port,socket.AF_INET,type))[1]
    except Exception:raise ValueError('github_unavailable') from None


def tools(request=None,run=None,popen=None,api=None,resolve=None):
    """What a call reaches: GitHub's API, the docker command, the store and DNS. Tests pass their own."""
    module=globals()
    return SimpleNamespace(request=request or module['request'],run=run or subprocess.run,popen=popen or subprocess.Popen,
                           api=api or store,resolve=resolve or module['resolve'])


# The app's file.

def read(state):return secret_file.read(state,'github')


def connected(app):
    return isinstance(app,dict) and type(app.get('id')) is int and isinstance(app.get('pem'),str)


def held(state,expected,again=False):
    """The app, while github.json still holds the one whose fingerprint is `expected`. Call under the flock. A refused
    app is not connected, except for the hourly check's one call that tries it `again`."""
    saved=read(state);app=saved.get('app')
    if saved.get('reconnect') and not again or not (connected(app) and secrets.compare_digest(fingerprint(app),expected)):
        raise ValueError('github_not_connected')
    return app


def granted(state,expected,again=False):
    """The grant check before each GitHub call: the same app is still connected."""
    with secret_file.locked(state,'github'):return held(state,expected,again)


def current(state,again=False):
    """The connected app's fingerprint, read under the flock; the key itself is not kept."""
    with secret_file.locked(state,'github'):
        saved=read(state);app=saved.get('app')
        if saved.get('reconnect') and not again or not connected(app):raise ValueError('github_not_connected')
        return fingerprint(app)


def refused(state,expected):
    """GitHub refused the app's key: the owner is asked to connect again, and existing copies stay usable. The key is
    kept, so the hourly check can try it again: a refusal that was only this computer's clock ends by itself."""
    with secret_file.locked(state,'github'):
        saved=read(state);app=saved.get('app')
        if connected(app) and fingerprint(app)==expected and not saved.get('reconnect'):
            saved['reconnect']=True;secret_file.write(state,'github',saved)


def accepted_again(state,t):
    """The hourly check tries a refused app once; when GitHub takes it again, it is connected again."""
    expected=current(state,again=True)
    as_app(state,t,expected,'/app/installations?per_page=100','github_unavailable',again=True)
    with secret_file.locked(state,'github'):
        saved=read(state);held(state,expected,again=True);saved['reconnect']=False;secret_file.write(state,'github',saved)


def b64url(data):return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def signing():
    """The library that reads the app's key and signs with it; an image built before the app needs a rebuild."""
    try:
        from cryptography.hazmat.primitives import hashes,serialization
        from cryptography.hazmat.primitives.asymmetric import padding,rsa
    except ImportError:
        raise ValueError('github_rebuild_needed') from None
    return hashes,serialization,padding,rsa


def private_key(pem):
    """The app's RSA private key; GitHub hands it over as PEM when it creates the app."""
    _,serialization,_,rsa=signing()
    try:key=serialization.load_pem_private_key(pem.encode(),password=None)
    except (TypeError,ValueError):raise ValueError('github_app_not_created') from None
    if not isinstance(key,rsa.RSAPrivateKey) or key.key_size<2048:raise ValueError('github_app_not_created')
    return key


def app_token(app,now=None):
    """The app's own short token: an RS256 JWT, valid from a minute ago for nine minutes, as GitHub asks."""
    hashes,_,padding,_=signing()
    now=int(time.time()) if now is None else int(now)
    head=b64url(json.dumps({'alg':'RS256','typ':'JWT'},separators=(',',':')).encode())
    claims=b64url(json.dumps({'iat':now-60,'exp':now+540,'iss':str(app['id'])},separators=(',',':')).encode())
    signed=head+'.'+claims
    return signed+'.'+b64url(private_key(app['pem']).sign(signed.encode(),padding.PKCS1v15(),hashes.SHA256()))


def github(t,authorization,path,rejected,accept=JSON,body=None):
    """One GitHub API call. A non-2xx answer raises `rejected`, a 401 github_app_refused."""
    headers={'Authorization':authorization,'Accept':accept,'X-GitHub-Api-Version':API_VERSION}
    try:return t.request(api_base()+path,body,headers)
    except RuntimeError as error:
        if str(error)=='remote_unauthorized':raise ValueError('github_app_refused') from None
        raise ValueError(rejected if str(error)=='remote_response_rejected' else 'github_unavailable') from None
    except Exception:
        raise ValueError('github_unavailable') from None


def as_app(state,t,expected,path,rejected,body=None,again=False):
    """A call as the app itself, right after the grant check; a 401 asks the owner to connect again."""
    authorization='Bearer '+app_token(granted(state,expected,again))
    try:return github(t,authorization,path,rejected,body=body)
    except ValueError as error:
        if str(error)=='github_app_refused':refused(state,expected)
        raise


def installation_key(state,t,expected,installation,rejected,repo=None):
    """A key GitHub makes for one installation, expiring within an hour: read-only code of `repo` alone, or, with no
    repo, only the list of what the installation may read."""
    if not (type(installation) is int and installation>0):raise ValueError(rejected)
    body={'repositories':[repo],'permissions':{'contents':'read','metadata':'read'}} if repo else {'permissions':{'metadata':'read'}}
    answer=decoded(as_app(state,t,expected,'/app/installations/%d/access_tokens'%installation,rejected,body)[0])
    token=answer.get('token')
    if not (isinstance(token,str) and INSTALLATION_TOKEN.fullmatch(token)):raise ValueError('github_unavailable')
    return token


def as_installation(t,token,path,rejected,accept=JSON):
    """A call with an installation key. Its 401 says nothing of the app's own key, so it only fails this call."""
    try:return github(t,'Bearer '+token,path,rejected,accept)
    except ValueError as error:
        if str(error)=='github_app_refused':raise ValueError(rejected) from None
        raise


def decoded(content,kind=dict):
    try:value=json.loads(content)
    except (TypeError,ValueError):raise ValueError('github_unavailable') from None
    if not isinstance(value,kind):raise ValueError('github_unavailable')
    return value


def listed_row(row):
    """A repository as the list keeps it, or None for a malformed one."""
    if isinstance(row,dict) and repo_name(row.get('full_name')) and repo_branch(row.get('default_branch')) \
            and type(row.get('private')) is bool and type(row.get('size')) is int and row['size']>=0:
        return {'name':row['full_name'],'branch':row['default_branch'],'private':row['private'],'size_kb':row['size']}
    return None


def repositories(state,t,expected):
    """Every repository the app's installations may read, as GitHub lists them; malformed entries are skipped."""
    installations=decoded(as_app(state,t,expected,'/app/installations?per_page=100','github_unavailable')[0],list)
    listed={}
    for found in installations[:MAX_INSTALLATIONS]:
        if not (isinstance(found,dict) and type(found.get('id')) is int and found['id']>0) or found.get('suspended_at'):continue
        token=installation_key(state,t,expected,found['id'],'github_unavailable')
        for page in range(1,LIST_PAGES+1):
            rows=decoded(as_installation(t,token,'/installation/repositories?per_page=100&page=%d'%page,'github_unavailable')[0]).get('repositories')
            if not isinstance(rows,list):raise ValueError('github_unavailable')
            for row in rows:
                if kept_row:=listed_row(row):listed[kept_row['name'].lower()]=kept_row
            if len(rows)<100:break
        del token
    return sorted(listed.values(),key=lambda row:row['name'].lower())


def redirect(address):
    """The dashboard page GitHub returns to: this computer's dashboard, or an https address."""
    parsed=urllib.parse.urlsplit(address if isinstance(address,str) else '')
    try:port=parsed.port
    except ValueError:port=-1
    local=parsed.scheme=='http' and parsed.hostname in ('127.0.0.1','localhost')
    if not (local or parsed.scheme=='https') or not parsed.hostname or port==-1 or parsed.username or parsed.password \
            or parsed.fragment or parsed.query or parsed.path!=RETURN_PATH:
        raise ValueError('invalid_github_redirect')
    return address


def manifest(address):
    """The app GitHub creates: private, reading code and pull requests and nothing else, with no webhook."""
    origin=address[:-len(RETURN_PATH)]
    return {'name':'Nocheh-'+secrets.token_hex(3),'url':origin,
            'description':'Reads the repositories you choose, so your Nocheh can copy them for background jobs you approve and follow their pull requests for your task lists.',
            'redirect_url':address,'setup_url':address,'setup_on_update':True,'public':False,
            'default_permissions':{'contents':'read','metadata':'read','pull_requests':'read'},'default_events':[]}


def install_url(app):return web_base()+'/apps/'+app['slug']+'/installations/new'


def settings_url(app):
    """Where the owner deletes the app on GitHub."""
    if app.get('account_type')=='Organization':return web_base()+'/organizations/'+app['account']+'/settings/apps/'+app['slug']
    return web_base()+'/settings/apps/'+app['slug']


def app_from(value):
    """The app GitHub created, as github.json keeps it: no client or webhook secret, which Nocheh never uses."""
    owner=value.get('owner') if isinstance(value.get('owner'),dict) else {}
    app={'id':value.get('id'),'slug':value.get('slug'),'name':value.get('name'),'account':owner.get('login'),'account_type':owner.get('type'),'pem':value.get('pem')}
    if not (type(app['id']) is int and app['id']>0 and isinstance(app['slug'],str) and SLUG.fullmatch(app['slug'])
            and isinstance(app['name'],str) and 0<len(app['name'])<=100 and isinstance(app['account'],str) and LOGIN.fullmatch(app['account'])
            and app['account_type'] in ('User','Organization') and isinstance(app['pem'],str) and len(app['pem'])<=16384):
        raise ValueError('github_app_not_created')
    private_key(app['pem'])
    return app


def start(state,address,organization=None):
    """Starts Connect GitHub: the form the dashboard posts to GitHub, which creates the app from the manifest for the
    owner's account, or for an organization they run."""
    address=redirect(address)
    organization=organization.strip() if isinstance(organization,str) else organization
    if organization in (None,''):organization=None
    elif not (isinstance(organization,str) and LOGIN.fullmatch(organization)):raise ValueError('invalid_github_organization')
    # Checked before GitHub makes an app whose key Nocheh could not use.
    signing()
    nonce=secrets.token_urlsafe(24)
    with secret_file.locked(state,'github'):
        saved=read(state);saved['pending']={'state':nonce,'expires':time.time()+PENDING_SECONDS};secret_file.write(state,'github',saved)
    path='/organizations/'+organization+'/settings/apps/new' if organization else '/settings/apps/new'
    return {'action':web_base()+path+'?'+urllib.parse.urlencode({'state':nonce}),'manifest':json.dumps(manifest(address),separators=(',',':'))}


def finish(state,code,nonce,**hooks):
    """GitHub created the app and sent back a code: Nocheh trades it for the app's id and key, once, and keeps them.
    Answers the card's view and the page where the owner picks the repositories."""
    t=tools(**hooks)
    if not (type(code) is str and CODE.fullmatch(code) and type(nonce) is str and 0<len(nonce)<=200):raise ValueError('invalid_github_sign_in')
    # The sign-in is used up at once. What takes its place marks the trade as running, so a Disconnect or a new
    # Connect meanwhile wins and the app is never kept after it.
    converting={'converting':hashlib.sha256(nonce.encode()).hexdigest()}
    with secret_file.locked(state,'github'):
        saved=read(state);pending=saved.get('pending') or {}
        if not (isinstance(pending.get('state'),str) and secrets.compare_digest(pending['state'],nonce)) or not pending.get('expires',0)>time.time():
            raise ValueError('github_sign_in_expired')
        saved['pending']=converting;secret_file.write(state,'github',saved)
    app=None
    try:
        try:content=t.request(api_base()+'/app-manifests/'+code+'/conversions',{},{'Accept':JSON,'X-GitHub-Api-Version':API_VERSION})[0]
        except RuntimeError as error:
            raise ValueError('github_unavailable' if str(error) not in ('remote_unauthorized','remote_response_rejected') else 'github_app_not_created') from None
        except Exception:
            raise ValueError('github_unavailable') from None
        app=app_from(decoded(content))
    finally:
        with secret_file.locked(state,'github'):
            saved=read(state);ours=saved.get('pending')==converting
            if ours:
                saved.pop('pending')
                if app:saved.update(app={**app,'connected_at':int(time.time())},reconnect=False,listed=[],listed_at=None)
                secret_file.write(state,'github',saved)
    if not ours:raise ValueError('github_sign_in_expired')
    return {**status(state,**hooks),'install_url':install_url(app)}


# The copies folder.

def folder(state):
    """<state>/github/copies, made one folder at a time at 0700; a link there is refused."""
    root=Path(state)/'github';copies=root/'copies'
    for path in (root,copies):
        if path.is_symlink():raise ValueError('github_connection_path_denied')
        path.mkdir(exist_ok=True,mode=0o700)
    return copies


def kept(place,digest):
    """Whether a copy's bundle is a regular file; a missing copy counts as removed."""
    try:return stat.S_ISREG(os.lstat(place/(digest+'.bundle')).st_mode)
    except OSError:return False


def checked(value):
    if not (isinstance(value,dict) and isinstance(value.get('copies'),list) and isinstance(value.get('pinned'),list)
            and type(value.get('removal')) is int and value['removal']>=0
            and all(isinstance(row,dict) and repo_name(row.get('repo')) and type(row.get('digest')) is str and DIGEST.fullmatch(row['digest'])
                    for row in value['copies'])):
        raise ValueError('github_unavailable')
    return value


def copies(t):
    """The store's copies and the digests jobs pin."""
    try:value=t.api(COPIES)
    except Exception:raise ValueError('github_unavailable') from None
    return checked(value)


def change(t,body):
    """A change of copies in the store: (answer, None), or (None, a code)."""
    try:return checked(t.api(COPIES,body)),None
    except urllib.error.HTTPError as error:
        try:code=json.loads(error.read(4096)).get('error')
        except Exception:code=None
        return None,code if code in ('github_copy_cancelled','github_repo_limit') else 'github_unavailable'
    except Exception:
        return None,'github_unavailable'


def named(t,digest):
    """Whether a copy or a job's pin names the digest; True when the store does not answer, so nothing is deleted."""
    try:known=copies(t)
    except ValueError:return True
    return digest in known['pinned'] or any(digest in (row['digest'],row.get('previous_digest')) for row in known['copies'])


# Docker: the fetcher's network, image and containers.

def docker(t,*args,timeout=30):
    try:return t.run(['docker',*args],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=timeout)
    except (OSError,subprocess.SubprocessError):return None


def inspected(t,name):
    result=docker(t,'network','inspect','--format','{{json .}}',name)
    if not result or result.returncode:return None
    try:value=json.loads(result.stdout)
    except ValueError:return None
    return value if isinstance(value,dict) else None


def network(t):
    """The fetcher's network: a bridge, so git reaches github.com, with traffic between fetchers off."""
    if fixture():
        name=os.environ.get('NOCHEH_GITHUB_FIXTURE_NETWORK','')
        found=inspected(t,name) if re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}',name) else None
        if not found or found.get('Internal') is not True:raise ValueError('github_network_conflict')
        return name
    found=inspected(t,NETWORK)
    if found is None:
        docker(t,'network','create','--driver','bridge','--label','nocheh.role=repo-fetch','--opt','com.docker.network.bridge.enable_icc=false',NETWORK)
        # Another installation may have made it meanwhile.
        found=inspected(t,NETWORK)
        if found is None:raise ValueError('github_copy_unavailable')
    if (found.get('Labels') or {}).get('nocheh.role')!='repo-fetch' or found.get('Driver')!='bridge' or found.get('Internal') is not False \
            or (found.get('Options') or {}).get('com.docker.network.bridge.enable_icc')!='false':
        raise ValueError('github_network_conflict')
    return NETWORK


def image(t):
    """The box image the launcher uses, by its sha256 Id."""
    name=os.environ.get('NOCHEH_BOX_IMAGE') or 'nocheh-box:local'
    result=docker(t,'image','inspect','--format','{{.Id}}',name) if re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}',name) else None
    identity=result.stdout.strip() if result and not result.returncode else ''
    if not re.fullmatch(r'sha256:[a-f0-9]{64}',identity):raise ValueError('github_copy_unavailable')
    return identity


def project():
    """This installation's Compose project, which scopes its fetchers as the agent network scopes its boxes."""
    name=os.environ.get('COMPOSE_PROJECT_NAME','')
    return name if PROJECT.fullmatch(name) else None


def created(value):
    try:return datetime.fromisoformat(re.sub(r'(\.\d{6})\d+','\\1',str(value)).replace('Z','+00:00')).timestamp()
    except ValueError:return 0


def fetchers(t,owner):
    """This installation's fetchers, created or running, with when each was created: both labels and the name."""
    listed=docker(t,'ps','-a','--no-trunc','--filter','label=nocheh.role=repo-fetch','--filter','label=nocheh.repo-fetch.project='+owner,
                  '--format','{{.Names}}')
    names=[name for name in (listed.stdout.split() if listed and not listed.returncode else []) if FETCHER.fullmatch(name)]
    result=docker(t,'container','inspect',*names) if names else None
    try:rows=json.loads(result.stdout) if result else []
    except ValueError:rows=[]
    found=[]
    for row in rows if isinstance(rows,list) else []:
        name=str(row.get('Name','')).lstrip('/');labels=(row.get('Config') or {}).get('Labels') or {}
        if FETCHER.fullmatch(name) and labels.get('nocheh.role')=='repo-fetch' and labels.get('nocheh.repo-fetch.project')==owner:
            found.append((name,created(row.get('Created'))))
    return found


def fetcher_command(name,owner,net,identity):
    """The fetcher: the box image as uid 65530 with no mounts, no environment and no Docker socket; DNS is cut and
    git connects only to the pinned address. The key reaches it only on stdin."""
    return ['docker','create','--pull=never','--rm','-i','--name',name,'--label','nocheh.role=repo-fetch',
            '--label','nocheh.repo-fetch.project='+owner,'--network',net,*([] if fixture() else ['--dns','127.0.0.1']),
            '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user','%d:%d'%(FETCH_UID,FETCH_UID),
            '--pids-limit=64','--memory=1g','--memory-swap=1g','--cpus=1',
            '--tmpfs','/fetch:rw,noexec,nosuid,nodev,size=256m,uid=%d,gid=%d,mode=0700'%(FETCH_UID,FETCH_UID),
            '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=16m','--ulimit','fsize=83886080:83886080','--ulimit','nofile=1024:1024',
            '--ulimit','core=0:0','--log-driver=none','--entrypoint','python3',identity,'-I','/opt/box/repo_fetch.py']


# The fetcher's exit codes (repo_fetch.py), as the card's codes. Git refusing the one-repository key that GitHub just
# made says the app lost that repository, not that the app's own key is bad.
EXITS={10:'github_repo_not_readable',11:'github_repo_not_readable',12:'github_repo_too_large',13:'github_copy_refused',15:'github_copy_cancelled'}


def read_exact(stream,size):
    data=b''
    while len(data)<size and (chunk:=stream.read(size-len(data))):data+=chunk
    return data


def fetch(t,name,body,incoming):
    """Starts the created fetcher, sends it the request and streams its bundle into `incoming` while counting and
    hashing. Returns (code or None, metadata bytes, byte count, sha256)."""
    killed=threading.Event()
    def kill():killed.set();docker(t,'rm','-f',name)
    watchdog=threading.Timer(FETCH_SECONDS,kill);watchdog.daemon=True
    try:process=t.popen(['docker','start','-ai',name],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    except OSError:
        docker(t,'rm','-f',name);return 'github_unavailable',None,0,None
    watchdog.start();meta=None;count=0;digest=hashlib.sha256();verdict=None
    try:
        try:process.stdin.write(json.dumps(body).encode()+b'\n');process.stdin.close()
        except OSError:pass
        head=read_exact(process.stdout,4)
        if len(head)==4:
            length=int.from_bytes(head,'big')
            if length>4096:verdict='github_copy_refused';kill()
            else:
                meta=read_exact(process.stdout,length)
                with os.fdopen(os.open(incoming,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600),'wb') as file:
                    while chunk:=process.stdout.read(1<<20):
                        count+=len(chunk)
                        if count>MAX_BUNDLE:verdict='github_repo_too_large';kill();break
                        digest.update(chunk);file.write(chunk)
        # A removed fetcher's stream ends; what is left of it is read and dropped, so docker start can exit.
        while process.stdout.read(1<<20):pass
        code=process.wait()
    finally:
        watchdog.cancel()
        try:process.stdout.close()
        except OSError:pass
    if verdict:return verdict,None,0,None
    # A watchdog kill, a Disconnect's removal or a failed start.
    if killed.is_set() or code not in (0,*EXITS):return 'github_unavailable',None,0,None
    return EXITS.get(code),meta,count,digest.hexdigest()


def header(path,branch,commit):
    """Whether a bundle starts with exactly a v2 header, one ref for this branch at this commit and no prerequisite."""
    expected=b'# v2 git bundle\n'+commit.encode()+b' refs/heads/'+branch.encode()+b'\n\n'
    with open(path,'rb',opener=lambda file,flags:os.open(file,flags|os.O_NOFOLLOW)) as file:return file.read(len(expected))==expected


def metadata(raw):
    try:value=json.loads(raw)
    except (TypeError,ValueError):return None
    keys=('commit','objects','files','dirs','largest','pages','index')
    if not (isinstance(value,dict) and set(value)==set(keys) and type(value['commit']) is str and COMMIT.fullmatch(value['commit'])
            and all(type(value[key]) is int and value[key]>=0 for key in keys[1:])):return None
    return value


# What the card and the timer call.

def status(state,**hooks):
    """The card's view: which app is connected, what it lists and what is copied. Never the app's key."""
    t=tools(**hooks);saved=read(state);app=saved.get('app') or {}
    try:
        place=folder(state)
        view=[{**{key:value for key,value in row.items() if key!='copy_id'},'missing':not kept(place,row['digest'])} for row in copies(t)['copies']]
    except Exception:view=None
    shown={'name':app['name'],'account':app['account'],'install_url':install_url(app),'settings_url':settings_url(app)} \
        if isinstance(app.get('slug'),str) and SLUG.fullmatch(app['slug']) and isinstance(app.get('account'),str) and LOGIN.fullmatch(app['account']) else None
    return {'connected':connected(app) and not saved.get('reconnect'),'app':shown,'connected_at':app.get('connected_at'),
            'reconnect':bool(saved.get('reconnect')),'listed':saved.get('listed') or [],'listed_at':saved.get('listed_at'),'copies':view}


def flags(state):
    """What problem notices need: the file only, with no network, no lock and no key."""
    saved=read(state)
    return {'connected':connected(saved.get('app')) and not saved.get('reconnect'),'reconnect':bool(saved.get('reconnect'))}


def list_repos(state,**hooks):
    """Asks GitHub again what the app may read; the owner changes that on GitHub's install page."""
    t=tools(**hooks);expected=current(state)
    listed=repositories(state,t,expected)
    with secret_file.locked(state,'github'):
        held(state,expected);saved=read(state);saved.update(listed=listed,listed_at=int(time.time()));secret_file.write(state,'github',saved)
    return status(state,**hooks)


def copy(state,name,expected_id=None,**hooks):
    """Copies a repository's default branch at the commit GitHub's API names (ADR-0209 §1). A refresh passes the
    copy_id it saw as `expected_id`, so it only ever updates that copy and never makes a removed one new again."""
    t=tools(**hooks)
    # 1. Connected, and a name GitHub could have.
    expected=current(state)
    if not repo_name(name):raise ValueError('invalid_github_repo')
    place=folder(state)
    # 3, before GitHub is asked, so a Remove during the copy finds it pinned: the copy this replaces. Step 2 requires
    # GitHub's name to equal this one in any case. A copy whose bundle is missing counts as removed, so this one gets a
    # new copy_id.
    known=copies(t);row=next((r for r in known['copies'] if r['repo'].lower()==name.lower()),None)
    if expected_id is not None and not (row and row.get('copy_id')==expected_id and kept(place,row['digest'])):
        raise ValueError('github_copy_cancelled')
    if row and not kept(place,row['digest']):
        known,code=change(t,{'remove':row['repo']})
        if code:raise ValueError('github_unavailable')
        row=None
    previous=row['copy_id'] if row else None
    if previous is not None and not (type(previous) is str and COPY_ID.fullmatch(previous)):raise ValueError('github_unavailable')
    if previous is None and sum(r['repo'].lower()!=name.lower() for r in known['copies'])>=MAX_REPOS:raise ValueError('github_repo_limit')
    # The last Remove the store numbered, this copy's own included: the store refuses a new copy after a later one.
    removal=known['removal']
    # 2. The installation that may read the repository, and a key GitHub makes for it that reads only its code and
    # expires within an hour; the app's own key never leaves this process. Then the repository as GitHub names it,
    # before anything is downloaded.
    found=decoded(as_app(state,t,expected,'/repos/'+name+'/installation','github_repo_not_readable')[0])
    token=installation_key(state,t,expected,found.get('id'),'github_repo_not_readable',name.split('/')[1])
    def get(path,accept=JSON):return as_installation(t,token,path,'github_repo_not_readable',accept)
    repository=decoded(get('/repos/'+name)[0])
    full,branch,size=repository.get('full_name'),repository.get('default_branch'),repository.get('size')
    if not (repo_name(full) and repo_branch(branch) and type(size) is int and size>=0):raise ValueError('github_copy_refused')
    if full.lower()!=name.lower():raise ValueError('github_repo_not_readable')
    if size*1024>2*MAX_BUNDLE:raise ValueError('github_repo_too_large')
    # 4. The API commit: the row's commit, and the card's, is GitHub's own answer.
    commit=get('/repos/%s/commits/%s'%(full,branch),'application/vnd.github.sha')[0].strip().decode('ascii','replace')
    if not COMMIT.fullmatch(commit):raise ValueError('github_copy_refused')
    if row and row.get('branch')==branch and row.get('commit')==commit and kept(place,row['digest']):return {'state':'current'}
    # 5-6. The pinned address, the network, the image and this installation's project; leftovers of an earlier copy go.
    address=None if fixture() else t.resolve()
    net=network(t);identity=image(t);owner=project()
    if owner is None:raise ValueError('github_copy_unavailable')
    now=time.time()
    for old,when in fetchers(t,owner):
        if now-when>OLD_FETCHER_SECONDS:docker(t,'rm','-f',old)
    # 7. The fetcher is created right after a grant check, under the flock, so a Disconnect either removes it or
    # comes first and no fetcher exists.
    container='nocheh-repo-fetch-'+secrets.token_hex(12)
    with secret_file.locked(state,'github'):
        held(state,expected)
        made=docker(t,*fetcher_command(container,owner,net,identity)[1:],timeout=60)
        if not made or made.returncode:raise ValueError('github_copy_unavailable')
    body={'repo':full,'branch':branch,'commit':commit,'authorization':base64.b64encode(('x-access-token:'+token).encode()).decode(),
          'ip':address,'limits':{'bundle':MAX_BUNDLE,'files':MAX_FILES,'file':MAX_FILE,'room':REPO_ROOM,'inodes':REPO_INODES}}
    del token
    if fixture():body['base']=git_base()
    incoming=place/('.incoming-'+secrets.token_hex(8))
    try:
        # 8-9. The bundle, then the fetcher's verdict, then the header and the bounds, checked here without git.
        code,raw,count,digest=fetch(t,container,body,incoming);body=None
        if code:raise ValueError(code)
        meta=metadata(raw)
        # A Disconnect's cleanup may have deleted the incoming file meanwhile.
        try:whole=meta is not None and count>0 and header(incoming,branch,meta['commit'])
        except OSError:raise ValueError('github_copy_cancelled') from None
        if not whole:raise ValueError('github_copy_refused')
        # The branch moved after step 4, or the fetcher sent another commit.
        if meta['commit']!=commit:raise ValueError('github_copy_cancelled')
        room=need(count,meta['pages'],meta['index'],meta['objects'])
        if room>REPO_ROOM or meta['files']>MAX_FILES or meta['largest']>MAX_FILE or meta['files']+meta['dirs']+1024>REPO_INODES:
            raise ValueError('github_repo_too_large')
        # 10. Saved only while the same app is connected, and recorded only if the store still allows it.
        with secret_file.locked(state,'github'):
            held(state,expected)
            final=place/(digest+'.bundle');os.replace(incoming,final);incoming=None
            answer,code=change(t,{'set':{'repo':full,'branch':branch,'commit':commit,'digest':digest,'bytes':count,'need':room,
                                         'files':meta['files'],'copy_id':previous,'removal':removal,'not_after':int(time.time())+NOT_AFTER_SECONDS}})
            if code:
                if not named(t,digest):final.unlink(missing_ok=True)
                raise ValueError(code)
    finally:
        if incoming is not None:incoming.unlink(missing_ok=True)
        # A fetcher that ended early is gone already (--rm); this removes one that never started.
        docker(t,'rm','-f',container)
    # 11.
    try:cleanup(state,**hooks)
    except ValueError:pass
    saved=next((r for r in answer['copies'] if r['repo'].lower()==full.lower()),{})
    return {'state':'copied','repo':full,'branch':branch,'commit':commit,'copied_at':saved.get('copied_at'),'bytes':count,'files':meta['files']}


def remove(state,name,**hooks):
    """Removes a copy at once, connected or not; the store withdraws the jobs that have not started on it."""
    t=tools(**hooks)
    if not repo_name(name):raise ValueError('invalid_github_repo')
    _,code=change(t,{'remove':name})
    if code:raise ValueError('github_unavailable')
    cleanup(state,**hooks)
    return status(state,**hooks)


def disconnect(state,**hooks):
    """Forgets the app and its key first, removes this installation's fetchers, then every copy. Never waits for a
    copy. The app itself stays on GitHub until the owner deletes it there; without its key it can do nothing."""
    t=tools(**hooks)
    with secret_file.locked(state,'github'):
        saved=read(state)
        for key in ('app','pending','listed','listed_at','reconnect'):saved.pop(key,None)
        secret_file.write(state,'github',saved)
    owner=project()
    for name,_ in fetchers(t,owner) if owner else []:docker(t,'rm','-f',name)
    _,code=change(t,{'clear':True})
    if code:raise ValueError('github_unavailable')
    # The pull requests read for the task lists go too (ADR-0450).
    try:t.api(PULLS,{'clear':True})
    except Exception:raise ValueError('github_unavailable') from None
    # After the app left the file, no copy can save what it is receiving.
    cleanup(state,every=True,**hooks)
    return status(state,**hooks)


def cleanup(state,every=False,**hooks):
    """Deletes bundles no copy or pin names, and old incoming files (every one when `every`). Holds the flock across
    the store's answer and the deletes, so a copy saving its bundle is never cut short."""
    t=tools(**hooks);place=folder(state);removed=0
    with secret_file.locked(state,'github'):
        known=copies(t);now=time.time()
        keep={row['digest'] for row in known['copies']}|{row['previous_digest'] for row in known['copies'] if isinstance(row.get('previous_digest'),str)}
        keep|={digest for digest in known['pinned'] if isinstance(digest,str)}
        with os.scandir(place) as entries:
            for entry in entries:
                if not entry.is_file(follow_symlinks=False):continue
                stale=BUNDLE.fullmatch(entry.name) and entry.name[:64] not in keep or entry.name.startswith('.incoming-') \
                    and (every or now-entry.stat(follow_symlinks=False).st_mtime>INCOMING_SECONDS)
                if stale:
                    try:os.unlink(entry.path);removed+=1
                    except FileNotFoundError:pass
    return {'removed':removed}


def refresh(state,**hooks):
    """The hourly check: copies each kept copy again when its branch moved, the oldest first. A job never changes its
    copy: it reads the digest it pinned."""
    t=tools(**hooks);started=time.monotonic()
    cleanup(state,**hooks)
    saved=read(state)
    if not connected(saved.get('app')):return status(state,**hooks)
    if saved.get('reconnect'):
        try:accepted_again(state,t)
        except ValueError:return status(state,**hooks)
    place=folder(state)
    for name in [row['repo'] for row in sorted(copies(t)['copies'],key=lambda row:str(row.get('copied_at') or ''))]:
        if time.monotonic()-started>REFRESH_SECONDS:break
        try:row=next((r for r in copies(t)['copies'] if r['repo'].lower()==name.lower()),None)
        except ValueError:break
        # Gone, or missing: a missing copy waits for the owner's Copy again, which makes it a new copy.
        if not row or not kept(place,row['digest']):continue
        # Only the copy it saw: one removed meanwhile, or removed and copied afresh, is not this refresh's to change.
        try:copy(state,row['repo'],expected_id=row['copy_id'],**hooks)
        except ValueError as error:
            if str(error) in ('github_app_refused','github_not_connected','github_rebuild_needed'):break
    return status(state,**hooks)


# Live lookups (ADR-0270): a few fixed reads of one repository, with a key GitHub makes for that repository alone that
# reads only its code. The store decided where the lookup may run; this only reads and shapes the answer small.

LOOKUPS=('search_code','read_file','list_files','list_commits','get_commit')
LOOKUP_TEXT=60000
PATCH_TEXT=4000


def lookup_path(value,empty=False):
    return isinstance(value,str) and (empty and value=='' or 0<len(value)<=400) and not value.startswith('/') \
        and '..' not in value.split('/') and not re.search(r'[\0\r\n]',value)


def lookup(state,args,**hooks):
    """One lookup: {'response': its answer}. Raises ValueError('invalid_github_lookup') for anything the store would
    refuse too, and GitHub's own codes for the rest."""
    t=tools(**hooks);given=args.get('input') if isinstance(args.get('input'),dict) else {}
    tool,name=args.get('tool'),given.get('repo')
    if tool not in LOOKUPS or not repo_name(name):raise ValueError('invalid_github_lookup')
    ref=given.get('ref')
    if ref is not None and not (isinstance(ref,str) and BRANCH.fullmatch(ref) and '..' not in ref):raise ValueError('invalid_github_lookup')
    expected=current(state)
    found=decoded(as_app(state,t,expected,'/repos/'+name+'/installation','github_repo_not_readable')[0])
    token=installation_key(state,t,expected,found.get('id'),'github_repo_not_readable',name.split('/')[1])
    quote=lambda value:urllib.parse.quote(value,safe='')
    def get(path,kind=(dict,list)):return decoded(as_installation(t,token,path,'github_lookup_not_found')[0],kind)
    at='' if ref is None else '?ref='+quote(ref)
    if tool=='search_code':
        query=given.get('query')
        if not (isinstance(query,str) and 0<len(query)<=200 and not re.search(r'[\0\r\n]',query)):raise ValueError('invalid_github_lookup')
        answer=get('/search/code?per_page=20&q='+quote(query+' repo:'+name),dict)
        items=[{'path':item.get('path')} for item in answer.get('items') or [] if isinstance(item,dict) and isinstance(item.get('path'),str)]
        return {'response':{'repo':name,'total':answer.get('total_count'),'files':items[:20]}}
    if tool in ('read_file','list_files'):
        path=given.get('path','')
        if not lookup_path(path,empty=tool=='list_files'):raise ValueError('invalid_github_lookup')
        answer=get('/repos/'+name+'/contents/'+'/'.join(quote(part) for part in path.split('/') if part)+at)
        if isinstance(answer,list):
            entries=[{'name':row.get('name'),'path':row.get('path'),'type':row.get('type'),'size':row.get('size')} for row in answer if isinstance(row,dict)]
            return {'response':{'repo':name,'path':path,'entries':entries[:500],'more':len(entries)>500}}
        if tool=='list_files':return {'response':{'repo':name,'path':path,'entries':[{'name':answer.get('name'),'path':answer.get('path'),'type':answer.get('type'),'size':answer.get('size')}],'more':False}}
        content=answer.get('content') if answer.get('encoding')=='base64' else None
        if not isinstance(content,str):return {'response':{'repo':name,'path':path,'size':answer.get('size'),'text':None,'note':'Too big or not a file GitHub sends whole.'}}
        try:data=base64.b64decode(content)
        except ValueError:raise ValueError('github_unavailable') from None
        if b'\0' in data[:8000]:return {'response':{'repo':name,'path':path,'size':len(data),'text':None,'note':'A binary file.'}}
        text=data.decode('utf-8',errors='replace')
        return {'response':{'repo':name,'path':path,'size':len(data),'text':text[:LOOKUP_TEXT],'cut':len(text)>LOOKUP_TEXT}}
    if tool=='list_commits':
        query=[('per_page','30')]
        for key in ('path','since','until'):
            value=given.get(key)
            if value is None:continue
            if key=='path' and not lookup_path(value) or key!='path' and not (isinstance(value,str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}(T[\d:]{8}Z)?',value)):
                raise ValueError('invalid_github_lookup')
            query.append((key,value))
        if ref is not None:query.append(('sha',ref))
        answer=get('/repos/'+name+'/commits?'+urllib.parse.urlencode(query),list)
        return {'response':{'repo':name,'commits':[commit_row(row) for row in answer if isinstance(row,dict)][:30]}}
    sha=given.get('sha')
    if not (isinstance(sha,str) and re.fullmatch(r'[a-f0-9]{7,40}',sha)):raise ValueError('invalid_github_lookup')
    answer=get('/repos/'+name+'/commits/'+sha,dict)
    files=[{'file':row.get('filename'),'status':row.get('status'),'additions':row.get('additions'),'deletions':row.get('deletions'),
            'patch':row.get('patch')[:PATCH_TEXT] if isinstance(row.get('patch'),str) else None}
           for row in answer.get('files') or [] if isinstance(row,dict)]
    return {'response':{'repo':name,**commit_row(answer),'files':files[:50],'more_files':len(files)>50}}


def commit_row(row):
    commit=row.get('commit') if isinstance(row.get('commit'),dict) else {}
    author=commit.get('author') if isinstance(commit.get('author'),dict) else {}
    message=commit.get('message') if isinstance(commit.get('message'),str) else ''
    return {'sha':row.get('sha'),'date':author.get('date'),'author':author.get('name'),'message':message[:2000]}


# Pull requests (ADR-0450): the task reader reads a project's messages beside the pull requests of the repositories
# linked to it. Every few minutes management reads what changed, with a key GitHub makes for one repository that reads
# only its pull requests, and hands the store a few fixed fields of each and the events of its review and merge. Code,
# descriptions and comments are never read, and nothing is written to GitHub.

PULLS='/v1/github/pulls'
# A page of pull requests: GitHub sends each with its description, so a page stays well under the 2 MB answer limit.
PULL_PAGE=50
TIMELINE_PAGE=100
TIMELINE_PAGES=5
PULL_EVENTS=300
# A read starts no new page after this, so it ends well before the next one is due.
PULLS_SECONDS=200
# What changed since the last read is looked for on at most this many pages, and at most this many names per read.
NEW_PAGES=10
NAMES=20
# Events saved in one call.
EVENT_BATCH=20
# A pull request updated within this long before the last read is read again: GitHub's own times are by the second.
OVERLAP_SECONDS=60
# A person's public profile on GitHub, by login, which holds the name GitHub shows for them.
PERSON_PATH='/'.join(('','users',''))
TIME=re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z')
BOT_LOGIN=re.compile(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?')
TEAM=re.compile(r'[a-z0-9][a-z0-9_.-]{0,99}')


def when(value):
    """A GitHub or store time, as an aware datetime."""
    return datetime.fromisoformat(value.replace('Z','+00:00'))


def login_of(user):
    login=user.get('login') if isinstance(user,dict) else None
    return login if isinstance(login,str) and BOT_LOGIN.fullmatch(login) else None


def pull_row(row):
    """A pull request as the store keeps it, or None for a bot's or a malformed one."""
    if not isinstance(row,dict):return None
    user=row.get('user') if isinstance(row.get('user'),dict) else {}
    author,number,title=login_of(user),row.get('number'),row.get('title')
    head,base=row.get('head') if isinstance(row.get('head'),dict) else {},row.get('base') if isinstance(row.get('base'),dict) else {}
    times=[row.get(key) for key in ('created_at','updated_at')]
    if user.get('type')=='Bot' or not author or author.endswith('[bot]') or type(number) is not int or number<1 or not isinstance(title,str) \
            or not all(isinstance(value,str) and TIME.fullmatch(value) for value in times) or row.get('state') not in ('open','closed'):
        return None
    ends=[row.get(key) for key in ('closed_at','merged_at')]
    if not all(value is None or isinstance(value,str) and TIME.fullmatch(value) for value in ends):return None
    closed,merged=ends
    title=' '.join(title.split())[:300] or '#'+str(number)
    state='merged' if merged else row['state']
    return {'number':number,'title':title,'author':author,'branch':' '.join(str(head.get('ref') or '').split())[:255],'base':' '.join(str(base.get('ref') or '').split())[:255],
            'draft':row.get('draft') is True,'state':state,'opened_at':row['created_at'],'closed_at':None if state=='open' else closed,
            'merged_at':merged,'updated_at':row['updated_at']}


def timeline_events(rows):
    """The events of a pull request's timeline the reader needs: review asks, reviews, merge, close, reopen and draft."""
    kept=[]
    for row in rows:
        if not isinstance(row,dict):continue
        kind=row.get('event')
        if kind=='reviewed':
            said,by,at=str(row.get('state') or '').lower(),login_of(row.get('user')),row.get('submitted_at')
            # A dismissed review is left out: its first state is gone from the timeline.
            if said in ('approved','changes_requested','commented') and by and isinstance(at,str) and TIME.fullmatch(at):
                kept.append({'k':'review','at':at,'by':by,'said':said})
            continue
        at=row.get('created_at')
        if not (isinstance(at,str) and TIME.fullmatch(at)):continue
        by=login_of(row.get('review_requester')) or login_of(row.get('actor'))
        if kind in ('review_requested','review_request_removed'):
            team=row.get('requested_team') if isinstance(row.get('requested_team'),dict) else {}
            who=login_of(row.get('requested_reviewer')) or ('team:'+team['slug'] if isinstance(team.get('slug'),str) and TEAM.fullmatch(team['slug']) else None)
            if who:kept.append({'k':'requested' if kind=='review_requested' else 'unrequested','at':at,'who':who,**({'by':by} if by else {})})
        elif kind in ('merged','closed','reopened','ready_for_review','convert_to_draft'):
            name={'ready_for_review':'ready','convert_to_draft':'draft'}.get(kind,kind)
            kept.append({'k':name,'at':at,**({'by':by} if by else {})})
    kept.sort(key=lambda event:event['at'])
    return kept[-PULL_EVENTS:]


def pull_key(state,t,expected,name):
    """A key GitHub makes for one repository, expiring within an hour, that reads only its pull requests."""
    found=decoded(as_app(state,t,expected,'/repos/'+name+'/installation','github_repo_not_readable')[0])
    installation=found.get('id')
    if not (type(installation) is int and installation>0):raise ValueError('github_repo_not_readable')
    body={'repositories':[name.split('/')[1]],'permissions':{'pull_requests':'read','metadata':'read'}}
    # An app made before it asked for pull requests is refused here until the owner allows them on GitHub.
    answer=decoded(as_app(state,t,expected,'/app/installations/%d/access_tokens'%installation,'github_pulls_not_allowed',body)[0])
    token=answer.get('token')
    if not (isinstance(token,str) and INSTALLATION_TOKEN.fullmatch(token)):raise ValueError('github_unavailable')
    return token


def read_pulls(state,t,expected,entry,started):
    """One repository's read: events left unread by an earlier read first, then the first read a page at a time from
    where it got, or what changed since the last read."""
    name=entry['repo']
    token=pull_key(state,t,expected,name)
    def get(path):return decoded(as_installation(t,token,path,'github_pulls_unavailable')[0],list)
    def late():return time.monotonic()-started>PULLS_SECONDS
    def read_events(changed):
        """The timeline of each pull request in `changed` ({number, updated_at}), saved in batches. One left unread
        stays stale in the store, and the next read takes it first."""
        batch=[]
        for pull in changed:
            if late():break
            events=[]
            for page in range(1,TIMELINE_PAGES+1):
                rows=get('/repos/%s/issues/%d/timeline?per_page=%d&page=%d'%(name,pull['number'],TIMELINE_PAGE,page))
                events.extend(timeline_events(rows))
                if len(rows)<TIMELINE_PAGE:break
            events.sort(key=lambda event:event['at'])
            batch.append({'number':pull['number'],'updated_at':pull['updated_at'],'events':events[-PULL_EVENTS:]})
            if len(batch)>=EVENT_BATCH:t.api(PULLS,{'repo':name,'events':batch});batch=[]
        if batch:t.api(PULLS,{'repo':name,'events':batch})
    named=set()
    def read_names(logins):
        people=[]
        for login in [value for value in logins or [] if isinstance(value,str) and BOT_LOGIN.fullmatch(value)]:
            if len(named)>=NAMES or late():break
            named.add(login)
            try:user=decoded(as_installation(t,token,PERSON_PATH+login,'github_person_unknown')[0])
            except ValueError as error:
                if str(error)!='github_person_unknown':raise
                user={}
            shown=user.get('name') if isinstance(user.get('name'),str) else ''
            people.append({'login':login,'name':' '.join(shown.split())[:100] or None})
        if people:t.api(PULLS,{'repo':name,'people':people})
    def keep(rows):
        """Saves a page of pull requests, then the events of those that changed, then names GitHub shows."""
        found=[row for row in map(pull_row,rows) if row]
        if not found:return
        answer=t.api(PULLS,{'repo':name,'pulls':found})
        stale=set(answer.get('stale') or [])
        read_events([pull for pull in found if pull['number'] in stale])
        read_names(answer.get('unnamed'))
    read_events([pull for pull in entry.get('stale') or [] if isinstance(pull,dict) and type(pull.get('number')) is int and isinstance(pull.get('updated_at'),str)])
    since,cursor=when(entry['since']),entry.get('cursor')
    if not entry.get('filled'):
        phase,page=entry.get('phase') or 'all',entry.get('page') or 1
        while not late():
            rows=get('/repos/%s/pulls?state=%s&sort=updated&direction=desc&per_page=%d&page=%d'%(name,phase,PULL_PAGE,page))
            moved={}
            # What changed while the first read runs is read after it, from the newest change it saw first.
            if phase=='all' and page==1 and cursor is None and rows and isinstance(rows[0],dict) and isinstance(rows[0].get('updated_at'),str):
                cursor=rows[0]['updated_at'];moved['cursor']=cursor
            kept=[row for row in rows if phase=='open' or isinstance(row,dict) and isinstance(row.get('updated_at'),str)
                  and TIME.fullmatch(row['updated_at']) and when(row['updated_at'])>=since]
            keep(kept)
            if phase=='all' and (len(rows)<PULL_PAGE or len(kept)<len(rows)):phase,page='open',1
            elif phase=='open' and len(rows)<PULL_PAGE:
                t.api(PULLS,{'repo':name,'state':{**moved,'phase':None,'page':None,'filled':True,'problem':None}})
                return
            else:page+=1
            t.api(PULLS,{'repo':name,'state':{**moved,'phase':phase,'page':page,'problem':None}})
        return
    limit=when(cursor)-timedelta(seconds=OVERLAP_SECONDS) if cursor else since
    newest=None
    for page in range(1,NEW_PAGES+1):
        if late():break
        rows=get('/repos/%s/pulls?state=all&sort=updated&direction=desc&per_page=%d&page=%d'%(name,PULL_PAGE,page))
        fresh=[row for row in rows if isinstance(row,dict) and isinstance(row.get('updated_at'),str) and TIME.fullmatch(row['updated_at']) and when(row['updated_at'])>=limit]
        if page==1 and fresh:newest=fresh[0]['updated_at']
        keep(fresh)
        if len(fresh)<len(rows) or len(rows)<PULL_PAGE:break
    t.api(PULLS,{'repo':name,'state':{**({'cursor':newest} if newest else {}),'problem':None}})


def pulls(state,**hooks):
    """Reads what changed in the pull requests of the repositories linked to an active project, the one read least
    lately first, for at most PULLS_SECONDS. Why a repository could not be read is kept with it for the dashboard."""
    t=tools(**hooks);started=time.monotonic()
    saved=read(state)
    if not connected(saved.get('app')) or saved.get('reconnect'):return {'state':'not_connected'}
    expected=current(state)
    plan=t.api(PULLS)
    read_now=[]
    for entry in plan.get('repos') or []:
        if time.monotonic()-started>PULLS_SECONDS:break
        if not (isinstance(entry,dict) and repo_name(entry.get('repo')) and isinstance(entry.get('since'),str)):continue
        try:read_pulls(state,t,expected,entry,started);read_now.append(entry['repo'])
        except urllib.error.HTTPError:
            # The store refused, such as a repository unlinked meanwhile: the next plan leaves it out.
            continue
        except ValueError as error:
            code=str(error) if re.fullmatch(r'[a-z][a-z0-9_]{0,59}',str(error)) else 'github_unavailable'
            try:t.api(PULLS,{'repo':entry['repo'],'state':{'problem':code}})
            except Exception:pass
            # The app itself refused, or is gone: no other repository can be read either.
            if code in ('github_app_refused','github_not_connected','github_rebuild_needed'):break
    return {'state':'done','read':read_now}


def clear_pulls(**hooks):
    """Disconnect forgets every pull request read."""
    tools(**hooks).api(PULLS,{'clear':True})
