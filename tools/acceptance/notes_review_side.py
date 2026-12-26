"""Sets one synthetic Nocheh up as one side of a comparison: with the review of the owner's notes, or without it.

An agent that has no notes review is a case Nocheh already knows (`queue` in src/stores/native-review.ts): it queues
none, and everything else runs as before. So `--side off` leaves the product as it is and gives the fixture's nocheh-app
a copy of its own compiled agent file with that one operation taken out: both sides run the same images. Either side
first waits until the reviews of the fixture's own opening messages have ended, so none of them runs in the comparison.

    python3 -m tools.acceptance.notes_review_side --directory <fixture> --side on|off
"""
import argparse
import json
import re
import subprocess
import time
from pathlib import Path

from tools.paths import ROOT

AGENT_FILE = '/app/dist/src/agent/hermes.js'
OPERATION = re.compile(r'^\s*reviewNotes: input => .*\n', re.M)
WAIT_SECONDS = 900


def without_review(text):
    """The compiled agent without its notes review; refuses a file that is not the one it knows."""
    if len(OPERATION.findall(text)) != 1 or text.count('reviewNotes') != 1:
        raise ValueError('agent_file_not_recognized')
    return OPERATION.sub('', text)


def taken_out(manifest):
    """Whether this fixture runs without the notes review."""
    return any(mount.get('target') == AGENT_FILE for mount in manifest['services']['nocheh-app'].get('volumes') or [] if isinstance(mount, dict))


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--directory', required=True, type=Path)
    parser.add_argument('--side', required=True, choices=('on', 'off'))
    args = parser.parse_args()
    directory = args.directory.resolve()
    if not directory.is_relative_to(ROOT / 'data/acceptance/results'):
        parser.error('owned_fixture_required')
    path = directory / 'compose.json'
    manifest = json.loads(path.read_text())
    if not re.fullmatch(r'nocheh-installation-[a-f0-9]{12}', manifest['name']):
        parser.error('fixture_project_required')
    command = ['docker', 'compose', '-p', manifest['name'], '-f', str(path)]
    read = lambda *what: subprocess.run(command + ['exec', '-T', *what], check=True, capture_output=True, text=True).stdout
    open_reviews = lambda: read('nocheh-db', 'psql', '-X', '-q', '-A', '-t', '-U', 'nocheh', '-d', 'nocheh_control', '-c',
                                "SELECT count(*) FROM native_review_jobs WHERE NOT paused AND state IN ('pending','running')").strip()
    deadline = time.monotonic() + WAIT_SECONDS
    while open_reviews() != '0':
        if time.monotonic() > deadline:
            raise SystemExit('notes_reviews_still_open')
        time.sleep(5)
    if args.side == 'off' and not taken_out(manifest):
        patched = directory / 'agent-without-notes-review.js'
        patched.write_text(without_review(read('nocheh-app', 'cat', AGENT_FILE)))
        patched.chmod(0o644)
        app = manifest['services']['nocheh-app']
        app['volumes'] = (app.get('volumes') or []) + [{'type': 'bind', 'source': str(patched), 'target': AGENT_FILE, 'read_only': True}]
        path.write_text(json.dumps(manifest))
        subprocess.run(command + ['up', '-d', '--no-build', '--no-deps', '--force-recreate', '--wait', 'nocheh-app'], check=True)
    if ('reviewNotes' in read('nocheh-app', 'cat', AGENT_FILE)) != (args.side == 'on'):
        raise SystemExit('wrong_side')
    print(json.dumps({'notes_review': args.side, 'project': manifest['name']}))


if __name__ == '__main__':
    main()
