"""Operations around nocheh-whatsapp, the only WhatsApp linked device: linking from the dashboard, the owner's number,
backups and restores, Health and resets. Synthetic numbers only."""

import contextlib
import io
import json
import re
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from tools.operations.archive import whatsapp_link
from tools.operations.installation import admin_operations, configuration, operations
from tools.operations.installation.configuration import DEFAULTS, validate, whatsapp_number
from tools.operations.provider import monitoring, problems

OPERATIONS = 'tools.operations.installation.operations'
OWNER, SPARE = 'pn:15550000001', '15550000002'
# Telegram on, with a synthetic owner and token: the owner's private chat starts there.
TELEGRAM = {'TELEGRAM_ENABLED': 'true', 'TELEGRAM_OWNER_ID': '100000001', 'TELEGRAM_BOT_TOKEN': '100000002:synthetic-token'}
EXPIRES = '2026-01-01T10:03:00.000Z'


def door(*answers, returncode=0):
    """A fake `compose exec` into the door: each call prints the next answer as the pairing command would."""
    calls, queue = [], list(answers)
    def run(command, **kwargs):
        calls.append((command, kwargs))
        answer = queue.pop(0)
        if isinstance(answer, BaseException): raise answer
        return SimpleNamespace(returncode=returncode, stdout=answer if isinstance(answer, str) else json.dumps(answer) + '\n')
    return run, calls


class WhatsAppLinkTests(unittest.TestCase):
    def setUp(self):
        self.values = {'WHATSAPP_ENABLED': 'true', 'WHATSAPP_OWNER_ID': OWNER}
        patches = [patch.object(whatsapp_link, 'compose', return_value=(['fixture'], {'COMPOSE_PROJECT_NAME': 'nocheh-test'})),
                   patch.object(whatsapp_link, 'load', side_effect=lambda state: self.values)]
        for item in patches: item.start(); self.addCleanup(item.stop)

    def ask(self, function, *arguments, answers):
        run, calls = door(*answers)
        with patch.object(whatsapp_link.subprocess, 'run', side_effect=run):
            return function(None, *arguments), calls

    def test_each_action_runs_the_doors_pairing_command_inside_its_container_with_a_bounded_wait(self):
        _, calls = self.ask(whatsapp_link.status, answers=[{'state': 'unlinked', 'error_code': None}])
        command, options = calls[0]
        self.assertEqual(command, ['fixture', 'exec', '-T', 'nocheh-whatsapp', 'node', 'dist/src/whatsapp/pair.js', 'status'])
        self.assertEqual((options['timeout'], options['check'], options['capture_output']), (whatsapp_link.TIMEOUT, False, True))
        _, calls = self.ask(whatsapp_link.pair, '+1 (555) 000-0002',
                            answers=[{'state': 'pairing', 'code': 'ABCD2345', 'expires_at': EXPIRES}])
        self.assertEqual(calls[0][0][-2:], ['pair', SPARE])
        _, calls = self.ask(whatsapp_link.unlink, answers=[{'state': 'unlinked'}])
        self.assertEqual(calls[0][0][-1], 'unlink')

    def test_status_passes_on_only_what_the_dashboard_shows(self):
        result, _ = self.ask(whatsapp_link.status, answers=['log noise\n' + json.dumps({
            'state': 'connected', 'error_code': None, 'account': 'pn:15550000002', 'account_name': '  Spare\n phone ',
            'pairing': {'code': 'ABCD2345', 'expires_at': EXPIRES}, 'retry_at': None, 'extra': 'dropped'}) + '\n'])
        # The last line is the answer; a pairing code shows only while a code is waiting.
        self.assertEqual(result, {'state': 'connected', 'error_code': None, 'account': 'pn:15550000002',
                                  'account_name': 'Spare phone', 'pairing': None, 'retry_at': None})
        result, _ = self.ask(whatsapp_link.status, answers=[{
            'state': 'pairing', 'error_code': 'Not A Code', 'account': '+15550000002', 'account_name': 7,
            'pairing': {'code': 'abcd-2345', 'expires_at': EXPIRES}, 'retry_at': 'soon'}])
        self.assertEqual(result, {'state': 'pairing', 'error_code': None, 'account': None, 'account_name': None,
                                  'pairing': {'code': 'ABCD2345', 'expires_at': EXPIRES}, 'retry_at': None})
        # A code that is not WhatsApp's shape is never shown.
        result, _ = self.ask(whatsapp_link.status, answers=[{'state': 'pairing', 'pairing': {'code': '<b>1</b>', 'expires_at': EXPIRES}}])
        self.assertIsNone(result['pairing'])

    def test_status_with_whatsapp_off_does_not_ask_the_door(self):
        self.values['WHATSAPP_ENABLED'] = 'false'
        result, calls = self.ask(whatsapp_link.status, answers=[])
        self.assertEqual((result['state'], calls), ('disabled', []))

    def test_a_door_that_cannot_be_asked_fails_with_one_code(self):
        for answer in (subprocess.TimeoutExpired(['fixture'], 90), OSError('no docker'), '', 'not json\n', '[1,2]\n',
                       json.dumps({'state': 'x' * 70000})):
            with self.subTest(answer=str(answer)[:40]), self.assertRaisesRegex(ValueError, '^whatsapp_door_unavailable$'):
                self.ask(whatsapp_link.status, answers=[answer])

    def test_the_doors_refusals_come_back_as_codes_and_anything_else_as_a_fixed_one(self):
        with self.assertRaisesRegex(ValueError, '^whatsapp_already_linked$'):
            self.ask(whatsapp_link.pair, SPARE, answers=[{'error': 'whatsapp_already_linked'}])
        for refusal in ({'error': 'Something <b>odd</b>'}, {'state': 'pairing', 'code': 'short', 'expires_at': EXPIRES},
                        {'state': 'connected', 'code': 'ABCD2345', 'expires_at': EXPIRES}, {'state': 'pairing', 'code': 'ABCD2345'}):
            with self.subTest(refusal=refusal), self.assertRaisesRegex(ValueError, '^whatsapp_link_failed$'):
                self.ask(whatsapp_link.pair, SPARE, answers=[refusal])
        with self.assertRaisesRegex(ValueError, '^whatsapp_link_failed$'):
            self.ask(whatsapp_link.status, answers=[{'state': 'hacked'}])

    def test_pairing_refuses_a_bad_number_the_owners_own_and_whatsapp_off_before_asking_the_door(self):
        for phone in ('', '12345', '+0 555 000 0002', '1555000000212345678', 'call me', None, '1' * 41):
            with self.subTest(phone=phone), self.assertRaisesRegex(ValueError, '^whatsapp_phone_invalid$'):
                self.ask(whatsapp_link.pair, phone, answers=[])
        with self.assertRaisesRegex(ValueError, '^whatsapp_phone_is_owner$'):
            self.ask(whatsapp_link.pair, '+1 555 000 0001', answers=[])
        self.values['WHATSAPP_ENABLED'] = 'false'
        with self.assertRaisesRegex(ValueError, '^whatsapp_off$'):
            self.ask(whatsapp_link.pair, SPARE, answers=[])
        self.assertEqual(whatsapp_link.phone_digits('0044 7700 900123'), '447700900123')

    def test_the_dashboard_and_the_cli_reach_these_actions(self):
        from tools.runtime import management
        with patch.object(whatsapp_link, 'status', return_value={'state': 'unlinked'}) as status, \
                patch.object(whatsapp_link, 'pair', return_value={'state': 'pairing'}) as pair, \
                patch.object(whatsapp_link, 'unlink', return_value={'state': 'unlinked'}) as unlink:
            management.dispatch({'operation': 'whatsapp.link_status'})
            management.dispatch({'operation': 'whatsapp.pair', 'request': {'phone': SPARE}})
            management.dispatch({'operation': 'whatsapp.unlink'})
        self.assertEqual((status.call_count, pair.call_args.args[1], unlink.call_count), (1, SPARE, 1))
        import sys
        import tools.cli.main as cli
        def command(*arguments):
            output = io.StringIO()
            with patch.object(sys, 'argv', ['nocheh', 'whatsapp-link', *arguments]), contextlib.redirect_stdout(output), \
                    contextlib.redirect_stderr(io.StringIO()):
                try: code = cli.main()
                except SystemExit as exit: code = exit.code
            return code, output.getvalue()
        with patch.object(whatsapp_link, 'pair', return_value={'state': 'pairing', 'code': 'ABCD2345'}) as pair:
            code, output = command('pair', '+15550000002')
        self.assertEqual((code, json.loads(output)['code'], pair.call_args.args[1]), (0, 'ABCD2345', '+15550000002'))
        self.assertEqual(command('pair')[0], 2)
        self.assertEqual(command('unlink', SPARE)[0], 2)
        with patch.object(whatsapp_link, 'status', side_effect=ValueError('whatsapp_door_unavailable')):
            self.assertEqual(command('status')[0], 1)


class OwnerNumberTests(unittest.TestCase):
    def valid(self, **values):
        settings = configuration.generate({**DEFAULTS, 'NOCHEH_HONCHO_ENABLED': 'false', **values})
        validate(settings)

    def test_the_owners_number_is_a_phone_id_or_empty(self):
        for value in ('', OWNER, 'pn:44770090012', 'pn:' + '9' * 20):
            with self.subTest(value=value): self.valid(WHATSAPP_OWNER_ID=value)
        for value in ('15550000001', '+15550000001', 'pn:0155500000', 'pn:1234', 'pn:' + '1' * 21, 'lid:15550000001', 'pn:۱۵۵۵۰۰۰۰۰۰۱',
                      'g:15550000001', 'pn:1555 0000', ' pn:15550000001'):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'WHATSAPP_OWNER_ID must be your own WhatsApp number'):
                self.valid(WHATSAPP_OWNER_ID=value)
        for key in ('WHATSAPP_ENABLED', 'WHATSAPP_TYPING', 'WHATSAPP_REACTIONS'):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, key + ' must be true or false'):
                self.valid(**{key: 'yes', 'WHATSAPP_OWNER_ID': OWNER})
        # A door with no owner would only turn the owner away as a stranger.
        with self.assertRaisesRegex(ValueError, 'Enabling WhatsApp requires WHATSAPP_OWNER_ID'):
            self.valid(WHATSAPP_ENABLED='true', **TELEGRAM)
        # The owner's private chat starts on Telegram; WhatsApp is a door added to it.
        with self.assertRaisesRegex(ValueError, 'Enabling WhatsApp requires Telegram on first'):
            self.valid(WHATSAPP_ENABLED='true', WHATSAPP_OWNER_ID=OWNER)
        self.valid(WHATSAPP_ENABLED='true', WHATSAPP_OWNER_ID=OWNER, **TELEGRAM)
        self.assertEqual((DEFAULTS['WHATSAPP_ENABLED'], DEFAULTS['WHATSAPP_OWNER_ID'], DEFAULTS['WHATSAPP_TYPING'],
                          DEFAULTS['WHATSAPP_REACTIONS']), ('false', '', 'true', 'true'))

    def test_a_typed_number_is_saved_as_the_door_writes_it_and_anything_else_is_left_to_be_refused(self):
        for typed in ('+1 555 000 0001', '15550000001', '0015550000001', '+1 (555) 000-0001', OWNER, 'pn:+1 555.000.0001',
                      '+۱ ۵۵۵ ۰۰۰ ۰۰۰۱', '+١ ٥٥٥ ٠٠٠ ٠٠٠١'):
            with self.subTest(typed=typed): self.assertEqual(whatsapp_number(typed), OWNER)
        for typed in ('', 'call me', '+0 555', '123', 'lid:15550000001'):
            with self.subTest(typed=typed): self.assertEqual(whatsapp_number(typed), typed)

    def test_the_dashboard_saves_the_number_once_and_only_the_command_line_changes_it(self):
        from tools.operations.installation.settings import OWNER_FROM_CLI_WHATSAPP, save, view
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            configuration.write_env(configuration.env_path(state), configuration.generate({**DEFAULTS, 'NOCHEH_HONCHO_ENABLED': 'false'}))
            field = lambda: next(row for row in view(state)['fields'] if row['key'] == 'WHATSAPP_OWNER_ID')
            self.assertEqual((field()['editable'], field().get('changes_from')), (True, None))
            with patch('tools.operations.installation.workspaces.check_settings'):
                save(state, {'WHATSAPP_OWNER_ID': '+1 555 000 0001', 'WHATSAPP_ENABLED': 'true', **TELEGRAM}, view(state)['revision'])
                self.assertEqual(configuration.load(state)['WHATSAPP_OWNER_ID'], OWNER)
                self.assertEqual((field()['editable'], field()['changes_from']), (False, 'cli'))
                before = configuration.env_path(state).read_bytes()
                for value in ('+15550000009', ''):
                    with self.subTest(value=value), self.assertRaisesRegex(ValueError, '^' + re.escape(OWNER_FROM_CLI_WHATSAPP) + '$'):
                        save(state, {'WHATSAPP_OWNER_ID': value}, view(state)['revision'])
                self.assertEqual(configuration.env_path(state).read_bytes(), before)
                # The same number typed another way is no change.
                save(state, {'WHATSAPP_OWNER_ID': '15550000001', 'WHATSAPP_TYPING': 'false'}, view(state)['revision'])
                save(state, {'WHATSAPP_OWNER_ID': '+15550000009'}, view(state)['revision'], owner_change=True)
                self.assertEqual(configuration.load(state)['WHATSAPP_OWNER_ID'], 'pn:15550000009')
                with self.assertRaisesRegex(ValueError, 'WHATSAPP_OWNER_ID must be'):
                    save(state, {'WHATSAPP_OWNER_ID': 'my phone'}, view(state)['revision'], owner_change=True)

    def test_setup_makes_the_doors_folder_private(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            configuration.runtime_folders(state)
            self.assertEqual((state / 'whatsapp').stat().st_mode & 0o777, 0o700)


class WhatsAppOperationsTests(unittest.TestCase):
    def test_backup_stops_the_door_with_the_bot_before_the_agent_and_keeps_its_link(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); state = root / 'state'; state.mkdir()
            (state / '.env').write_text('WHATSAPP_ENABLED=true\n')
            for name in ('files', 'spool', 'hermes', 'whatsapp', 'whatsapp/auth'): (state / name).mkdir()
            (state / 'whatsapp/auth/creds.json').write_text('{"synthetic":true}')
            commands = []
            def run(command, **kwargs):
                commands.append(command)
                if 'pg_dump' in command: kwargs['stdout'].write(b'synthetic database dump')
            with patch(OPERATIONS + '.compose', return_value=['fixture']), patch(OPERATIONS + '.environment', return_value={}), \
                    patch(OPERATIONS + '.subprocess.check_output', side_effect=['hermes\nnocheh-app\nnocheh-whatsapp\nnocheh-telegram\n', 'fixture-revision']), \
                    patch(OPERATIONS + '.fingerprints', return_value={}), patch(OPERATIONS + '.subprocess.run', side_effect=run), \
                    patch('tools.operations.workflows.workflow_worker.running', return_value=False):
                operations.backup(state, root / 'backup')
            stops = [command[-1] for command in commands if command[1] == 'stop']
            self.assertEqual(stops, ['nocheh-telegram', 'nocheh-whatsapp', 'hermes', 'nocheh-app'])
            self.assertIn('whatsapp/auth/creds.json', operations.validate_snapshot(root / 'backup')['files'])

    def test_restore_sets_the_links_keys_aside_and_turns_whatsapp_off_so_two_copies_never_connect(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); snapshot = root / 'snapshot'; snapshot.mkdir(); state = root / 'restored'
            (snapshot / 'archive.dump').write_bytes(b'dump')
            with tarfile.open(snapshot / 'state.tar.gz', 'w:gz') as tar:
                raw = b'{"synthetic":true}'; info = tarfile.TarInfo('state/whatsapp/auth/creds.json'); info.size = len(raw)
                tar.addfile(info, io.BytesIO(raw))
            manifest = {'version': 1, 'tables': {'events': 'exact-hash'}, 'files': {'whatsapp/auth/creds.json': {}}}
            starts = []
            def run(command, **kwargs):
                if command[:3] == ['docker', 'volume', 'inspect']: return SimpleNamespace(returncode=1)
                if 'up' in command: starts.append(command)
                return SimpleNamespace(returncode=0)
            with patch(OPERATIONS + '.validate_snapshot', return_value=manifest), \
                    patch(OPERATIONS + '.initialize', return_value={'TELEGRAM_ENABLED': 'true', 'WHATSAPP_ENABLED': 'true', 'WHATSAPP_OWNER_ID': OWNER}), \
                    patch(OPERATIONS + '.compose', return_value=['fixture']), patch(OPERATIONS + '.environment', return_value={}), \
                    patch(OPERATIONS + '.fingerprints', return_value=manifest['tables']), patch(OPERATIONS + '.subprocess.run', side_effect=run):
                result = operations.restore(snapshot, state, 'nocheh-test-restore', 18980)
            restored = configuration.read_env(state / '.env')
            self.assertEqual((restored['WHATSAPP_ENABLED'], restored['WHATSAPP_OWNER_ID']), ('false', OWNER))
            # The settings as they were stay beside it, for the owner to take back once the old copy is stopped.
            self.assertEqual(configuration.read_env(state / 'restored.env')['WHATSAPP_ENABLED'], 'true')
            # The keys are set aside, as hermes's login is: even turned on, the copy starts unlinked and is linked anew.
            self.assertFalse((state / 'whatsapp/auth').exists())
            self.assertTrue((state / 'whatsapp/auth.restore-pending/creds.json').is_file())
            self.assertEqual((state / 'whatsapp').stat().st_mode & 0o777, 0o700)
            self.assertIn('nocheh-whatsapp', starts[-1])
            self.assertFalse(result['whatsapp_enabled'])

    def test_diagnose_reads_the_door_with_node_and_restart_reaches_it(self):
        def run(command, **_):
            self.assertEqual(command[:5], ['fixture', 'exec', '-T', 'nocheh-whatsapp', 'node'])
            self.assertIn('127.0.0.1:8791/health', command[-1])
            return SimpleNamespace(returncode=0, stdout=json.dumps({'ok': True, 'service': 'whatsapp', 'whatsapp': 'connected'}) + '\n')
        with patch(OPERATIONS + '.compose', return_value=['fixture']), patch(OPERATIONS + '.environment', return_value={}):
            self.assertEqual(operations.node_health(None, 'nocheh-whatsapp', 8791, run)['whatsapp'], 'connected')
            for answer in (SimpleNamespace(returncode=1, stdout=''), SimpleNamespace(returncode=0, stdout='oops'),
                           SimpleNamespace(returncode=0, stdout='[]')):
                with self.subTest(answer=answer):
                    self.assertIn('error', operations.node_health(None, 'nocheh-whatsapp', 8791, lambda *a, **k: answer))
            def slow(*_, **__): raise subprocess.TimeoutExpired('fixture', 30)
            self.assertEqual(operations.node_health(None, 'nocheh-whatsapp', 8791, slow), {'error': 'TimeoutExpired'})
        with tempfile.TemporaryDirectory() as folder, patch(OPERATIONS + '.compose', return_value=['fixture']), \
                patch(OPERATIONS + '.environment', return_value={}), patch.object(admin_operations.subprocess, 'run') as run:
            admin_operations.run(Path(folder), 'restart', '11111111-1111-4111-8111-111111111111')
        self.assertTrue(all('nocheh-whatsapp' in call.args[0] for call in run.call_args_list))

    def test_settings_apply_restarts_the_door(self):
        from tools.operations.installation import settings
        source = Path(settings.__file__).read_text()
        self.assertRegex(source, r"services = \[[^\]]*'nocheh-whatsapp'\]")


class WhatsAppHealthTests(unittest.TestCase):
    def test_the_last_incident_is_kept_with_a_known_code_only(self):
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder); (state / 'whatsapp').mkdir()
            incident = state / 'whatsapp/whatsapp-incident.json'
            self.assertIsNone(monitoring.whatsapp_incident(state))
            incident.write_text(json.dumps({'state': 'failed', 'error_code': 'whatsapp_adapter_failed', 'recorded_at': '2026-01-01T10:00:00Z'}))
            self.assertEqual(monitoring.whatsapp_incident(state), {'at': '2026-01-01T10:00:00Z', 'error_code': 'whatsapp_adapter_failed'})
            incident.write_text(json.dumps({'state': 'failed', 'error_code': 'a message with +15550000001 in it', 'recorded_at': '2026-01-01T10:00:00Z'}))
            self.assertEqual(monitoring.whatsapp_incident(state)['error_code'], 'whatsapp_adapter_failed')
            for broken in ('not json', '[]', json.dumps({'state': 'ok'}), json.dumps({'state': 'failed', 'recorded_at': 5})):
                incident.write_text(broken)
                with self.subTest(broken=broken): self.assertIsNone(monitoring.whatsapp_incident(state))

    def test_an_incident_is_a_problem_until_whatsapp_is_connected_again(self):
        at = '2026-01-01T10:00:00Z'
        found = problems.problems({'whatsapp_incident': {'at': at, 'error_code': 'whatsapp_adapter_failed'}}, [], '2026-01-01')
        problem = next(row for row in found if row['kind'] == 'whatsapp')
        self.assertEqual(problem['key'], 'whatsapp:' + at)
        self.assertEqual(problems.text(problem, 1, 'UTC'),
                         'WhatsApp stopped working at 2026-01-01 10:00 UTC: the WhatsApp door stopped after an error.')
        watch = {'key': problem['key'], 'kind': 'whatsapp'}
        current = {problem['key']: problem}
        self.assertFalse(problems.cleared(watch, current, problems.readable({})))
        connected = problems.readable({'runtime': {'status': {'whatsapp': 'connected'}}})
        self.assertIn('whatsapp', connected)
        self.assertTrue(problems.cleared(watch, current, connected))


class WhatsAppResetTests(unittest.TestCase):
    def test_a_reset_keeps_the_linked_device_and_erases_what_the_door_saw(self):
        from tools.acceptance import reset_inventory
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder) / 'state'; door_folder = state / 'whatsapp'
            for name in ('auth', 'messages'): (door_folder / name).mkdir(parents=True)
            for name in ('link.json', 'people.json', 'counter.json', 'groups.json', 'whatsapp-incident.json'): (door_folder / name).write_text('{}')
            actions = reset_inventory.files(state, Path(folder) / 'memory', state / '.env', blockers := [])
        rows = {Path(row['path']).name: (row['action'], row['reason']) for row in actions if '/whatsapp/' in row['path']}
        self.assertEqual(rows, {'auth': ('preserve', 'whatsapp_linked_device'), 'link.json': ('preserve', 'whatsapp_linked_device'),
                                **{name: ('erase', 'whatsapp_runtime_state') for name in
                                   ('messages', 'people.json', 'counter.json', 'groups.json', 'whatsapp-incident.json')}})
        self.assertFalse([row for row in blockers if '/whatsapp' in row['path']])

    def test_a_reset_stops_the_door_with_the_other_ingress_first(self):
        source = Path(__file__).resolve().parents[1] / 'tools/acceptance/reset_quiescence.py'
        self.assertIn("groups = [('nocheh-telegram', 'nocheh-whatsapp', 'hermes')", source.read_text())


if __name__ == '__main__':
    unittest.main()
