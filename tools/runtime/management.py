"""One bounded JSON operation per process; called by the local TypeScript API."""
import json
import os
import sys
from pathlib import Path
from tools.operations.installation.configuration import ROOT, load


def api_call(path,body,unavailable):
    """Call the storage API and pass its plain error code on, so the dashboard can name the problem."""
    from tools.operations.archive.archive import API, error_code
    from urllib.error import HTTPError
    try:return API().call(path,body)
    except HTTPError as error:raise ValueError(error_code(error,unavailable)) from None


def dispatch(body):
    state = Path(os.environ.get('NOCHEH_STATE_DIR', ROOT / 'data/local')).resolve()
    operation = body['operation']
    if operation=='knowledge.api':
        from tools.operations.archive.knowledge import allowed_path
        if not allowed_path(body['path']):raise ValueError('knowledge_route_denied')
        return api_call(body['path'],body.get('body'),'knowledge_operation_unavailable')
    if operation=='archive.connection':
        config=load(state)
        from tools.operations.installation.configuration import archive_url
        from urllib.parse import urlsplit
        endpoint=urlsplit(archive_url(state))
        return {'host':endpoint.hostname,'port':endpoint.port,'token':config['SERVICE_TOKEN']}
    if operation=='workflow.import.batch':
        from tools.operations.workflows.workflow_jobs import import_batch
        return import_batch(state,body)
    if operation=='workflow.tools.tick':
        from tools.operations.workflows.workflow_jobs import tool_tick
        return tool_tick(state,body)
    if operation=='workflow.api':
        from tools.operations.archive.archive import API
        import re
        path=body['path']
        read_path=path.split('?',1)[0]
        public=re.fullmatch(r'/v1/workflows(?:/(?:health|metrics|timings(?:/[a-f0-9]{64})?|[a-f0-9]{64}))?',read_path) and 'body' not in body
        internal=re.fullmatch(r'/v1/workflows/(?:[a-f0-9]{64}/(?:retry|cancel)|retry-failed|seen|imports/(?:confirm|cancel|[a-f0-9-]{36})|host/(?:claim|renew|finish|continue|heartbeat))',path)
        if not public and not internal:raise ValueError('workflow_route_denied')
        return API().call(path,body.get('body'))
    if operation == 'monitoring.status':
        from tools.operations.provider.monitoring import status
        return status(state)
    if operation == 'problems.check':
        from tools.operations.provider.problems import check
        from tools.operations.provider import spending
        # The monthly spending limit is checked on the same beat (ADR-0298), first, so a failing problem check never skips it.
        try:
            spent = spending.check(state)
        except Exception:
            spent = {'state': 'unavailable'}
        return {**check(state), 'spending': spent}
    if operation == 'spending.view':
        from tools.operations.provider.spending import summary
        return summary(state)
    if operation == 'storage.report':
        from tools.operations.installation.storage import report
        return report(state)
    if operation == 'database.browser':
        from tools.operations.installation.database_browser import view
        return view(state, body['request'])
    if operation == 'tools.manage':
        from tools.operations.archive.archive import API
        from urllib.error import HTTPError
        import re
        action=body.get('action','actions')
        read=action=='actions' or re.fullmatch(r'actions/[a-f0-9]{64}',action)
        if not read and action not in ('decide','telegram-decision','resolve','telegram-resolve','grant','revoke'):raise ValueError('tools_route_denied')
        try:return API().call('/v1/tools/'+action,None if read else body['request'])
        except HTTPError as error:
            try:code=json.load(error).get('error')
            except Exception:code=None
            allowed={'action_changed','action_already_started_or_closed','invalid_permission_bounds','action_not_found','permission_not_found'}
            raise ValueError(code if code in allowed else 'tools_operation_unavailable') from None
    if operation == 'policy.manage':
        from tools.operations.security.native import call
        from urllib.parse import urlencode
        request = body['request']
        query = urlencode({key:request[key] for key in ('profile', 'job') if request.get(key)})
        path = ('/api/nocheh/preferences' if request.get('profile') and not request.get('job') else '/api/nocheh/policy') + '?' + query
        return call(state, path, request if body.get('write') else None, 'PUT' if body.get('write') else 'GET')
    if operation == 'mini_app.launch_check':
        # What the dashboard checks a phone's Telegram launch data with: the bot's public ID, never its token.
        from tools.operations.installation.mini_app import launch_check
        return launch_check(load(state))
    if operation == 'dashboard.outside':
        # The dashboard's outside address and its Cloudflare Access application (ADR-0334); no secret.
        from tools.operations.installation.mini_app import outside_dashboard
        return outside_dashboard(load(state))
    if operation == 'native.connection':
        from tools.operations.installation.configuration import native_endpoint
        from tools.operations.security.native import session_token
        host,port=native_endpoint(state)
        return {'host':host,'port':port,'token':session_token(state)}
    if operation == 'memory.api':
        from urllib.parse import urlsplit
        path=body['path'];parsed=urlsplit(path)
        if parsed.scheme or parsed.netloc or parsed.path not in ('/v1/memory/longterm','/v1/memory/longterm/rebuild','/v1/memory/longterm/retry-failed','/v1/memory/longterm/fresh-start','/v1/memory/spaces','/v1/memory/shares','/v1/memory/shares/revoke','/v1/memory/reviews','/v1/memory/reviews/control','/v1/memory/recall','/v1/memory/preview','/v1/memory/facts','/v1/memory/longterm/coverage','/v1/memory/originals','/v1/memory/message-facts','/v1/memory/hidden','/v1/memory/hidden/restore','/v1/memory/clean-up','/v1/memory/facts-learning','/v1/memory/facts/hide','/v1/memory/facts/correct'):
            raise ValueError('memory_route_denied')
        return api_call(path,body.get('body'),'memory_operation_unavailable')
    if operation == 'operations.list':
        from tools.operations.installation.admin_operations import backups
        from tools.operations.installation.backup_schedule import status, health
        from tools.operations.installation import offsite
        from tools.operations.installation.configuration import load as load_settings
        values=load_settings(state)
        schedule=status(state);automatic=set(schedule.pop('automatic'));remote=offsite.status(state,values)
        sent=remote.pop('sent')
        # With the entry a failed backup names, escaped, which only this page shows (ADR-0251).
        return {'backups':[{**row,'automatic':row['id'] in automatic,'offsite':any(row['id'] in key for key in sent)} for row in backups(state)],
                'schedule':schedule,'offsite':remote,'health':health(state,values,details=True)}
    if operation == 'backups.due':
        from tools.operations.installation.backup_schedule import due
        return due(state)
    if operation == 'offsite.connect':
        # One pasted credential fills the storage settings (ADR-0236); no answer carries a token or key.
        from tools.operations.installation.offsite_connect import connect
        return connect(state, body.get('request'))
    if operation == 'offsite.due':
        from tools.operations.installation.offsite import due as offsite_due
        from tools.operations.installation.configuration import load as load_settings
        return offsite_due(state,load_settings(state))
    if operation == 'backups.started':
        from tools.operations.installation.backup_schedule import started
        return started(state,body['job'])
    if operation == 'operations.run':
        from tools.operations.installation.admin_operations import run
        return run(state,body['action'],body['job'],body.get('options'))
    if operation == 'archive.cache':
        import re, tempfile
        from tools.operations.archive.archive import API
        id=body['id']
        if not re.fullmatch(r'[a-f0-9]{64}',id):raise ValueError('invalid_artifact')
        data=API().call('/v1/artifacts/'+id+'/bytes',binary=True)
        root=state/'admin/downloads';root.mkdir(parents=True,exist_ok=True,mode=0o700)
        with tempfile.NamedTemporaryFile(dir=root,delete=False) as file:
            file.write(data);file.flush();os.fsync(file.fileno());temporary=Path(file.name)
        temporary.replace(root/id)
        return {'id':id}
    if operation == 'graph.read':
        from tools.operations.archive.graph import read
        return read(body['scope'],body.get('after',''),body.get('focus',''))
    if operation.startswith('honcho.'):
        from tools.operations.memory.honcho import status, read
        if operation == 'honcho.status': return status()
        if operation == 'honcho.read': return read(body['args'])
        if operation == 'honcho.budget':
            from tools.operations.memory.honcho_budget import view
            return view(state)
        if operation == 'honcho.budget.update':
            from tools.operations.memory.honcho_budget import update
            return update(body['request'],state)
    if operation == 'usage.view':
        from tools.operations.provider.usage import view
        return view(state, body.get('days', 30))
    if operation == 'agent.manage':
        # The plugged-in agent's own settings, persona and notes (ADR-0234); its plain error code reaches the dashboard.
        return api_call('/v1/agent/manage', body['request'], 'agent_unavailable')
    if operation == 'archive.projections':
        from tools.operations.archive.archive import API
        from urllib.parse import urlsplit
        import re
        import urllib.error
        path=body['path'];parsed=urlsplit(path)
        if parsed.scheme or parsed.netloc or not (parsed.path=='/v1/data' or re.fullmatch(r'/v1/data/[a-f0-9]{64}/guarded(?:/history)?',parsed.path)):
            raise ValueError('archive_route_denied')
        if 'body' in body and not re.fullmatch(r'/v1/data/[a-f0-9]{64}/guarded',parsed.path): raise ValueError('archive_route_denied')
        try: return API().call(path,body.get('body'))
        except urllib.error.HTTPError as error:
            if error.code==409: raise ValueError('guard_revision_conflict') from None
            raise ValueError('guarded_data_unavailable') from None
    if operation == 'archive.read':
        from tools.operations.archive.archive import API
        from urllib.parse import urlsplit
        import re
        path = body['path']; parsed = urlsplit(path)
        if parsed.scheme or parsed.netloc or not (parsed.path in ('/v1/status', '/v1/runtime', '/v1/search', '/v1/scopes', '/v1/schedules/runs') or re.fullmatch(r'/v1/events/[a-f0-9]{64}(?:/thread)?', parsed.path)):
            raise ValueError('archive_route_denied')
        return API().call(path)
    if operation.startswith('settings.'):
        from tools.operations.installation.settings import view, save, apply, provider_models
        if operation == 'settings.view': return view(state)
        if operation == 'settings.provider_models':
            request = body.get('request') or {}
            return provider_models(state, request.get('provider'), request.get('url'), request.get('key'), request.get('try_v1') is True)
        if operation == 'settings.save': return save(state, body['changes'], body['revision'], body.get('rebuild_memory') is True)
        if operation == 'settings.apply':
            # Each step is one progress line; only the last line carries the result.
            return apply(state, lambda step: print(json.dumps({'step': step}), flush=True))
        if operation == 'settings.agent_login':
            # "Stop everything now" (ADR-0307): a new agent login, applied as Apply is, with the same progress lines.
            from tools.operations.installation.settings import rotate_agent_login
            return rotate_agent_login(state, lambda step: print(json.dumps({'step': step}), flush=True))
    if operation.startswith('notion.'):
        # The owner's Notion sign-in; no answer ever carries a token.
        from tools.operations.connections import notion
        request = body.get('request') or {}
        # The owner's own Notion, or a project's named by `project` (ADR-0268).
        project = request.get('project')
        if operation == 'notion.status': return notion.status(state, project=project, look=notion.account)
        if operation == 'notion.start': return notion.start(state, request.get('redirect'), project=project)
        if operation == 'notion.finish': return notion.finish(state, request.get('code'), request.get('state'), project=project)
        if operation == 'notion.token': return notion.save_token(state, request.get('token'), project=project)
        if operation == 'notion.disconnect': return notion.disconnect(state, project=project)
    if operation.startswith('gmail.'):
        # The owner's own Gmail (ADR-0272); no answer ever carries the client secret or a token.
        from tools.operations.connections import gmail
        request = body.get('request') or {}
        if operation == 'gmail.status': return gmail.status(state)
        if operation == 'gmail.client': return gmail.save_client(state, request.get('client_id'), request.get('client_secret'))
        if operation == 'gmail.start': return gmail.start(state, request.get('redirect'))
        if operation == 'gmail.finish': return gmail.finish(state, request.get('code'), request.get('state'))
        if operation == 'gmail.disconnect': return gmail.disconnect(state)
    if operation.startswith('sheets.'):
        # Google Sheets sign-ins (ADR-0332): the owner's own Google sign-in with the Sheets permission, or a project's own,
        # named by `project`. No answer ever carries a token.
        from tools.operations.connections import gmail, sheets
        request = body.get('request') or {}
        project = None if request.get('project') in (None, '', 'own') else request.get('project')
        if project is not None: gmail.sheets_name(project)
        if operation == 'sheets.status':
            if project is not None: return gmail.project_status(state, project)
            own = gmail.status(state)
            return {'client': bool(own['client']), 'connected': own['sheets'], 'gmail': own['connected'], 'email': own['email'],
                    'connected_at': own['connected_at'], 'reconnect': own['reconnect'], 'list': own['list']}
        if operation == 'sheets.start': return gmail.start(state, request.get('redirect'), sheets=True, project=project)
        if operation == 'sheets.check': return sheets.check(state, request.get('link'), project=project)
        if operation == 'sheets.find': return sheets.find(state, request.get('words') or '', project=project)
        if operation == 'sheets.disconnect' and project is not None: return gmail.project_disconnect(state, project)
    if operation.startswith('github.'):
        # Nocheh's GitHub App and the copies box jobs may read; no answer ever carries the app's key.
        from tools.operations.connections import github
        request = body.get('request') or {}
        if operation == 'github.status': return github.status(state)
        if operation == 'github.start': return github.start(state, request.get('redirect'), request.get('organization'))
        if operation == 'github.finish': return github.finish(state, request.get('code'), request.get('state'))
        if operation == 'github.copy': return github.copy(state, request.get('repo'))
        if operation == 'github.remove': return github.remove(state, request.get('repo'))
        if operation == 'github.list': return github.list_repos(state)
        if operation == 'github.disconnect': return github.disconnect(state)
        if operation == 'github.refresh': return github.refresh(state)
        if operation == 'github.pulls': return github.pulls(state)
        if operation == 'github.cleanup': return github.cleanup(state)
    if operation == 'telegram.directory':
        from tools.operations.archive.telegram_directory import directory
        return directory(state)
    if operation == 'telegram.discover':
        # "Find my Telegram ID": who wrote to the bot privately while Telegram is off.
        from tools.operations.archive.telegram_directory import discover
        return discover(state)
    if operation.startswith('whatsapp.'):
        # Settings › WhatsApp › Linked phone, asked of the door itself; never a session key.
        from tools.operations.archive import whatsapp_link
        request = body.get('request') or {}
        if operation == 'whatsapp.link_status': return whatsapp_link.status(state)
        if operation == 'whatsapp.pair': return whatsapp_link.pair(state, request.get('phone'))
        if operation == 'whatsapp.unlink': return whatsapp_link.unlink(state)
    if operation.startswith('import.'):
        from tools.operations.archive.import_job import inspect
        import re
        job = body['job']
        if not re.fullmatch(r'[a-f0-9-]{36}', job): raise ValueError('invalid_job')
        directory = state / 'admin/jobs' / job
        if operation == 'import.inspect':
            from tools.operations.archive.archive import API, off_record_tags, removed_messages
            preview = inspect(directory, tags=off_record_tags(state), gone=removed_messages(API()))
            # A rough cost of the secret check, voice notes and videos, images, file summaries and learning, so the owner can decide before
            # Start; the import works without it.
            try:
                from tools.operations.archive.learning_estimate import estimate
                preview.update(estimate(state, preview['messages'], preview['characters'],
                                        voice_notes=preview['voice_notes'], voice_seconds=preview['voice_seconds'],
                                        videos=preview['videos'], video_seconds=preview['video_seconds'],
                                        images=preview['image_files'], files=preview['summary_files']))
            except Exception:
                preview.update(learning=None, secret_check=None, voice=None, images=None, summaries=None)
            return preview
    raise ValueError('unknown_operation')


def main():
    body = None
    try:
        body = json.loads(sys.stdin.buffer.read(1024 * 1024))
        result = dispatch(body)
        print(json.dumps({'result': result}, ensure_ascii=False), flush=True)
    except Exception as error:
        # Never relay provider bodies, subprocess output, credentials or source text.
        code = str(error) if isinstance(error, ValueError) and str(error).replace('_', '').isalnum() else type(error).__name__
        # Settings validation explains what to fix in plain words, and never includes a key or value.
        message = str(error)
        operation = body.get('operation') if isinstance(body, dict) else None
        if (isinstance(error, ValueError) and operation in ('settings.save', 'settings.apply')
                and message.isprintable() and 0 < len(message) <= 200):
            code = message
        print(json.dumps({'error': code}), flush=True)
        return 1
    return 0


if __name__ == '__main__': raise SystemExit(main())
