"""Read-only owner monitoring. No source text, credentials or provider bodies."""
import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from tools.operations.installation.configuration import ROOT, load, compose
from tools.operations.provider import routes as provider_routes
from tools.operations.archive.archive import API
from tools.operations.installation.services import containers,describe,host_status


# Keys Nocheh generates for its own services. Provider keys are listed under Settings › Models.
INTERNAL_KEYS = (
    ('SERVICE_TOKEN', 'Nocheh services', 'Lets Nocheh’s own services, its Telegram and WhatsApp doors and the dashboard call each other; never given to the agent'),
    ('AGENT_KEY', 'Agent (Hermes)', 'Lets Nocheh and the agent call each other; reaches only the agent’s own routes'),
    ('NOCHEH_HERMES_SESSION_TOKEN', 'Hermes dashboard', 'Lets the dashboard open Hermes’s own pages'),
    ('INNGEST_EVENT_KEY', 'Background work (Inngest)', 'Sends new background work to Inngest'),
    ('INNGEST_SIGNING_KEY', 'Background work (Inngest)', 'Proves that a call from Inngest is genuine'),
    ('POSTGRES_PASSWORD', 'Database', 'Database administrator login, used for setup and backups'),
    ('INNGEST_POSTGRES_PASSWORD', 'Database', 'Inngest’s own database login'),
    ('NOCHEH_ARCHIVE_PASSWORD', 'Database', 'Login for the store of original messages'),
    ('NOCHEH_DERIVED_PASSWORD', 'Database', 'Login for the store of transcripts and assistant copies'),
    ('NOCHEH_CONTROL_PASSWORD', 'Database', 'Login for the store of settings, approvals and work'),
    ('NOCHEH_MEMORY_TOKEN', 'Long-term memory (Honcho)', 'Lets Honcho’s model calls pass Nocheh’s secret check'),
    ('NOCHEH_BOX_TOKEN', 'Sealed job box', 'Lets the launcher read a job’s chat copy and the live box list from the broker'),
    ('NOCHEH_MACHINE_TOKEN', 'Machine control', 'Lets Nocheh ask its machine service to run approved jobs on your machines'),
)


# The folders Nocheh's own code runs from in the dashboard's image (Dockerfile, management stage), and what in them is
# not Nocheh's own code.
CODE_FOLDERS = ('tools', 'services', 'deploy', 'dist', 'dashboard/dist')
NOT_CODE = ('node_modules', '__pycache__')


# The stores' memory steps (src/stores/note-sources.ts MemoryProblemKind) and the notice line each has of its own.
STORE_NOTE_KINDS = {'notes': 'note_labels', 'memory_read': 'forwards_read', 'source_tags': 'source_tags', 'note_refs': 'note_refs'}


def internal_keys(config):
    """Which internal key each service uses and whether it is set; never a value."""
    return [{'name': name, 'service': service, 'usage': usage, 'present': bool(config.get(name))}
            for name, service, usage in INTERNAL_KEYS]


def status(state):
    config=load(state)
    command,env=compose(state)
    def attempt(fn):
        try:return fn()
        except Exception:return {'unavailable':True}
    with ThreadPoolExecutor(max_workers=6) as executor:
        jobs={name:executor.submit(attempt,fn) for name,fn in {
            'archive':lambda:API().call('/v1/status',timeout=5), 'runtime':lambda:API().call('/v1/runtime',timeout=5),
            'containers':lambda:containers(command,env),'hosts':lambda:host_status(state),
            'application':lambda:API().call('/health',timeout=5),
            'workflows':lambda:API().call('/v1/workflows/health',timeout=5)}.items()}
        result={name:future.result() for name,future in jobs.items()}
    result['services']=describe(result['containers'],config,result['hosts']) if isinstance(result['containers'],list) else None
    result['routes']=attempt(lambda:routes(config))
    result['model_problems']=attempt(lambda:model_problems(state))
    result['reader_problems']=attempt(lambda:reader_problems(state))
    result['note_problems']=attempt(lambda:note_problems(state,archive=result['archive']))
    result['github']=attempt(lambda:github_flags(state))
    result['backups']=attempt(lambda:backup_health(state,config))
    result['machines']=attempt(lambda:machine_health())
    result['resources']=attempt(lambda:resource_health(state))
    result['unreadable_code']=attempt(lambda:unreadable_code())
    result['keys']=internal_keys(config)
    result['checked_at']=datetime.now(timezone.utc).isoformat()
    result['telegram_enabled']=config.get('TELEGRAM_ENABLED')=='true'
    # Preserve the last known fatal incident even after its replacement is healthy. nocheh-telegram
    # writes it before it exits for Compose to restart it.
    result['telegram_incident']=None
    try:
        data=json.loads((Path(state)/'telegram/telegram-incident.json').read_text())
        if data.get('state')=='failed':
            code=data.get('error_code')
            result['telegram_incident']={'at':data.get('recorded_at'),
                'error_code':code if code in ('telegram_network_error','telegram_polling_conflict','telegram_adapter_failed','invalid_token','missing_credentials') else 'telegram_adapter_failed'}
    except (OSError,ValueError,TypeError):pass
    result['whatsapp_enabled']=config.get('WHATSAPP_ENABLED')=='true'
    result['whatsapp_incident']=whatsapp_incident(state)
    return result


# The fatal errors nocheh-whatsapp records before it exits (src/whatsapp/main.ts); any other code reads as the generic one.
WHATSAPP_INCIDENTS=('whatsapp_adapter_failed',)


def whatsapp_incident(state):
    """The WhatsApp door's last fatal incident, kept after its replacement is healthy, as Telegram's is: when and a
    fixed code, never the door's own words."""
    try:
        data=json.loads((Path(state)/'whatsapp/whatsapp-incident.json').read_text())
        if not isinstance(data,dict) or data.get('state')!='failed':return None
        at=data.get('recorded_at')
        if not isinstance(at,str) or len(at)>40:return None
        code=data.get('error_code')
        return {'at':at,'error_code':code if code in WHATSAPP_INCIDENTS else 'whatsapp_adapter_failed'}
    except (OSError,ValueError,TypeError):return None


def github_flags(state):
    """Whether Nocheh's GitHub app is connected or GitHub refused it: the app's file only, never its key."""
    from tools.operations.connections import github
    return github.flags(state)


def machine_health():
    """Stopped machine jobs whose programs Nocheh could not end, over the last 7 days, as a count; nothing about the machines."""
    answer=API().call('/v1/machines',timeout=5)
    return {'cleanup_failed':answer['cleanup_failed']} if isinstance(answer,dict) and type(answer.get('cleanup_failed')) is int else {'unavailable':True}


def resource_health(state,meminfo='/proc/meminfo'):
    """The free disk space where Nocheh keeps its data and the machine's free memory, in bytes. A container reads its
    machine's memory from /proc/meminfo, and the data folder is the machine's own disk."""
    import shutil
    disk=shutil.disk_usage(state)
    fields={}
    for line in Path(meminfo).read_text().splitlines():
        name,_,value=line.partition(':')
        parts=value.split()
        if parts and parts[0].isdigit():fields[name]=int(parts[0])*1024
    return {'disk_total':disk.total,'disk_free':disk.free,'memory_total':fields['MemTotal'],
            'memory_available':fields['MemAvailable'],'swap_total':fields.get('SwapTotal',0),'swap_free':fields.get('SwapFree',0)}


def backup_health(state,config):
    """Backups and off-site copies that did not happen, as counts and codes; never a file name (ADR-0251)."""
    from tools.operations.installation.backup_schedule import health
    return health(state,config)


def routes(config):
    """Which provider and model each part uses; never a key."""
    known=provider_routes.providers(config)
    selected=[*provider_routes.routes(config).values(),provider_routes.embedding_route(config),provider_routes.transcription_route(config)]
    labels={**{part:label for part,(label,_,_) in provider_routes.PARTS.items()},'embedding':'Memory search','transcription':'Voice notes'}
    # Voice notes without their provider's key are archived only.
    ready=lambda route:route.configured and (route.part!='transcription' or bool(route.key))
    return [{'part':route.part,'label':labels[route.part],'provider':route.provider,
             'provider_name':known[route.provider]['name'] if route.configured else '',
             'model':route.model if route.configured else '','configured':ready(route)} for route in selected]


def unreadable_code(root=ROOT, shown=3):
    """Nocheh's own program files and folders this service can't read, such as files an image copied from a checkout
    written under a tight umask. An operation that imports one fails, and its page, such as Usage, shows only an error,
    so Health names them. Repository paths only, never data."""
    root = Path(root)
    found = []
    def refused(error):
        if isinstance(error, PermissionError): found.append(error.filename)
    for folder in CODE_FOLDERS:
        for directory, folders, files in os.walk(root / folder, onerror=refused):
            folders[:] = [name for name in folders if not name.startswith('.') and name not in NOT_CODE]
            for name in files:
                path = os.path.join(directory, name)
                if not os.path.islink(path) and not os.access(path, os.R_OK): found.append(path)
    paths = sorted(Path(path).relative_to(root).as_posix() for path in found)
    return {'count': len(paths), 'examples': paths[:shown]}


def model_problems(state, now=None):
    """Today's failed, refused and hidden model calls per part and model, with why they failed, from the usage tracker."""
    from tools.operations.provider import problems, usage
    day=(now or datetime.now(timezone.utc)).strftime('%Y-%m-%d')
    rows=(usage.hermes_rows(state,day) or [])+(usage.honcho_rows(state,day) or [])
    return [{'day':day,'part':row['part'],'label':usage.PARTS.get(row['part'],(row['part'],))[0],'provider':row['provider'],
             'model':row['model'],'calls':row['calls'],'runs':row['runs'],'failed':row['failed'],'stopped':row.get('stopped') or 0,'refused':row.get('refused') or 0,'hidden':row.get('hidden') or 0,
             'reasons':row.get('reasons') or {},'causes':row.get('causes') or {},'why':problems.why(row)}
            for row in rows if row['day']==day and (row['failed'] or row.get('hidden'))]


def reader_problems(state, now=None):
    """Today's files Hermes's readers could not read because a write found no room in its memory /tmp or was refused
    by its locked-down container (ADR-0251), per reader and why, with the reads that worked today."""
    from tools.operations.provider import problems, usage
    day=(now or datetime.now(timezone.utc)).strftime('%Y-%m-%d')
    return [{'day':day,'reader':row['reader'],'label':problems.READERS.get(row['reader'],(row['reader'],))[0],'failure':failure,
             'failed':row[failure],'ok':row['done']}
            for row in usage.reader_rows(state,day) or [] for failure in ('temp_full','read_only') if row[failure]]


def note_problems(state, now=None, archive=None):
    """Today's notes whose source Hermes could not record or look up, and turns that could not read long-term memory
    in full (ADR-0257), with the steps that worked today. The stores count the same steps where Hermes can't see
    them, labelling notes, recall's ask of the owner's forwards and files, and the source tags of search hits and opened
    originals and keeping a turn's note refs (ADR-0261), in /v1/status's memory_problems. Each side keeps lines of its
    own (`note_labels`, `forwards_read`, `source_tags` and `note_refs` for the stores'), so a step that works on one side never marks the other side's
    failure working again."""
    from tools.operations.provider import usage
    day=(now or datetime.now(timezone.utc)).strftime('%Y-%m-%d')
    hermes=list(usage.note_rows(state,day) or [])
    stores=archive.get('memory_problems') if isinstance(archive,dict) else None
    stores=[row for row in stores if isinstance(row,dict) and row.get('day')==day and row.get('kind') in STORE_NOTE_KINDS
            and type(row.get('done')) is int and type(row.get('failed')) is int] if isinstance(stores,list) else []
    found=[]
    for kind,steps in (('notes',[row for row in hermes if row['kind']!='memory_read']),('memory_read',[row for row in hermes if row['kind']=='memory_read']),
                       *((line,[row for row in stores if row['kind']==step]) for step,line in STORE_NOTE_KINDS.items())):
        failed=sum(row['failed'] for row in steps)
        if failed:found.append({'day':day,'kind':kind,'failed':failed,'ok':sum(row['done'] for row in steps)})
    return found
