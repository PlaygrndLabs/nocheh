"""The database container closes a real PostgreSQL cleanly, with a client connected and a slow last write."""

import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time
import unittest
import uuid

import yaml


ROOT = Path(__file__).resolve().parents[1]
# In place of Node: store set-up returns at once, and the two workers run until they are stopped.
NODE = '''#!/bin/sh
case "$1" in *retention.js|*off-record-purge.js) trap 'exit 0' TERM; while :; do sleep 0.2; done;; esac
'''


def docker(*arguments, check=True):
    return subprocess.run(['docker', *arguments], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=check,
                          timeout=150).stdout.strip()


def docker_runs():
    try: return subprocess.run(['docker', 'info'], capture_output=True, timeout=30).returncode == 0
    except (OSError, subprocess.TimeoutExpired): return False


# GitHub's checks always have Docker: without it this fails there rather than being skipped.
@unittest.skipUnless(os.environ.get('GITHUB_ACTIONS') or docker_runs(), 'needs Docker')
class StorePostgresStopTests(unittest.TestCase):
    def wait_for(self, text, times=1):
        for _ in range(300):
            logs = docker('logs', self.name)
            if logs.count(text) >= times: return
            time.sleep(0.2)
        self.fail(f'no "{text}" in: {logs[-2000:]}')

    def sql(self, query):
        return docker('exec', self.name, 'psql', '-X', '-q', '-A', '-t', '-U', 'nocheh', '-c', query)

    def test_a_stop_with_a_client_connected_needs_no_recovery(self):
        service = yaml.safe_load((ROOT / 'docker-compose.yml').read_text())['services']['nocheh-db']
        image = re.search(r'^FROM (\S+) AS store-postgres$', (ROOT / 'Dockerfile').read_text(), re.M)[1]
        self.name = 'nocheh-stop-test-' + uuid.uuid4().hex[:12]
        self.addCleanup(docker, 'rm', '--force', '--volumes', self.name, check=False)
        docker('create', '--name', self.name, *(['--init'] if service.get('init') else []),
               *(['--stop-timeout', service['stop_grace_period'].removesuffix('s')] if 'stop_grace_period' in service else []),
               '--env', 'POSTGRES_USER=nocheh', '--env', 'POSTGRES_PASSWORD=synthetic',
               '--entrypoint', 'sh', image, '/store-entrypoint.sh', 'postgres')
        docker('cp', str(ROOT / 'deploy/store-postgres-entrypoint.sh'), self.name + ':/store-entrypoint.sh')
        with tempfile.TemporaryDirectory() as temporary:
            node = Path(temporary) / 'node'; node.write_text(NODE); node.chmod(0o755)
            docker('cp', str(node), self.name + ':/usr/local/bin/node')
        docker('start', self.name)
        # First set-up runs a server of its own and closes it, then the real one starts.
        self.wait_for('database system is ready to accept connections', 2)
        self.sql('CREATE TABLE kept(id integer); INSERT INTO kept VALUES (1)')
        docker('exec', '--detach', self.name, 'psql', '-U', 'nocheh', '-c', 'SELECT pg_sleep(600)')
        for _ in range(50):
            if self.sql("SELECT count(*) FROM pg_stat_activity WHERE query='SELECT pg_sleep(600)'") == '1': break
            time.sleep(0.2)
        else: self.fail('the client did not connect')
        # The last write takes 12 seconds, longer than Docker's own limit of 10.
        writer = self.sql("SELECT pid FROM pg_stat_activity WHERE backend_type='checkpointer'")
        docker('exec', self.name, 'bash', '-c', f'kill -STOP {writer}')
        stop = threading.Thread(target=docker, args=('stop', self.name))
        stop.start(); time.sleep(12)
        docker('exec', self.name, 'bash', '-c', f'kill -CONT {writer}', check=False)
        stop.join()
        before = docker('logs', self.name)
        docker('start', self.name)
        self.wait_for('database system is ready to accept connections', 3)
        after = docker('logs', self.name)[len(before):]
        self.assertNotIn('not properly shut down', after)
        self.assertIn('database system was shut down at', after)
        self.assertEqual(self.sql('SELECT id FROM kept'), '1')


if __name__ == '__main__':
    unittest.main()
