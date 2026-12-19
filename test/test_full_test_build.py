"""tools/acceptance/full_test.py --build from a fresh worktree: the pinned Hermes source is fetched first."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from tools.acceptance import full_test
from tools.acceptance.subscription import setup
from tools.paths import ROOT

GIT = ['git', '-c', 'user.name=Tester', '-c', 'user.email=tester@example.invalid']


def upstream(folder):
    """A made-up Hermes repository with two commits; the pin is the older one."""
    subprocess.run(['git', 'init', '-q', str(folder)], check=True)
    for message in ('pinned', 'later'):
        subprocess.run(GIT + ['-C', str(folder), 'commit', '-q', '--allow-empty', '-m', message], check=True)
    return subprocess.check_output(['git', '-C', str(folder), 'rev-parse', 'HEAD~1'], text=True).strip()


class BuildImagesTests(unittest.TestCase):
    def test_the_hermes_source_is_fetched_before_any_image_is_built(self):
        ran = []
        with patch.object(full_test, 'step', lambda name, command, log: ran.append((name, command)) or {'step': name, 'passed': True}):
            steps, tags = full_test.build_images(Path('/dev/null'))
        self.assertEqual(ran[0], ('hermes_source', full_test.HERMES_SOURCE))
        self.assertEqual([name for name, _ in ran[1:]], ['build_'+role for role, _, _ in full_test.BUILDS]+['build_browser', 'build_vm_fixture'])
        self.assertTrue(all(row['passed'] for row in steps))
        self.assertEqual(tags['native'], 'nocheh-hermes:tester')

    def test_no_image_is_built_when_the_hermes_source_cannot_be_fetched(self):
        ran = []
        with patch.object(full_test, 'step', lambda name, command, log: ran.append(name) or {'step': name, 'passed': name != 'hermes_source'}):
            steps, tags = full_test.build_images(Path('/dev/null'))
        self.assertEqual(ran, ['hermes_source'])
        self.assertFalse(steps[0]['passed'])
        self.assertIn('native', tags)

    def test_the_source_step_fetches_the_pin_into_an_installation_without_one(self):
        with tempfile.TemporaryDirectory() as folder:
            revision = upstream(Path(folder)/'hermes')
            installation = Path(folder)/'worktree'
            (installation/'deploy').mkdir(parents=True)
            (installation/'deploy/upstreams.lock.json').write_text(json.dumps({'hermes': {
                'repository': str(Path(folder)/'hermes'), 'revision': revision}}))
            environment = {**os.environ, 'NOCHEH_INSTALLATION_ROOT': str(installation)}
            subprocess.run(full_test.HERMES_SOURCE, cwd=ROOT, env=environment, check=True, capture_output=True)
            source = installation/'data/compat/upstreams/hermes-agent'
            self.assertEqual(subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip(), revision)
            # A second run finds the checkout at the pin and leaves it as it is.
            subprocess.run(full_test.HERMES_SOURCE, cwd=ROOT, env=environment, check=True, capture_output=True)
            self.assertEqual((source/'.nocheh-source-revision').read_text().strip(), revision)


class CheckoutTests(unittest.TestCase):
    def test_a_failed_first_fetch_leaves_no_half_made_checkout(self):
        with tempfile.TemporaryDirectory() as folder:
            spec = {'repository': str(Path(folder)/'missing'), 'revision': '0'*40}
            with patch.object(setup, 'WORK', Path(folder)/'compat'), patch.object(setup, 'run', self.quiet):
                with self.assertRaises(subprocess.CalledProcessError):
                    setup.checkout('hermes-agent', spec)
                self.assertFalse((Path(folder)/'compat/upstreams/hermes-agent').exists())
                # The next run fetches again once the source is there.
                spec = {'repository': str(Path(folder)/'hermes'), 'revision': upstream(Path(folder)/'hermes')}
                self.assertEqual(subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=setup.checkout('hermes-agent', spec),
                                                         text=True).strip(), spec['revision'])

    @staticmethod
    def quiet(*args, cwd=None, env=None):
        subprocess.run(args, cwd=cwd, env=env, check=True, capture_output=True)


if __name__ == '__main__':
    unittest.main()
