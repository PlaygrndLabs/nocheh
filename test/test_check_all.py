"""tools/development/check_all.py and the tester's end-of-run health check: failures are found and named exactly."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from tools.paths import ROOT
from tools.development import check_all, upstream_tests
from tools.acceptance import full_test


class CompareTests(unittest.TestCase):
    def test_only_unlisted_failures_are_new_and_listed_passes_are_shown(self):
        known = {'node': {'a.js :: one': {'reason': 'synthetic', 'since': '2026-11-24'},
                          'a.js :: two': {'reason': 'synthetic', 'since': '2026-11-24'}}}
        row = check_all.compare('node', {'ran': 3, 'failed': [{'test': 'a.js :: one', 'error': 'x'},
                                                              {'test': 'b.js :: three', 'error': 'y'}]}, known)
        self.assertEqual([item['test'] for item in row['new']], ['b.js :: three'])
        self.assertEqual([item['test'] for item in row['known']], ['a.js :: one'])
        self.assertEqual(row['fixed'], ['a.js :: two'])
        self.assertEqual(check_all.compare('python', {'ran': 1, 'failed': []}, known)['fixed'], [])
        flaky = {'python': {'t :: sometimes': {'reason': 'synthetic', 'since': '2026-11-24', 'flaky': True}}}
        self.assertEqual(check_all.compare('python', {'ran': 1, 'failed': []}, flaky)['fixed'], [])

    def test_the_known_failures_list_names_a_reason_for_each_entry(self):
        listed = json.loads(check_all.KNOWN.read_text())
        for section in check_all.SECTIONS + check_all.ON_REQUEST:
            for name, entry in listed[section].items():
                self.assertTrue(entry.get('reason') and entry.get('since'), name)


class PartTests(unittest.TestCase):
    def test_a_part_is_one_of_a_whole_number_of_parts(self):
        self.assertEqual(check_all.share('2/3'), (2, 3))
        for text in ('0/3', '4/3', '3', '1/0', '-1/3', 'a/b', '1/2/3'):
            with self.assertRaises(argparse.ArgumentTypeError, msg=text):
                check_all.share(text)

    def test_github_runs_every_part_of_every_section_once(self):
        runs = re.findall(r'^ +run: (--.*)$', (ROOT / '.github/workflows/checks.yml').read_text(), re.M)
        found = {}
        for line in runs:
            sections, part = re.fullmatch(r'(?:--setup )?--only ([a-z ]+?)(?: --part (\S+))?', line).groups()
            for section in sections.split():
                found.setdefault(section, []).append(check_all.share(part or '1/1'))
        self.assertEqual(sorted(found), sorted(check_all.SECTIONS))
        for section, parts in found.items():
            self.assertEqual(sorted(parts), [(number + 1, len(parts)) for number in range(len(parts))], section)

    def test_the_parts_of_a_folder_of_python_tests_run_each_module_once(self):
        with tempfile.TemporaryDirectory() as folder:
            tests = Path(folder) / 'sample'
            tests.mkdir()
            for name in 'abcde':
                (tests / f'test_{name}.py').write_text('import unittest\nclass T(unittest.TestCase):\n'
                                                       '    def test_one(self): self.fail()\n    def test_two(self): self.fail()\n')
            (tests / 'test_broken.py').write_text('import not_a_module_anywhere\n')
            for selection in (['--start', str(tests), '--top', str(tests)],
                              ['--modules'] + [f'test_{name}' for name in ('a', 'b', 'broken', 'c', 'd', 'e')]):
                ran = []
                for part in ('1/3', '2/3', '3/3'):
                    out = Path(folder) / 'result.json'
                    subprocess.run([sys.executable, '-m', 'tools.development.unittest_report', '--out', str(out), '--part', part]
                                   + selection, cwd=ROOT, capture_output=True,
                                   env={**os.environ, 'PYTHONPATH': os.pathsep.join((str(ROOT), str(tests)))})
                    result = json.loads(out.read_text())
                    self.assertLess(result['ran'], 11)
                    ran += [item['test'] for item in result['failed']]
                self.assertEqual(len(ran), 11)
                self.assertEqual(sorted(set(ran)), sorted(ran))

    def test_the_parts_of_the_node_tests_run_each_file_once(self):
        with tempfile.TemporaryDirectory() as folder:
            files = [f'dist/test/{name}.test.js' for name in 'abcd'] + [f'test/dashboard-{name}.test.mjs' for name in 'ab']
            for name in files:
                (Path(folder) / name).parent.mkdir(parents=True, exist_ok=True)
                (Path(folder) / name).touch()
            with patch.object(check_all, 'ROOT', Path(folder)), patch.object(check_all, 'node_files', lambda results, files, label: files):
                parts = [check_all.node(None, part=(number, 4)) for number in (1, 2, 3, 4)]
                self.assertEqual(check_all.node(None), files)
        self.assertEqual([len(part) for part in parts], [2, 2, 1, 1])
        self.assertEqual(sorted(sum(parts, [])), files)

    @unittest.skipUnless(shutil.which('node'), 'needs Node')
    def test_the_parts_of_the_browser_tests_run_each_test_once(self):
        # The file's own lines that pick a part, with made-up tests in place of the page tests.
        lines = (ROOT / 'test/dashboard-pages.browser.mjs').read_text().splitlines()
        start = next(index for index, line in enumerate(lines) if line.startswith('const [part, parts] ='))
        picked = '\n'.join(lines[start:lines.index('};', start) + 1])
        script = ('const names = [], run = name => names.push(name);\n' + picked +
                  "\nfor (let index = 0; index < 10; index++) test('t' + index, () => {});\nconsole.log(names.join(' '));\n")
        ran = []
        for part in ('1/4', '2/4', '3/4', '4/4'):
            ran.append(subprocess.check_output(['node', '--input-type=module', '-e', script], text=True,
                                               env={**os.environ, 'NOCHEH_BROWSER_PART': part}).split())
        self.assertEqual([len(names) for names in ran], [3, 3, 2, 2])
        self.assertEqual(sorted(sum(ran, [])), sorted(f't{index}' for index in range(10)))
        for part in ('0/4', '5/4', '2', 'all'):
            self.assertNotEqual(subprocess.run(['node', '--input-type=module', '-e', script], capture_output=True,
                                               env={**os.environ, 'NOCHEH_BROWSER_PART': part}).returncode, 0, part)
        environment = {key: value for key, value in os.environ.items() if key != 'NOCHEH_BROWSER_PART'}
        self.assertEqual(len(subprocess.check_output(['node', '--input-type=module', '-e', script], text=True,
                                                     env=environment).split()), 10)


class UpstreamTests(unittest.TestCase):
    def test_imports_name_the_module_and_each_imported_member(self):
        names = upstream_tests.imported('import os\nfrom agent.store import (\n    Store, open_store as opened)\n'
                                         'from tools.base import thing\n    import gateway.run\n')
        self.assertTrue({'os', 'agent.store', 'agent.store.Store', 'agent.store.open_store', 'tools.base.thing',
                         'gateway.run'} <= names)

    def test_hermes_failures_name_the_test_and_files_failing_whole(self):
        text = ('[ 50.0% | 3/6 | ✓3 | ✗ 1] ✗ tests/a/test_one.py (2✓ 1✗, 1.0s)\n'
                '  ║ FAILED tests/a/test_one.py::test_bad - AssertionError: 1 != 2\n'
                '=== Summary: 3 files, 5 tests passed, 1 failed, 2 skipped; FAILED: 2 of 3 files (1 at import/collection) '
                '(100% complete) in 9.5s (4 workers) ===\n\n=== Failure output ===\n\n--- tests/a/test_one.py ---\n'
                'FAILED tests/a/test_one.py::test_bad - AssertionError: 1 != 2\n\n'
                '=== 1 file that FAILED AT IMPORT/COLLECTION (0 tests ran) ===\n  tests/b/test_two.py  ModuleNotFoundError\n'
                '=== 1 file with test failures ===\n  tests/a/test_one.py  (1 test failed)\n')
        ran, skipped, failed = upstream_tests.hermes_report(text)
        self.assertEqual((ran, skipped), (7, 2))
        self.assertEqual([(item['test'], item['error']) for item in failed],
                         [('hermes :: tests/a/test_one.py::test_bad', 'AssertionError: 1 != 2'),
                          ('hermes :: tests/b/test_two.py::(whole file)', 'that FAILED AT IMPORT/COLLECTION (0 tests ran)')])

    def test_a_hermes_run_that_did_not_finish_or_ran_nothing_fails(self):
        for text in ('Traceback\n', '=== Summary: 0 files, 0 tests passed, 0 failed (0% complete) in 0.1s (4 workers) ===\n'):
            self.assertEqual(upstream_tests.hermes_report(text)[2][0]['test'], 'hermes :: (whole suite)')

    def test_honcho_report_counts_skips_and_names_failures(self):
        with tempfile.TemporaryDirectory() as folder:
            report = Path(folder) / 'honcho.xml'
            self.assertEqual(upstream_tests.honcho_report(report)[2][0]['test'], 'honcho :: (whole suite)')
            report.write_text('<testsuites><testsuite><testcase classname="tests.x.test_a" name="test_ok"/>'
                              '<testcase classname="tests.x.test_a" name="test_skip"><skipped message="s"/></testcase>'
                              '<testcase classname="tests.x.test_a" name="test_bad"><failure message="boom&#10;more"/>'
                              '</testcase></testsuite></testsuites>')
            self.assertEqual(upstream_tests.honcho_report(report),
                             (2, 1, [{'test': 'honcho :: tests/x/test_a.py::test_bad', 'error': 'boom'}]))

    def test_the_plugin_report_names_failures_and_a_run_that_did_not_finish_fails(self):
        for text in ('Traceback\n', 'Ran 0 tests in 0.0s\n'):
            self.assertEqual(upstream_tests.plugin_report(text)[2][0]['test'], 'plugin :: (whole suite)')
        text = 'test_a ... ok\nERROR: test_b (x.Y.test_b)\nFAIL: test_c (x.Y.test_c)\n\nRan 3 tests in 1.2s\n\nFAILED (failures=1, errors=1)\n'
        ran, skipped, failed = upstream_tests.plugin_report(text)
        self.assertEqual((ran, skipped, [item['test'] for item in failed]), (3, 0, ['plugin :: test_b', 'plugin :: test_c']))

    def test_upstream_runs_only_when_asked_for(self):
        self.assertNotIn('upstream', check_all.SECTIONS)
        self.assertIn('upstream', check_all.ON_REQUEST)


@unittest.skipUnless(shutil.which('node'), 'needs Node')
class ReporterTests(unittest.TestCase):
    def test_reporter_names_the_failed_subtest_with_its_parents(self):
        with tempfile.TemporaryDirectory() as folder:
            test = Path(folder) / 'sample.test.mjs'
            test.write_text("import {test} from 'node:test';\nimport assert from 'node:assert/strict';\n"
                            "test('fine', () => {});\n"
                            "test('outer', async t => { await t.test('inner', () => assert.equal(1, 2)); });\n")
            out = Path(folder) / 'failed.jsonl'
            subprocess.run(['node', '--test', '--test-reporter', str(check_all.REPORTER), '--test-reporter-destination', str(out),
                            str(test)], cwd=folder, capture_output=True)
            rows = [json.loads(line) for line in out.read_text().splitlines()]
        self.assertEqual([(row['file'], row['test']) for row in rows], [('sample.test.mjs', 'outer > inner')])
        self.assertIn('Expected values to be strictly equal', rows[0]['error'])


class UnittestReportTests(unittest.TestCase):
    def test_failed_tests_and_modules_that_do_not_import_are_listed(self):
        with tempfile.TemporaryDirectory() as folder:
            tests = Path(folder) / 'sample'
            tests.mkdir()
            (tests / 'test_good.py').write_text('import unittest\nclass T(unittest.TestCase):\n'
                                                '    def test_ok(self): pass\n    def test_bad(self): self.assertEqual(1, 2)\n')
            (tests / 'test_broken.py').write_text('import not_a_module_anywhere\n')
            out = Path(folder) / 'result.json'
            subprocess.run([sys.executable, '-m', 'tools.development.unittest_report', '--out', str(out), '--start', str(tests),
                            '--top', str(tests)], cwd=ROOT, capture_output=True, env={**os.environ, 'PYTHONPATH': str(ROOT)})
            result = json.loads(out.read_text())
        self.assertEqual(result['ran'], 3)
        self.assertEqual(sorted(item['test'] for item in result['failed']), ['import test_broken', 'test_good.T.test_bad'])


class HealthTests(unittest.TestCase):
    def test_signals_match_the_lines_they_name(self):
        lines = {'missing table or column': 'ERROR:  relation "learned_conventions" does not exist at character 15',
                 'deadlock': 'ERROR:  deadlock detected', 'Python traceback': 'Traceback (most recent call last):',
                 'unhandled Node error': '[UnhandledPromiseRejection: This error originated either by throwing]'}
        for name, line in lines.items():
            self.assertEqual([key for key, pattern in full_test.LOG_SIGNALS.items() if pattern.search(line)], [name])
        self.assertFalse(any(pattern.search('reply sent in 2.1 s') for pattern in full_test.LOG_SIGNALS.values()))

    def test_report_names_every_finding(self):
        row = {'scenario': 'end_of_run_health', 'passed': False, 'observed': {
            'unhealthy_containers': ['hermes restarted 4 times'],
            'log_signals': {'Python traceback': {'hermes': {'count': 2, 'examples': ['Traceback (most recent call last):']}}},
            'leftover_work': ['memory_review running: 1'], 'honcho_learning_queue': ['representation: 0 waiting, 3 failed']}}
        text = '\n'.join(full_test.health_lines(row))
        for part in ('hermes restarted 4 times', 'Python traceback: hermes 2', 'memory_review running: 1', '3 failed'):
            self.assertIn(part, text)
        # Work still going when the last scenario ended got time to finish; the report says how long.
        waited = '\n'.join(full_test.health_lines({**row, 'observed': {**row['observed'], 'waited_seconds': 300}}))
        self.assertIn('Work left in Nocheh (after waiting 300 s for work still going to finish): memory_review running: 1', waited)


if __name__ == '__main__':
    unittest.main()
