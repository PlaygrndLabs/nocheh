import io
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch
from tools.development import privacy_scan


class PrivacyScanTests(unittest.TestCase):
    def compiled(self, text):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'terms.txt'; path.write_text(text)
            return privacy_scan.patterns(path)

    def test_plain_words_match_whole_words_ignoring_case(self):
        compiled = self.compiled('# comment\nJuniper\nexample.org\n')
        self.assertEqual(len(privacy_scan.findings('ask JUNIPER today', 'a', compiled)), 1)
        self.assertEqual(privacy_scan.findings('junipers and juniper-ish', 'a', compiled), [])
        self.assertEqual(len(privacy_scan.findings('see https://example.org/x', 'a', compiled)), 1)
        self.assertEqual(privacy_scan.findings('see https://myexample.org', 'a', compiled), [])

    def test_regex_terms_and_reports_never_repeat_the_word(self):
        compiled = self.compiled('regex:\\bthe Lab\\b\n')
        hits = privacy_scan.findings('one\nrun on the lab tonight', 'notes.md', compiled)
        self.assertEqual(hits, ['notes.md:2: private word on list line 1'])

    def test_commit_dates_must_be_utc_but_real_names_may_author(self):
        compiled = self.compiled('Juniper\n')
        with tempfile.TemporaryDirectory() as folder:
            def commit(message, date):
                # A contributor's real name and email on a commit are fine, even when they are on the word list.
                env = {**os.environ, 'GIT_AUTHOR_NAME': 'Juniper Doe', 'GIT_AUTHOR_EMAIL': 'juniper@example.test',
                       'GIT_COMMITTER_NAME': 'Juniper Doe', 'GIT_COMMITTER_EMAIL': 'juniper@example.test',
                       'GIT_AUTHOR_DATE': date, 'GIT_COMMITTER_DATE': date}
                subprocess.run(['git', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', message],
                               cwd=folder, env=env, check=True, capture_output=True)
            subprocess.run(['git', 'init', '-q'], cwd=folder, check=True, capture_output=True)
            commit('one', '2026-01-01T10:00:00+00:00')
            commit('two', '2026-01-01T11:00:00+02:00')
            with patch.object(privacy_scan, 'ROOT', Path(folder)):
                hits = privacy_scan.scan_range('HEAD', compiled)
        self.assertEqual(len(hits), 1)
        self.assertIn('date: not in UTC', hits[0])

    def test_refuses_to_run_without_a_word_list(self):
        with patch.dict('os.environ', {'NOCHEH_PRIVATE_TERMS_FILE': '/nonexistent/terms'}), \
             patch.object(privacy_scan, 'ROOT', Path('/nonexistent')), redirect_stderr(io.StringIO()):
            self.assertEqual(privacy_scan.main(['--tree']), 2)


if __name__ == '__main__':
    unittest.main()
