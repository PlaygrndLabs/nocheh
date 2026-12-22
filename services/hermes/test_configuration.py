import os
import io
import contextlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from tools.operations.installation.configuration import initialize, read_env, write_env, env_path, load, compose_environment
from services.hermes.environment import secret, telegram_policy


class ConfigurationTests(unittest.TestCase):
    def test_fresh_setup_enables_prepared_honcho_without_overriding_an_explicit_disable(self):
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);values=initialize(state)
            self.assertEqual(values['NOCHEH_HONCHO_ENABLED'],'true')
            self.assertEqual(compose_environment(state)['COMPOSE_PROFILES'],'honcho')
            token=values['NOCHEH_MEMORY_TOKEN']
            self.assertTrue(token)
            self.assertEqual((state/'honcho/internal_token').read_text().strip(),token)
            self.assertEqual(initialize(state)['NOCHEH_MEMORY_TOKEN'],token)
            self.assertTrue((state/'honcho/honcho.env').is_file())
            self.assertTrue((state/'honcho/meter.env').is_file())
            values['NOCHEH_HONCHO_ENABLED']='false';write_env(env_path(state),values)
            self.assertEqual(initialize(state)['NOCHEH_HONCHO_ENABLED'],'false')
            self.assertEqual(compose_environment(state)['COMPOSE_PROFILES'],'')

    def test_fresh_setup_saves_the_honcho_volumes_compose_uses(self):
        from tools.operations.installation import configuration
        volumes=('NOCHEH_HONCHO_DATABASE_VOLUME','NOCHEH_HONCHO_REDIS_VOLUME')
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder).resolve();state=root/'data/local'
            with patch.object(configuration,'INSTALLATION_ROOT',root),patch.object(configuration,'DEFAULT_STATE',state):
                initialize(state)
                saved=read_env(root/'.env')
                self.assertEqual([saved[key] for key in volumes],['nocheh_honcho_database','nocheh_honcho_redis'])
                # Honcho's folder stays unsaved, so it follows a moved checkout.
                self.assertNotIn('NOCHEH_HONCHO_STATE_DIR',saved)
                self.assertEqual(compose_environment(state)['NOCHEH_HONCHO_STATE_DIR'],str(state/'honcho'))
                # Saved names are kept: they point at the installation's existing memory.
                saved['NOCHEH_HONCHO_DATABASE_VOLUME']='synthetic-kept-memory';write_env(root/'.env',saved)
                self.assertEqual(initialize(state)['NOCHEH_HONCHO_DATABASE_VOLUME'],'synthetic-kept-memory')
        with tempfile.TemporaryDirectory() as folder:
            # A state without its own project must never name the installation's volumes.
            state=Path(folder);values=initialize(state)
            self.assertFalse(set(volumes)&set(read_env(env_path(state))))
            values['COMPOSE_PROJECT_NAME']='nocheh-synthetic-owned';write_env(env_path(state),values)
            self.assertEqual([initialize(state)[key] for key in volumes],
                             ['nocheh-synthetic-owned_honcho_database','nocheh-synthetic-owned_honcho_redis'])
        with tempfile.TemporaryDirectory() as folder:
            # With Honcho off nothing is saved, so exports still skip Honcho memory.
            state=Path(folder);write_env(state/'.env',{'COMPOSE_PROJECT_NAME':'nocheh-synthetic-owned','NOCHEH_HONCHO_ENABLED':'false'})
            initialize(state)
            self.assertFalse(set(volumes)&set(read_env(env_path(state))))

    def test_auto_migrates_to_on_and_new_configuration_has_only_two_states(self):
        from tools.operations.installation.configuration import validate
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);values=initialize(state)
            self.assertEqual(values['NOCHEH_GUARD_MODE'],'on')
            values['NOCHEH_GUARD_MODE']='auto';write_env(env_path(state),values)
            self.assertEqual(load(state)['NOCHEH_GUARD_MODE'],'on')
            self.assertEqual(initialize(state)['NOCHEH_GUARD_MODE'],'on')
            self.assertEqual(read_env(env_path(state))['NOCHEH_GUARD_MODE'],'on')
            with self.assertRaises(ValueError):validate(values)
    def test_setup_and_make_dev_make_every_mounted_folder_private_one_level_at_a_time(self):
        import stat
        import tools.cli.main as cli
        from tools.operations.installation.configuration import DEFAULTS, generate
        # Hermes mounts only spool/agent-turns and admin/dashboard/home, the launcher hermes/profiles; Docker would make a
        # missing one as root, and admin/dashboard holds the dashboard's token, so no parent may get the default mode either.
        folders=('files','spool','spool/agent-turns','hermes','hermes/profiles','telegram','reports','admin','admin/dashboard','admin/dashboard/home')
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder)/'state';initialize(state)
            for name in folders:
                with self.subTest(name=name):
                    self.assertEqual(stat.S_IMODE((state/name).stat().st_mode),0o700)
            (state/'admin/dashboard/home/config.yaml').write_text('dashboard: {font: system-mono}\n')
            initialize(state)
            self.assertTrue((state/'admin/dashboard/home/config.yaml').is_file(),'a folder that exists is left as it is')
            # make dev runs on the operating .env without initialize().
            root=Path(folder)/'main';root.mkdir()
            write_env(root/'.env',generate({**DEFAULTS,'TELEGRAM_ENABLED':'true','TELEGRAM_OWNER_ID':'123456789','TELEGRAM_BOT_TOKEN':'made-up-bot-token',
                                            'NOCHEH_HONCHO_DATABASE_VOLUME':'made-up_honcho_database','NOCHEH_HONCHO_REDIS_VOLUME':'made-up_honcho_redis'}))
            with patch('tools.development.live_dev.operating_root',return_value=root):cli.development_box_token()
            for name in folders:
                with self.subTest(dev=name):
                    self.assertEqual(stat.S_IMODE((root/'data/local'/name).stat().st_mode),0o700)

    def test_up_finds_mounted_folders_another_user_owns_on_linux_only(self):
        # On Linux Docker makes a missing mounted folder as root; Hermes, run as this user, then cannot make a chat's agent.
        from tools.operations.installation import configuration
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);initialize(state);uid=os.getuid()
            with patch.object(configuration.sys,'platform','linux'):
                self.assertEqual(configuration.foreign_folders(state),[],'folders setup made are this user\'s')
                with patch.object(configuration.os,'getuid',return_value=uid+1):
                    found=configuration.foreign_folders(state)
                    self.assertIn(state/'hermes/profiles',found);self.assertIn(state/'github/copies',found)
                with patch.object(configuration.os,'getuid',return_value=0):
                    self.assertEqual(configuration.foreign_folders(state),[],'a run as root can write anywhere')
            with patch.object(configuration.sys,'platform','darwin'),patch.object(configuration.os,'getuid',return_value=uid+1):
                self.assertEqual(configuration.foreign_folders(state),[],'Docker Desktop and OrbStack show every folder as this user\'s')

    def test_literal_roundtrip_and_private_permissions(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'.env'
            values={'TOKEN': "abc$NOT_EXPANDED# with ' quote", 'EMPTY':'', 'JSON':'["x"]'}
            write_env(path,values)
            self.assertEqual(read_env(path),values)
            self.assertEqual(path.stat().st_mode & 0o777,0o600)
            path.write_text('A="quoted" # comment\nB=literal # comment\n')
            self.assertEqual(read_env(path),{'A':'quoted','B':'literal'})
            path.write_text('A=first\nA=second\n')
            with self.assertRaisesRegex(ValueError,'Duplicate'): read_env(path)

    def test_setup_preserves_archive_credentials_without_importing_provider_keys(self):
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);(state/'secrets').mkdir()
            (state/'secrets/database_password').write_text('old-db-password-'*3)
            (state/'secrets/service_token').write_text('old-service-token-'*3)
            (state/'.env').write_text('UNRELATED_PROVIDER_KEY=unused\n')
            values=initialize(state)
            self.assertEqual(values['UNRELATED_PROVIDER_KEY'],'unused')
            self.assertNotEqual(values['POSTGRES_PASSWORD'],'old-db-password-'*3)
            self.assertNotEqual(values['SERVICE_TOKEN'],'old-service-token-'*3)
            self.assertFalse((state/'previous-configuration').exists())
            self.assertEqual(initialize(state),values)
            # An active .env must never inherit settings from retired sidecars.
            (state/'assistant.json').write_text('{"enabled":true,"owner_id":"42","group_ids":[]}')
            self.assertEqual(initialize(state)['TELEGRAM_ENABLED'],'false')

    def test_no_setting_lists_the_groups_nocheh_serves_or_who_may_talk_there(self):
        # Nocheh serves a group once the owner adds it there (ADR-0253), and who may talk there is a member, managed on the
        # dashboard's Members page (step 3): a list left in .env is no setting, limits nobody, and reaches no service.
        from tools.operations.installation.configuration import ROOT, validate
        from tools.operations.installation.settings import save, view
        retired=('TELEGRAM_GROUP_IDS','TELEGRAM_GROUP_ACCESS')
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);initialize(state)
            values=read_env(env_path(state));values.update(TELEGRAM_GROUP_IDS='-10',TELEGRAM_GROUP_ACCESS='not even a list');write_env(env_path(state),values)
            # Whatever an old line holds, the rest of the settings still check and save.
            validate(load(state))
            save(state,{'TELEGRAM_BOT_NAMES':'Helper'},view(state)['revision'])
            self.assertEqual((load(state)['TELEGRAM_BOT_NAMES'],load(state)['TELEGRAM_GROUP_ACCESS']),('Helper','not even a list'))
            for key in retired:
                self.assertNotIn(key,[field['key'] for field in view(state)['fields']])
                with self.assertRaisesRegex(ValueError,'unsupported_setting'):save(state,{key:'{}'},view(state)['revision'])
        for name in ('docker-compose.yml','docker-compose.dev.yml','.env.example'):
            for key in retired:self.assertNotIn(key,(ROOT/name).read_text(),name)
        # No service reads the old member lists: the app's member directory is the only check.
        readers=[path for folder in ('services/telegram','services/hermes') for path in sorted((ROOT/folder).glob('*.py')) if not path.name.startswith('test_')]
        self.assertTrue(readers)
        for path in readers:self.assertNotIn('TELEGRAM_GROUP_ACCESS',path.read_text(),path.name)

    def test_isolated_state_does_not_use_root_credentials_or_shell_overrides(self):
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder)
            with self.assertRaises(ValueError): load(state)
            values=initialize(state)
            self.assertEqual(env_path(state),state.resolve()/'.env')
            with patch.dict(os.environ,{'SERVICE_TOKEN':'stale-shell-value'}):
                self.assertEqual(compose_environment(state)['SERVICE_TOKEN'],values['SERVICE_TOKEN'])

    def test_environment_policy_and_explicit_empty_secret(self):
        with patch.dict(os.environ,{'TELEGRAM_ENABLED':'true','TELEGRAM_OWNER_ID':'42','TELEGRAM_GROUP_IDS':'-10, -20','TELEGRAM_BOT_TOKEN':'','TELEGRAM_BOT_TOKEN_FILE':'/does/not/exist',
                                    'TELEGRAM_GROUP_ACCESS':'{"-10":{"granted":["77"],"denied":[]}}'},clear=True):
            # The owner and the served groups come from the app's served list (ADR-0252), and who may talk in a group from
            # its member directory (step 3), never from the environment.
            self.assertEqual(telegram_policy(),{'enabled':True})
            self.assertEqual(secret('TELEGRAM_BOT_TOKEN',required=False),'')
            with self.assertRaises(ValueError): secret('TELEGRAM_BOT_TOKEN')

    def test_a_saved_owner_id_changes_only_from_the_command_line(self):
        import re
        import sys
        import tools.cli.main as cli
        from tools.operations.installation.settings import OWNER_FROM_CLI, save, view
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);initialize(state)
            field=lambda:next(row for row in view(state)['fields'] if row['key']=='TELEGRAM_OWNER_ID')
            self.assertEqual((field()['editable'],field().get('changes_from')),(True,None),'the first set is on the dashboard')
            save(state,{'TELEGRAM_OWNER_ID':'42','TELEGRAM_BOT_TOKEN':'made-up-bot-token'},view(state)['revision'])
            self.assertEqual((field()['editable'],field()['changes_from']),(False,'cli'),'once saved, the dashboard shows it read-only')
            # The dashboard's save never changes or clears a saved ID; other settings still save.
            before=env_path(state).read_bytes()
            for value in ('77',''):
                with self.assertRaisesRegex(ValueError,'^'+re.escape(OWNER_FROM_CLI)+'$'):save(state,{'TELEGRAM_OWNER_ID':value},view(state)['revision'])
            self.assertEqual(env_path(state).read_bytes(),before)
            save(state,{'TELEGRAM_OWNER_ID':'42','TELEGRAM_BOT_NAMES':'Helper'},view(state)['revision'])
            self.assertEqual((load(state)['TELEGRAM_OWNER_ID'],load(state)['TELEGRAM_BOT_NAMES']),('42','Helper'))

            def command(*arguments):
                output=io.StringIO()
                with patch.object(sys,'argv',['nocheh',*arguments]),patch.object(cli,'STATE',state),patch.object(cli,'bootstrap'),\
                        contextlib.redirect_stdout(output),contextlib.redirect_stderr(io.StringIO()) as errors:
                    try:code=cli.main()
                    except SystemExit as exit:code=exit.code
                return code,errors.getvalue()
            # config set changes it. An ID that is also a member's is the owner's from then on: the member directory never
            # counts the owner's account as a member, and the Members page says so (step 3).
            self.assertEqual(command('config','set','TELEGRAM_OWNER_ID','55')[0],0)
            self.assertEqual(load(state)['TELEGRAM_OWNER_ID'],'55')
            # configure-telegram lists no group any more (ADR-0253): the owner adds Nocheh to a group from their own account.
            before=env_path(state).read_bytes()
            code,errors=command('configure-telegram','--owner-id','56','--group-id','-10')
            self.assertEqual(code,2);self.assertIn(' '.join(cli.GROUP_ID_RETIRED.split()),' '.join(errors.split()))
            self.assertEqual(env_path(state).read_bytes(),before)
            self.assertEqual(command('configure-telegram','--owner-id','56')[0],0)
            self.assertEqual((load(state)['TELEGRAM_OWNER_ID'],load(state)['TELEGRAM_ENABLED']),('56','true'))
            # Members are managed on the dashboard's Members page only: the command line has no group-access command.
            code,errors=command('group-access','list')
            self.assertEqual(code,2);self.assertIn("invalid choice: 'group-access'",errors)
            self.assertFalse((cli.ROOT/'tools/operations/security/group_access.py').exists())

    def test_apply_inside_make_dev_keeps_the_development_setup(self):
        from tools.operations.installation.configuration import compose_command, INSTALLATION_ROOT
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder)/'state';initialize(state)
            source=Path(folder)/'worktree';source.mkdir()
            installed=compose_command(state)
            self.assertNotIn('docker-compose.dev.yml',' '.join(installed))
            # Outside the dashboard container the setting is ignored.
            with patch.dict(os.environ,{'NOCHEH_DEV_COMPOSE_DIR':str(source)}):
                self.assertEqual(compose_command(state),installed)
            with patch.dict(os.environ,{'NOCHEH_DEV_COMPOSE_DIR':str(source),'NOCHEH_CONTAINER':'1'}):
                with self.assertRaises(ValueError):compose_command(state)
                (source/'docker-compose.dev.yml').write_text('services: {}\n')
                command=compose_command(state)
            self.assertEqual(command[command.index('--project-directory')+1],str(INSTALLATION_ROOT))
            self.assertEqual([command[i+1] for i,v in enumerate(command) if v=='-f'],
                             [str(source/'docker-compose.yml'),str(source/'docker-compose.dev.yml')])

    def test_apply_from_the_host_keeps_a_running_make_dev_stack(self):
        from subprocess import CompletedProcess
        from tools.operations.installation import configuration
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)/'installation';state=root/'data/local'
            source=Path(folder)/'worktree';source.mkdir()
            for name in ('docker-compose.yml','docker-compose.dev.yml'):(source/name).write_text('services: {}\n')
            with patch.object(configuration,'INSTALLATION_ROOT',root),patch.object(configuration,'DEFAULT_STATE',state),\
                 patch.dict(os.environ,{'NOCHEH_CONTAINER':''}):
                initialize(state)
                def running(ids,mounts='',code=0):
                    def run(arguments,**_):
                        output=ids if arguments[1]=='ps' else mounts
                        return CompletedProcess(arguments,code if arguments[1]=='ps' else 0,output,'')
                    return patch.object(configuration.subprocess,'run',side_effect=run)
                with running(''):
                    installed=configuration.compose_command(state)
                    self.assertNotIn('NOCHEH_DEV_SOURCE_ROOT',compose_environment(state))
                self.assertEqual(installed[installed.index('-f')+1],str(root/'docker-compose.yml'))
                with running('',code=1):self.assertEqual(configuration.compose_command(state),installed)
                with patch.object(configuration.subprocess,'run',side_effect=FileNotFoundError):
                    self.assertEqual(configuration.compose_command(state),installed)
                # After the dashboard's own apply the services carry its /dev-source Compose
                # files label; their source mount still names the checkout on this host.
                with running('app\n',f'{source}/src\n') as probe:
                    command=configuration.compose_command(state)
                    environment=compose_environment(state)
                    # Image builds and other projects keep the installed Compose file.
                    self.assertEqual(configuration.compose_command(state,development=False),installed)
                    self.assertEqual(configuration.compose_command(state,'nocheh-fixture'),installed+['-p','nocheh-fixture'])
                self.assertIn('label=com.docker.compose.project.working_dir='+str(root),probe.call_args_list[0].args[0])
                self.assertEqual(probe.call_args_list[1].args[0][-1],'app')
                self.assertEqual(command[command.index('--project-directory')+1],str(root))
                self.assertEqual([command[i+1] for i,v in enumerate(command) if v=='-f'],
                                 [str(source/'docker-compose.yml'),str(source/'docker-compose.dev.yml')])
                self.assertEqual(environment['NOCHEH_DEV_SOURCE_ROOT'],str(source))
                self.assertEqual(environment['NOCHEH_DEV_HERMES_BASE'],'nocheh-dev:hermes-base')
                # A stack whose checkout is not found on this host is refused, not replaced.
                for odd in ('', '/dev-source/src', f'{source}/dist', f'{source}/src\n{root}/src'):
                    with running('app\n',odd+'\n'),self.assertRaisesRegex(ValueError,'development_source_unavailable'):
                        configuration.compose_command(state)
                (source/'docker-compose.dev.yml').unlink()
                with running('app\n',f'{source}/src\n'),self.assertRaisesRegex(ValueError,'development_source_unavailable'):
                    configuration.compose_command(state)

    def test_native_admin_port_follows_isolated_archive_port(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder); values = initialize(state)
            values['NOCHEH_PORT'] = '8795'; write_env(env_path(state), values)
            self.assertEqual(compose_environment(state)['NOCHEH_NATIVE_ADMIN_PORT'], '8800')

    def test_every_compose_service_rotates_its_log_with_owner_adjustable_limits(self):
        import yaml
        from tools.operations.installation.configuration import ROOT,validate
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())
        for name,service in compose['services'].items():
            self.assertEqual(service.get('logging'),{'driver':'json-file','options':{
                'max-size':'${NOCHEH_LOG_MAX_SIZE:-10m}','max-file':'${NOCHEH_LOG_MAX_FILES:-3}'}},name)
        with tempfile.TemporaryDirectory() as folder:
            values=initialize(Path(folder))
            self.assertEqual((values['NOCHEH_LOG_MAX_SIZE'],values['NOCHEH_LOG_MAX_FILES']),('10m','3'))
            validate({**values,'NOCHEH_LOG_MAX_SIZE':'500k','NOCHEH_LOG_MAX_FILES':'10'})
            for key,bad in [('NOCHEH_LOG_MAX_SIZE','0m'),('NOCHEH_LOG_MAX_SIZE','10'),('NOCHEH_LOG_MAX_SIZE','10mb'),
                            ('NOCHEH_LOG_MAX_FILES','0'),('NOCHEH_LOG_MAX_FILES','1000'),('NOCHEH_LOG_MAX_FILES','')]:
                with self.assertRaises(ValueError,msg=key+'='+bad):validate({**values,key:bad})

    def test_the_database_viewer_asks_for_its_own_login_on_the_default_network(self):
        import yaml
        from tools.operations.installation.configuration import ROOT
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        viewer=compose['pgweb-archive']
        # The login comes from the environment, never the command line, and pgweb asks for it on every page.
        self.assertEqual({key:viewer['environment'][key] for key in ('PGWEB_AUTH_USER','PGWEB_AUTH_PASS')},
                         {'PGWEB_AUTH_USER':'owner','PGWEB_AUTH_PASS':'${NOCHEH_VIEWER_WEB_PASSWORD:-}'})
        self.assertFalse([part for part in viewer['command']+viewer['entrypoint'] if 'auth' in part.lower() and 'PGWEB_AUTH_PASS' not in part])
        self.assertEqual(viewer['entrypoint'][:2],['/bin/sh','-c']);self.assertIn('[ -z "$$PGWEB_AUTH_PASS" ]',viewer['entrypoint'][2])
        self.assertIn('exec /usr/bin/pgweb "$$@"',viewer['entrypoint'][2])
        self.assertIn('--readonly',viewer['command']);self.assertIn('--lock-session',viewer['command'])
        # Healthy only while it answers 401 without the login.
        self.assertEqual(viewer['healthcheck']['test'][0],'CMD-SHELL');self.assertRegex(viewer['healthcheck']['test'][1],r'%\{http_code\}.*" = 401$')
        # It keeps its restart policy and stays on the default network, with its port on loopback only.
        self.assertEqual(viewer['restart'],'unless-stopped');self.assertNotIn('networks',viewer)
        self.assertEqual(viewer['ports'],['127.0.0.1:${NOCHEH_VIEWER_PORT:-8782}:8081'])
        # The mini app and the dashboard read the same test-servers setting.
        self.assertEqual(compose['nocheh-miniapp']['environment']['TELEGRAM_TEST_ENVIRONMENT'],'${TELEGRAM_TEST_ENVIRONMENT:-}')

    def test_owner_sets_parallel_runs_and_replies_and_replies_never_exceed_runs(self):
        import yaml
        from tools.operations.installation.configuration import ROOT,validate
        from tools.operations.installation.settings import EDITABLE
        from services.hermes.environment import parallel
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        self.assertEqual(compose['hermes']['environment']['NOCHEH_PARALLEL_REPLIES'],'${NOCHEH_PARALLEL_REPLIES:-3}')
        self.assertEqual(compose['hermes-agent-sb']['environment']['NOCHEH_PARALLEL_RUNS'],'${NOCHEH_PARALLEL_RUNS:-4}')
        self.assertLessEqual({'NOCHEH_PARALLEL_RUNS','NOCHEH_PARALLEL_REPLIES'},EDITABLE)
        with tempfile.TemporaryDirectory() as folder:
            values=initialize(Path(folder))
            self.assertEqual((values['NOCHEH_PARALLEL_RUNS'],values['NOCHEH_PARALLEL_REPLIES']),('4','3'))
            for runs,replies in [('1','1'),('8','8'),('6','4')]:
                validate({**values,'NOCHEH_PARALLEL_RUNS':runs,'NOCHEH_PARALLEL_REPLIES':replies})
            for runs,replies in [('4','5'),('0','1'),('9','3'),('4','0'),('4',''),('',''),('4','2.5'),('04','3')]:
                with self.assertRaises(ValueError,msg=runs+'/'+replies):
                    validate({**values,'NOCHEH_PARALLEL_RUNS':runs,'NOCHEH_PARALLEL_REPLIES':replies})
        with patch.dict(os.environ,{},clear=True):self.assertEqual(parallel('NOCHEH_PARALLEL_REPLIES',3),3)
        with patch.dict(os.environ,{'NOCHEH_PARALLEL_REPLIES':'5'}):self.assertEqual(parallel('NOCHEH_PARALLEL_REPLIES',3),5)
        for bad in ('0','9','two','-1'):
            with patch.dict(os.environ,{'NOCHEH_PARALLEL_RUNS':bad}),self.assertRaises(ValueError,msg=bad):parallel('NOCHEH_PARALLEL_RUNS',4)

    def test_owner_chooses_the_pages_of_the_menu_and_the_choice_works_without_a_restart(self):
        import re
        from tools.operations.installation.configuration import DEFAULTS,MENU_PAGES,ROOT,validate
        from tools.operations.installation.settings import EDITABLE,LIVE,service_revision
        self.assertEqual(DEFAULTS['NOCHEH_MENU_HIDDEN'],'')
        self.assertIn('NOCHEH_MENU_HIDDEN',EDITABLE&LIVE)
        # The dashboard offers exactly the pages this setting takes.
        offered=re.search(r"menuPages = \[([^\]]*)\]",(ROOT/'dashboard/lib/page-tabs.ts').read_text()).group(1)
        self.assertEqual(tuple(re.findall(r"'([a-z]+)'",offered)),MENU_PAGES)
        with tempfile.TemporaryDirectory() as folder:
            values=initialize(Path(folder))
            for good in ('','keys','schedules,keys,usage,connections',','.join(MENU_PAGES)):
                validate({**values,'NOCHEH_MENU_HIDDEN':good})
            for bad in ('settings','home','tasks','keys,keys','keys, usage','keys,','Keys','all'):
                with self.subTest(bad=bad),self.assertRaisesRegex(ValueError,'NOCHEH_MENU_HIDDEN'):
                    validate({**values,'NOCHEH_MENU_HIDDEN':bad})
            self.assertEqual(service_revision({**values,'NOCHEH_MENU_HIDDEN':'keys'}),service_revision(values))

    def test_owner_sets_delivery_log_retention_for_hermes_and_the_telegram_bot(self):
        import yaml
        from tools.operations.installation.configuration import ROOT,validate
        from tools.operations.installation.settings import EDITABLE
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        # One owner setting prunes Hermes's managed-run receipts, the bot's delivery journals and the app's send records.
        for service in ('hermes','nocheh-telegram','nocheh-app'):
            self.assertEqual(compose[service]['environment']['NOCHEH_HERMES_JOURNAL_RETENTION_DAYS'],'${NOCHEH_HERMES_JOURNAL_RETENTION_DAYS:-0}',service)
        self.assertIn('NOCHEH_HERMES_JOURNAL_RETENTION_DAYS',EDITABLE)
        with tempfile.TemporaryDirectory() as folder:
            values=initialize(Path(folder))
            self.assertEqual(values['NOCHEH_HERMES_JOURNAL_RETENTION_DAYS'],'0')
            self.assertEqual(values['NOCHEH_WORKFLOW_HISTORY_RETENTION_DAYS'],'0')
            for days in ('0','1','3650'):validate({**values,'NOCHEH_HERMES_JOURNAL_RETENTION_DAYS':days})
            for days in ('3651','-1','','x'):
                with self.assertRaises(ValueError,msg=days):validate({**values,'NOCHEH_HERMES_JOURNAL_RETENTION_DAYS':days})

    def test_owner_sets_guard_checks_at_once_for_hermes_and_preparation(self):
        import yaml
        from tools.operations.installation.configuration import ROOT,validate
        from tools.operations.installation.settings import EDITABLE
        from services.hermes.environment import parallel
        compose=yaml.safe_load((ROOT/'docker-compose.yml').read_text())['services']
        for service in ('hermes','nocheh-app'):
            self.assertEqual(compose[service]['environment']['NOCHEH_PARALLEL_GUARD_CHECKS'],'${NOCHEH_PARALLEL_GUARD_CHECKS:-3}',service)
        self.assertIn('NOCHEH_PARALLEL_GUARD_CHECKS',EDITABLE)
        with tempfile.TemporaryDirectory() as folder:
            values=initialize(Path(folder))
            self.assertEqual(values['NOCHEH_PARALLEL_GUARD_CHECKS'],'3')
            for checks in ('1','4'):validate({**values,'NOCHEH_PARALLEL_GUARD_CHECKS':checks})
            for checks in ('0','5','','x','03'):
                with self.assertRaises(ValueError,msg=checks):validate({**values,'NOCHEH_PARALLEL_GUARD_CHECKS':checks})
        with patch.dict(os.environ,{'NOCHEH_PARALLEL_GUARD_CHECKS':'4'}):self.assertEqual(parallel('NOCHEH_PARALLEL_GUARD_CHECKS',3,4),4)
        with patch.dict(os.environ,{'NOCHEH_PARALLEL_GUARD_CHECKS':'5'}),self.assertRaises(ValueError):parallel('NOCHEH_PARALLEL_GUARD_CHECKS',3,4)

    def test_settings_validate_and_reach_the_app_and_the_telegram_bot(self):
        import yaml
        from tools.operations.installation.configuration import DEFAULTS, ROOT, validate
        from tools.operations.installation.settings import EDITABLE
        # The product name addresses the bot by default.
        names = 'Nocheh,نوچه'
        services = yaml.safe_load((ROOT / 'docker-compose.yml').read_text())['services']
        # The app decides addressing; the bot shows typing and reactions; Hermes gets neither.
        app, bot, hermes = (services[name]['environment'] for name in ('nocheh-app', 'nocheh-telegram', 'hermes'))
        # Without a colon, Compose keeps an owner's empty list instead of restoring the defaults.
        self.assertEqual((app['TELEGRAM_GROUP_REPLIES'], app['TELEGRAM_BOT_NAMES']),
                         ('${TELEGRAM_GROUP_REPLIES:-addressed}', '${TELEGRAM_BOT_NAMES-'+names+'}'))
        self.assertEqual((DEFAULTS['TELEGRAM_GROUP_REPLIES'], DEFAULTS['TELEGRAM_BOT_NAMES']), ('addressed', names))
        self.assertLessEqual({'TELEGRAM_GROUP_REPLIES', 'TELEGRAM_BOT_NAMES', 'TELEGRAM_TOPIC_MEMORY', 'TELEGRAM_TYPING', 'TELEGRAM_REACTIONS'}, EDITABLE)
        self.assertEqual((bot['NOCHEH_OFF_RECORD_TAGS'], DEFAULTS['NOCHEH_OFF_RECORD_TAGS']), ('${NOCHEH_OFF_RECORD_TAGS-OTR,OFR,credential}', 'OTR,OFR,credential'))
        self.assertIn('NOCHEH_OFF_RECORD_TAGS', EDITABLE)
        self.assertEqual((bot['TELEGRAM_TYPING'], DEFAULTS['TELEGRAM_TYPING']), ('${TELEGRAM_TYPING:-true}', 'true'))
        self.assertEqual((bot['TELEGRAM_REACTIONS'], DEFAULTS['TELEGRAM_REACTIONS']), ('${TELEGRAM_REACTIONS:-true}', 'true'))
        moved = {'TELEGRAM_BOT_TOKEN', 'NOCHEH_CAPTURE_ENABLED', 'TELEGRAM_GROUP_REPLIES', 'TELEGRAM_BOT_NAMES', 'TELEGRAM_TYPING', 'TELEGRAM_REACTIONS'}
        self.assertEqual(moved & set(hermes), set())
        self.assertEqual({'TELEGRAM_TYPING', 'TELEGRAM_REACTIONS', 'TELEGRAM_BOT_TOKEN'} & set(app), set())
        # Storage services decide recall scope, so the topic-memory choice reaches every service sharing the base environment.
        storage = yaml.safe_load((ROOT / 'docker-compose.yml').read_text())['x-service']['environment']
        self.assertEqual((storage['TELEGRAM_TOPIC_MEMORY'], DEFAULTS['TELEGRAM_TOPIC_MEMORY']), ('${TELEGRAM_TOPIC_MEMORY:-group}', 'group'))
        base = {**DEFAULTS, 'NOCHEH_ARCHIVE_PASSWORD': 'a' * 64, 'NOCHEH_DERIVED_PASSWORD': 'b' * 64, 'NOCHEH_CONTROL_PASSWORD': 'c' * 64,
                'INNGEST_EVENT_KEY': 'd' * 64, 'INNGEST_SIGNING_KEY': 'e' * 64, 'INNGEST_POSTGRES_PASSWORD': 'f' * 64,
                'POSTGRES_PASSWORD': 'p' * 24, 'SERVICE_TOKEN': 's' * 24}
        validate(base)
        validate({**base, 'TELEGRAM_GROUP_REPLIES': 'all', 'TELEGRAM_BOT_NAMES': ''})
        validate({**base, 'NOCHEH_OFF_RECORD_TAGS': ''})
        validate({**base, 'TELEGRAM_TOPIC_MEMORY': 'topic', 'TELEGRAM_TYPING': 'false', 'TELEGRAM_REACTIONS': 'false'})
        for key, bad in (('TELEGRAM_GROUP_REPLIES', 'some'), ('TELEGRAM_BOT_NAMES', 'n' * 33), ('TELEGRAM_TOPIC_MEMORY', 'chat'), ('TELEGRAM_TYPING', 'yes'), ('TELEGRAM_REACTIONS', 'on'), ('NOCHEH_OFF_RECORD_TAGS', 'two words')):
            with self.assertRaises(ValueError, msg=key):
                validate({**base, key: bad})

    def test_off_the_record_tags_are_saved_as_plain_names(self):
        from tools.operations.archive.archive import off_record_tags
        from tools.operations.installation.settings import save, view
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder); initialize(state)
            self.assertEqual(off_record_tags(state), ('OTR', 'OFR', 'credential'))
            save(state, {'NOCHEH_OFF_RECORD_TAGS': '#OTR, otr ,#secret'}, view(state)['revision'])
            self.assertEqual((load(state)['NOCHEH_OFF_RECORD_TAGS'], off_record_tags(state)), ('OTR,secret', ('OTR', 'secret')))
            with self.assertRaisesRegex(ValueError, 'NOCHEH_OFF_RECORD_TAGS'):
                save(state, {'NOCHEH_OFF_RECORD_TAGS': 'OTR,two words'}, view(state)['revision'])
            save(state, {'NOCHEH_OFF_RECORD_TAGS': ''}, view(state)['revision'])
            self.assertEqual(off_record_tags(state), ())

    def test_separate_storage_credentials_are_private_stable_and_explicitly_selected(self):
        from tools.operations.installation.configuration import compose_command,validate
        from tools.operations.installation.settings import view,save
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);values=initialize(state)
            names=['NOCHEH_'+name+'_PASSWORD' for name in ('ARCHIVE','DERIVED','CONTROL')]
            self.assertEqual(values['NOCHEH_STORAGE_LAYOUT'],'original-only-v1')
            self.assertEqual(len(set(values[name] for name in names)),3)
            self.assertEqual(initialize(state),values)
            fields=view(state)
            for name in names:
                self.assertNotIn(values[name],str(fields))
                with self.assertRaisesRegex(ValueError,'unsupported_setting'):save(state,{name:'replacement'},fields['revision'])
            with self.assertRaisesRegex(ValueError,'unsupported_setting'):save(state,{'NOCHEH_STORAGE_LAYOUT':'original-only-v1'},fields['revision'])
            with patch.dict(os.environ,{'NOCHEH_STORAGE_LAYOUT':'original-only-v1'}):
                self.assertEqual(compose_command(state).count('-f'),1)
                self.assertEqual(compose_environment(state)['NOCHEH_STORAGE_LAYOUT'],'original-only-v1')
            values['NOCHEH_STORAGE_LAYOUT']='original-only-v1';validate(values);write_env(env_path(state),values)
            self.assertTrue(compose_command(state)[-1].endswith('/docker-compose.yml'))
            with self.assertRaises(ValueError):validate({**values,'NOCHEH_STORAGE_LAYOUT':'legacy'})
            for bad in ['',values[names[0]],values['POSTGRES_PASSWORD']]:
                with self.assertRaises(ValueError):validate({**values,names[1]:bad})


class AgentKeyTests(unittest.TestCase):
    """The agent login and Hermes's session token (ADR-0295): generated, distinct, cut over once, rotated on request."""
    KEYS=('SERVICE_TOKEN','AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN','NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN')

    def test_init_generates_every_key_distinct_and_keeps_them(self):
        from tools.operations.installation.configuration import validate,DEFAULTS
        from tools.operations.installation.settings import EDITABLE,view
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);values=initialize(state)
            keys=[values[name] for name in self.KEYS]
            self.assertTrue(all(len(key)>=32 for key in keys));self.assertEqual(len(set(keys)),len(keys))
            self.assertFalse((state/'admin/restart-cached').exists(),'a fresh .env has nothing to restart')
            self.assertEqual(initialize(state),values,'stable once made')
            for name in ('AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN'):
                self.assertNotIn(name,DEFAULTS);self.assertNotIn(name,EDITABLE)
                self.assertNotIn(name,[field['key'] for field in view(state)['fields']])
                self.assertNotIn(values[name],str(view(state)))
                # Empty passes, so an older .env still loads before init, up or make dev fills it.
                validate({**values,name:''})
                for other in self.KEYS:
                    if other!=name:
                        with self.subTest(name=name,other=other),self.assertRaisesRegex(ValueError,'differ from every other Nocheh key'):
                            validate({**values,name:values[other]})
                with self.assertRaisesRegex(ValueError,name+' must contain at least 32'):validate({**values,name:'k'*31})
            for name in ('NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN'):
                with self.assertRaises(ValueError):validate({**values,name:values['AGENT_KEY']})

    def test_init_and_up_save_the_docker_socket_group_on_linux_only(self):
        # Nothing sets NOCHEH_DOCKER_GID beforehand: on Linux the socket's group is the docker group, not Compose's default 0.
        from tools.operations.installation import configuration
        with tempfile.TemporaryDirectory() as folder:
            socket=Path(folder)/'docker.sock';socket.touch();group=str(socket.stat().st_gid);state=Path(folder)/'linux'
            with patch.object(configuration,'DOCKER_SOCKET',socket),patch.dict(os.environ):
                os.environ.pop('NOCHEH_CONTAINER',None)
                with patch.object(configuration.sys,'platform','linux'):
                    self.assertEqual(initialize(state)['NOCHEH_DOCKER_GID'],group)
                    self.assertEqual(compose_environment(state)['NOCHEH_DOCKER_GID'],group)
                    # A reinstalled Docker with another group: the next init or up follows it.
                    write_env(env_path(state),{**load(state),'NOCHEH_DOCKER_GID':'4242'})
                    self.assertEqual(initialize(state)['NOCHEH_DOCKER_GID'],group)
                    with patch.object(configuration,'DOCKER_SOCKET',Path(folder)/'missing.sock'):
                        self.assertEqual(initialize(state)['NOCHEH_DOCKER_GID'],group,'no socket: the saved line stays')
                with patch.object(configuration.sys,'platform','linux'),patch.dict(os.environ,{'NOCHEH_CONTAINER':'1'}):
                    # A dashboard backup runs init inside a container, which on a Mac also says linux: the host's line stays.
                    write_env(env_path(state),{**load(state),'NOCHEH_DOCKER_GID':'4242'})
                    self.assertEqual(initialize(state)['NOCHEH_DOCKER_GID'],'4242')
                    write_env(env_path(state),{**load(state),'NOCHEH_DOCKER_GID':group})
                with patch.object(configuration.sys,'platform','darwin'):
                    # On macOS the socket the containers see stays root's: Compose's default 0, also for a .env made on Linux.
                    self.assertNotIn('NOCHEH_DOCKER_GID',initialize(Path(folder)/'mac'))
                    initialize(state);self.assertNotIn('NOCHEH_DOCKER_GID',read_env(env_path(state)))

    def test_the_first_run_without_an_agent_login_replaces_the_master_key_once(self):
        import json
        from tools.operations.installation.settings import view,service_revision,revision,LIVE,RETIRED_DEFAULTS
        from tools.operations.installation.configuration import DEFAULTS
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);values=initialize(state)
            old={key:value for key,value in values.items() if key not in ('AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN')}
            write_env(env_path(state),old)
            # What a build before the agent login recorded at Apply: generated keys counted too.
            defaults={**RETIRED_DEFAULTS,**DEFAULTS}
            (state/'admin/applied.json').write_text(json.dumps({'revision':revision({k:v for k,v in load(state).items() if k not in LIVE and defaults.get(k)!=v})}))
            values=initialize(state)
            self.assertNotEqual(values['SERVICE_TOKEN'],old['SERVICE_TOKEN'],'Hermes knew the old master key')
            self.assertEqual(len({values[name] for name in self.KEYS}),len(self.KEYS))
            for name in ('POSTGRES_PASSWORD','NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN','NOCHEH_ARCHIVE_PASSWORD'):self.assertEqual(values[name],old[name])
            marker=state/'admin/restart-cached'
            self.assertTrue(marker.is_file());self.assertEqual(marker.stat().st_mode&0o777,0o600)
            self.assertEqual(view(state)['apply_state'],'current','a cutover asks for no Apply')
            self.assertEqual(json.loads((state/'admin/applied.json').read_text())['revision'],service_revision(load(state)))
            marker.unlink()
            self.assertEqual(initialize(state),values,'once: the agent login is there now');self.assertFalse(marker.exists())

    def test_make_dev_cuts_over_the_operating_env_too(self):
        from tools.cli import main
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);(root/'data/local').mkdir(parents=True)
            saved={'NOCHEH_CONFIG_VERSION':'1','SERVICE_TOKEN':'o'*40,'NOCHEH_BOX_TOKEN':'b'*40,'NOCHEH_MACHINE_TOKEN':'m'*40}
            write_env(root/'.env',saved)
            with patch('tools.development.live_dev.operating_root',return_value=root),\
                 patch('tools.development.live_dev.operating_config',side_effect=lambda r:dict(read_env(r/'.env'))),\
                 patch('tools.operations.installation.workspaces.images',return_value='nocheh'):
                main.development_box_token()
                first=read_env(root/'.env')
                self.assertNotEqual(first['SERVICE_TOKEN'],'o'*40);self.assertEqual(first['NOCHEH_BOX_TOKEN'],'b'*40)
                self.assertTrue(all(len(first[name])>=32 for name in self.KEYS))
                self.assertTrue((root/'data/local/admin/restart-cached').exists())
                (root/'data/local/admin/restart-cached').unlink()
                main.development_box_token()
                self.assertEqual(read_env(root/'.env'),first);self.assertFalse((root/'data/local/admin/restart-cached').exists())

    def test_rotate_keys_applies_new_keys_and_restarts_what_caches_them(self):
        from tools.operations.installation import settings
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);old=initialize(state);said=[]
            from types import SimpleNamespace
            def ran(command,**options):return SimpleNamespace(returncode=0,stdout='nocheh-app\nnocheh-dashboard\nnocheh-executor\n' if 'ps' in command else '')
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=ran) as run,\
                 patch('tools.operations.installation.settings.refresh_honcho',return_value='skipped'),\
                 patch('tools.operations.installation.settings.rebuild_memory',return_value='skipped'),\
                 patch('tools.operations.installation.settings.mini_app.menu_button',return_value='skipped'):
                self.assertEqual(settings.rotate_keys(state,said.append),0)
            new=load(state)
            for name in ('SERVICE_TOKEN','AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN'):self.assertNotEqual(new[name],old[name])
            for name in ('NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN','POSTGRES_PASSWORD'):self.assertEqual(new[name],old[name])
            commands=[call.args[0] for call in run.call_args_list]
            self.assertIn('up',commands[0]);self.assertEqual([command[-2:] for command in commands[-2:]],[['restart','nocheh-executor'],['restart','nocheh-dashboard']],'the dashboard last')
            self.assertFalse((state/'admin/restart-cached').exists());self.assertFalse((state/'admin/previous.env').exists())
            self.assertIn('Answer privately buttons',said[0]);self.assertFalse(any(new[name] in said[0] for name in self.KEYS))
            self.assertEqual(settings.view(state)['apply_state'],'current')
            # The services do not come back: apply puts the old keys back.
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=[SimpleNamespace(returncode=code) for code in (1,0,0)]) as run:
                self.assertEqual(settings.rotate_keys(state,said.append),1)
            self.assertEqual({name:load(state)[name] for name in self.KEYS},{name:new[name] for name in self.KEYS})
            self.assertEqual(said[-1],'Rotation failed; the old keys are back')
            self.assertTrue((state/'admin/restart-cached').exists(),'the next up restarts them anyway')
            self.assertFalse(any('restart' in call.args[0] for call in run.call_args_list))
            # A stopped executor stays stopped.
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=lambda command,**options:SimpleNamespace(
                    returncode=0,stdout='nocheh-dashboard\n' if 'ps' in command else '')) as run:
                settings.restart_cached(state)
            self.assertEqual(run.call_args_list[-1].args[0][-2:],['restart','nocheh-dashboard'])
            self.assertFalse((state/'admin/restart-cached').exists())

    def test_stop_everything_makes_a_new_agent_login_alone(self):
        # "Stop everything now" (ADR-0307): a new agent login, applied at once; the master key and session token stay, so the
        # dashboard and executor keep theirs and are not restarted, even with a marker an earlier key change left. Once it is
        # in use, keys are closed again. Services that do not come back get the old login again, and the next Stop may run.
        from tools.operations.installation import settings
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);old=initialize(state);steps=[];closes=[]
            (state/'admin').mkdir(exist_ok=True);(state/'admin/restart-cached').touch()
            def ran(command,**options):return SimpleNamespace(returncode=0,stdout='nocheh-dashboard\nnocheh-executor\n' if 'ps' in command else '')
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=ran) as run,\
                 patch('tools.operations.installation.settings.refresh_honcho',return_value='skipped'),\
                 patch('tools.operations.installation.settings.rebuild_memory',return_value='skipped'),\
                 patch('tools.operations.installation.settings.mini_app.menu_button',return_value='skipped'):
                result=settings.rotate_agent_login(state,steps.append,close_keys=lambda:closes.append(load(state)['AGENT_KEY']))
            self.assertEqual((result['status'],result['keys_closed']),('applied',True))
            new=load(state)
            self.assertNotEqual(new['AGENT_KEY'],old['AGENT_KEY']);self.assertEqual(closes,[new['AGENT_KEY']],'keys close again once the new login is in use')
            for name in ('SERVICE_TOKEN','NOCHEH_HERMES_SESSION_TOKEN','NOCHEH_BOX_TOKEN','NOCHEH_MACHINE_TOKEN','POSTGRES_PASSWORD'):self.assertEqual(new[name],old[name],name)
            self.assertEqual(steps,['restarting','memory','telegram','closing_keys'])
            self.assertFalse(any('restart' in call.args[0] for call in run.call_args_list),'no dashboard or executor restart')
            self.assertFalse((state/'admin/previous.env').exists());self.assertTrue((state/'admin/restart-cached').exists(),'the marker waits for the next up')
            # A close that fails is said, and the login stays.
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=ran),\
                 patch('tools.operations.installation.settings.refresh_honcho',return_value='skipped'),\
                 patch('tools.operations.installation.settings.rebuild_memory',return_value='skipped'),\
                 patch('tools.operations.installation.settings.mini_app.menu_button',return_value='skipped'):
                def refused():raise ValueError('storage down')
                self.assertEqual(settings.rotate_agent_login(state,close_keys=refused)['keys_closed'],False)
            new=load(state)
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=[SimpleNamespace(returncode=code) for code in (1,0,0)]):
                self.assertEqual(settings.rotate_agent_login(state,close_keys=lambda:self.fail('no close'))['status'],'apply_failed')
            self.assertEqual(load(state)['AGENT_KEY'],new['AGENT_KEY'],'the old login is back')
            self.assertFalse((state/'admin/previous.env').exists(),'nothing waits to apply after the rollback')

    def test_stop_everything_waits_for_saved_settings_not_yet_applied(self):
        # Saved settings not yet applied would restart with the new login: it waits, and changes nothing. A previous.env that
        # waits for nothing (saves that came back to what is applied, or a failed Apply) does not hold it up.
        from tools.operations.installation import settings
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);initialize(state);(state/'admin').mkdir(exist_ok=True)
            env=settings.env_path(state);saved=env.read_bytes()
            with patch('tools.operations.installation.settings.view',return_value={'apply_state':'pending'}),\
                 patch('tools.operations.installation.settings.subprocess.run',side_effect=AssertionError('no restart')):
                self.assertEqual(settings.rotate_agent_login(state,close_keys=lambda:self.fail('no close')),{'status':'settings_pending_apply'})
            self.assertEqual(env.read_bytes(),saved,'the login stays')
            write_env(state/'admin/previous.env',{**load(state),'AGENT_KEY':'stale-'+'x'*40})
            def ran(command,**options):return SimpleNamespace(returncode=0,stdout='')
            with patch('tools.operations.installation.settings.view',return_value={'apply_state':'current'}),\
                 patch('tools.operations.installation.settings.subprocess.run',side_effect=ran),\
                 patch('tools.operations.installation.settings.refresh_honcho',return_value='skipped'),\
                 patch('tools.operations.installation.settings.rebuild_memory',return_value='skipped'),\
                 patch('tools.operations.installation.settings.mini_app.menu_button',return_value='skipped'):
                self.assertEqual(settings.rotate_agent_login(state,close_keys=lambda:None)['status'],'applied')
            self.assertFalse((state/'admin/previous.env').exists())
            # Neither the services nor the rollback come back: .env is the old login again, so nothing waits to apply.
            before=load(state)['AGENT_KEY']
            with patch('tools.operations.installation.settings.view',return_value={'apply_state':'current'}),\
                 patch('tools.operations.installation.settings.subprocess.run',side_effect=[SimpleNamespace(returncode=1)]*3):
                result=settings.rotate_agent_login(state,close_keys=lambda:self.fail('no close'))
            self.assertEqual((result['status'],result['rolled_back']),('apply_failed',False))
            self.assertEqual(load(state)['AGENT_KEY'],before);self.assertFalse((state/'admin/previous.env').exists())

    def test_apply_after_a_cutover_restarts_what_caches_the_keys(self):
        from tools.operations.installation import settings
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);initialize(state);(state/'admin').mkdir(exist_ok=True);(state/'admin/restart-cached').touch()
            def ran(command,**options):return SimpleNamespace(returncode=0,stdout='nocheh-dashboard\nnocheh-executor\n' if 'ps' in command else '')
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=ran) as run,\
                 patch('tools.operations.installation.settings.refresh_honcho',return_value='skipped'),\
                 patch('tools.operations.installation.settings.rebuild_memory',return_value='skipped'),\
                 patch('tools.operations.installation.settings.mini_app.menu_button',return_value='skipped'):
                self.assertEqual(settings.apply(state)['status'],'applied')
            self.assertEqual(run.call_args_list[-1].args[0][-2:],['restart','nocheh-dashboard'])
            self.assertFalse((state/'admin/restart-cached').exists())
            # Without the marker, Apply restarts neither.
            with patch('tools.operations.installation.settings.subprocess.run',side_effect=ran) as run,\
                 patch('tools.operations.installation.settings.refresh_honcho',return_value='skipped'),\
                 patch('tools.operations.installation.settings.rebuild_memory',return_value='skipped'),\
                 patch('tools.operations.installation.settings.mini_app.menu_button',return_value='skipped'):
                settings.apply(state)
            self.assertFalse(any('restart' in call.args[0] for call in run.call_args_list))

    def test_a_cutover_puts_the_new_keys_in_the_rollback_baseline(self):
        from tools.operations.installation.configuration import read_env,write_env,env_path
        with tempfile.TemporaryDirectory() as folder:
            state=Path(folder);initialize(state);values=load(state)
            old={key:value for key,value in read_env(env_path(state)).items() if key not in ('AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN')}
            write_env(env_path(state),old);(state/'admin').mkdir(exist_ok=True);write_env(state/'admin/previous.env',old)
            initialize(state);new=load(state);baseline=read_env(state/'admin/previous.env')
            self.assertNotEqual(new['SERVICE_TOKEN'],old['SERVICE_TOKEN'])
            for name in ('SERVICE_TOKEN','AGENT_KEY','NOCHEH_HERMES_SESSION_TOKEN'):self.assertEqual(baseline[name],new[name])
            self.assertEqual(baseline['POSTGRES_PASSWORD'],values['POSTGRES_PASSWORD'])

    def test_restore_of_an_older_backup_gets_the_new_keys(self):
        from tools.operations.installation.configuration import cut_over,generate,ROTATED
        config={'SERVICE_TOKEN':'o'*40,'NOCHEH_BOX_TOKEN':'b'*40}
        self.assertTrue(cut_over(config));generate(config,ROTATED)
        self.assertNotEqual(config['SERVICE_TOKEN'],'o'*40);self.assertTrue(config['AGENT_KEY'] and config['NOCHEH_HERMES_SESSION_TOKEN'])
        self.assertFalse(cut_over(config));self.assertFalse(cut_over({}),'a fresh .env has no key to drop')
        source=(Path(__file__).resolve().parents[2]/'tools/operations/installation/operations.py').read_text()
        self.assertIn("if manifest['version']>1 and not config.get('AGENT_KEY'):cut_over(config);generate(config,ROTATED)",source)

    def test_hermes_test_runners_give_the_agent_login_and_never_the_master_key(self):
        source=(Path(__file__).resolve().parents[2]/'tools/cli/main.py').read_text()
        self.assertIn("('-e', 'AGENT_KEY=test-agent-key-' + 'a' * 26) if tests == 'services/hermes' else ('-e', 'SERVICE_TOKEN=test-service-token')",source)
        self.assertGreaterEqual(len('test-agent-key-'+'a'*26),32)
