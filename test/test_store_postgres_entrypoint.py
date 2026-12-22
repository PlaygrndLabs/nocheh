"""The store wrapper must not terminate a still-recovering PostgreSQL process."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest


ENTRYPOINT = Path(__file__).resolve().parents[1] / 'deploy/store-postgres-entrypoint.sh'
# Stands in for PostgreSQL with a client connected: TERM only makes it wait for the client, INT closes it. Not a shell
# script, since a shell started in the background ignores INT for good. A first set-up is such a shell: it ignores INT
# for SET_UP seconds. Closing takes CLOSING seconds.
DATABASE = f'''#!{sys.executable}
import os, signal, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
signal.signal(signal.SIGINT, signal.SIG_IGN)
time.sleep(float(os.environ.get('SET_UP', 0)))
def close(*_):
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    time.sleep(float(os.environ.get('CLOSING', 0)))
    if 'ORDER' in os.environ: open(os.environ['ORDER'], 'a').write('database\\n')
    os._exit(0)
signal.signal(signal.SIGINT, close)
while True: time.sleep(60)
'''


def write_database(directory):
    path = directory / 'docker-entrypoint.sh'
    path.write_text(DATABASE)
    path.chmod(0o700)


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

            write_database(directory)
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

    def stop(self, signals=1, **environment):
        """Stops the wrapper around a synthetic database; whether the database had closed when the wrapper ended."""
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary); order = directory / 'order'; ready = directory / 'ready'
            write_database(directory)
            for name, body in (('pg_isready', 'touch "$READY"; exit 0'), ('node', 'exit 0')):
                path = directory / name
                path.write_text('#!/bin/sh\n' + body + '\n'); path.chmod(0o700)
            wrapper = subprocess.Popen(['/bin/sh', str(ENTRYPOINT), 'postgres'], env={
                **os.environ, 'PATH': str(directory) + os.pathsep + os.environ['PATH'], 'ORDER': str(order),
                'READY': str(ready), 'POSTGRES_PASSWORD': 'synthetic', **environment})
            try:
                for _ in range(100):
                    if ready.exists(): break
                    time.sleep(0.1)
                time.sleep(0.5)
                for _ in range(signals):
                    wrapper.terminate(); time.sleep(0.5)
                wrapper.wait(timeout=10)
            finally:
                if wrapper.poll() is None: wrapper.kill()
            return order.exists()

    def test_a_second_stop_signal_does_not_cut_the_database_off(self):
        self.assertTrue(self.stop(signals=2, CLOSING='1.5'))

    def test_a_stop_during_first_set_up_closes_the_database_when_it_runs(self):
        self.assertTrue(self.stop(SET_UP='2.5'))

    def test_development_build_reapplies_store_schema_and_stops_cleanly(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary); calls = directory / 'calls'; dist = directory / 'dev-dist'
            dist.mkdir()

            def executable(name, body):
                path = directory / name
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o700)

            write_database(directory)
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

            write_database(directory)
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

            write_database(directory)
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
