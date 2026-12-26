"""One real-model test run on a synthetic Nocheh (test plan step 4).

It starts a fresh synthetic installation from the checkout, the same way the full tester does, connects the fake
Telegram, and runs the memory checks (model_rehearsal.py) with one cheap model behind the fixture's model relay, then,
with --live-chats, the owner's live chat tests (live_chat_run.py), and with --bench, the persian-agent-bench attack
cases (bench_run.py). The relay refuses every call once the run has spent the cap. The fixture is removed afterwards
unless --keep is given.

    python3 -m tools.acceptance.real_model_run --upstream <private provider file> [--live-chats] [--bench <checkout>] [--build] [--keep]

A run learns as a new install does, with Facts learning off (ADR-0529). --facts-on turns it on before the first message
(ADR-0422), so two runs, one with it, compare replies with and without Nocheh's own Facts and People facts.
--notes-review on and --notes-review off do the same for the review of the owner's notes (notes_review_side.py); its
checks are --live-chats --only 'b9_*'.

The routine run answers every call with Haiku. Before go-live, and after a change to prompts or models, run it once with
the production models: --model claude-sonnet-5-5 --guard-model claude-haiku-5-5 --spend-cap 40.

--since <commit> runs only when a file changed since that commit can change what the agent does: a change to the
dashboard pages, the docs or the unit tests alone skips the run, and costs nothing.

The provider file is the owner's, mode 0600 and outside tracked source (model_rehearsal.read_upstream). Nothing of the
owner's live installation is read or changed.
"""
import argparse
import fnmatch
import json
import subprocess
import sys
import time
from pathlib import Path

from tools.acceptance.full_test import IMAGES, LATER_IMAGES, build_images, facts_learning, free_port, remove_fixture, step
from tools.acceptance.model_rehearsal import read_upstream
from tools.paths import ROOT


# Files that never change what the agent says or does: the dashboard's pages, docs, unit tests and the repository's own
# tooling, and the list of owner routes the dashboard and the owner's command line may reach. Every other change, the
# dashboard's server and the rest of tools/operations included, runs the real-model checks.
NOT_AGENT = ('dashboard/*', 'docs/*', '*.md', 'test/*', 'services/*/test_*', '.github/*', 'tools/development/*', 'LICENSE',
             'components.json', 'tsconfig.dashboard.json', 'tools/operations/archive/knowledge.py')



def affects_agent(paths):
    """Whether any changed file can change what the agent does."""
    return any(not any(fnmatch.fnmatch(path, pattern) for pattern in NOT_AGENT) for path in paths)


def changed_since(commit):
    return subprocess.run(['git', 'diff', '--name-only', commit + '...HEAD'], cwd=ROOT, check=True, capture_output=True,
                          text=True).stdout.split()


def latest_observations(directory):
    found = sorted(directory.glob('quality-*/observations.json'))
    return json.loads(found[-1].read_text()) if found else None


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--upstream', required=True, type=Path, help='The owner\'s private provider file.')
    parser.add_argument('--model', default='claude-haiku-5-5', help='The model that answers every call of the run.')
    parser.add_argument('--guard-model', help='The model the secret check asks instead, as production does (claude-haiku-5-5).')
    parser.add_argument('--spend-cap', default='5', help='Dollars; every call past it is refused.')
    parser.add_argument('--build', action='store_true', help='Build the checkout\'s images under :tester tags first and test those')
    parser.add_argument('--keep', action='store_true', help='Leave the fixture running afterwards')
    parser.add_argument('--skip-fresh', action='store_true', help='Leave out the fresh-session variant of each memory case')
    parser.add_argument('--skip-memory', action='store_true', help='Only switch the relay on, without the memory checks')
    parser.add_argument('--live-chats', action='store_true', help='Run the owner\'s live chat tests after the memory checks')
    parser.add_argument('--only', nargs='*', help='With --live-chats: only these live chat checks, by name or shell pattern (setup always runs)')
    parser.add_argument('--bench', type=Path, help='A persian-agent-bench checkout: run its attack cases after the memory checks')
    parser.add_argument('--since', help='Run only when a file changed since this commit can change what the agent does')
    parser.add_argument('--facts-on', action='store_true',
                        help='Turn Facts learning on before any message (ADR-0422), to compare replies with and without it')
    parser.add_argument('--notes-review', choices=('on', 'off'),
                        help="One side of a comparison: keep the review of the owner's notes, or take it out before any message")
    args = parser.parse_args()
    if args.since:
        changed = changed_since(args.since)
        if not affects_agent(changed):
            print(json.dumps({'skipped': 'no_agent_change', 'since': args.since, 'changed': len(changed)}), flush=True)
            return 0
    try:
        upstream = read_upstream(args.upstream)
    except (OSError, ValueError) as error:
        parser.error(str(error) if isinstance(error, ValueError) else 'upstream_file_unreadable')
    directory = (ROOT/'data/acceptance/results'/('real-'+time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))).resolve()
    directory.parent.mkdir(parents=True, exist_ok=True)
    log = directory.parent/(directory.name+'.log')
    images = {role: image for role, image in IMAGES.items()}
    steps = []
    if args.build:
        built, tags = build_images(log)
        steps += built
        images.update(tags)
    if all(row['passed'] for row in steps):
        steps.append(step('start_synthetic_nocheh', [sys.executable, 'tools/acceptance/rehearsals/installation-rehearsal.py', '--directory',
                          str(directory), '--keep', '--preview-port', str(free_port())]
                          + [value for role in IMAGES if role not in LATER_IMAGES for value in ('--'+role+'-image', images[role])], log))
    if all(row['passed'] for row in steps):
        steps.append(step('connect_fake_telegram', [sys.executable, '-m', 'tools.acceptance.telegram_rehearsal', '--directory', str(directory),
                                                    '--miniapp-image', images['miniapp']], log))
    if args.facts_on and all(row['passed'] for row in steps):
        steps.append(facts_learning(directory, True, log))
    if args.notes_review and all(row['passed'] for row in steps):
        steps.append(step('notes_review_'+args.notes_review, [sys.executable, '-m', 'tools.acceptance.notes_review_side', '--directory',
                                                              str(directory), '--side', args.notes_review], log))
    if all(row['passed'] for row in steps):
        # The memory checks switch the relay on; --skip-memory stops them after that, before any question.
        steps.append(step('memory_checks', [sys.executable, '-m', 'tools.acceptance.model_rehearsal', '--directory', str(directory),
                                            '--upstream', str(upstream), '--model', args.model, '--spend-cap', args.spend_cap]
                          + (['--guard-model', args.guard_model] if args.guard_model else [])
                          + (['--skip-fresh'] if args.skip_fresh else []) + (['--relay-only'] if args.skip_memory else []), log))
    relay_on = (directory/'compose.before-model.json').exists()
    if args.live_chats and relay_on:
        # Like the benchmark, the live chats run after a failed memory check: the relay is on and the cap still holds.
        steps.append(step('live_chats', [sys.executable, '-m', 'tools.acceptance.live_chat_run', '--directory', str(directory)]
                          + (['--only', *args.only] if args.only else []), log))
    if args.bench and relay_on:
        # A failed memory check does not stop the benchmark: the relay is on and the spend cap still holds.
        steps.append(step('persian_agent_bench', [sys.executable, '-m', 'tools.acceptance.bench_run', '--directory', str(directory),
                                                  '--bench', str(args.bench.resolve()), '--model', args.model], log))
    observed = latest_observations(directory) if directory.exists() else None
    found = sorted(directory.glob('bench-*/bench-run.json')) if directory.exists() else []
    chats = sorted(directory.glob('live-chats-*/results.json')) if directory.exists() else []
    chats = json.loads(chats[-1].read_text()) if chats else None
    report = {'steps': steps, 'directory': str(directory), 'log': str(log), 'facts_learning': 'on' if args.facts_on else 'off',
              'notes_review': args.notes_review or 'on',
              'live_chats': chats and {'summary': chats.get('summary'), 'stopped': chats.get('stopped'),
                                       'checks': [{key: row.get(key) for key in ('check', 'verdict', 'reasons', 'inconclusive', 'error')}
                                                  for row in chats['checks']]},
              'memory': observed and {'summary': observed.get('summary'),
                                      'checks': [{key: row.get(key) for key in ('case', 'verdict', 'reasons', 'error')} for row in observed['cases']]},
              'bench': json.loads(found[-1].read_text()) if found else None}
    if directory.exists() and (directory/'compose.json').exists() and relay_on:
        from tools.acceptance.model_rehearsal import Fixture
        try:
            stats = Fixture(directory).stats()
            report['spend_dollars'] = stats.get('spend_dollars')
            # What each part of Nocheh used: calls, tokens and dollars.
            report['usage_by'] = stats.get('usage_by')
            # Calls refused because the run had reached its spend cap.
            report['spend_refused'] = stats.get('spend_refused', 0)
            # Each kind of model call by the provider's answer (learning and embeddings are memory's), and why any
            # were refused.
            report['upstream'] = {'status': stats.get('upstream_status'), 'refusals': stats.get('upstream_refusals')}
        except Exception as error:
            report['spend_dollars'] = 'unknown:' + type(error).__name__
    if directory.exists():
        (directory/'real-model-run.json').write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n')
    fixture = directory/'fixture.json'
    if not args.keep and fixture.exists():
        remove_fixture(json.loads(fixture.read_text())['project'], directory, log)
    print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)
    return 0 if all(row['passed'] for row in steps) else 1


if __name__ == '__main__':
    raise SystemExit(main())
