"""Enumerated dashboard operations; filesystem destinations are generated locally."""
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path
from tools.operations.installation.configuration import ROOT


def identifier(value):
    if not isinstance(value,str) or not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',value): raise ValueError('invalid_operation_id')
    return value


def backups(state):
    root=state/'admin/backups';result=[]
    for path in sorted(root.glob('*'),reverse=True):
        try:
            identifier(path.name)
            if path.is_symlink():continue
            manifest=json.loads((path/'manifest.json').read_text())
            result.append({'id':path.name,'created_at':manifest['created_at'],'files':len(manifest['files'])})
        except (ValueError,KeyError,OSError):continue
    # Folder names are random job ids, so order by when each backup was made.
    return sorted(result,key=lambda row:row['created_at'],reverse=True)[:100]


def run(state,action,job,options=None):
    identifier(job);options=options or {};environment={**os.environ,'NOCHEH_STATE_DIR':str(state)}
    if action in ('export','portable-export'):
        from tools.operations.archive.archive import API,export_archive
        root=state/'admin/exports'/job;root.mkdir(parents=True,mode=0o700)
        if action=='portable-export':
            from tools.operations.archive.portable import export_all
            manifest=export_all(state,root/'archive')
        else:
            api=API();manifest=export_archive(api,root/'archive',source_only=api.storage_layout=='original-only-v1')
        temporary=root/'export.part'
        with zipfile.ZipFile(temporary,'x',compression=zipfile.ZIP_DEFLATED) as archive:
            for path in sorted((root/'archive').rglob('*')):
                if path.is_file():archive.write(path,path.relative_to(root/'archive'))
        temporary.chmod(0o600);temporary.rename(root/'export.zip')
        if action=='portable-export':return {'status':'exported','format':manifest['format'],'complete':manifest['complete'],
            'events':manifest['archive']['events'],'files':manifest['archive']['files'],'export_files':len(manifest['files']),
            'native_profiles':len(manifest['native_profiles']),'job':job}
        return {'status':'exported',**manifest,'job':job}
    if action in ('offsite','offsite-check'):
        from tools.operations.installation import offsite
        from tools.operations.installation.configuration import load
        return (offsite.send if action=='offsite' else offsite.check)(state,load(state))
    # The dashboard image has the tools but no bin/ launcher, so run the CLI module directly.
    args=[sys.executable,'-m','tools.cli.main']
    if action=='diagnose':args+=['diagnose']
    elif action=='backup':args+=['backup','--output',str(state/'admin/backups'/job)]
    elif action=='restart':
        from tools.operations.installation.operations import compose,environment as compose_env
        # Compose honors service stop grace periods and waits for readiness.
        services=['nocheh-app','nocheh-security','hermes','nocheh-telegram','nocheh-whatsapp']
        subprocess.run(compose(state)+['restart',*services],env=compose_env(state),check=True,capture_output=True)
        subprocess.run(compose(state)+['up','-d','--no-build','--wait','--wait-timeout','180',*services],env=compose_env(state),check=True,capture_output=True)
        return {'status':'restarted'}
    elif action=='restore':
        backup=identifier(options.get('backup'));port=options.get('port')
        if type(port) is not int or not 1024<=port<=65535:raise ValueError('invalid_restore_port')
        import socket
        with socket.socket() as sock:
            try:sock.bind(('127.0.0.1',port))
            except OSError:raise ValueError('restore_port_in_use') from None
        snapshot=state/'admin/backups'/backup
        if snapshot.is_symlink():raise ValueError('invalid_backup_path')
        args+=['restore',str(snapshot),'--state',str(state/'admin/restores'/job),'--project','nocheh-restore-'+job,'--port',str(port)]
    else:raise ValueError('operation_denied')
    process=subprocess.run(args,env=environment,cwd=ROOT,capture_output=True,text=True)
    if process.returncode:raise ValueError(failure(process.stdout))
    return json.loads(process.stdout)


def failure(output):
    """A backup's fixed failure code, such as backup_unsupported_link, for the dashboard to name; any other
    failure stays operation_failed, so the command's own output never reaches it."""
    try:code=json.loads((output or '').strip().splitlines()[-1]).get('error')
    except (ValueError,IndexError,AttributeError):code=None
    return code if isinstance(code,str) and re.fullmatch(r'backup_[a-z_]{1,40}',code) else 'operation_failed'
