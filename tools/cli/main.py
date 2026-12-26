#!/usr/bin/env python3
"""Local Compose entrypoint. No provider keys, package installs or VPS required."""
from tools.paths import ROOT as REPO_ROOT
import argparse
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from tools.operations.installation.configuration import initialize, load, read_env, write_env, generate, cut_over, mark_restart, RESTART_MARKER, env_path, compose_environment, compose_command, github_folders, machine_folder, runtime_folders, foreign_folders, DEFAULT_STATE, INSTALLATION_ROOT
from tools.operations.installation.workspaces import WorkspaceError

ROOT = REPO_ROOT
STATE = Path(os.environ.get("NOCHEH_STATE_DIR", str(DEFAULT_STATE))).resolve()
GROUP_ID_RETIRED = ('--group-id is no longer used. To use Nocheh in a group, add it to the group from your own Telegram '
                    'account: it is on there at once. Turn a group on or off in the dashboard, under Chats.')
# The memory actions tools/operations/memory/memory.py takes; the others inspect native Hermes memory.
LONG_TERM_MEMORY = ('longterm', 'start-over', 'spaces', 'policy', 'shares', 'share', 'revoke', 'preview', 'recall', 'reviews', 'review',
                    'pause', 'resume')

HELP = ('-h', '--help')
SERVICES = ('service', {'nargs': '*', 'help': 'Only these services, such as nocheh-app. Default: all of them'})
# The commands without a parser of their own: what --help says, and every argument each takes. main() reads them before
# anything runs, so --help or a mistyped flag never starts, stops or changes anything, then passes them on as typed.
# A flag here is one docker compose (up, down, build) or services/hermes/verify.py takes.
PLAIN = {
    'rotate-keys': ('Make a new master key, agent login and Hermes session token and put them in use at once. Anything signed with '
                    'the old key stops working, such as replies in progress.',),
    'up': ('Build Nocheh and start it in the background. On a running stack, rebuild and restart what changed.', SERVICES,
           ('--force-recreate', {'action': 'store_true', 'help': 'Also recreate containers that did not change'}),
           ('--no-deps', {'action': 'store_true', 'help': 'Leave out the services the named ones need'}),
           ('--remove-orphans', {'action': 'store_true', 'help': 'Remove containers of services Nocheh no longer has'})),
    'down': ('Stop Nocheh and remove its containers. Your data stays.',
             ('--volumes', {'action': 'store_true', 'help': 'ALSO DELETE THE DATABASES, for a reset on purpose'}),
             ('--remove-orphans', {'action': 'store_true', 'help': 'Remove containers of services Nocheh no longer has'})),
    'build': ('Build the images without starting anything.', SERVICES,
              ('--no-cache', {'action': 'store_true', 'help': 'Build the services\' images from scratch'})),
    'dev': ('Run this checkout with live reload on the operating workspace, in this terminal. Same as make dev.',),
    'dev-stop': ('Stop make dev. Your data stays.',),
    'dev-status': ('Show the containers of make dev.',),
    'status': ('Show each service, its state and what it is for.',),
    'test': ('Run the test suites in a Compose project of their own, never on your data.',
             ('file', {'nargs': '*', 'help': 'More Node test files to run with the app\'s'})),
    'verify': ('Check the running Hermes with real model calls.',
               ('--check', {'action': 'append', 'metavar': 'NAME', 'help': 'Only this check: chat or detector. Repeat for more'}),
               ('--output', {'metavar': 'FILE', 'help': 'Where in the Hermes container the report goes'})),
    'discover-telegram': ('Show the chats and people in the bot\'s waiting updates, to find an ID. Sends nothing. Telegram must be off.',),
    'db': ('Start the read-only database viewer and show its address and login.',),
    'jobs': ('Show the dashboard\'s jobs, such as backups and imports.', ('action', {'choices': ('list', 'show')}),
             ('id', {'nargs': '?', 'metavar': 'JOB_ID', 'help': 'show: which job'})),
}
# These take arguments a parser would misread, such as a setting's value or an option of docker compose logs. Only --help is
# read here; the command checks the rest itself.
FREE = {
    'logs': ('[SERVICE ...] [OPTION ...]', 'Follow the logs of all services or the named ones, such as nocheh-app. OPTION is any option '
             'of docker compose logs, such as --since 1h or --tail 500.'),
    'config': ('[show | set KEY [VALUE] [--rebuild-memory] | apply]', 'Show the settings, save one in .env or put saved ones in use. '
               'Without VALUE, set asks for it or reads it from stdin, as it always does for a secret. --rebuild-memory confirms '
               'that a new memory search model replaces long-term memory. Alone, config checks the Compose configuration.'),
    'honcho': ('COMMAND [ARGUMENT ...]', 'Look after Honcho, the long-term memory engine: doctor, init, install, runtime-init, '
               'runtime-up, monthly, up, down or status. Or read from it, such as workspace list or peer inspect PEER_ID -w WORKSPACE_ID.'),
    'import': ('telegram FILE [--scope ID] | sources DIRECTORY | --portable DIRECTORY --native-output DIRECTORY | '
               '--honcho-memory DIRECTORY --inactive-state DIRECTORY',
               'Import a Telegram Desktop export, an archive export, a portable package or its long-term memory. import telegram --help '
               'and import sources --help show every option.'),
}


def read_arguments(command, rest):
    """Ends the run on --help, or on an argument a PLAIN command does not take. Nothing has run yet."""
    if command not in PLAIN and command not in FREE: return
    if command in FREE:
        usage, about = FREE[command]; arguments = ()
        usage = f'nocheh {command} [-h] {usage}'
    else:
        usage = None; about, *arguments = PLAIN[command]
    parser = argparse.ArgumentParser(prog='nocheh ' + command, usage=usage, description=about, allow_abbrev=False)
    for name, options in arguments: parser.add_argument(name, **options)
    # import telegram --help is the importer's own, with all its options.
    if any(item in HELP for item in (rest[:1] if command == 'import' else rest)): parser.parse_args(['--help'])
    if command in PLAIN:
        # Service names may stand on both sides of a flag, as docker compose allows.
        (parser.parse_intermixed_args if SERVICES in arguments else parser.parse_args)(rest)
    # A setting's value may start with one dash, as a group ID does, but a mistyped --rebuild-memory is never saved as one.
    elif command == 'config' and (flags := [item for item in rest if item.startswith('--') and item != '--rebuild-memory']):
        parser.error('unrecognized arguments: ' + ' '.join(flags) + '. A value that starts with -- goes in through stdin.')


def bootstrap(workspace=None):
    initialize(STATE, workspace)


def build_image(name, env=None, images=None):
    # The disposable tool and sealed job box images; the launcher resolves the box image at each box it makes.
    # Each workspace builds and runs its own (ADR-0245).
    images = images or (env or {}).get('NOCHEH_IMAGES') or 'nocheh'
    return subprocess.call(['docker','build','-f',str(INSTALLATION_ROOT/f'deploy/{name}.Dockerfile'),'-t',f'{images}-{name}:local',str(INSTALLATION_ROOT)],cwd=ROOT,env=env)


def development_box_token():
    """make dev runs on the operating .env without initialize(), so one from before boxes, machines or the agent login
    gets its tokens here; the first run without an agent login also makes SERVICE_TOKEN anew (ADR-0295). Returns the
    operating workspace's image prefix."""
    from tools.development.live_dev import operating_root, operating_config
    from tools.operations.installation.workspaces import images
    root = operating_root(); values = operating_config(root); path = root / '.env'; saved = read_env(path)
    changed = cut_over(saved)
    missing = tuple(name for name in ('SERVICE_TOKEN', 'NOCHEH_BOX_TOKEN', 'NOCHEH_MACHINE_TOKEN', 'AGENT_KEY', 'NOCHEH_HERMES_SESSION_TOKEN',
                                      'NOCHEH_VAULT_KEY')
                    if not saved.get(name))
    if missing: write_env(path, generate(saved, missing))
    if changed:
        from tools.operations.installation.settings import carry_applied, carry_keys
        mark_restart(root / 'data/local'); carry_keys(root / 'data/local', saved); carry_applied(root / 'data/local', values)
    # The launcher's read-only bind of the GitHub copies, nocheh-machines' keys folder and the folders the services
    # mount, such as nocheh-telegram's state and Hermes's two (ADR-0251): made here at 0700, so Docker never makes
    # them as root.
    (root / 'data/local').mkdir(parents=True, exist_ok=True, mode=0o700); github_folders(root / 'data/local'); machine_folder(root / 'data/local')
    runtime_folders(root / 'data/local')
    return images(values)


def test_environment(state, project):
    """A test project's own networks and memory volumes, and this checkout's workspace images (ADR-0245):
    a test run never reaches another workspace's stack, data or images, and its `down --volumes` only its own."""
    from tools.operations.installation.workspaces import checkout_settings, images
    # A session worktree has no .env: its images are those of the operating checkout it belongs to, as for make dev.
    values = checkout_settings(INSTALLATION_ROOT)
    env = compose_environment(state)
    env.update(COMPOSE_PROJECT_NAME=project, NOCHEH_AGENT_NETWORK=project + '-agent', NOCHEH_MEMORY_NETWORK=project + '-memory',
               NOCHEH_HONCHO_DATABASE_VOLUME=project + '_honcho_database', NOCHEH_HONCHO_REDIS_VOLUME=project + '_honcho_redis',
               NOCHEH_IMAGES=images(values or {}))
    return env


def run_isolated_tests(rest):
    # A test run owns a fresh Compose project and generated fixture credentials.
    # It never starts, reads, or tears down the installation's database project.
    with tempfile.TemporaryDirectory(prefix='nocheh-test-') as folder:
        state = Path(folder)
        initialize(state)
        sys.path.insert(0, str(ROOT))
        from tools.acceptance.subscription.setup import checkout, LOCK
        checkout('hermes-agent', LOCK['hermes'])
        project = state.name
        command = compose_command(state, project) + ['-f', str(INSTALLATION_ROOT / 'deploy/acceptance/test-compose.yml')]
        env = test_environment(state, project)
        try:
            result = subprocess.call(command + ['up', '-d', '--wait', 'nocheh-db'], cwd=ROOT, env=env)
            if result == 0:
                result = subprocess.call(command + ['run', '--rm', '--build', '--no-deps',
                    'nocheh-app', 'npm', 'test'] + rest, cwd=ROOT, env=env)
            if result == 0:
                result = subprocess.call(command + ['run', '--rm', '--no-deps',
                    '-e', 'NOCHEH_WORKFLOW_FIXTURE=1', 'nocheh-app', 'node', '--test',
                    'dist/test/database-recovery.test.js'], cwd=ROOT, env=env)
            if result == 0:
                result = subprocess.call(command + ['build', 'hermes'], cwd=ROOT, env=env)
            # Native and Telegram bot unit tests get only a synthetic token, no Compose secrets. Not all of
            # services/, which also holds Honcho's tests.
            for tests in ('services/hermes', 'services/telegram'):
                if result == 0:
                    result = subprocess.call(['docker', 'run', '--rm', '--network', 'none', '--read-only',
                        '--tmpfs', '/tmp:rw,exec,nosuid,nodev,mode=1777', '--entrypoint', 'python',
                        '-e', 'HERMES_HOME=/tmp/nocheh-tests',
                        # Hermes holds the agent login and never the master key (ADR-0295); the bot keeps SERVICE_TOKEN.
                        *(('-e', 'AGENT_KEY=test-agent-key-' + 'a' * 26) if tests == 'services/hermes' else ('-e', 'SERVICE_TOKEN=test-service-token')),
                        env['NOCHEH_IMAGES'] + '-hermes:local', '-m', 'unittest', 'discover', '-s', tests,
                        '-t', '.', '-p', 'test_*.py', '-q'], cwd=ROOT, env=env)
        finally:
            cleanup = subprocess.call(command + ['down', '--volumes', '--remove-orphans'], cwd=ROOT, env=env)
        return result or cleanup


def claim_folder(fresh):
    """Adds this folder to the machine's list of workspaces. A .env this run just wrote is taken back when that
    fails, so the folder can still get its own name."""
    from tools.operations.installation.workspaces import claim
    try: return claim(INSTALLATION_ROOT, fresh)
    except WorkspaceError as error:
        if not fresh: raise
        env_path(STATE).unlink(missing_ok=True)
        raise WorkspaceError(f'{error}\nNothing was saved. Name this folder with ./bin/nocheh init --workspace NAME, '
                             'or make a workspace with ./bin/nocheh workspace new NAME from an existing one.') from None


def workspace_command(command, rest):
    """Several workspaces on one machine (ADR-0245): list them, make or rename one, update them."""
    from tools.operations.installation import workspaces
    sys.path.insert(0, str(ROOT))
    parser = argparse.ArgumentParser(prog='nocheh ' + command)
    if command == 'workspace':
        actions = parser.add_subparsers(dest='action', required=True)
        new = actions.add_parser('new', help='Copy this folder\'s code into a new folder and set it up as a new workspace.')
        new.add_argument('name', help='Short name, such as acme: 1-50 lowercase letters, digits or dashes')
        new.add_argument('--folder', help='Where the new workspace lives. Default: next to this folder, named nocheh-NAME')
        renamed = actions.add_parser('rename', help='Give this stopped workspace a new name; its data is copied to it.')
        renamed.add_argument('name', help='The new name: 1-50 lowercase letters, digits or dashes')
    elif command == 'update':
        parser.add_argument('names', nargs='*', help='Workspaces to update. Default: this folder\'s workspace')
        parser.add_argument('--all', action='store_true', help='Update every workspace on this machine')
    selected = parser.parse_args(rest)
    try:
        if STATE != DEFAULT_STATE: raise WorkspaceError('Workspaces are folders: run this without NOCHEH_STATE_DIR.')
        if env_path(STATE).exists():
            # A workspace folder joins the machine's list first, so the others see it. A folder without a .env,
            # such as a session worktree, is not a workspace and stays as it is.
            initialize(STATE)
            try: workspaces.claim(INSTALLATION_ROOT)
            except WorkspaceError as error:
                if command != 'workspaces': raise
                print('This folder overlaps another workspace:\n' + str(error) + '\n', file=sys.stderr)
        if command == 'workspaces':
            print(workspaces.show(INSTALLATION_ROOT)); return 0
        if command == 'workspace' and selected.action == 'rename':
            if not env_path(STATE).exists(): raise WorkspaceError('This folder is not a workspace. Run this from a workspace folder.')
            return workspaces.rename(selected.name, INSTALLATION_ROOT)
        if command == 'workspace':
            if not env_path(STATE).exists() and not selected.folder:
                # Next to a session worktree, the new workspace would go when the worktree does.
                raise WorkspaceError('This folder is not a workspace. Run this from a workspace folder, or pass --folder.')
            folder = workspaces.create(selected.name, INSTALLATION_ROOT, selected.folder)
            print(f'Workspace {selected.name} is ready in {folder}. Start it with:\n  cd {folder} && ./bin/nocheh up\n'
                  'Then open its dashboard and set it up like a new Nocheh: its own password, models and Telegram bot.')
            return 0
        if selected.all and selected.names: parser.error('Use either --all or workspace names.')
        if selected.all: names = [name for name, _, _ in workspaces.listed()]
        elif selected.names: names = selected.names
        elif env_path(STATE).exists(): names = [workspaces.name_of(load(STATE))]
        else: raise WorkspaceError('This folder is not a workspace. Name the workspaces to update, or use --all.')
        return workspaces.update(names, INSTALLATION_ROOT)
    except WorkspaceError as error:
        print('nocheh: ' + str(error), file=sys.stderr); return 1
    except subprocess.CalledProcessError as error:
        print(f'nocheh: {error.cmd[0]} failed (exit {error.returncode}).', file=sys.stderr); return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog='nocheh COMMAND --help says what a command does and takes, and runs nothing.')
    parser.add_argument("command", choices=("init", "rotate-keys", "workspace", "workspaces", "update", "up", "dev", "dev-stop", "dev-status", "down", "status", "logs", "build", "test", "verify", "config", "discover-telegram", "configure-telegram", "whatsapp-link", "backup", "restore", "offsite", "diagnose", "db", "dashboard", "jobs", "import", "memory", "honcho", "runtime", "policy", "approvals", "cron", "export", "compatibility", "workflows", "sources", "projects", "learned", "sharing", "organization", "knowledge", "reset", "admin", "deploy", "archive", "security", "security-profiles", "storage"))
    args=parser.parse_args(sys.argv[1:2]);rest=sys.argv[2:]
    read_arguments(args.command, rest)
    # The commands with a parser of their own print their help themselves; no .env is made or changed for it.
    asks_help = any(item in HELP for item in rest)
    if args.command == 'admin':
        sys.path.insert(0, str(ROOT))
        from tools.cli.admin import main as admin
        return admin(rest)
    if args.command == 'deploy':
        sys.path.insert(0, str(ROOT))
        from tools.operations.installation.deploy import main as deploy
        return deploy(rest)
    if args.command == 'archive':
        from tools.operations.archive.archive import main as archive
        return archive(rest)
    if args.command == 'security':
        from tools.operations.security.security import main as security
        return security(rest)
    if args.command == 'security-profiles':
        from tools.operations.security.security_profiles import main as security_profiles
        return security_profiles(rest)
    if args.command in ('workspace', 'workspaces', 'update'):
        return workspace_command(args.command, rest)
    if args.command in ('dev', 'dev-stop', 'dev-status'):
        sys.path.insert(0, str(ROOT))
        from tools.development.live_dev import main as live_dev
        if args.command == 'dev':
            images = development_box_token()
            # Development boxes run this checkout's box server and writer; approved shell
            # commands and page reads run in the tool image.
            for name in ('box','tools'):
                if result := build_image(name, images=images): return result
        return live_dev(args.command, rest)
    if args.command == 'test':
        return run_isolated_tests(rest)
    if args.command=='reset':
        sys.path.insert(0,str(ROOT))
        from tools.acceptance.reset_inventory import main as reset_inventory
        return reset_inventory(STATE,rest)
    if args.command in ('sources','projects','learned','sharing','organization','knowledge'):
        sys.path.insert(0,str(ROOT))
        from tools.operations.archive.knowledge import main as knowledge
        return knowledge(args.command,rest)
    if args.command=='storage':
        sys.path.insert(0,str(ROOT))
        from tools.operations.installation.storage import main as storage
        return storage(STATE,rest)
    if args.command=='workflows':
        sys.path.insert(0,str(ROOT))
        from tools.operations.workflows.workflows import main as workflows
        return workflows(STATE,rest)
    if args.command=='import' and ('--portable' in rest or '--honcho-memory' in rest):
        sys.path.insert(0,str(ROOT))
        from tools.operations.archive.portable import import_main
        return import_main(STATE,rest)
    if args.command=='export':
        sys.path.insert(0,str(ROOT))
        from tools.operations.archive.portable import main as portable
        return portable(STATE,rest)
    if args.command=='compatibility':
        sys.path.insert(0,str(ROOT))
        from tools.acceptance.compatibility import main as compatibility
        return compatibility(STATE,rest)
    if args.command=='cron':
        if not asks_help: bootstrap()
        sys.path.insert(0,str(ROOT))
        from tools.operations.security.cron import main as cron
        return cron(STATE,rest)
    if args.command=='offsite':
        sys.path.insert(0,str(ROOT))
        from tools.operations.installation.offsite import main as offsite
        return offsite(STATE,rest)
    if args.command=='whatsapp-link':
        sys.path.insert(0,str(ROOT))
        from tools.operations.archive import whatsapp_link
        link_parser=argparse.ArgumentParser(prog='nocheh whatsapp-link',
            description='Link Nocheh to its spare WhatsApp number, as Settings › WhatsApp › Linked phone does. Turn WhatsApp '
                        'on first. pair prints a code: on the spare phone open WhatsApp › Settings › Linked devices › Link a '
                        'device › Link with phone number instead, and type it.')
        link_parser.add_argument('action',choices=('status','pair','unlink'))
        link_parser.add_argument('phone',nargs='?',help='pair: the spare phone\'s number with its country code, such as +15550000001')
        selected=link_parser.parse_args(rest)
        if (selected.action=='pair')!=(selected.phone is not None):link_parser.error('Use status, pair PHONE or unlink.')
        try:
            result=(whatsapp_link.status(STATE) if selected.action=='status' else whatsapp_link.unlink(STATE) if selected.action=='unlink'
                    else whatsapp_link.pair(STATE,selected.phone))
        except ValueError as error:
            print(json.dumps({'error':str(error)}),file=sys.stderr);return 1
        print(json.dumps(result,indent=2));return 0
    if args.command in ('backup','restore','diagnose'):
        sys.path.insert(0,str(ROOT))
        from tools.operations.installation.operations import main as operations
        return operations(args.command,STATE,rest)
    # A new .env written by this run gets the first free ports of the machine (ADR-0245).
    fresh = not env_path(STATE).exists()
    workspace = None
    if args.command == 'init':
        init_parser = argparse.ArgumentParser(prog='nocheh init', description='Prepare this folder\'s .env; --workspace names a new workspace.')
        init_parser.add_argument('--workspace', help='Short name of this workspace, such as acme. Set once; personal when left out.')
        workspace = init_parser.parse_args(rest).workspace
    try:
        if not asks_help: bootstrap(workspace)
        claimed = None
        if args.command in ('init', 'up') and STATE == DEFAULT_STATE:
            claimed = claim_folder(fresh)
    except WorkspaceError as error:
        print('nocheh: ' + str(error), file=sys.stderr); return 1
    if args.command == 'up' and (foreign := foreign_folders(STATE)):
        # On Linux Docker makes a missing mounted folder as root; the services, which run as this user, then fail.
        print('nocheh: These folders belong to another user, so Nocheh cannot write there:\n'
              + ''.join(f'  {path}\n' for path in foreign)
              + 'Make them yours, then run ./bin/nocheh up again:\n'
              + f'  sudo chown -R {os.getuid()}:{os.getgid()} ' + ' '.join(shlex.quote(str(path)) for path in foreign),
              file=sys.stderr)
        return 1
    if args.command == 'rotate-keys':
        sys.path.insert(0, str(ROOT))
        from tools.operations.installation.settings import rotate_keys
        return rotate_keys(STATE)
    if args.command=='approvals':
        sys.path.insert(0,str(ROOT))
        from tools.operations.security.approvals import main as approvals
        return approvals(STATE,rest)
    if args.command in ('runtime', 'policy'):
        sys.path.insert(0, str(ROOT))
        from tools.operations.security.native import main as native
        return native(STATE, args.command, rest)
    if args.command == 'honcho':
        sys.path.insert(0, str(ROOT))
        from tools.operations.memory.honcho import main as honcho
        return honcho(rest)
    if args.command == 'memory':
        sys.path.insert(0, str(ROOT))
        if rest and rest[0] in LONG_TERM_MEMORY:
            from tools.operations.memory.memory import main as memory
            return memory(rest)
        from tools.runtime.management import dispatch
        memory_parser=argparse.ArgumentParser(description='Inspect native Hermes memory without model calls.',
            epilog='Long-term memory and its controls have their own help: nocheh memory ACTION --help, with '+', '.join(LONG_TERM_MEMORY)+'.')
        memory_parser.add_argument('action',choices=('list','show','preferences','graph'))
        memory_parser.add_argument('--output',type=Path);memory_parser.add_argument('--after',default='');memory_parser.add_argument('--scope');memory_parser.add_argument('--session')
        memory_parser.add_argument('--offset',type=int,default=0);memory_parser.add_argument('--profile')
        selected=memory_parser.parse_args(rest)
        if selected.action!='list' and not selected.scope:memory_parser.error('--scope is required')
        if selected.action=='graph':
            from tools.operations.archive.graph import read
            result=read(selected.scope,selected.after)
            encoded=json.dumps(result,ensure_ascii=False,indent=2)
            if selected.output:
                with selected.output.open('x') as file:file.write(encoded+'\n')
                selected.output.chmod(0o600)
            else:print(encoded)
            return 0
        result=dispatch({'operation':'agent.manage','request':{'action':{'list':'profiles','show':'memory','preferences':'preferences'}[selected.action],
                        'scope':selected.scope,'profile':selected.profile,'session':selected.session,'offset':selected.offset}})
        print(json.dumps(result,ensure_ascii=False,indent=2));return 0
    if args.command in ('dashboard', 'jobs', 'import'):
        sys.path.insert(0, str(ROOT))
        if args.command == 'dashboard':
            from tools.operations.installation.dashboard import start
            return start(STATE, rest)
        if args.command == 'jobs':
            from tools.operations.installation.dashboard import request
            if rest == ['list']: result = request(STATE, '/jobs')
            elif len(rest) == 2 and rest[0] == 'show': result = request(STATE, '/jobs/' + rest[1])
            else: parser.error('Use jobs list or jobs show JOB_ID.')
            print(json.dumps(result, indent=2)); return 0
        if rest and rest[0]=='sources':
            return subprocess.call([sys.executable,'-m','tools.operations.archive.archive','import']+rest[1:],cwd=ROOT)
        if not rest or rest[0] != 'telegram': parser.error('Use import telegram FILE [--scope ID] or import sources DIRECTORY.')
        return subprocess.call([sys.executable, '-m', 'tools.operations.archive.archive', 'import-telegram'] + rest[1:], cwd=ROOT)
    if args.command == 'config' and rest:
        from tools.operations.installation.settings import view, save, apply
        action, *parts = rest
        if action == 'show' and not parts: result = view(STATE)
        elif action == 'apply' and not parts: result = apply(STATE)
        elif action == 'set' and len(parts) in (1, 2, 3):
            from tools.operations.installation.settings import SECRETS
            # --rebuild-memory confirms that changing the memory search model replaces long-term memory.
            rebuild = '--rebuild-memory' in parts
            parts = [part for part in parts if part != '--rebuild-memory']
            if not parts or len(parts) > 2: parser.error('Use config set KEY [VALUE] [--rebuild-memory].')
            key = parts[0]
            if key in SECRETS and len(parts) == 2:
                parser.error('Use a hidden prompt or piped stdin for secret values.')
            if len(parts) == 2: value = parts[1]
            elif sys.stdin.isatty():
                from getpass import getpass
                value = getpass(key + ': ')
            else: value = sys.stdin.read(65536).rstrip('\r\n')
            result = save(STATE, {key: value}, view(STATE)['revision'], rebuild, owner_change=True)
        else: parser.error('Use config show, config set KEY [VALUE] [--rebuild-memory], or config apply.')
        print(json.dumps(result, indent=2)); return 1 if result.get('status') == 'apply_failed' else 0
    if args.command == "init":
        print("Local configuration ready. Edit " + str(env_path(STATE)))
        if claimed: print(f"Workspace {claimed['workspace']}: start it with ./bin/nocheh up, then open {claimed['dashboard']}")
        return 0
    if args.command=='configure-telegram':
        config_parser=argparse.ArgumentParser(description='Turn Telegram on for the owner; the token stays in .env. To use Nocheh in a group, '
                                              'add it there from your own Telegram account.')
        config_parser.add_argument('--owner-id',required=True)
        # Retired (ADR-0253): only the owner adding Nocheh to a group turns it on there, so a group is never listed here.
        config_parser.add_argument('--group-id',action='append',default=[],help=argparse.SUPPRESS)
        selected=config_parser.parse_args(rest)
        if selected.group_id:config_parser.error(GROUP_ID_RETIRED)
        if not re.fullmatch(r'[1-9]\d{0,18}',selected.owner_id):config_parser.error('Use your numeric Telegram user ID.')
        values=load(STATE)
        if not values['TELEGRAM_BOT_TOKEN']:config_parser.error('Set TELEGRAM_BOT_TOKEN in .env first.')
        values.update(TELEGRAM_ENABLED='true',TELEGRAM_OWNER_ID=selected.owner_id)
        from tools.operations.installation.configuration import validate
        try:validate(values)
        except ValueError as error:config_parser.error(str(error))
        write_env(env_path(STATE),values)
        print('Telegram policy saved. Run ./bin/nocheh up to apply it.');return 0
    env = compose_environment(STATE)
    if args.command in ('up','dev') and env.get('NOCHEH_HONCHO_ENABLED')=='true':
        sys.path.insert(0,str(ROOT))
        from tools.operations.memory.honcho_runtime import normalize_endpoints
        normalize_endpoints(env.get('NOCHEH_HONCHO_STATE_DIR') or STATE/'honcho')
    if args.command in ('up','dev','build'):
        sys.path.insert(0,str(ROOT))
        from tools.acceptance.subscription.setup import checkout,LOCK
        checkout('hermes-agent',LOCK['hermes'])
        if args.command in ('up','build') and env.get('NOCHEH_HONCHO_ENABLED')=='true':
            from tools.operations.memory.honcho_setup import sources as honcho_sources
            honcho_sources()
    # Builds make the installed images; everything else keeps a running `make dev` stack as it is.
    command = compose_command(STATE, development=args.command != 'build')
    if args.command == 'db':
        from tools.operations.installation.database_viewer import start
        return start(STATE, command, ROOT)
    if args.command in ('down', 'status', 'logs'):
        command += ['--profile', 'tools','--profile','honcho','--profile','honcho-tools','--profile','miniapp']
    if args.command=='status':
        sys.path.insert(0,str(ROOT))
        from tools.operations.installation.services import containers,describe,host_status
        for row in describe(containers(command,env),load(STATE),host_status(STATE)):
            print(f"{row['service']}: {row['state']} (expected {row['expected_state']})\n  {row['tool']} · {row['location']} · {row['purpose']}")
        return 0
    if args.command=='down':
        sys.path.insert(0,str(ROOT))
        from tools.operations.workflows.workflow_worker import stop as stop_workflows
        stop_workflows(STATE,wait=True)
    actions = {
        "up": ["up", "-d", "--build", "--wait", "--wait-timeout", "180"],
        "down": ["down"], "status": ["ps"],
        "logs": ["logs", "--tail", "100", "-f"], "build": ["build"],
        "verify": ["exec", "-T", "hermes", "python", "-m", "services.hermes.verify", "--live"],
        "config": ["config", "--quiet"],
        "discover-telegram": ["exec", "-T", "nocheh-telegram", "python", "-m", "services.telegram.discover"],
    }
    # The launcher looks for the box image as it starts, so up builds it before the stack.
    result = build_image('box', env) if args.command == 'up' else 0
    if result == 0: result = subprocess.call(command + actions[args.command] + rest, cwd=ROOT, env=env)
    for name in {'up':('tools',),'build':('box','tools')}.get(args.command,()):
        if result==0: result=build_image(name, env)
    if args.command == 'up' and result == 0:
        # A database viewer left running gets its login (ADR-0251); a problem there is reported and leaves up's result.
        from tools.operations.installation.database_viewer import refresh as refresh_viewer
        refresh_viewer(STATE, command, ROOT)
        if (STATE / RESTART_MARKER).exists():
            # The dashboard and executor keep keys they read once; up does not recreate them (ADR-0295).
            from tools.operations.installation.settings import restart_cached
            restart_cached(STATE)

    return result


if __name__ == "__main__":
    raise SystemExit(main())
