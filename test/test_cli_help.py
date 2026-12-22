import contextlib
import io
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import tools.cli.main as cli


class Ran(BaseException):
    """A command started a program, called the installation or saved settings. Not an Exception, so no command hides it."""


def refuse(*arguments, **_):
    raise Ran(str(arguments[:1]))


def run(*arguments, bootstrap=refuse):
    """`nocheh ARGUMENTS` with every way out of the process refused: its exit code and what it printed."""
    output = io.StringIO()
    with tempfile.TemporaryDirectory() as folder, contextlib.ExitStack() as stack:
        state = Path(folder)
        for target in ('subprocess.Popen', 'urllib.request.urlopen', 'webbrowser.open'):
            stack.enter_context(patch(target, side_effect=refuse))
        stack.enter_context(patch.object(cli, 'bootstrap', side_effect=bootstrap))
        stack.enter_context(patch.object(cli, 'STATE', state))
        stack.enter_context(patch.object(sys, 'argv', ['nocheh', *arguments]))
        stack.enter_context(contextlib.redirect_stdout(output))
        stack.enter_context(contextlib.redirect_stderr(output))
        try:
            code = cli.main()
        except SystemExit as stop:
            code = stop.code
        except ValueError as error:
            code = str(error)
        left = sorted(path.name for path in state.iterdir())
    return code, output.getvalue(), left


def commands():
    return re.search(r'\{([a-z,-]+)\}', run('--help')[1])[1].split(',')


def docker_calls(*arguments):
    """What a compose command gives docker, with the installation left out."""
    calls = []
    with tempfile.TemporaryDirectory() as folder, contextlib.ExitStack() as stack:
        # Never this checkout's own state: after a key change, up restarts what still holds the old keys.
        stack.enter_context(patch.object(cli, 'STATE', Path(folder)))
        stack.enter_context(patch('subprocess.Popen', side_effect=refuse))
        for name, value in (('bootstrap', None), ('foreign_folders', []), ('claim_folder', None), ('build_image', 0),
                            ('compose_environment', {}), ('compose_command', ['docker', 'compose'])):
            stack.enter_context(patch.object(cli, name, return_value=value))
        for target in ('tools.acceptance.subscription.setup.checkout', 'tools.operations.workflows.workflow_worker.stop',
                       'tools.operations.installation.database_viewer.refresh'):
            stack.enter_context(patch(target))
        stack.enter_context(patch.object(cli.subprocess, 'call', side_effect=lambda command, **_: calls.append(command) or 0))
        stack.enter_context(patch.object(sys, 'argv', ['nocheh', *arguments]))
        code = cli.main()
    return code, calls


class CliHelpTests(unittest.TestCase):
    def test_help_on_every_command_prints_help_and_runs_nothing(self):
        names = commands()
        self.assertIn('rotate-keys', names)
        self.assertLessEqual({*cli.PLAIN, *cli.FREE}, {*names}, 'no help for a command that is gone')
        for name in names:
            for flag in ('-h', '--help'):
                with self.subTest(command=name, flag=flag):
                    code, printed, left = run(name, flag)
                    self.assertEqual((code, left), (0, []))
                    self.assertTrue(printed.startswith('usage: '), printed)

    def test_help_after_other_arguments_runs_nothing_either(self):
        for line in ('down --volumes', 'up nocheh-app', 'logs nocheh-app', 'logs --since 1h', 'config apply', 'config set NOCHEH_GUARD_MODE',
                     'config set NOCHEH_GUARD_MODE on', 'honcho up', 'honcho workspace list', 'jobs list', 'memory longterm fresh-start',
                     'memory start-over --commit', 'memory list', 'policy set', 'approvals stop', 'workspace new acme', 'import --portable x',
                     'up --', 'build --', 'test --'):
            with self.subTest(line=line):
                code, printed, left = run(*line.split(), '--help')
                self.assertEqual((code, left), (0, []))
                self.assertTrue(printed.startswith('usage: '), printed)

    def test_the_importers_help_is_its_own_and_makes_no_settings(self):
        for source, action in (('telegram', 'import-telegram'), ('sources', 'import')):
            with patch.object(cli.subprocess, 'call', return_value=0) as call, patch.object(cli, 'bootstrap', side_effect=refuse), \
                    patch.object(sys, 'argv', ['nocheh', 'import', source, '--help']):
                self.assertEqual(cli.main(), 0)
            self.assertEqual(call.call_args.args[0][1:], ['-m', 'tools.operations.archive.archive', action, '--help'])

    def test_an_unknown_flag_is_refused_before_anything_runs(self):
        for name in commands():
            if name == 'logs': continue  # docker compose logs checks its own options and changes nothing.
            with self.subTest(command=name):
                # The commands with a parser of their own may prepare .env first, as they always do.
                own = name not in cli.PLAIN and name != 'config'
                line = (name, 'list', '--no-such-flag') if name == 'jobs' else (name, '--no-such-flag')
                code, printed, _ = run(*line, bootstrap=(lambda *_: None) if own else refuse)
                self.assertNotIn(code, (0, None), printed)
                if not own: self.assertIn('unrecognized arguments: --no-such-flag', printed)

    def test_an_argument_a_command_does_not_take_is_refused_before_anything_runs(self):
        for line in ('rotate-keys now', 'down nocheh-app', 'down -v', 'down --volume', 'status hermes', 'db x', 'dev x', 'dev-stop x',
                     'discover-telegram x', 'verify x', 'up --volumes', 'build --force-recreate', 'jobs', 'jobs stop'):
            with self.subTest(line=line):
                self.assertEqual(run(*line.split())[0], 2)

    def test_arguments_for_docker_compose_go_on_as_typed(self):
        up = ['up', '-d', '--build', '--wait', '--wait-timeout', '180']
        verify = ['exec', '-T', 'hermes', 'python', '-m', 'services.hermes.verify', '--live']
        for line, start in (('logs nocheh-app', ['logs', '--tail', '100', '-f']), ('logs --since 1h --tail 500 hermes', ['logs', '--tail', '100', '-f']),
                            ('down', ['down']), ('down --volumes', ['down']), ('up', up), ('up --force-recreate --no-deps hermes', up),
                            ('up nocheh-app --no-deps hermes', up),
                            ('build --no-cache hermes nocheh-app', ['build']), ('verify --check chat --check detector', verify)):
            with self.subTest(line=line):
                code, calls = docker_calls(*line.split())
                self.assertEqual((code, len(calls)), (0, 1))
                self.assertEqual([item for item in calls[0] if item not in ('docker', 'compose', '--profile', 'tools', 'honcho', 'honcho-tools', 'miniapp')],
                                 start + line.split()[1:])

    def test_a_chat_id_may_start_with_a_dash_but_help_is_no_chat_id(self):
        for line in ('memory policy --space', 'memory preview --space', 'projects effective --space', 'learned list --scope-kind conversation --scope-id'):
            with self.subTest(line=line):
                self.assertEqual(run(*line.split(), '-h')[0], 2)
        from tools.operations.archive.knowledge import parse
        self.assertEqual(parse('projects', ['effective', '--space', '-1001']).space, '-1001')
        with patch('tools.operations.memory.memory.API') as api, contextlib.redirect_stdout(io.StringIO()):
            api.return_value.call.return_value = {}
            from tools.operations.memory.memory import main
            main(['policy', '--space', '-1001'])
        api.return_value.call.assert_called_once_with('/v1/memory/spaces?id=-1001')

    def test_jobs_show_takes_the_job(self):
        with patch('tools.operations.installation.dashboard.request', return_value={'id': 'made-up'}) as request:
            self.assertEqual(run('jobs', 'show', 'made-up', bootstrap=lambda *_: None)[0], 0)
        self.assertEqual(request.call_args.args[1:], ('/jobs/made-up',))

    def test_config_set_takes_a_value_with_a_dash_but_never_a_mistyped_flag(self):
        with patch('tools.operations.installation.settings.view', return_value={'revision': 1}), \
                patch('tools.operations.installation.settings.save', return_value={'status': 'saved'}) as save:
            self.assertEqual(run('config', 'set', 'MADE_UP', '-1001,-1002', bootstrap=lambda *_: None)[0], 0)
            self.assertEqual(save.call_args.args[1:], ({'MADE_UP': '-1001,-1002'}, 1, False))
            self.assertEqual(run('config', 'set', 'MADE_UP', 'x', '--rebuild-memory', bootstrap=lambda *_: None)[0], 0)
            self.assertEqual(save.call_args.args[1:], ({'MADE_UP': 'x'}, 1, True))
            save.reset_mock()
            code, printed, _ = run('config', 'set', 'MADE_UP', '--rebuild-memry')
            self.assertEqual((code, save.called), (2, False))
            self.assertIn('unrecognized arguments: --rebuild-memry', printed)


if __name__ == '__main__':
    unittest.main()
