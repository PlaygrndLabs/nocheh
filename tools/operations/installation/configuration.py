"""One editable .env for local Compose; credentials never appear in command arguments."""
from tools.paths import ROOT as REPO_ROOT
import json
import os
import re
import secrets
import subprocess
import sys
from pathlib import Path
from tools.operations.provider.embedding_config import DEFAULTS as EMBEDDING_DEFAULTS, embeddings
from tools.operations.provider.transcription_config import DEFAULTS as TRANSCRIPTION_DEFAULTS
from tools.operations.provider import routes as provider_routes
from tools.operations.installation import mini_app, workspaces
from services.off_record import DEFAULT_TAGS as OFF_RECORD_TAGS, tag_list

ROOT = REPO_ROOT
INSTALLATION_ROOT = Path(os.environ.get('NOCHEH_INSTALLATION_ROOT', ROOT)).resolve()
DEFAULT_STATE = INSTALLATION_ROOT / 'data/local'
# The dashboard and executor reach Docker through this socket, as a member of its group (ADR-0048).
DOCKER_SOCKET = Path('/var/run/docker.sock')
# The dashboard pages that may leave the menu (ADR-0397). The other pages always show: they hold what needs the owner.
MENU_PAGES = ('schedules', 'messages', 'members', 'memory', 'connections', 'keys', 'usage')
DEFAULTS = {
    'NOCHEH_CONFIG_VERSION': '1', 'NOCHEH_WORKSPACE': workspaces.DEFAULT, 'NOCHEH_PORT': '8780', 'NOCHEH_MODEL': 'claude-sonnet-5-5',
    'NOCHEH_GUARD_MODE': 'on', 'NOCHEH_OFF_RECORD_TAGS': ','.join(OFF_RECORD_TAGS), 'NOCHEH_SECURITY_RUNTIME': 'isolated', 'NOCHEH_MEMORY_CONTEXT': 'evidence',
    'TELEGRAM_ENABLED': 'false', 'TELEGRAM_BOT_TOKEN': '', 'TELEGRAM_OWNER_ID': '',
    'TELEGRAM_GROUP_REPLIES': 'addressed', 'TELEGRAM_BOT_NAMES': 'Nocheh,نوچه', 'TELEGRAM_TOPIC_MEMORY': 'group', 'TELEGRAM_TYPING': 'true', 'TELEGRAM_REACTIONS': 'true',
    'TELEGRAM_PROBLEM_NOTICES': 'false', 'NOCHEH_QUIET_HOURS': '', 'NOCHEH_DASHBOARD_URL': '',
    'WHATSAPP_ENABLED': 'false', 'WHATSAPP_OWNER_ID': '', 'WHATSAPP_TYPING': 'true', 'WHATSAPP_REACTIONS': 'true',
    'NOCHEH_MONTHLY_LIMIT_USD': '', 'NOCHEH_MENU_HIDDEN': '',
    'POSTGRES_PASSWORD': '', 'SERVICE_TOKEN': '',
    'NOCHEH_STORAGE_LAYOUT': 'original-only-v1',
    'NOCHEH_ARCHIVE_PASSWORD': '', 'NOCHEH_DERIVED_PASSWORD': '', 'NOCHEH_CONTROL_PASSWORD': '',
    'NOCHEH_WORKFLOW_UI_PORT': '8288',
    'NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS': '0', 'NOCHEH_HERMES_JOURNAL_RETENTION_DAYS': '0',
    'NOCHEH_BACKUP_SCHEDULE': 'daily', 'NOCHEH_BACKUP_TIME': '04:00', 'NOCHEH_BACKUP_KEEP': '7',
    'NOCHEH_OFFSITE': 'off', 'NOCHEH_OFFSITE_PROVIDER': 'cloudflare', 'NOCHEH_OFFSITE_ENDPOINT': '', 'NOCHEH_OFFSITE_BUCKET': '', 'NOCHEH_OFFSITE_REGION': 'auto',
    'NOCHEH_OFFSITE_ACCESS_KEY_ID': '', 'NOCHEH_OFFSITE_SECRET_ACCESS_KEY': '', 'NOCHEH_OFFSITE_PASSPHRASE': '', 'NOCHEH_OFFSITE_KEEP': '14',
    'NOCHEH_LOG_MAX_SIZE': '10m', 'NOCHEH_LOG_MAX_FILES': '3',
    'NOCHEH_PARALLEL_REPLIES': '3', 'NOCHEH_PARALLEL_RUNS': '4', 'NOCHEH_PARALLEL_GUARD_CHECKS': '3',
    'NOCHEH_HONCHO_ENABLED': 'true', 'NOCHEH_MEMORY_RETIRE_OLD_FACTS': 'false',
    'NOCHEH_MINI_APP_URL': '', 'CLOUDFLARE_TUNNEL_TOKEN': '',
    'NOCHEH_DASHBOARD_OUTSIDE_URL': '', 'NOCHEH_ACCESS_TEAM': '', 'NOCHEH_ACCESS_AUD': '',
    'INNGEST_EVENT_KEY': '', 'INNGEST_SIGNING_KEY': '', 'INNGEST_POSTGRES_PASSWORD': '',
    **EMBEDDING_DEFAULTS,
    **TRANSCRIPTION_DEFAULTS,
    **provider_routes.DEFAULTS,
}


def env_path(state):
    state = Path(state).resolve()
    return INSTALLATION_ROOT / '.env' if state == DEFAULT_STATE else state / '.env'


def owns_project(state):
    """Whether this state may act on Compose containers: the installation's own
    state, or another state that names its own project. Any other state would
    fall back to the Compose file's `nocheh` project and act on its containers."""
    return Path(state).resolve() == DEFAULT_STATE or bool(read_env(env_path(state)).get('COMPOSE_PROJECT_NAME'))


def honcho_volumes(project):
    """The Honcho volume names for `project`; for `nocheh` they equal docker-compose.yml's defaults."""
    return {'NOCHEH_HONCHO_DATABASE_VOLUME': project + '_honcho_database',
            'NOCHEH_HONCHO_REDIS_VOLUME': project + '_honcho_redis'}


def development_source():
    """Where the dashboard container sees the `make dev` source checkout it runs from, if any."""
    source=os.environ.get('NOCHEH_DEV_COMPOSE_DIR','')
    if not source or os.environ.get('NOCHEH_CONTAINER')!='1': return None
    source=Path(source)
    if not source.is_absolute() or not (source/'docker-compose.dev.yml').is_file():
        raise ValueError('development_source_unavailable')
    return source


def running_development_source(state, project=None):
    """On the host: the source checkout of a running `make dev` stack on this
    installation, if any. Recreating its services from docker-compose.yml alone
    would replace the watched source with the old code baked into the images."""
    if os.environ.get('NOCHEH_CONTAINER')=='1' or project or Path(state).resolve()!=DEFAULT_STATE: return None
    def docker(*arguments):
        try: result=subprocess.run(['docker',*arguments],capture_output=True,text=True,timeout=30)
        except (OSError,subprocess.TimeoutExpired): return None
        return result.stdout if result.returncode==0 else None
    values=load(state)
    own=values.get('COMPOSE_PROJECT_NAME') or workspaces.project(workspaces.name_of(values))
    running=(docker('ps','-q','--filter','label=com.docker.compose.project='+own,
                    '--filter','label=com.docker.compose.project.working_dir='+str(INSTALLATION_ROOT),
                    '--filter','label=com.nocheh.runtime-mode=source-watched') or '').split()
    if not running: return None
    # The host path of the watched source mount, not the Compose files label: an
    # apply from the dashboard container labels services with its own /dev-source path.
    mounts={line.strip() for line in (docker('inspect','--format',
             '{{range .Mounts}}{{if eq .Destination "/app/src"}}{{.Source}}{{end}}{{end}}',*running) or '').splitlines()}
    mount=Path(next(iter(mounts))) if len(mounts)==1 else None
    source=mount.parent if mount and mount.is_absolute() and mount.name=='src' else None
    # Refuse rather than guess when the running stack's checkout is not found on this host.
    if not source or not all((source/name).is_file() for name in ('docker-compose.yml','docker-compose.dev.yml')):
        raise ValueError('development_source_unavailable')
    return source


def compose_command(state, project=None, development=True):
    """`development=False` keeps the installed services even while `make dev` runs, as image builds need."""
    command=['docker','compose','--env-file',str(env_path(state)),'-f',str(INSTALLATION_ROOT/'docker-compose.yml')]
    source=development_source() or (running_development_source(state,project) if development else None)
    if source:
        # Apply inside or beside `make dev` keeps the source-watched services and their images,
        # exactly as make dev started them, instead of the installed images.
        command=['docker','compose','--env-file',str(env_path(state)),'--project-directory',str(INSTALLATION_ROOT),
                 '-f',str(source/'docker-compose.yml'),'-f',str(source/'docker-compose.dev.yml')]
    layout=read_env(env_path(state)).get('NOCHEH_STORAGE_LAYOUT','original-only-v1')
    if layout != 'original-only-v1':raise ValueError('Invalid NOCHEH_STORAGE_LAYOUT')
    if project:command+=['-p',project]
    return command


def compose(state):
    """Compose command and environment for this state's project."""
    return compose_command(state), compose_environment(state)


def archive_url(state):
    return 'http://nocheh-app:8780' if os.environ.get('NOCHEH_CONTAINER')=='1' else 'http://127.0.0.1:'+load(state)['NOCHEH_PORT']


def native_endpoint(state):
    return ('hermes',8785) if os.environ.get('NOCHEH_CONTAINER')=='1' else ('127.0.0.1',int(os.environ.get('NOCHEH_NATIVE_ADMIN_PORT') or native_admin_port(state)))


def read_env(path):
    """Read literal, single-line dotenv settings; never execute or expand a value."""
    result = {}
    if not Path(path).exists(): return result
    for number, line in enumerate(Path(path).read_text().splitlines(), 1):
        line = line.strip()
        if not line or line.startswith('#'): continue
        match = re.fullmatch(r'(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*)', line)
        if not match: raise ValueError(f'Invalid environment setting on line {number}')
        key, value = match.groups()
        if value.startswith("'"):
            match = re.fullmatch(r"'((?:\\'|[^'])*)'\s*(?:#.*)?", value)
            if not match: raise ValueError(f'Invalid quoted setting on line {number}')
            value = match[1].replace("\\'", "'")
        elif value.startswith('"'):
            try:
                value, end = json.JSONDecoder().raw_decode(value)
                suffix = match[2][end:].strip()
                if suffix and not suffix.startswith('#'): raise ValueError()
            except ValueError: raise ValueError(f'Invalid quoted setting on line {number}') from None
        else: value = re.split(r'\s+#', value, maxsplit=1)[0].rstrip()
        if '\n' in value or '\r' in value or '\0' in value: raise ValueError(f'Multiline setting on line {number} is unsupported')
        if key in result: raise ValueError(f'Duplicate environment setting: {key}')
        result[key] = value
    return result


def write_env(path, values):
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    lines = ['# Nocheh: edit this file, then run ./bin/nocheh up.',
             '# Single quotes preserve literal values, including dollar signs.', '']
    for key, value in values.items():
        if not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', key) or any(c in value for c in '\r\n\0'):
            raise ValueError('Invalid environment setting')
        lines.append(key + "='" + value.replace("'", "\\'") + "'")
    temporary = path.with_name(path.name + '.tmp')
    with temporary.open('w') as file:
        temporary.chmod(0o600); file.write('\n'.join(lines) + '\n'); file.flush(); os.fsync(file.fileno())
    temporary.replace(path)
    descriptor = os.open(path.parent, os.O_RDONLY)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)


def load(state):
    values = read_env(env_path(state))
    if values.get('NOCHEH_CONFIG_VERSION') != '1': raise ValueError('Run ./bin/nocheh init to prepare the active .env')
    if 'OPENAI_API_KEY' not in values and 'NOCHEH_EMBEDDING_API_KEY' in values:values['OPENAI_API_KEY']=values['NOCHEH_EMBEDDING_API_KEY']
    values={**DEFAULTS,**values}
    values.pop('NOCHEH_WORKFLOWS_ENABLED',None)  # Retired migration setting.
    values.pop('NOCHEH_BACKUP_TIME_ZONE',None)  # Retired: backups follow the owner's time zone (Settings › General).
    if values.get('NOCHEH_GUARD_MODE')=='auto': values['NOCHEH_GUARD_MODE']='on'
    return values


def validate_backups(values):
    if values.get('NOCHEH_BACKUP_SCHEDULE','daily') not in ('daily','off'):raise ValueError('NOCHEH_BACKUP_SCHEDULE must be daily or off')
    if not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d',str(values.get('NOCHEH_BACKUP_TIME','04:00'))):raise ValueError('NOCHEH_BACKUP_TIME must be a time such as 04:00')
    keep=str(values.get('NOCHEH_BACKUP_KEEP','7'))
    if not re.fullmatch(r'[1-9]\d{0,2}',keep) or int(keep)>365:raise ValueError('NOCHEH_BACKUP_KEEP must be 1-365')


# The owner's own WhatsApp number as WhatsApp's door writes a person: `pn:` and the number's digits with its country
# code (src/chat-app-ids.ts).
WHATSAPP_OWNER = re.compile(r'pn:[1-9][0-9]{4,19}')


def whatsapp_number(value):
    """The owner's WhatsApp number as saved, `pn:<digits>`, from what they typed: +44 7700 900123, 0044…, digits or
    pn:… Spaces, dashes, dots and brackets are dropped. Anything else is left as typed, so validate() refuses it and
    nothing is guessed."""
    if not isinstance(value, str): return value
    text = value.strip()
    if not text or WHATSAPP_OWNER.fullmatch(text): return text
    # Digits typed on another keyboard (Persian ۰۹, Arabic-Indic ٠٩) count as the same digits; the saved value is ASCII.
    digits = ''.join(str(int(char)) if char.isdecimal() else char for char in re.sub(r'[\s().\-]', '', text))
    digits = digits.removeprefix('pn:')
    digits = digits[1:] if digits.startswith('+') else digits[2:] if digits.startswith('00') else digits
    return 'pn:' + digits if re.fullmatch(r'[1-9][0-9]{4,19}', digits) else value


def off_record_tags(value):
    """The off-the-record tags as saved, comma-separated without their # (ADR-0455), from what the owner typed: #OTR, credential.
    A list with something that is no hashtag is left as typed, so validate() refuses it and nothing is guessed."""
    try: return ','.join(tag_list(value))
    except ValueError: return value


def validate(values):
    embeddings(values)
    workspaces.check_name(workspaces.name_of(values))
    layout=values.get('NOCHEH_STORAGE_LAYOUT','original-only-v1')
    if layout != 'original-only-v1':raise ValueError('Invalid NOCHEH_STORAGE_LAYOUT')
    storage=[values.get('NOCHEH_'+name+'_PASSWORD','') for name in ('ARCHIVE','DERIVED','CONTROL')]
    if any(value and not re.fullmatch('[a-f0-9]{64}',value) for value in storage):raise ValueError('Invalid storage credential')
    if layout=='original-only-v1' and (not all(storage) or len(set(storage+[values.get('POSTGRES_PASSWORD'),values.get('INNGEST_POSTGRES_PASSWORD')]))!=5):raise ValueError('Separate storage credentials required')
    if values.get('NOCHEH_HONCHO_ENABLED','false') not in ('true','false'):raise ValueError('Invalid NOCHEH_HONCHO_ENABLED')
    if values.get('NOCHEH_MEMORY_RETIRE_OLD_FACTS','false') not in ('true','false'):raise ValueError('NOCHEH_MEMORY_RETIRE_OLD_FACTS must be true or false')
    if not str(values.get('NOCHEH_WORKFLOW_UI_PORT','8288')).isdigit() or not 1024<=int(values.get('NOCHEH_WORKFLOW_UI_PORT','8288'))<=65535:raise ValueError('Invalid NOCHEH_WORKFLOW_UI_PORT')
    retention=str(values.get('NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS','0'))
    if not re.fullmatch(r'\d{1,4}',retention) or int(retention)>3650:raise ValueError('NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS must be 0 (off) or 1-3650 days')
    journals=str(values.get('NOCHEH_HERMES_JOURNAL_RETENTION_DAYS','0'))
    if not re.fullmatch(r'\d{1,4}',journals) or int(journals)>3650:raise ValueError('NOCHEH_HERMES_JOURNAL_RETENTION_DAYS must be 0 (off) or 1-3650 days')
    validate_backups(values)
    from tools.operations.installation.offsite import validate as validate_offsite
    validate_offsite(values)
    if not re.fullmatch(r'[1-9]\d{0,4}[kmg]',str(values.get('NOCHEH_LOG_MAX_SIZE','10m'))):raise ValueError('NOCHEH_LOG_MAX_SIZE must be a size such as 10m')
    if not re.fullmatch(r'[1-9]\d{0,2}',str(values.get('NOCHEH_LOG_MAX_FILES','3'))):raise ValueError('NOCHEH_LOG_MAX_FILES must be 1-999')
    runs,replies=str(values.get('NOCHEH_PARALLEL_RUNS','4')),str(values.get('NOCHEH_PARALLEL_REPLIES','3'))
    if not re.fullmatch(r'[1-8]',runs):raise ValueError('NOCHEH_PARALLEL_RUNS must be 1-8')
    if not re.fullmatch(r'[1-8]',replies) or int(replies)>int(runs):raise ValueError('NOCHEH_PARALLEL_REPLIES must be 1 to NOCHEH_PARALLEL_RUNS')
    if not re.fullmatch(r'[1-4]',str(values.get('NOCHEH_PARALLEL_GUARD_CHECKS','3'))):raise ValueError('NOCHEH_PARALLEL_GUARD_CHECKS must be 1-4')
    for name in ('INNGEST_EVENT_KEY','INNGEST_SIGNING_KEY','INNGEST_POSTGRES_PASSWORD'):
        if values.get(name) and not re.fullmatch('[a-f0-9]{64}',values[name]):raise ValueError('Invalid '+name)
        if not values.get(name):raise ValueError('Missing '+name)
    if values.get('NOCHEH_SECURITY_RUNTIME','legacy') not in ('legacy','isolated'):raise ValueError('NOCHEH_SECURITY_RUNTIME must be legacy or isolated')
    if values.get('NOCHEH_MEMORY_CONTEXT','legacy') not in ('legacy','evidence'):raise ValueError('NOCHEH_MEMORY_CONTEXT must be legacy or evidence')
    if values['TELEGRAM_ENABLED'] not in ('true', 'false'): raise ValueError('TELEGRAM_ENABLED must be true or false')
    owner = values['TELEGRAM_OWNER_ID']
    if owner and not re.fullmatch(r'[1-9]\d{0,18}', owner): raise ValueError('TELEGRAM_OWNER_ID must be a numeric user ID')
    if values.get('TELEGRAM_GROUP_REPLIES','addressed') not in ('addressed','all'):raise ValueError('TELEGRAM_GROUP_REPLIES must be addressed or all')
    if values.get('TELEGRAM_TOPIC_MEMORY','group') not in ('group','topic'):raise ValueError('TELEGRAM_TOPIC_MEMORY must be group or topic')
    if values.get('TELEGRAM_TYPING','true') not in ('true','false'):raise ValueError('TELEGRAM_TYPING must be true or false')
    if values.get('TELEGRAM_REACTIONS','true') not in ('true','false'):raise ValueError('TELEGRAM_REACTIONS must be true or false')
    if values.get('TELEGRAM_PROBLEM_NOTICES','false') not in ('true','false'):raise ValueError('TELEGRAM_PROBLEM_NOTICES must be true or false')
    # Quiet hours: a start and an end in each person's own time zone, such as 23:00-07:00; empty is off.
    quiet=str(values.get('NOCHEH_QUIET_HOURS',''))
    if quiet and not (re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d',quiet) and quiet[:5]!=quiet[6:]):
        raise ValueError('NOCHEH_QUIET_HOURS must be a start and an end such as 23:00-07:00, or empty')
    # One monthly dollar limit over every model call (ADR-0298); empty is off.
    if not re.fullmatch(r'(?:[1-9]\d{0,4}|100000)?',str(values.get('NOCHEH_MONTHLY_LIMIT_USD',''))):
        raise ValueError('NOCHEH_MONTHLY_LIMIT_USD must be whole dollars from 1 to 100000, or empty')
    # Dashboard pages the owner took out of the menu (ADR-0397): names from MENU_PAGES, each once; empty shows them all.
    hidden=[name for name in str(values.get('NOCHEH_MENU_HIDDEN','')).split(',') if name]
    if set(hidden)-set(MENU_PAGES) or len(set(hidden))!=len(hidden) or ','.join(hidden)!=str(values.get('NOCHEH_MENU_HIDDEN','')):
        raise ValueError('NOCHEH_MENU_HIDDEN must name pages from '+', '.join(MENU_PAGES)+', each once and separated by commas, or be empty')
    if values.get('NOCHEH_DASHBOARD_URL') and not re.fullmatch(r'https?://[^\s/?#]+(?:/[^\s?#]*)?',values['NOCHEH_DASHBOARD_URL'][:300]):
        raise ValueError('NOCHEH_DASHBOARD_URL must be an http or https address such as https://nocheh.example.com')
    names=[name.strip() for name in str(values.get('TELEGRAM_BOT_NAMES','')).split(',') if name.strip()]
    if len(names)>10 or any(len(name)>32 for name in names):raise ValueError('TELEGRAM_BOT_NAMES must be up to 10 comma-separated names of up to 32 characters')
    # The owner's tags that keep a message off the record (ADR-0455); empty is none.
    try: tag_list(str(values.get('NOCHEH_OFF_RECORD_TAGS','')))
    except ValueError: raise ValueError('NOCHEH_OFF_RECORD_TAGS must be up to 20 comma-separated hashtags of letters, digits and underscores, each with a letter and up to 32 characters, or empty') from None
    if values['TELEGRAM_ENABLED'] == 'true' and (not owner or not values['TELEGRAM_BOT_TOKEN']): raise ValueError('Enabling Telegram requires TELEGRAM_OWNER_ID and TELEGRAM_BOT_TOKEN')
    if values.get('WHATSAPP_ENABLED','false') not in ('true','false'):raise ValueError('WHATSAPP_ENABLED must be true or false')
    if values.get('WHATSAPP_OWNER_ID') and not WHATSAPP_OWNER.fullmatch(values['WHATSAPP_OWNER_ID']):
        raise ValueError('WHATSAPP_OWNER_ID must be your own WhatsApp number with its country code, such as +15550000001')
    # As with Telegram: a door with no owner would only turn the owner away as a stranger.
    if values.get('WHATSAPP_ENABLED') == 'true' and not values.get('WHATSAPP_OWNER_ID'): raise ValueError('Enabling WhatsApp requires WHATSAPP_OWNER_ID, your own WhatsApp number')
    # The owner's private chat starts on Telegram, and its WhatsApp door is added to it (ADR-0331, ADR-0333).
    if values.get('WHATSAPP_ENABLED') == 'true' and values['TELEGRAM_ENABLED'] != 'true': raise ValueError('Enabling WhatsApp requires Telegram on first: your private chat with Nocheh starts there')
    if values.get('WHATSAPP_TYPING','true') not in ('true','false'):raise ValueError('WHATSAPP_TYPING must be true or false')
    if values.get('WHATSAPP_REACTIONS','true') not in ('true','false'):raise ValueError('WHATSAPP_REACTIONS must be true or false')
    mini_app.validate(values)
    if values['NOCHEH_GUARD_MODE'] not in ('off', 'on'): raise ValueError('NOCHEH_GUARD_MODE must be off or on')
    if not values['NOCHEH_MODEL'].strip(): raise ValueError('NOCHEH_MODEL is required')
    provider_routes.validate(values)
    if not values['NOCHEH_PORT'].isdigit() or not 1024 <= int(values['NOCHEH_PORT']) <= 65535: raise ValueError('Invalid NOCHEH_PORT')
    for name in ('POSTGRES_PASSWORD', 'SERVICE_TOKEN'):
        if len(values[name]) < 24: raise ValueError(f'{name} must contain at least 24 characters')
    # Only the broker and the launcher hold the sealed job box token, so it is never the shared one.
    # It is no setting: initialize() and make dev fill it when empty, and Settings never shows or edits it.
    box=values.get('NOCHEH_BOX_TOKEN')
    if box and (len(box)<32 or box==values['SERVICE_TOKEN']):raise ValueError('NOCHEH_BOX_TOKEN must contain at least 32 characters and differ from SERVICE_TOKEN')
    # Only the app and nocheh-machines hold the machine token; like the box token it is generated, never a setting.
    machine=values.get('NOCHEH_MACHINE_TOKEN')
    if machine and (len(machine)<32 or machine in (values['SERVICE_TOKEN'],box)):
        raise ValueError('NOCHEH_MACHINE_TOKEN must contain at least 32 characters and differ from SERVICE_TOKEN and NOCHEH_BOX_TOKEN')
    # The agent login (Nocheh and Hermes, both ways) and Hermes's dashboard session token (ADR-0295). Empty passes, so an
    # older .env still loads before init, up or make dev fills them; Compose and the services refuse to run without them.
    keys={name:values.get(name) or '' for name in KEYS}
    for name in ('AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN','NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN'):
        value=keys[name]
        if value and (len(value)<32 or value in {v for k,v in keys.items() if k!=name}):
            raise ValueError(f'{name} must contain at least 32 characters and differ from every other Nocheh key')
    # Every job that may run at once (two) must be able to have its box.
    if not re.fullmatch(r'[2-8]',str(values.get('NOCHEH_BOX_LIMIT','2'))):raise ValueError('NOCHEH_BOX_LIMIT must be 2-8')


GENERATED = ('POSTGRES_PASSWORD','SERVICE_TOKEN','NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN','INNGEST_EVENT_KEY','INNGEST_SIGNING_KEY','INNGEST_POSTGRES_PASSWORD','NOCHEH_ARCHIVE_PASSWORD','NOCHEH_DERIVED_PASSWORD','NOCHEH_CONTROL_PASSWORD',
             'AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN','NOCHEH_VAULT_KEY')
# NOCHEH_VAULT_KEY names and seals the secrets the check hides (ADR-0518): it is never rotated, since a new one could
# open no secret kept before and would name each one anew.
# The bearer and signing keys; no two may be equal (ADR-0295).
KEYS = ('SERVICE_TOKEN','AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN','NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN')
# What rotate-keys renews, and what a cutover makes anew.
ROTATED = ('SERVICE_TOKEN','AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN')
# Left by a key change: the dashboard and executor keep keys they read once, so the next up or rotate-keys restarts them.
RESTART_MARKER = 'admin/restart-cached'


def generate(values, names=GENERATED):
    """Fills each missing internal credential; `make dev`, which never runs initialize(), fills only the box and machine tokens."""
    for name in names:
        if not values.get(name): values[name] = secrets.token_hex(32)
    return values


def cut_over(values):
    """Once, on the first run without an agent login: Hermes knew SERVICE_TOKEN until then, so it is made anew with the
    agent login and the session token (ADR-0295). True when an existing key was dropped; a fresh .env has none."""
    if values.get('AGENT_KEY'): return False
    had = bool(values.get('SERVICE_TOKEN'))
    values['SERVICE_TOKEN'] = ''
    return had


def mark_restart(state):
    (Path(state) / 'admin').mkdir(exist_ok=True, mode=0o700)
    marker = Path(state) / RESTART_MARKER
    marker.touch(mode=0o600); marker.chmod(0o600)


def github_folders(state):
    """The GitHub copies folder (ADR-0209), one level at a time: mkdir(parents=True) would give `github` the default mode."""
    (Path(state) / 'github').mkdir(exist_ok=True, mode=0o700)
    (Path(state) / 'github/copies').mkdir(exist_ok=True, mode=0o700)


def machine_folder(state):
    """The machines' keys, mounted only into nocheh-machines; made here so Docker never makes it as root. Never backed up."""
    (Path(state) / 'machines').mkdir(exist_ok=True, mode=0o700)


# The state folders services mount, each made one level at a time: mkdir(parents=True) would give a parent, such as
# admin/dashboard with the dashboard's token, the default mode. Hermes mounts only spool/agent-turns and
# admin/dashboard/home (ADR-0251); the launcher reads hermes/profiles, so it is made here too, before Hermes makes it.
RUNTIME_FOLDERS = ('files', 'spool', 'spool/agent-turns', 'hermes', 'hermes/profiles', 'telegram', 'whatsapp', 'reports',
                   'admin', 'admin/dashboard', 'admin/dashboard/home')


def docker_group(values):
    """Saves this machine's Docker socket group as NOCHEH_DOCKER_GID. On Linux the socket belongs to the docker group, not
    root, and each init or up follows it, also after Docker is reinstalled. On macOS the socket the containers see lives in
    Docker Desktop's or OrbStack's VM and stays root's, whatever the host file shows, so the line goes and Compose's
    default 0 applies, also in a .env made on Linux. A run inside a container, such as a dashboard backup, cannot tell the
    host's system and keeps the saved line."""
    if os.environ.get('NOCHEH_CONTAINER') == '1': return values
    if not sys.platform.startswith('linux'):
        values.pop('NOCHEH_DOCKER_GID', None); return values
    try: values['NOCHEH_DOCKER_GID'] = str(DOCKER_SOCKET.stat().st_gid)
    except OSError: pass
    return values


def foreign_folders(state):
    """The mounted folders that are not this user's, such as one Docker made as root on Linux before setup made it.
    The services run as this user and cannot write there. Linux only: Docker Desktop and OrbStack show such a folder
    as this user's. Empty for a run as root."""
    if not sys.platform.startswith('linux') or os.getuid() == 0: return []
    folders = (*RUNTIME_FOLDERS, 'github', 'github/copies', 'machines', 'workflows/redis')
    return [Path(state) / name for name in folders
            if (Path(state) / name).is_dir() and (Path(state) / name).stat().st_uid != os.getuid()]


def runtime_folders(state):
    """The folders the services mount, at 0700, so Docker never makes one as root. A folder that exists keeps its mode."""
    state = Path(state)
    state.mkdir(parents=True, exist_ok=True)
    for name in RUNTIME_FOLDERS:
        (state / name).mkdir(exist_ok=True, mode=0o700)


def initialize(state, workspace=None):
    """`workspace` names a new workspace (ADR-0245). A folder keeps its name: one with settings and no name is `personal`."""
    state = Path(state).resolve()
    path = env_path(state); existing = read_env(path)
    if workspace is not None:
        workspaces.check_new_name(workspace)
        current = existing.get('NOCHEH_WORKSPACE') or (workspaces.DEFAULT if existing else None)
        if current and current != workspace:
            raise workspaces.WorkspaceError(f'This folder is already the workspace {current}. '
                                            f'Rename it with ./bin/nocheh workspace rename {workspace}, or make another one with '
                                            f'./bin/nocheh workspace new {workspace}.')
    runtime_folders(state); github_folders(state); machine_folder(state)
    try: before = load(state) if existing else None
    except ValueError: before = None
    values = dict(DEFAULTS)
    values.update(existing)
    if workspace: values['NOCHEH_WORKSPACE'] = workspace
    elif (state == DEFAULT_STATE and (main := workspaces.main_checkout(INSTALLATION_ROOT))
          and (checkout := workspaces.settings_of(main)) and workspaces.name_of(checkout) != workspaces.name_of(values)):
        # A session worktree belongs to the workspace of the checkout it was made from, also after a rename.
        values['NOCHEH_WORKSPACE'] = workspaces.name_of(checkout)
        names = workspaces.identity(values)
        values.update({key: names[key] for key in workspaces.DERIVED if values.get(key)})
    if workspaces.name_of(values) != workspaces.DEFAULT:
        # Saved too, so a plain `docker compose` in this folder reaches this workspace, never `nocheh` (ADR-0245).
        identity = workspaces.identity(values)
        for key in ('COMPOSE_PROJECT_NAME', 'NOCHEH_IMAGES'):
            if not values.get(key): values[key] = identity[key]
    values.pop('NOCHEH_WORKFLOWS_ENABLED',None)
    values.pop('NOCHEH_BACKUP_TIME_ZONE',None)
    if 'OPENAI_API_KEY' not in existing and 'NOCHEH_EMBEDDING_API_KEY' in existing:values['OPENAI_API_KEY']=existing['NOCHEH_EMBEDDING_API_KEY']
    if values.get('NOCHEH_GUARD_MODE')=='auto': values['NOCHEH_GUARD_MODE']='on'
    values.setdefault('NOCHEH_UID', str(os.getuid())); values.setdefault('NOCHEH_GID', str(os.getgid()))
    docker_group(values)
    changed = cut_over(values)
    generate(values)
    if values['NOCHEH_HONCHO_ENABLED']=='true' and owns_project(state):
        # `make dev` reads Honcho's volumes from .env, so setup saves the ones Compose uses. Honcho's
        # folder stays unsaved and follows the checkout. A state without its own project gets no
        # names: it must never name the installation's volumes.
        volumes=honcho_volumes(values.get('COMPOSE_PROJECT_NAME') or workspaces.project(workspaces.name_of(values)))
        values.update({key:name for key,name in volumes.items() if not values.get(key)})
    validate(values)
    (state/'workflows/redis').mkdir(parents=True,exist_ok=True,mode=0o700)
    if values != existing: write_env(path, values)
    path.chmod(0o600)
    if changed:
        mark_restart(state)
        from tools.operations.installation.settings import carry_applied, carry_keys
        carry_keys(state, values)
        if before is not None: carry_applied(state, before)
    if values['NOCHEH_HONCHO_ENABLED']=='true':
        from tools.operations.memory.honcho_setup import initialize as initialize_honcho, runtime_init
        initialize_honcho(state)
        runtime_init(state)
        values=load(state)
    return values


def native_admin_port(state):
    return workspaces.ports(load(state))['admin']


def compose_environment(state):
    # Explicit settings win over stale shell exports. Only Compose's selected
    # variables enter service containers; the full host environment is not passed.
    values = load(state)
    result = dict(os.environ); result.update(values)
    # The workspace's names follow from its name (ADR-0245); a restore or a test names its own project and networks.
    project = values.get('COMPOSE_PROJECT_NAME')
    if not project and Path(state).resolve() != DEFAULT_STATE:
        # A rehearsal state may still name its project in the shell, as before workspaces.
        project = os.environ.get('COMPOSE_PROJECT_NAME')
    project = project or workspaces.project(workspaces.name_of(values))
    result['COMPOSE_PROJECT_NAME'] = project
    result['NOCHEH_AGENT_NETWORK'] = values.get('NOCHEH_AGENT_NETWORK') or project + '-agent'
    result['NOCHEH_MEMORY_NETWORK'] = values.get('NOCHEH_MEMORY_NETWORK') or project + '-memory'
    own = Path(state).resolve() == DEFAULT_STATE
    if own or values.get('NOCHEH_IMAGES'): source = values
    else:
        # A rehearsal state runs its checkout's workspace images, never personal's by default. The dashboard
        # container can't see a session worktree's main checkout, so it keeps the images it was started with.
        started = os.environ.get('NOCHEH_IMAGES') if os.environ.get('NOCHEH_CONTAINER') == '1' else None
        source = workspaces.checkout_settings(INSTALLATION_ROOT) or ({'NOCHEH_IMAGES': started} if started else values)
    result['NOCHEH_IMAGES'] = workspaces.images(source)
    ports = workspaces.ports(values)
    result['NOCHEH_NATIVE_ADMIN_PORT'] = str(ports['admin'])
    result['NOCHEH_DASHBOARD_PORT'] = str(ports['dashboard'])
    result['NOCHEH_VIEWER_PORT'] = str(ports['viewer'])
    result['NOCHEH_STATE_DIR'] = str(Path(state).resolve())
    result['NOCHEH_INSTALLATION_ROOT'] = str(INSTALLATION_ROOT)
    # Profiles are explicit per installation; a stale shell cannot activate workflows.
    profiles=[v for v in result.get('COMPOSE_PROFILES','').split(',') if v and v not in ('workflows','honcho','honcho-tools','miniapp')]
    if result.get('NOCHEH_HONCHO_ENABLED')=='true' and not (Path(state)/'spool/.restore-inactive').exists():profiles.append('honcho')
    # The Telegram mini app and its tunnel run only once both are set up.
    if mini_app.enabled(load(state)):profiles.append('miniapp')
    result.update(mini_app.environment(result))
    result['NOCHEH_HONCHO_STATE_DIR']=load(state).get('NOCHEH_HONCHO_STATE_DIR') or str(Path(state).resolve()/'honcho')
    result['COMPOSE_PROFILES']=','.join(profiles)
    result.update(provider_routes.environment({**DEFAULTS,**load(state)}))
    source=running_development_source(state)
    if source:
        # The dashboard container gets these from docker-compose.dev.yml itself.
        from tools.development.live_dev import overlay_environment
        result.update(overlay_environment(source, project))
    return result
