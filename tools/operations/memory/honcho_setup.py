"""Configure pinned production Honcho without changing existing memory storage."""
from tools.paths import ROOT as REPO_ROOT
import hashlib
import json
import os
import re
import secrets
import subprocess
from pathlib import Path

ROOT=Path(os.environ.get('NOCHEH_INSTALLATION_ROOT',REPO_ROOT)).resolve()
PROVIDER_STATE=Path(os.environ.get('NOCHEH_STATE_DIR',ROOT/'data/local')).resolve()
from tools.operations.installation.configuration import DEFAULTS,read_env,env_path
STATE=Path(read_env(env_path(PROVIDER_STATE)).get('NOCHEH_HONCHO_STATE_DIR') or
           (PROVIDER_STATE/'honcho')).resolve()
# Peer chat takes Honcho's longest query. Nocheh's guard refuses a model request over 512 KiB (src/guard.ts), and Honcho
# keeps each dialectic round's and each summary's messages within an input token budget. At 8 bytes a token 61,440
# tokens fill 480 KiB, leaving 32 KiB for the tool and answer schemas Honcho adds outside the budget (12 KiB) and the
# request's JSON. English, Persian and Russian measure about 5 to 6.7 bytes a token. Indic scripts (Hindi about 10,
# Bengali and Tamil about 9) and text with long runs of spaces (up to about 15) can pass 512 KiB at a full budget; the
# guard then refuses that request. src/stores/learning-engine.ts sizes the learning query from both; a test keeps
# them equal.
QUERY_CHARACTERS=200000
INPUT_TOKENS=61440
# Honcho's dialectic reasoning levels; each has its own model settings.
DIALECTIC_LEVELS=('minimal','low','medium','high','max')
# Nocheh's pinned build of the Honcho source checkout; docker-compose.yml names it.
BUILD_FILE='nocheh.Dockerfile'


def model_answers():
    """How Honcho asks its model for answers, the same in every Honcho Nocheh runs, the tester's included."""
    env={'DERIVER_MODEL_CONFIG__STRUCTURED_OUTPUT_MODE':'json_object'}
    for level in DIALECTIC_LEVELS:
        env[f'DIALECTIC_LEVELS__{level}__MAX_OUTPUT_TOKENS']='2500'
        # A chat asked for a response_format, as learning is, otherwise sends a non-strict json_schema with its tools,
        # which an OpenAI-compatible endpoint can refuse; json_object puts the schema in the prompt and Honcho repairs and checks the answer.
        env[f'DIALECTIC_LEVELS__{level}__MODEL_CONFIG__STRUCTURED_OUTPUT_MODE']='json_object'
    return env


def source_revision(paths):
    """A short hash of the source files a Honcho container mounts. Compose recreates a container only when its settings
    change, and a changed mounted file is no change to them, so the hash goes into the container's env file: an update
    that changes the code then recreates the container that runs it."""
    digest=hashlib.sha256()
    for path in sorted(paths):
        digest.update(str(path.relative_to(ROOT)).encode()+b'\0'+(path.read_bytes() if path.is_file() else b'-')+b'\0')
    return digest.hexdigest()[:16]


def meter_sources():
    """The files honcho-provider-gateway mounts (docker-compose.yml)."""
    return [ROOT/'services/honcho/meter.py',ROOT/'tools/operations/provider/embedding_config.py']


def honcho_sources():
    """The Nocheh code honcho-api and honcho-deriver mount (./services/honcho), tests left out."""
    return [path for path in (ROOT/'services/honcho').glob('*.py') if not path.name.startswith('test_')]


def state_for(provider_state):
    provider_state=Path(provider_state).resolve()
    return Path(read_env(env_path(provider_state)).get('NOCHEH_HONCHO_STATE_DIR') or
                (provider_state/'honcho')).resolve()


def initialize(provider_state=PROVIDER_STATE):
    from tools.operations.installation.configuration import read_env
    from tools.operations.provider.embedding_config import embeddings
    from tools.operations.installation.configuration import DEFAULTS
    from tools.operations.provider import routes
    provider_state=Path(provider_state).resolve();state=state_for(provider_state)
    values=read_env(env_path(provider_state))
    settings={**DEFAULTS,**values}
    reasoning=routes.route(settings,'memory');embedded=routes.embedding_route(settings)
    # Honcho's chat answers memory lookups; Honcho is built to run it on a small model (ADR-0431).
    lookup=routes.lookup_model(settings) if reasoning.configured else reasoning.model
    embedding=embeddings({**settings,'NOCHEH_EMBEDDING_URL':embedded.url})
    for directory in ('','ledger'):
        (state/directory).mkdir(parents=True,exist_ok=True,mode=0o700)
    for name in ('internal_token','database_password','temporary_embedding_key'):
        path=state/name
        if not path.exists(): path.write_text('' if name=='temporary_embedding_key' else secrets.token_hex(32))
        path.chmod(0o600)
    # Only the owner-designated embedding key. Never use unrelated provider keys.
    # Explicitly empty OPENAI_API_KEY revokes the saved key. The old dedicated
    # name is accepted only when the new setting is absent; never use shell keys.
    if embedded.provider!='openai' or 'OPENAI_API_KEY' in values or 'NOCHEH_EMBEDDING_API_KEY' in values:
        dedicated=embedded.key if embedded.provider!='openai' else values.get('OPENAI_API_KEY',values.get('NOCHEH_EMBEDDING_API_KEY','')).strip()
        (state/'temporary_embedding_key').write_text(dedicated)
        (state/'temporary_embedding_key').chmod(0o600)
    # Honcho reasoning goes to the memory part's provider, whose key goes in meter.env.
    # An unconfigured memory part leaves both empty; the meter then refuses reasoning.
    reasoning_key=reasoning.key
    token=(state/'internal_token').read_text().strip()
    password=(state/'database_password').read_text().strip()
    # A changed key or address recreates the egress container, which reads keys at start.
    revision=hashlib.sha256('\0'.join((reasoning.url,reasoning.model,lookup,reasoning_key,embedding.url,embedding.model,
                                         (state/'temporary_embedding_key').read_text())).encode()).hexdigest()[:16]
    (state/'meter.env').write_text(f'NOCHEH_EMBEDDING_PROVIDER={embedded.provider}\nNOCHEH_EMBEDDING_MODEL={embedding.model}\n'
                                   f'NOCHEH_EMBEDDING_URL={embedded.url}\nNOCHEH_REASONING_URL={reasoning.url}\n'
                                   f'NOCHEH_REASONING_PROVIDER={reasoning.provider}\nNOCHEH_REASONING_MODEL={reasoning.model}\nNOCHEH_LOOKUP_MODEL={lookup}\n'
                                   f'NOCHEH_REASONING_KEY={reasoning_key}\n'
                                   f'NOCHEH_ROUTE_REVISION={revision}\nNOCHEH_METER_SOURCE={source_revision(meter_sources())}\n')
    env={'DB_CONNECTION_URI':f'postgresql+psycopg://experiment:{password}@database:5432/honcho_experiment',
         'CACHE_URL':'redis://redis:6379/0?suppress=true','CACHE_ENABLED':'true',
         # Honcho checks every call's key, signed with the internal token Nocheh's app holds (ADR-0286): the app's main
         # key, and the wall keys it gives each group read, which open one wall and nothing else.
         'AUTH_USE_AUTH':'true','AUTH_JWT_SECRET':token,
         'PYTHON_DOTENV_DISABLED':'1','HONCHO_CONFIG_TOML_DISABLED':'1',
         'LLM_OPENAI_API_KEY':token,'NOCHEH_HONCHO_INTERNAL_TOKEN':token,
         'DERIVER_WORKERS':'2','DERIVER_FLUSH_ENABLED':'true',
         'DERIVER_REPRESENTATION_BATCH_WORK_UNIT_TARGET_TOKENS':'0',
         'DERIVER_REPRESENTATION_BATCH_MAX_AGE_SECONDS':'1',
         'DERIVER_POLLING_STARTUP_JITTER_SECONDS':'0','DERIVER_POLLING_BACKOFF_ENABLED':'false',
         # A peer card is one summary of a person across every session, and a session-filtered chat still reads it, so Honcho
         # neither writes nor uses one (ADR-0225). Rewritten on every setup.
         'PEER_CARD_ENABLED':'false',
         # Dreams retire old facts only when the owner turns "Retire old facts" on; off by default (ADR-0298).
         'DREAM_ENABLED':'true' if settings.get('NOCHEH_MEMORY_RETIRE_OLD_FACTS')=='true' else 'false',
         # A retired fact is kept hidden instead (ADR-0298); Honcho's own 30-day copies of removed text are not kept.
         'DREAM_HISTORY_ENABLED':'false','SUMMARY_ENABLED':'true','EMBED_MESSAGES':'true','LOG_LEVEL':'WARNING',
         'DIALECTIC_MAX_QUERY_LENGTH':str(QUERY_CHARACTERS),'DIALECTIC_MAX_INPUT_TOKENS':str(INPUT_TOKENS),
         'SUMMARY_MAX_INPUT_TOKENS':str(INPUT_TOKENS),
         'EMBEDDING_VECTOR_DIMENSIONS':str(embedding.dimensions),'EMBEDDING_MODEL_CONFIG__TRANSPORT':embedding.provider,
         'EMBEDDING_MODEL_CONFIG__MODEL':embedding.model,
         'EMBEDDING_MODEL_CONFIG__OVERRIDES__BASE_URL':'http://meter:8790/v1',
         'EMBEDDING_MODEL_CONFIG__OVERRIDES__API_KEY_ENV':'NOCHEH_HONCHO_INTERNAL_TOKEN'}
    # Learning's own Honcho parts keep the memory model; every chat level answers lookups with the lookup model.
    prefixes=[(prefix,reasoning.model) for prefix in ('DERIVER_MODEL_CONFIG','SUMMARY_MODEL_CONFIG','DREAM_DEDUCTION_MODEL_CONFIG','DREAM_INDUCTION_MODEL_CONFIG')]
    prefixes += [(f'DIALECTIC_LEVELS__{level}__MODEL_CONFIG',lookup) for level in DIALECTIC_LEVELS]
    for prefix,model in prefixes:
        env.update({prefix+'__TRANSPORT':'openai',prefix+'__MODEL':model,
                    prefix+'__OVERRIDES__BASE_URL':'http://meter:8790/v1',
                    prefix+'__OVERRIDES__API_KEY_ENV':'NOCHEH_HONCHO_INTERNAL_TOKEN'})
    env.update(model_answers())
    # A change to the mounted Nocheh code recreates Honcho's containers on the next update, as the meter's own does.
    env['NOCHEH_HONCHO_SOURCE']=source_revision(honcho_sources())
    (state/'honcho.env').write_text(''.join(f'{key}={value}\n' for key,value in env.items()))
    for name in ('honcho.env','meter.env'): (state/name).chmod(0o600)
    if values.get('NOCHEH_HONCHO_ENABLED')=='true':
        from tools.operations.memory.honcho_runtime import normalize_endpoints
        normalize_endpoints(state)


def sources():
    pins=json.loads((ROOT/'services/honcho/upstreams.lock.json').read_text())
    for name,pin in pins.items():
        if not isinstance(pin,dict) or 'repository' not in pin: continue
        path=ROOT/'data/compat/upstreams/honcho'
        if not path.exists():
            subprocess.run(['git','clone','--no-checkout',pin['repository'],str(path)],check=True)
            subprocess.run(['git','-C',str(path),'checkout','--detach',pin['revision']],check=True)
        actual=subprocess.check_output(['git','-C',str(path),'rev-parse','HEAD'],text=True).strip()
        if actual!=pin['revision']:
            # A new pin moves an untouched source checkout; local edits are never discarded.
            if subprocess.check_output(['git','-C',str(path),'status','--porcelain','--untracked-files=no'],text=True).strip():
                raise SystemExit(f'{name}: source checkout has local changes and differs from the Honcho lock')
            subprocess.run(['git','-C',str(path),'fetch','--quiet','origin',pin['revision']],check=True)
            subprocess.run(['git','-C',str(path),'checkout','--quiet','--detach',pin['revision']],check=True)
            actual=subprocess.check_output(['git','-C',str(path),'rev-parse','HEAD'],text=True).strip()
        if actual!=pin['revision']: raise SystemExit(f'{name}: source revision differs from the Honcho lock')
    # Honcho must tokenize with its network disabled. Populate verified public
    # tokenizer assets during the build, before any runtime credentials exist.
    def pinned(text):
        text='\n'.join(line for line in text.splitlines() if not line.startswith('# syntax='))+'\n'
        for name,value in pins['build_images'].items():
            # A lock key the Dockerfile no longer names would leave that image on a floating tag.
            if name not in text: raise SystemExit(f'{name}: build image is not in the Honcho Dockerfile; update the Honcho lock')
            text=text.replace(name,value)
        # Every image the build pulls is pinned by digest; a new upstream base or tool needs a lock entry first.
        stages=set(re.findall(r'^FROM\s+(?:--\S+\s+)*\S+\s+AS\s+(\S+)',text,re.M|re.I))
        for image in re.findall(r'^FROM\s+(?:--\S+\s+)*(\S+)',text,re.M|re.I)+re.findall(r'^COPY\s.*?--from=(\S+)',text,re.M|re.I):
            if '@sha256:' not in image and image not in stages:
                raise SystemExit(f'{image}: Honcho build image is not pinned; update the Honcho lock')
        return text
    # The build file sits inside the build context: Compose builds through Bake, which refuses to read a Dockerfile
    # outside the context or the working folder unless the build is given an extra file-read permission. Upstream's
    # COPY lines name their paths, so the file never enters the image. One from the previous pin never outlives a
    # refused one.
    built=ROOT/'data/compat/upstreams/honcho'/BUILD_FILE
    built.unlink(missing_ok=True)
    upstream=pinned((ROOT/'data/compat/upstreams/honcho/Dockerfile').read_text())
    built.write_text(upstream+'\nENV TIKTOKEN_CACHE_DIR=/app/tokenizer_cache\nRUN python -c "import tiktoken; tiktoken.get_encoding(\'o200k_base\'); tiktoken.get_encoding(\'cl100k_base\')"\n')


def provider_ready(provider_state=PROVIDER_STATE):
    """Whether the memory part has a provider; Settings validation requires its key."""
    from tools.operations.provider.routes import route
    return route({**DEFAULTS,**read_env(env_path(provider_state))},'memory').configured


def runtime_init(provider_state=PROVIDER_STATE):
    from tools.operations.installation.configuration import write_env
    path=env_path(provider_state);values=read_env(path)
    values['NOCHEH_MEMORY_TOKEN']=(state_for(provider_state)/'internal_token').read_text().strip()
    write_env(path,values)


def runtime_up():
    from tools.operations.memory.honcho_runtime import enable,operate
    if read_env(env_path(PROVIDER_STATE)).get('NOCHEH_MEMORY_TOKEN')!=(STATE/'internal_token').read_text().strip():
        raise ValueError('honcho_runtime_init_required')
    if not provider_ready():raise ValueError('provider_not_configured')
    sources()
    enable(PROVIDER_STATE,STATE)
    from tools.operations.installation.configuration import compose
    command,env=compose(PROVIDER_STATE)
    subprocess.run(command+['--profile','honcho','build','honcho-api','honcho-deriver'],cwd=ROOT,env=env,check=True)
    return operate(PROVIDER_STATE,'up')


def monthly(provider_state=PROVIDER_STATE):
    from tools.operations.archive.archive import API
    from services.honcho.meter import Ledger
    connection=API().call('/v1/memory/longterm')['connection']
    ledger=Ledger(state_for(provider_state)/'ledger/budget.sqlite')
    budget=ledger.report()
    if budget['mode']=='monthly':return
    # Memory that is on counts as accepted (ADR-0338).
    exhausted_preflight=(not connection['verified'] and not connection['attached'] and
                         budget['mode']=='pilot' and budget['reserved_usd']>=budget['limit_usd'])
    if not (connection['attached'] or exhausted_preflight):
        raise ValueError('honcho_monthly_requires_accepted_memory_or_exhausted_pilot_preflight')
    ledger.enable_monthly()
