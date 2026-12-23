import contextlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from collections import namedtuple
from pathlib import Path
from unittest.mock import patch

from tools.operations.installation.configuration import initialize
from tools.operations.installation.storage import directory_size, main, measure, report, saved_backups

Usage = namedtuple('Usage', 'total used free')


class StorageReportTests(unittest.TestCase):
    def test_report_measures_read_only_and_marks_stopped_services_and_external_links(self):
        with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as outside:
            state = Path(folder); initialize(state)
            (state / 'files').mkdir(exist_ok=True); (state / 'files/a.bin').write_bytes(b'x' * 1000)
            (Path(outside) / 'big.bin').write_bytes(b'x' * 5000)
            os.symlink(outside, state / 'files/linked')
            self.assertEqual(directory_size(state / 'files'), 1000, 'symlinked folders are not followed')
            calls = []

            def psql(command, **_):
                calls.append(command)
                if command[command.index('exec') + 2] == 'honcho-postgres':
                    raise subprocess.CalledProcessError(1, command)
                sql = command[-1]
                self.assertTrue(sql.startswith('SET default_transaction_read_only=on; '))
                return 'nocheh_control\t2048\n' if 'pg_database_size' in sql else 'workflow_registry\t1024\t7\n'

            with patch('tools.operations.installation.storage.subprocess.check_output', side_effect=psql):
                result = report(state, command=['docker', 'compose'], env={})
            measured = {row['database']: row for row in result['databases']}
            self.assertEqual(measured['nocheh_control']['largest_tables'], [{'table': 'workflow_registry', 'bytes': 1024, 'estimated_rows': 7}])
            self.assertEqual(measured['nocheh_archive']['role'], 'owned originals')
            self.assertEqual(measured['honcho_experiment']['state'], 'unavailable')
            self.assertIn({'path': 'files', 'bytes': 1000, 'complete': True}, result['state_folders'])
            self.assertEqual(result['docker_logs'], {'max_size_per_file': '10m', 'max_files_per_container': 3})

    def test_report_tells_the_disk_and_every_backup_apart_by_who_made_it(self):
        with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as root:
            state = Path(folder); initialize(state); backups = state / 'admin/backups'; command_line = Path(root)

            def saved(path, size, finished=True):
                path.mkdir(parents=True); (path / 'dump').write_bytes(b'x' * size)
                if finished: (path / 'manifest.json').write_text('{}')

            saved(backups / 'nightly', 1000); saved(backups / 'by-hand', 200); saved(backups / '.backup-nightly-2', 50, finished=False)
            (state / 'admin/backup-schedule.json').write_text(json.dumps({'last_attempt': '2026-10-28T04:00:00+00:00', 'automatic': [{'id': 'nightly', 'at': '2026-10-28T04:00:00+00:00'}]}))
            saved(command_line / '20261028-040000', 3000); saved(command_line / 'my-snapshot', 400); (command_line / 'linked').symlink_to(state)
            others = sum(path.stat().st_size for path in (state / 'admin').rglob('*') if path.is_file() and backups not in path.parents)
            with patch('tools.operations.installation.backup_schedule.COMMAND_LINE_BACKUPS', command_line), \
                 patch('tools.operations.installation.storage.query', return_value=None), \
                 patch('tools.operations.installation.storage.shutil.disk_usage', return_value=Usage(80 * 1024 ** 3, 37 * 1024 ** 3, 43 * 1024 ** 3)):
                result = report(state, command=['docker', 'compose'], env={}); printed = io.StringIO()
                with contextlib.redirect_stdout(printed): self.assertEqual(main(state, []), 0)
        self.assertEqual(result['disk'], {'total': 80 * 1024 ** 3, 'free': 43 * 1024 ** 3})
        self.assertRegex(result['measured_at'], r'^\d{4}-\d\d-\d\dT.*\+00:00$')
        self.assertEqual(result['backups'], [{'kind': 'automatic', 'count': 1, 'bytes': 1052, 'complete': True},
                                             {'kind': 'dashboard', 'count': 1, 'bytes': 202, 'complete': True},
                                             {'kind': 'command_line', 'count': 2, 'bytes': 3404, 'complete': True}])
        self.assertEqual(next(row['bytes'] for row in result['state_folders'] if row['path'] == 'admin'), others, 'no backup is counted twice')
        self.assertIn('Disk: 43.0 GB free of 80.0 GB', printed.getvalue())
        self.assertIn('  2 from ./bin/nocheh backup, such as before an update: 3.3 KB', printed.getvalue())

    @unittest.skipIf(os.geteuid() == 0, 'root reads every folder')
    def test_unreadable_folder_is_reported_as_a_lower_bound(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); (root / 'open.bin').write_bytes(b'x' * 10)
            # A backup made as another user, such as with sudo, is counted and never stops the report.
            closed = root / 'backups/20261028-040000'; closed.mkdir(parents=True); (closed / 'hidden.bin').write_bytes(b'x' * 99)
            closed.chmod(0)
            try:
                self.assertEqual(measure(root), (10, False))
                with patch('tools.operations.installation.backup_schedule.COMMAND_LINE_BACKUPS', root / 'backups'):
                    self.assertEqual(saved_backups(root)[2], {'kind': 'command_line', 'count': 1, 'bytes': 0, 'complete': False})
            finally:
                closed.chmod(0o700)


if __name__ == '__main__':
    unittest.main()
