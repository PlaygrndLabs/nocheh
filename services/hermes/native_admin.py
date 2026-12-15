"""Pinned Hermes administration over real state, without a second agent or gateway.

A separate process keeps native profile-local caches out of the running supervisor.
Only verified read routes and revision-checked owner operations reach native code.
"""
import asyncio
import contextlib
import hmac
import json
import os
import re
import shutil
import sqlite3
import tempfile
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlencode
from .scopes import Scopes, Scope
from .profile_config import (read, revision, resolved, inherited_config, inspect_profile,
                             configure_profile, atomic_yaml, PREFERENCES, profile_revision, policy_root)

NAME = re.compile(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}')

class Administration:
    def __init__(self, app, root, model, policy, agent_key, revision_reader=None, profile_catalog=None, session_token=None):
        from .isolated_profile import install_database_paths
        install_database_paths()
        self.app, self.root, self.model = app, Path(root).resolve(), model
        # The agent login calls Nocheh; the session token is the only key the dashboard's requests here carry (ADR-0295).
        self.policy, self.agent_key, self.session_token = policy, agent_key, session_token
        self.lock = asyncio.Lock()
        self.revision_reader = revision_reader
        self.profile_catalog = profile_catalog
        # The copy a quiet chat's session pages read during one request (ADR-0384), and who checks it for hidden messages.
        self.reading, self.lookup = None, None
        if self.profile_catalog is None and os.environ.get('NOCHEH_STORAGE_LAYOUT') == 'original-only-v1':
            from .runtime_profiles import ProfileCatalog
            self.profile_catalog = ProfileCatalog(self.root, policy, agent_key)

    def binding(self,name):
        if self.profile_catalog:
            return self.profile_catalog.validate(self.profile_catalog.resolve(name))
        # The owner's private chat and the served groups by their Nocheh chat ids, from the app's served list (ADR-0252).
        served=self.policy.current();owner,account=served.owner_chat,served.owner_user() or ''
        if not owner:raise ValueError('owner_profile_unavailable')
        if not name or name in ('default','current'):name=Scopes.profile(owner)
        path=self.root/'profiles'/name
        if name==Scopes.profile(owner):return Scope(owner,account,True,name,owner)
        if (path/'nocheh-owner-profile.json').is_file():return Scope(owner,account,True,name,owner)
        current_revision=self.revision_reader(owner) if self.revision_reader else 0
        groups=served.groups()
        for chat in groups:
            revision=current_revision
            current=Scopes.profile(chat+':policy:'+str(revision)) if revision else Scopes.profile(chat)
            if name in (Scopes.profile(chat),current):return Scope(chat,account,False,current,chat,revision)
        marker=path/'space.json'
        if marker.is_file() and not marker.is_symlink():
            value=json.loads(marker.read_text());space=value.get('space','');chat=served.chat_of(space);revision=value.get('revision')
            if chat in groups and value.get('owner') is False and type(revision) is int and revision>0 and name==Scopes.profile(space+':policy:'+str(revision)):
                if self.revision_reader and revision!=current_revision:raise ValueError('profile_policy_changed')
                return Scope(chat,account,False,name,space,revision)
        if (path/'nocheh-owner-profile.json').is_file():return Scope(owner,account,True,name,owner)
        raise ValueError('profile_scope_denied')

    def preference_home(self,name,home):
        if self.profile_catalog:
            return self.profile_catalog.path(self.profile_catalog.resolve(name)['preference_profile'])
        bound=self.binding(name)
        return self.root/'profiles'/Scopes.profile(bound.space) if bound.revision else home

    def profile(self, name):
        if not name or name in ('default', 'current'):
            owner = self.policy.current().owner_chat
            if not owner: raise ValueError('owner_profile_unavailable')
            name = Scopes.profile(owner)
        if not NAME.fullmatch(name): raise ValueError('profile_scope_denied')
        path = self.root / 'profiles' / name
        if path.is_symlink() or not path.resolve().is_relative_to(self.root / 'profiles'):
            raise ValueError('profile_path_denied')
        binding=self.binding(name);name=binding.profile;path=self.root/'profiles'/name
        if path.is_symlink():raise ValueError('profile_path_denied')
        return name, path

    def latest_conversation(self, name):
        """A private copy of the conversation a chat's next profile will carry, brought current with hidden messages as a
        turn would; None when there is none or it cannot be checked. The chat's own profiles are never written (ADR-0384)."""
        if not self.profile_catalog: return None
        from .isolated_profile import database_path
        from .profile_history import newest_copy
        from .retired_history import service_lookup, withhold_retired
        bound = self.binding(name)
        older = newest_copy(self.root / 'profiles', {'space': bound.chat_id, 'owner': bound.owner, 'generation': bound.generation,
            'guard_epoch': bound.guard_epoch, 'logical_profile': bound.logical_profile})
        if older is None: return None
        folder = Path(tempfile.mkdtemp(prefix='nocheh-dashboard-')); copy = folder / 'state.db'
        try:
            source = sqlite3.connect(database_path(older).resolve().as_uri() + '?mode=ro', uri=True, timeout=30)
            try:
                target = sqlite3.connect(copy)
                try: source.backup(target)
                finally: target.close()
            finally: source.close()
            withhold_retired(copy, self.lookup or service_lookup)
            return copy
        except Exception:
            # Shown unchecked, a message hidden since could appear: the page shows no conversation instead.
            shutil.rmtree(folder, ignore_errors=True)
            return None

    def session_database(self, profile):
        name, home = self.profile(profile)
        if self.reading and self.reading[0] == name: return self.reading[1]
        from .isolated_profile import database_path
        return database_path(home)

    def profiles(self):
        if self.profile_catalog:
            result = []
            for entry in self.profile_catalog.list():
                path = self.profile_catalog.path(entry['native_profile'])
                # A chat's own profile carries its chat's name, which Hermes shows beside the profile name.
                label = entry.get('display_name') if isinstance(entry.get('display_name'), str) else ''
                result.append({**entry, 'path': str(path), 'model': self.model, 'provider': 'openai',
                    'has_env': False, 'skill_count': 0, 'gateway_running': False, 'has_alias': False,
                    'description': 'Owner private' if entry['owner'] else ('Telegram group “' + label + '”' if label else 'Managed Telegram group'),
                    'display_name': label, 'description_auto': False,
                    'scope': 'owner' if entry['owner'] else 'group', 'exists': path.exists()})
            return {'profiles': result}
        served = self.policy.current(); default = Scopes.profile(served.owner_chat) if served.owner_chat else ''
        names = [Scopes.profile(chat) for chat in [served.owner_chat, *served.groups()] if chat]
        parent = self.root / 'profiles'
        if parent.exists():
            names += [p.name for p in parent.iterdir() if not p.is_symlink() and (p / 'nocheh-owner-profile.json').is_file() and p.name not in names]
        result = []
        for name in names:
            name, path = self.profile(name)
            managed = name.startswith('nocheh-')
            owner = name == default or not managed
            result.append({'name': name, 'path': str(path), 'is_default': name == default,
                           'model': self.model, 'provider': 'openai', 'has_env': False,
                           'skill_count': 0, 'gateway_running': False, 'has_alias': False,
                           'description': 'Owner private' if owner else 'Managed Telegram group',
                           'scope': 'owner' if owner else 'group', 'managed': managed, 'exists': path.exists()})
        return {'profiles': result}

    def config(self, path):
        from hermes_cli.config import DEFAULT_CONFIG, _deep_merge
        from hermes_cli.web_server_config import _normalize_config_for_web
        from .policy_config import document
        policy = document(policy_root(path))
        original = read(path / 'config.yaml')
        effective, _ = inherited_config(path, original, policy=policy, served=self.policy.current())
        native = _normalize_config_for_web(_deep_merge(DEFAULT_CONFIG, resolved(effective, self.model)))
        def redact(value):
            if isinstance(value, dict):
                return {k: ('[managed secret]' if re.search(r'api.?key|token|password|credential|secret', k, re.I) and v else redact(v))
                        for k, v in value.items() if not k.startswith('_') and k != 'nocheh'}
            if isinstance(value, list): return [redact(v) for v in value]
            return value
        return {**redact(native), "_nocheh_revision": profile_revision(original, policy)}, profile_revision(original, policy)

    async def __call__(self, scope, receive, send):
        from starlette.requests import Request
        from starlette.responses import JSONResponse
        if scope['type'] == 'lifespan': return await self.app(scope, receive, send)
        if scope['type'] == 'websocket':
            # The dashboard chat page is off until Nocheh has its own chat page (Telegram only): no socket opens,
            # so no browser input or native agent session reaches Hermes from here.
            await send({'type':'websocket.close','code':1008});return
        if scope['type'] != 'http': return
        headers = dict(scope['headers'])
        supplied = headers.get(b'x-hermes-session-token', b'').decode()
        if not self.session_token or not hmac.compare_digest(supplied, self.session_token):
            return await JSONResponse({'error': 'unauthorized'}, 401)(scope, receive, send)
        async with self.lock:
            try:
                query = parse_qs(scope.get('query_string', b'').decode(), keep_blank_values=True)
                if any(len(values) != 1 for values in query.values()): raise ValueError('ambiguous_query')
                path, method = scope['path'], scope['method']
                from .presentation import presentation_route
                if presentation_route(path,method):
                    return await self.app(scope,receive,send)
                # Hermes's Cron page only reads (ADR-0290): a schedule is set by asking in a chat and changed on Nocheh's
                # Schedules page, where Nocheh grants each change.
                if path.startswith('/api/cron/') and method not in ('GET', 'HEAD'):
                    return await JSONResponse({'error': 'cron_read_only', 'detail': 'cron_read_only'}, 403)(scope, receive, send)
                # Hermes's Profiles page only reads too (ADR-0295, the owner's choice for now): the agent login cannot save
                # profiles in Nocheh. To allow it again, drop this check and add POST /v1/runtime/profiles to Nocheh's agent routes.
                if (path == '/api/profiles' and method == 'POST') or (re.fullmatch(r'/api/profiles/[^/]+', path) and method in ('PATCH', 'DELETE')):
                    return await JSONResponse({'error': 'profiles_read_only', 'detail': 'profiles_read_only'}, 403)(scope, receive, send)
                selected=query.get('profile', [''])[0]
                name, home = self.profile('' if selected=='all' and path.startswith('/api/cron/') else selected)
                if path.startswith('/api/files') and (method, path) in {
                    ('GET','/api/files'), ('GET','/api/files/read'), ('GET','/api/files/download'),
                    ('GET','/api/files/stream'), ('HEAD','/api/files/stream'), ('POST','/api/files/upload'),
                    ('POST','/api/files/upload-stream'), ('POST','/api/files/mkdir'), ('DELETE','/api/files')}:
                    workspace = home / 'workspace'
                    if workspace.is_symlink() or not workspace.resolve().is_relative_to(home.resolve()):
                        raise ValueError('workspace_path_denied')
                    if not workspace.exists() and method == 'GET':
                        if path == '/api/files' and query.get('path', [''])[0] in ('', '.', '/'):
                            return await JSONResponse({'path': str(workspace), 'parent': None, 'entries': [],
                                'root': str(workspace), 'can_change_path': False})(scope, receive, send)
                        return await JSONResponse({'error':'file_not_found'},404)(scope, receive, send)
                    if method not in ('GET','HEAD'): workspace.mkdir(parents=True, exist_ok=True, mode=0o700)
                    previous = os.environ.get('HERMES_DASHBOARD_FILES_ROOT')
                    os.environ['HERMES_DASHBOARD_FILES_ROOT'] = str(workspace)
                    try: return await self.app(scope, receive, send)
                    finally:
                        if previous is None: os.environ.pop('HERMES_DASHBOARD_FILES_ROOT', None)
                        else: os.environ['HERMES_DASHBOARD_FILES_ROOT'] = previous
                req = Request(scope, receive)
                body = {}
                if method not in ('GET', 'HEAD'):
                    raw = bytearray()
                    async for chunk in req.stream():
                        raw.extend(chunk)
                        if len(raw) > 1024 * 1024: raise ValueError('body_size_limit')
                    body = json.loads(raw or b'{}')
                    if not isinstance(body, dict): raise ValueError('expected_object')
                    if body.get('profile'):
                        body_name, _ = self.profile(body['profile'])
                        if query.get('profile') and body_name != name: raise ValueError('profile_scope_mismatch')
                        name, home = self.profile(body_name)
                result, status, extra = None, 200, {}
                if path in ('/api/config','/api/nocheh/preferences','/api/nocheh/policy'):
                    home=self.preference_home(name,home)
                if path.startswith('/api/cron/'):
                    from .native_cron import manage
                    result=manage(self,path,method,query,body,headers)
                elif path == '/api/profiles' and method == 'GET': result = self.profiles()
                elif path == '/api/profiles/active' and method == 'GET':
                    active = self.profile_catalog.resolve()['name'] if self.profile_catalog else self.profile('')[0]
                    result = {'active': active, 'current': active}
                elif path == '/api/profiles' and method == 'POST':
                    new = body.get('name', '')
                    if not isinstance(new, str) or not NAME.fullmatch(new) or new.startswith('nocheh-') or new in ('default', 'current'):
                        raise ValueError('invalid_profile_name')
                    if any(body.get(k) for k in ('clone_from', 'clone_all', 'clone_from_default', 'mcp_servers', 'hub_skills')):
                        raise ValueError('profile_import_requires_managed_bootstrap')
                    if body.get('provider') not in (None, '', 'openai') or body.get('model') not in (None, '', self.model):
                        raise ValueError('subscription_model_managed_by_nocheh')
                    if self.profile_catalog:
                        self.profile_catalog.save({'name': new, 'state': 'active', 'expected_revision': 0,
                            'operation_id': body.get('operation_id') or 'native-profile-' + uuid.uuid4().hex})
                    else:
                        (self.root / 'profiles').mkdir(exist_ok=True, mode=0o700)
                        dest = self.root / 'profiles' / new
                        dest.mkdir(mode=0o700, parents=False, exist_ok=False)
                        atomic_yaml(dest / 'config.yaml', {})
                        (dest / 'nocheh-owner-profile.json').write_text('{"scope":"owner"}')
                        (dest / 'workspace').mkdir(mode=0o700)
                    result = {'status': 'created', 'name': new, 'profile': next(p for p in self.profiles()['profiles'] if p['name'] == new)}
                elif re.fullmatch(r'/api/profiles/[^/]+', path) and method in ('PATCH','DELETE'):
                    if self.profile_catalog:
                        entry = self.profile_catalog.resolve(path.rsplit('/', 1)[1])
                        if entry['managed']: raise ValueError('managed_profile_binding_immutable')
                        saved = self.profile_catalog.save({'id': entry['logical_profile'],
                            'name': body.get('new_name', '') if method == 'PATCH' else entry['name'],
                            'state': 'active' if method == 'PATCH' else 'retired',
                            'expected_revision': body.get('expected_revision', entry['revision']),
                            'operation_id': body.get('operation_id') or 'native-profile-' + uuid.uuid4().hex})
                        result = {'ok': True, **saved, 'retained': 'native history and saved preferences'}
                    else:
                        import time
                        selected, source = self.profile(path.rsplit('/',1)[1])
                        if selected.startswith('nocheh-'): raise ValueError('managed_profile_binding_immutable')
                        if method == 'DELETE':
                            retired = self.root / 'retired-profiles'; retired.mkdir(exist_ok=True, mode=0o700)
                            source.rename(retired / (selected + '-' + str(time.time_ns())))
                            result = {'ok':True, 'retained':'retired-profiles'}
                        else:
                            new = body.get('new_name', '')
                            if not isinstance(new,str) or not NAME.fullmatch(new) or new.startswith('nocheh-') or new in ('default','current'):
                                raise ValueError('invalid_profile_name')
                            target = self.root / 'profiles' / new
                            if target.exists(): raise FileExistsError()
                            source.rename(target)
                            result = {'ok':True, 'name':new, 'path':str(target)}
                elif re.fullmatch(r'/api/profiles/[^/]+/soul', path) and method == 'GET':
                    _, selected = self.profile(path.split('/')[-2])
                    soul = selected / 'SOUL.md'
                    if soul.is_symlink(): raise ValueError('profile_path_denied')
                    result = {'content': soul.read_text()[:100000] if soul.exists() else '', 'exists':soul.exists(),
                              'read_only':True, 'runtime_status':'Context-file execution is gated until the managed browser phase.'}
                elif ((method == 'PATCH' and re.fullmatch(r'/api/sessions/[^/]+',path)) or
                      (method == 'DELETE' and re.fullmatch(r'/api/sessions/[^/]+',path)) or
                      (method == 'POST' and path == '/api/sessions/bulk-delete')):
                    query['profile'] = [name]
                    if method in ('PATCH','POST'): body['profile'] = name
                    encoded = json.dumps(body).encode()
                    forwarded = {**scope, 'query_string':urlencode(query,doseq=True).encode(),
                                 'headers':[(k,v) for k,v in scope['headers'] if k != b'content-length'] + [(b'content-length',str(len(encoded)).encode())]}
                    async def replay(): return {'type':'http.request', 'body':encoded, 'more_body':False}
                    return await self.app(forwarded, replay, send)
                elif path == '/api/config/schema' and method == 'GET':
                    from hermes_cli.web_routers.config_env import get_schema
                    result = await get_schema(name)
                    result['fields'] = {key:value for key,value in result['fields'].items() if key in PREFERENCES}
                    for key, spec in PREFERENCES.items():
                        result['fields'].setdefault(key, {'type':'select' if 'choices' in spec else 'number',
                            'options':spec.get('choices',[]), 'default':spec['default'],
                            'min':spec.get('min'), 'max':spec.get('max'), 'category':key.split('.')[0],
                            'description':'Managed native preference; takes effect on the next turn.'})
                    result['category_order'] = ['agent','memory']
                    result['managed_by'] = 'Nocheh; additional controls become available with their managed runtime phase'
                elif path == '/api/config/defaults' and method == 'GET':
                    from hermes_cli.config import DEFAULT_CONFIG, _deep_merge
                    from hermes_cli.web_server_config import _normalize_config_for_web
                    result = _normalize_config_for_web(_deep_merge(DEFAULT_CONFIG, resolved({}, self.model)))
                elif path == '/api/config/raw' and method == 'GET':
                    import yaml
                    config, version = self.config(home)
                    result = {'yaml': yaml.safe_dump(config, allow_unicode=True, sort_keys=False), 'path': str(home / 'config.yaml'),
                              'revision': version, 'read_only': True}
                elif path == '/api/config' and method == 'GET':
                    result, version = self.config(home); extra['etag'] = '"' + version + '"'
                elif path == '/api/config' and method == 'PUT':
                    current, version = self.config(home)
                    expected = headers.get(b'if-match', b'').decode().strip('"')
                    if expected != version: raise ValueError('configuration_conflict')
                    incoming = body.get('config')
                    if not isinstance(incoming, dict): raise ValueError('invalid_config')
                    # Compare the native normalized form. Unedited defaulted/managed
                    # fields are preserved; unsupported changes cannot appear to save.
                    changes = {}
                    def diff(old, new, prefix=''):
                        for key, value in new.items():
                            if key == '_nocheh_revision': continue
                            dotted = prefix + key
                            if isinstance(value, dict) and isinstance(old.get(key), dict): diff(old[key], value, dotted + '.')
                            elif old.get(key) != value: changes[dotted] = value
                    diff(current, incoming)
                    if set(changes) - PREFERENCES.keys(): raise ValueError('setting_managed_by_nocheh')
                    saved = configure_profile(home, self.model, changes, expected, served=self.policy.current())
                    extra['etag'] = '"' + saved['revision'] + '"'
                    result = {'ok': True, 'revision': saved['revision']}
                elif path == '/api/nocheh/policy' and method in ('GET', 'PUT'):
                    from .policy_config import view, save
                    job = query.get('job', [None])[0]
                    result = (save(self.root, body.get('changes'), body.get('revision'), job) if method == 'PUT'
                              else view(self.root, read(home / 'config.yaml') if query.get('profile') else {}, job))
                elif path == '/api/nocheh/preferences' and method in ('GET', 'PUT'):
                    served = self.policy.current()
                    result = (configure_profile(home, self.model, body.get('changes'), body.get('revision'), served=served) if method == 'PUT'
                              else inspect_profile(home, self.model, served))
                elif path == '/api/model/options' and method == 'GET':
                    result = {'model': self.model, 'provider': 'openai', 'providers': [
                        {'name':'Nocheh Settings › Models', 'slug':'openai', 'models':[self.model],
                         'total_models':1, 'is_current':True, 'source':'Nocheh settings',
                         'warning':'Change the production model in Nocheh Settings and Apply.'}]}
                elif path == '/api/model/info' and method == 'GET':
                    result = {'model':self.model, 'provider':'openai', 'auto_context_length':0,
                              'config_context_length':0, 'effective_context_length':0, 'capabilities':{}}
                elif path == '/api/model/auxiliary' and method == 'GET':
                    result = {'main':{'provider':'openai', 'model':self.model},
                              'tasks':[{'task':'session_search', 'provider':'openai', 'model':self.model}]}
                elif path == '/api/env' and method == 'GET': result = {}
                elif path in ('/api/status', '/api/gateway/status') and method == 'GET':
                    import urllib.request
                    # The gateway is nocheh-telegram: Hermes itself never talks to Telegram. A bot that is down
                    # is a stopped gateway, not a broken status page.
                    telegram = os.environ.get('TELEGRAM_URL', 'http://nocheh-telegram:8784')
                    try:
                        with urllib.request.urlopen(telegram + '/health', timeout=3) as response: live = json.load(response)
                    except (OSError, ValueError): live = {}
                    running = live.get('telegram') == 'connected'
                    result = {'version': '0.23.3', 'release_date': '', 'active_sessions': 0,
                              'config_version': 1, 'latest_config_version': 1, 'config_path': str(home / 'config.yaml'),
                              'env_path': 'Managed by Nocheh', 'hermes_home': str(home),
                              'gateway_running': running, 'gateway_state': 'running' if running else 'stopped',
                              'gateway_pid': None, 'gateway_platforms': {}, 'gateway_exit_reason': None,
                              'gateway_health_url': None, 'gateway_updated_at': None, 'can_update_hermes': False,
                              'nocheh_runtime': live}
                elif method == 'GET' and (path in ('/api/config/schema', '/api/config/defaults') or
                      re.fullmatch(r'/api/sessions(?:/[^/]+(?:/(?:messages|export|latest-descendant|mutation-snapshot))?)?', path)):
                    from .isolated_profile import database_path
                    # Force even an omitted native query to the owner profile.
                    query['profile'] = [name]
                    forwarded = {**scope, 'query_string': urlencode(query, doseq=True).encode()}
                    if path.startswith('/api/sessions') and not database_path(home).exists():
                        # A chat quiet since memory last changed has no profile for this guard epoch yet: its pages read
                        # a copy of the conversation its next turn will carry, with hidden messages withheld (ADR-0384).
                        copy = self.latest_conversation(name)
                        if copy is None:
                            if path == '/api/sessions':
                                return await JSONResponse({'sessions':[], 'total':0, 'limit':20, 'offset':0})(scope, receive, send)
                            return await JSONResponse({'error':'session_not_found'},404)(scope, receive, send)
                        self.reading = (name, copy)
                        try: return await self.app(forwarded, receive, send)
                        finally:
                            self.reading = None
                            shutil.rmtree(copy.parent, ignore_errors=True)
                    return await self.app(forwarded, receive, send)
                else:
                    result, status = {'error': 'managed_operation_unavailable', 'detail': 'This operation awaits its managed runtime phase.'}, 409
                await JSONResponse(result, status, headers=extra)(scope, receive, send)
            except FileExistsError:
                await JSONResponse({'error': 'profile_exists'}, 409)(scope, receive, send)
            except ValueError as error:
                code = str(error) if re.fullmatch(r'[a-z_]+', str(error)) else 'invalid_request'
                await JSONResponse({'error': code, 'detail': code}, 409 if code.endswith('_conflict') or code == 'profile_retired' else 400)(scope, receive, send)
            except Exception:
                await JSONResponse({'error': 'native_administration_unavailable'}, 503)(scope, receive, send)


def create_app(root, model, policy, agent_key, session_token, revision_reader=None, presentation_home=None, profile_catalog=None):
    from hermes_cli import web_server as native
    from hermes_cli import web_server_sessions as sessions
    from hermes_cli import web_server_profiles, web_server_cron
    app = Administration(native.app, root, model, policy, agent_key, revision_reader, profile_catalog, session_token)
    from .presentation import install
    install(presentation_home or Path(root)/'dashboard-presentation')
    web_server_profiles._resolve_profile_dir = lambda name: app.profile(name)[1]
    # Hermes would name its own home "default" here. That home is not a chat: every unnamed request
    # already reaches the owner's private chat, so the page shows it once, without an other-profile warning.
    web_server_profiles.serving_profile_name = lambda: ''
    web_server_cron._cron_profile_home = lambda profile: app.profile(profile)
    # Inspection must never create/migrate native state.
    sessions._session_db_path_for_profile = app.session_database
    @contextlib.asynccontextmanager
    async def lifespan(_): yield
    native.app.router.lifespan_context = lifespan
    native._SESSION_TOKEN = session_token
    from hermes_cli import web_server_chat
    # The dashboard chat page is off until Nocheh has its own chat page (Telegram only): nothing can launch a chat.
    def chat_off(*_, **__): raise ValueError('browser_chat_off')
    web_server_chat._resolve_chat_argv = chat_off
    native._DASHBOARD_EMBEDDED_CHAT_ENABLED = False
    native.app.state.bound_port = 8785
    native.app.state.bound_host = '127.0.0.1'
    return app


def main():
    import logging
    logging.disable(logging.CRITICAL)
    root = Path(os.environ['HERMES_HOME'])
    os.environ['NOCHEH_RUNTIME_HOME'] = str(root)
    from .environment import agent_key, refuse_master_key, session_token
    refuse_master_key()
    try: key = agent_key()
    except ValueError as error: raise SystemExit(str(error) + '; run ./bin/nocheh up') from None
    session = session_token()
    # The upstream dashboard and anything it starts see the session token only, never the agent login.
    os.environ.pop('AGENT_KEY', None); os.environ.pop('AGENT_KEY_FILE', None); os.environ.pop('NOCHEH_HERMES_SESSION_TOKEN', None)
    os.environ['HERMES_DASHBOARD_SESSION_TOKEN'] = session
    import uvicorn
    uvicorn.run(create_app(root, os.environ.get('NOCHEH_MODEL', 'claude-sonnet-5-5'), Scopes.load(None), key, session,
                           presentation_home=os.environ.get('NOCHEH_DASHBOARD_HOME',str(root.parent/'admin/dashboard/home'))),
                host='0.0.0.0', port=8785, access_log=False, log_level='critical')


if __name__ == '__main__': main()
