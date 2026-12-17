"""The store wrapper must not terminate a still-recovering PostgreSQL process."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ENTRYPOINT = Path(__file__).resolve().parents[1] / 'deploy/store-postgres-entrypoint.sh'


class StorePostgresEntrypointTests(unittest.TestCase):
    def run_wrapper(self, *, ready_after, database_command):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            count = directory / 'readiness-count'
            count.write_text('0')

            def executable(name, body):
                path = directory / name
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o700)

            executable('docker-entrypoint.sh', database_command)
            executable('pg_isready',
                       'n=$(cat "$READINESS_COUNT"); n=$((n + 1)); '
                       'echo "$n" > "$READINESS_COUNT"; '
                       f'[ "$n" -gt {ready_after} ]')
            for name in ('node', 'rm', 'touch', 'sleep'):
                executable(name, 'exit 0')
            environment = {**os.environ, 'PATH': str(directory) + os.pathsep + os.environ['PATH'],
                           'READINESS_COUNT': str(count), 'POSTGRES_PASSWORD': 'synthetic'}
            result = subprocess.run(['/bin/sh', str(ENTRYPOINT), 'postgres'], env=environment,
                                    capture_output=True, text=True, timeout=15)
            return result.returncode, int(count.read_text())

    def test_recovery_longer_than_old_300_poll_deadline_is_preserved(self):
        status, checks = self.run_wrapper(ready_after=350, database_command='/bin/sleep 8')
        self.assertEqual(status, 0)
        self.assertEqual(checks, 351)

    def test_exited_database_does_not_wait_forever(self):
        status, checks = self.run_wrapper(ready_after=10000, database_command='exit 7')
        self.assertNotEqual(status, 0)
        self.assertLess(checks, 10000)


    def test_stop_ends_retention_before_the_database(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary); order = directory / 'order'

            def executable(name, body):
                path = directory / name
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o700)

            executable('docker-entrypoint.sh', 'trap \'echo database >> "$ORDER"; exit 0\' TERM; while :; do sleep 0.1; done')
            executable('pg_isready', 'exit 0')
            # Bootstrap returns at once; the retention and off-the-record workers stay running until stopped.
            executable('node', 'case "$1" in *retention.js) trap \'echo retention >> "$ORDER"; exit 0\' TERM; '
                               'touch "$ORDER.started"; while :; do sleep 0.1; done;; '
                               '*off-record-purge.js) trap \'echo purge >> "$ORDER"; exit 0\' TERM; '
                               'touch "$ORDER.purge"; while :; do sleep 0.1; done;; esac; exit 0')
            environment = {**os.environ, 'PATH': str(directory) + os.pathsep + os.environ['PATH'],
                           'ORDER': str(order), 'POSTGRES_PASSWORD': 'synthetic'}
            wrapper = subprocess.Popen(['/bin/sh', str(ENTRYPOINT), 'postgres'], env=environment)
            try:
                for _ in range(100):
                    if Path(str(order) + '.started').exists() and Path(str(order) + '.purge').exists(): break
                    subprocess.run(['sleep', '0.1'])
                wrapper.terminate(); wrapper.wait(timeout=10)
            finally:
                if wrapper.poll() is None: wrapper.kill()
            self.assertEqual(order.read_text().split(), ['retention', 'purge', 'database'])

    def test_development_build_reapplies_store_schema_and_stops_cleanly(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary); calls = directory / 'calls'; dist = directory / 'dev-dist'
            dist.mkdir()

            def executable(name, body):
                path = directory / name
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o700)

            executable('docker-entrypoint.sh', 'trap \'exit 0\' TERM; while :; do sleep 0.1; done')
            executable('pg_isready', 'exit 0')
            executable('node', 'echo "$1" >> "$CALLS"; exit 0')

            def bootstraps():
                return [line for line in (calls.read_text().split() if calls.exists() else []) if line.endswith('bootstrap.js')]

            def wait_for(count):
                for _ in range(100):
                    if len(bootstraps()) >= count: return
                    subprocess.run(['sleep', '0.1'])

            environment = {**os.environ, 'PATH': str(directory) + os.pathsep + os.environ['PATH'],
                           'CALLS': str(calls), 'POSTGRES_PASSWORD': 'synthetic', 'NOCHEH_DEV_DIST': str(dist)}
            wrapper = subprocess.Popen(['/bin/sh', str(ENTRYPOINT), 'postgres'], env=environment)
            try:
                wait_for(1)
                # No finished build yet: only the image's own provisioning ran.
                self.assertEqual(bootstraps(), ['/app/dist/src/stores/bootstrap.js'])
                (dist / '.dev-ready').write_text('1\n'); wait_for(2)
                (dist / '.dev-ready').write_text('2\n'); wait_for(3)
                subprocess.run(['sleep', '2.5'])
                wrapper.terminate(); wrapper.wait(timeout=10)
            finally:
                if wrapper.poll() is None: wrapper.kill()
            development = str(dist / 'src/stores/bootstrap.js')
            # Each new build provisions once; an unchanged build does not repeat it.
            self.assertEqual(bootstraps(), ['/app/dist/src/stores/bootstrap.js', development, development])

    def test_failed_development_provisioning_is_tried_again(self):
        # A backup holds the maintenance lock, so provisioning a new build can fail once; its tables must still arrive.
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary); calls = directory / 'calls'; dist = directory / 'dev-dist'
            dist.mkdir()

            def executable(name, body):
                path = directory / name
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o700)

            executable('docker-entrypoint.sh', 'trap \'exit 0\' TERM; while :; do sleep 0.1; done')
            executable('pg_isready', 'exit 0')
            # The development build's provisioning fails the first time it runs, then succeeds.
            executable('node', 'echo "$1" >> "$CALLS"; case "$1" in "$DEV"*) '
                               '[ -e "$CALLS.failed" ] && exit 0; touch "$CALLS.failed"; exit 1;; esac; exit 0')

            def bootstraps():
                return [line for line in (calls.read_text().split() if calls.exists() else []) if line.endswith('bootstrap.js')]

            environment = {**os.environ, 'PATH': str(directory) + os.pathsep + os.environ['PATH'], 'CALLS': str(calls),
                           'DEV': str(dist), 'POSTGRES_PASSWORD': 'synthetic', 'NOCHEH_DEV_DIST': str(dist)}
            wrapper = subprocess.Popen(['/bin/sh', str(ENTRYPOINT), 'postgres'], env=environment,
                                       stderr=subprocess.PIPE, text=True)
            try:
                for _ in range(50):
                    if bootstraps(): break
                    subprocess.run(['sleep', '0.1'])
                (dist / '.dev-ready').write_text('1\n')
                for _ in range(150):
                    if len(bootstraps()) >= 3: break
                    subprocess.run(['sleep', '0.1'])
                subprocess.run(['sleep', '2.5'])
                wrapper.terminate(); _, errors = wrapper.communicate(timeout=10)
            finally:
                if wrapper.poll() is None: wrapper.kill()
            development = str(dist / 'src/stores/bootstrap.js')
            # The failed run is tried again for the same build, and a success is not repeated.
            self.assertEqual(bootstraps(), ['/app/dist/src/stores/bootstrap.js', development, development])
            self.assertIn('{"event":"development_schema_update_failed","attempt":1}', errors)

    def test_restart_provisions_with_the_finished_development_build(self):
        # An older image's schema checks can refuse rows the current code wrote.
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary); calls = directory / 'calls'; dist = directory / 'dev-dist'
            dist.mkdir(); (dist / '.dev-ready').write_text('7\n')

            def executable(name, body):
                path = directory / name
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o700)

            executable('docker-entrypoint.sh', 'trap \'exit 0\' TERM; while :; do sleep 0.1; done')
            executable('pg_isready', 'exit 0')
            executable('node', 'echo "$1" >> "$CALLS"; exit 0')
            environment = {**os.environ, 'PATH': str(directory) + os.pathsep + os.environ['PATH'],
                           'CALLS': str(calls), 'POSTGRES_PASSWORD': 'synthetic', 'NOCHEH_DEV_DIST': str(dist)}
            wrapper = subprocess.Popen(['/bin/sh', str(ENTRYPOINT), 'postgres'], env=environment)
            try:
                subprocess.run(['sleep', '3'])
                wrapper.terminate(); wrapper.wait(timeout=10)
            finally:
                if wrapper.poll() is None: wrapper.kill()
            bootstraps = [line for line in calls.read_text().split() if line.endswith('bootstrap.js')]
            # The same build is not provisioned twice.
            self.assertEqual(bootstraps, [str(dist / 'src/stores/bootstrap.js')])


if __name__ == '__main__':
    unittest.main()
