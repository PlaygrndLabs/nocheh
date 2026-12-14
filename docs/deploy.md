# Local Compose operations

[SPECS.md](../SPECS.md) defines the product; [TASK.md](../TASK.md) records actual
activation and pending acceptance. This guide describes operating procedures.

Local Docker Compose is used for normal unattended operation, development, and
acceptance. An existing VPS checkout can receive the same app-service rollout;
remote acceptance remains a separate observation.

## Deploy an app revision

Use the full commit ID from integrated `main`. The default command prints a
read-only plan. `--apply` builds and replaces only `nocheh-app`, then waits for
its health check. The local checkout must be clean, contain its installation
`.env`, and own exactly one running app container.

```bash
./bin/nocheh deploy local --revision FULL_COMMIT_ID
./bin/nocheh deploy local --revision FULL_COMMIT_ID --apply
```

For an existing VPS checkout, supply its SSH destination and absolute checkout
path. The command requires a clean remote `main`, fetches `origin/main`, checks
that the revision is on it, fast forwards to exactly that revision, then runs
the same local app rollout there. It uses noninteractive SSH and does not copy
credentials or state. The target requires Git, Docker Compose, access to its
own `.env`, and a running Nocheh app in that checkout.

```bash
./bin/nocheh deploy vps --host USER@HOST --root /absolute/nocheh --revision FULL_COMMIT_ID
./bin/nocheh deploy vps --host USER@HOST --root /absolute/nocheh --revision FULL_COMMIT_ID --apply
```

After either apply, inspect health and the relevant read-only admin command
from that installation. Record the revision and evidence in `TASK.md`; service
health does not complete live release gates. See [ADR-0067](adr/0067-exact-revision-app-rollout.md).

### Upgrade to step 2b-2

Take a backup first ([ADR-0253](adr/0253-only-the-owner-adds-nocheh.md)).
`nocheh-app` and `nocheh-telegram` must run the same revision: the bot asks the
app (`POST /internal/chats/leave`) right before each leave, and a bot newer than
the app gets no answer, so its leaves wait until both match. Use
`./bin/nocheh up` or `update`, which rebuild what changed, the bot included;
`deploy local` alone replaces only `nocheh-app`.

Upgrading from 2b-1 is safe whether or not that build recorded each update once
(the record-once fix, #222). The first start sets where Nocheh begins to act on
adds and removals, and the `chat_records_ready` log line shows it as
`adopt_after`. Adds and removals already in the archive then are kept in the
record only: nothing is left, told or carded for them. After a reset the stores
start empty, so the boundary is 0. A backup restore brings it back with the
stores; a backup from before 2b-2 has none, and the next start sets it.

### Roll back to step 2b-1

Take a backup before you deploy step 2b-2
([ADR-0253](adr/0253-only-the-owner-adds-nocheh.md)). A reset snapshot written
under 2b-2 holds no group list, and 2b-1 refuses to restore it.

Step 2b-1 reads `TELEGRAM_GROUP_IDS`, and refuses to start while a
`TELEGRAM_GROUP_ACCESS` key names a group the list leaves out. Before you deploy
2b-1 again, write the list from the groups that are on now. While 2b-2 runs, print
every Telegram ID those groups have had:

```bash
docker compose exec -T nocheh-db psql -X -q -A -t -U nocheh -d nocheh_control -c "SELECT string_agg(DISTINCT i.external_id, ',') FROM chats c JOIN chat_ids i ON i.chat_id = c.id JOIN chat_connections n ON n.id = i.connection_id AND n.app = 'telegram' WHERE c.kind = 'group' AND c.state = 'active'"
```

Then edit `.env`:

1. Set `TELEGRAM_GROUP_IDS` to the printed value. An empty value means no group
   is on.
2. Keep a copy of the `TELEGRAM_GROUP_ACCESS` line, then remove from it every key
   that is not in the printed value. Those are the people kept for groups that
   are off; put the copy back when you deploy 2b-2 again.
3. Deploy step 2b-1, with the images built from its revision.

2b-2 ignores `TELEGRAM_GROUP_IDS`, so the edit is safe while it runs. Under 2b-1
the same groups are on. A group that was leaving, had left or could not leave
keeps that state and stays silent, and 2b-1 does not leave it; someone else's
add is not left either. The first start writes a new runtime configuration revision,
which starts one guard epoch.

Where Nocheh began to act on adds stays in the database through the rollback.
Deploy 2b-1 from a revision with the record-once fix. A 2b-1 build
without it may leave updates it took in unrecorded, and when you deploy 2b-2
again, Nocheh acts on their adds and removals: it may leave, tell or card them.

### Upgrade to step 3

Take a backup first ([ADR-0260](adr/0260-members-in-groups.md)). Step 3 moves who
may talk in groups out of `.env` and into members kept in the control store.

1. On 2b-2, apply any change to who can talk in groups that is still waiting for
   Apply. The carry reads the lists the last start admitted, the newest runtime
   configuration that holds them, never `.env`.
2. Finish any data reset before you upgrade. Step 3 refuses a reset snapshot
   written before it (`reset_setup_snapshot_invalid`), so a reset started under
   2b-2 must be started again.
3. Run every service from the same revision with `./bin/nocheh up` or `update`;
   `deploy local` alone replaces only `nocheh-app`. Under step 3 only `nocheh-app`
   decides who talks: `nocheh-telegram`, Hermes and the installer no longer read
   the lists.

The first start writes one new runtime configuration revision, which starts one
guard epoch. After the chat seeder and the owner's chat, it carries the lists
once: everyone in them becomes a member who talks in exactly the groups they could
talk in before, on in each group they were granted in and off in every other group
Nocheh is in, with every permission on. A group Nocheh left, was removed from or
knows only from history gets no switched-off row: added again later, it is a new
group, on by default for members. The `member_carry` log line
counts the members, the groups and the rows written, and what was skipped:
malformed entries, keys with no group record (`no_group`), the owner, proxy
accounts, bots, ids that are no Telegram user id, people only ever denied, and a
group a person is denied in. A list for a group Nocheh was never in is not
carried. The carry runs once; a later start, or a reset that keeps your setup,
never runs it again.

The old `TELEGRAM_GROUP_ACCESS` line in `.env` is ignored: Settings hides it, and
no service reads it. Keeping it never asks for Apply. You may delete it; Settings
then asks for one Apply, which changes nothing in the services. The
`group-access` command is gone; manage members on the **Members** page
([telegram](telegram.md#members)). Making the bot an admin in your members' groups
lets Nocheh see more joins and leaves; it is recommended, not required.

### Upgrade to step 4

Take a backup first ([ADR-0262](adr/0262-member-private-chat.md)). Step 4 lets
members talk to Nocheh in their own private chat and lets you ask about what they
said there.

1. Rebuild and run every image from the same revision with `./bin/nocheh up` or
   `update`; `deploy local` alone replaces only `nocheh-app`. `nocheh-app`, the
   security broker, `nocheh-telegram` and Hermes all check the new pass claims
   (`member`, `member_read`), the bot answers the new
   `telegram.member_status` op and accepts the `member_read` send class, so they
   must all run this revision.
2. Start the app first. Its start adds `members.private_chat` (on), the
   `'checked'` membership source and the `owner_member_asks` table if they are
   missing; nothing is copied or moved.

Every existing member gets private chat on: from their next private message they
are answered there, reading the groups they joined. Turn it off for a member on
the **Members** page. Messages from members' private chats before the upgrade
stay archived and are not answered. Members' private chats leave the default
Messages list and appear under **Members’ chats**. Making the bot an admin in
your members' groups helps Telegram answer the check made before a private
turn; without it, a quiet member may lose a group after 30 days until they write
there.

### Upgrade to step 5

Take a backup first ([ADR-0265](adr/0265-member-mini-app.md)). Step 5 gives
members their own app in Telegram and sends each member's reminders to that
member.

1. Rebuild and run every image from the same revision with `./bin/nocheh up` or
   `update`; `deploy local` alone replaces only `nocheh-app`. The mini app image
   serves the new members' page and forwards it to `nocheh-app`, which opens its
   members' listener on port 8790 (never published) and answers the bot's new
   `POST /internal/notices/authorize`; `nocheh-telegram` asks it before a reminder
   goes into a member's chat, and the dashboard's Apply sets the new menu
   buttons. A mixed set refuses rather than opens: an older bot never sends to a
   member's chat, so those reminders wait.
2. Compose adds one internal network, `miniapp-back`, shared only by
   `nocheh-miniapp`, `nocheh-dashboard` and `nocheh-app`, and takes the mini app
   off the `default` network. Each stack now makes about eight networks; check
   the [address pools](#several-workspaces) if you run several workspaces.
   `nocheh-app` now reads the public `TELEGRAM_BOT_ID` and
   `TELEGRAM_TEST_ENVIRONMENT`, and `nocheh-miniapp` gets
   `NOCHEH_APP_URL=http://nocheh-app:8790`; Compose sets these, and no secret is
   added.
3. Start the app first. Its start adds `members.reminders` (on),
   `members.app_since`, `member_app_prefs`, `member_app_limits`,
   `owner_task_version_key` (made with a random key on first use),
   `owner_tasks.created_by_account`, the reminder columns `set_via`,
   `deliver_chat` and `notice_digest`, `owner_task_writers.via`, and origin
   `'app'` in the task checks, when missing; nothing is copied or moved.
4. With the mini app set up, apply the settings once (Save in Settings ›
   Telegram, or `./bin/nocheh config apply`). Apply sets the default menu button
   of every private chat with the bot to the members' page (`/m/`) and keeps your
   own chat's button on your page (`/`). Until then members have no button.

Every existing member gets **Reminders to themselves** on. From the upgrade on,
a reminder a member sets, in a group or the app, goes to their own private chat
while they can be reached there. Group answers no longer name who a task is about,
and name a person assigned only by their Telegram name, when you linked them in
Memory › People to an account in that group; everyone else assigned is counted.
Your own names for people never reach a group or a member. Strangers also see the menu button, and get a closed page.

See [service names, responsibilities, dashboards and workflow](services.md).
Host services require Node 26.x; set `NOCHEH_NODE` when selecting a non-default executable.

## Start and develop

```bash
./bin/nocheh up
./bin/nocheh status
./bin/nocheh diagnose
make dev
make dev-build
make dev-status
make dev-stop
```

`up` builds pinned images, starts PostgreSQL before its dependents, and waits for
service health. Services restart automatically while the Docker engine is running.
Docker must itself be configured to start at login/boot for unattended operation.

`make dev` combines root `docker-compose.yml` with `docker-compose.dev.yml`.
The base file directly defines the archive, derived, control, and workflow stores.
Compose creates owned volumes on a clean installation; normal restarts retain
them. `./bin/nocheh init`, which `up` also runs, saves the Honcho volume names in
`.env`, and `make dev` refuses to start without them. Development uses the configured Telegram bot, model providers, and settings
in the checkout's own workspace project (`nocheh` for `personal`) on that workspace's localhost ports. Stop unattended services
first and verify exclusive Telegram polling.
The launcher refuses an active unattended stack of the same workspace and another
running Nocheh project that polls the same bot; other workspaces may keep running. It starts PostgreSQL, app, dashboard, executor,
machines, security, Hermes, workflow services, Honcho, and the mini app with its tunnel when set up.
The existing app container mounts source from the session checkout read-only
and compiles changed TypeScript, React, CSS, and plugin assets into separate
generated-code volumes. The app, security and mini app services and the workflow
host restart once each build finishes, and start again if they exit on their own;
the dashboard's server restarts when generated code changes and its pages reload
when their asset revision changes, and Python processes restart automatically on
mounted source edits. Edits to tests only (`test/`, `test_*.py`) or to the tester's
tools (`tools/acceptance/`) restart nothing, since no running service loads them. PostgreSQL reruns store provisioning from each finished
app build, and tries a failed run again, so new tables arrive with the code that
reads them; the app waits for them at start. Ordinary source
edits, including store schema changes, need no `make dev` rerun or Docker image
rebuild; `make dev-build` rebuilds images after dependency or Dockerfile edits. `make dev` builds only when its development images are absent. Pinned Hermes
and Honcho base image revisions are checked before startup; when a pin has moved,
`make dev` first runs `./bin/nocheh build` and then points its development tags at
the new pinned images. The watched services also come back by themselves after
Docker or the computer restarts; they keep running the last compiled code until
`make dev` runs again and resumes watching. `make dev-stop`
stops the watched project without deleting the operating volumes or state;
`./bin/nocheh up` from the operating checkout resumes unattended operation.
Development health does not replace live release acceptance.
See Docker's [startup ordering](https://docs.docker.com/compose/how-tos/startup-order/)
documentation.

<activation_verification>

Source watching compiles application code; it does not apply database schema or
view definitions. Activate a tested database change separately under the owned
installation's database owner role, preserve its previous definition in ignored
local evidence, and verify the actual catalog definition and affected read path.
Compiled source and a healthy service alone do not establish schema activation.
The database image runs its bundled store bootstrap again on startup. Rebuild
that image from the verified source after a schema or view change; otherwise a
later restart can restore an older definition over a manually activated repair.
Check both the image's bundled schema and the live catalog after restart.

Isolated native turns load code from the image selected when their launcher
starts. After changing a helper used inside those turns, verify the exact image
contains the tested helper and that the launcher has loaded that image. Mounted
parent source alone does not establish the child runtime's revision.

</activation_verification>

## Several workspaces

A workspace is one Nocheh installation in its own folder, a Git clone with its
own `.env`, data, memory, Telegram bot and Compose stack. The owner keeps a
`personal` workspace and one per company; workspaces share nothing but the
machine's Docker engine and the code they were cloned from
([ADR-0245](adr/0245-several-workspaces-on-one-machine.md)).

```bash
./bin/nocheh workspace new acme [--folder DIR]   # clone this folder's main into ../nocheh-acme and run init there
./bin/nocheh workspace rename dev                # rename this stopped workspace; its data is copied to the new name
./bin/nocheh workspaces                          # every workspace: folder, dashboard, state and code revision
./bin/nocheh update [NAME ...] [--all]           # pull main and restart the running ones; default: this folder's
```

`NOCHEH_WORKSPACE` in `.env` holds the name, set by `init` or `workspace new`;
a folder whose `.env` has none is `personal`. `workspace rename NEW` renames a
stopped workspace: it copies its database and memory volumes to the new name's
and keeps the old ones until you remove them with the `docker volume rm` it
prints. Until they are gone, a new workspace with the old name is refused, because it
would take over that data. Its dashboard asks for the password again, and its new off-site copies
go to the new name's folder.
A name has 1-50 lowercase letters, digits or dashes; names that tests,
fixtures and restores use for themselves, such as `test`, `restored` or
`restore-…`, are refused. Everything else follows from the name:

| What | `personal` | `acme` |
| --- | --- | --- |
| Compose project | `nocheh` | `nocheh-acme` |
| Internal networks | `nocheh-agent`, `nocheh-memory` | `nocheh-acme-agent`, `nocheh-acme-memory` |
| Memory engine volumes | `nocheh_honcho_database`, `nocheh_honcho_redis` | `nocheh-acme_honcho_database`, `nocheh-acme_honcho_redis` |
| Images | `nocheh-services:local`, `nocheh-box:local`, … | `nocheh-acme-services:local`, `nocheh-acme-box:local`, … |
| Ports (app, viewer, dashboard, assistant admin) | 8780, 8782, 8783, 8785 | the next free ten, such as 8790, 8792, 8793, 8795 |
| Off-site copies | `nocheh-backups/` | `nocheh-backups/acme/` |
| Dashboard sign-in cookie | `nocheh_session` | `nocheh_acme_session` |

Compose, `make dev`, tests and restores derive these at every run, and `.env`
values win over shell exports. A workspace other than `personal` also saves its
project and image prefix in `.env`, so a plain `docker compose ps`, `logs` or
`exec` in its folder reaches its own stack; start and stop it with `./bin/nocheh`,
which also sets its ports. A `.env` that names another workspace's project,
networks, volumes or images was copied, and setup refuses it. The pinned Honcho
images stay shared because nothing rebuilds them.

The machine's list of workspaces is `~/.nocheh/workspaces.json` (mode 0600),
which holds only names and folders; a moved or deleted folder drops out, and
`./bin/nocheh up` in a moved folder replaces the containers its old place left.
`init`, `up`, `make dev` and the workspace commands add the folder to it, under
a lock, after checking the other listed workspaces and Docker. Setup refuses
another workspace's name, published ports, Telegram bot, mini app address,
Cloudflare tunnel or memory engine folder, ports another program holds, and
networks or volumes labelled with another project. A fresh `.env` moves to the
first free ten ports instead; when the folder still cannot join, setup removes
that new `.env` so the folder can get its own name with `init --workspace NAME`.

Running stacks show what they hold in labels: `com.nocheh.bot-id` on
`nocheh-telegram` (the bot it polls, empty while Telegram is off),
`com.nocheh.tunnel-id` and `com.nocheh.mini-app-host` on `nocheh-tunnel`. A
stack started without `./bin/nocheh`, or before these labels, shows none or
`unknown`, and counts as possibly holding the same bot or tunnel until it is
restarted with `./bin/nocheh up`. On Save, **Settings** checks a changed bot
token, mini app address or tunnel, and turning Telegram on, against those labels,
and on the host also against the listed workspaces.

`update` skips a folder that is not on `main` or has uncommitted changes. It
pulls `main` fast-forward only, then runs that folder's own `./bin/nocheh up`
when its stack runs, which rebuilds and restarts only what changed. A stopped
workspace stays stopped, and a `make dev` stack reloads by itself. Honcho's
containers run Nocheh code from mounted files, which Compose does not see change,
so setup writes a hash of that code into their env files (`NOCHEH_METER_SOURCE`,
`NOCHEH_HONCHO_SOURCE`): new meter or Honcho plugin code recreates them.

<docker_address_pools>

Each stack makes about eight internal Docker networks. Docker Desktop's default
address pools run out after two or three stacks, and `up` then fails with
"all predefined address pools have been fully subnetted". Add this to Docker
Desktop › Settings › Docker Engine (or `/etc/docker/daemon.json` on Linux),
then apply and restart Docker:

```json
{
  "default-address-pools": [
    {"base": "10.200.0.0/16", "size": 24}
  ]
}
```

That gives 256 networks of 254 addresses each. Pick a `base` that your home
or office network does not use.

</docker_address_pools>

## Configuration and credentials

Run `./bin/nocheh init`, edit the root `.env`, then run `./bin/nocheh up`.
Initialization fills missing internal passwords; existing passwords stay unchanged,
with one exception: the first `init`, `up` or `make dev` without an `AGENT_KEY` also
makes `SERVICE_TOKEN` anew, since Hermes knew the old one
([ADR-0295](adr/0295-agent-login-replaces-the-master-key-in-hermes.md)). The `up` that
follows recreates the services with the new keys and restarts the dashboard and
executor, which read keys once; turns in flight at that moment fail, as after
`rotate-keys` below.
Most other commands initialize first, so any of them can make the keys; until the
next `up` or Apply, which also restarts the dashboard and executor then, the running
services still hold the old ones, so run `up` right after.
Only variables explicitly listed in Compose enter each service. The wrapper reads
literal values without shell expansion and gives this file precedence over stale
shell exports. Keep values on one line; single quotes preserve `$` and `#`.

| Setting or path | Purpose |
| --- | --- |
| `.env` | Model providers and keys, optional guard, port, Telegram settings and internal passwords |
| `.env.example` | Committed template without credentials |
| `data/local/hermes/` | Hermes profiles, memory and sessions |
| `data/local/files/` | Original attachment bytes |
| `data/local/spool/` | Durable capture and retry data |
| `data/local/reports/` | Local validation reports |
| `data/local/machines/` | SSH keys and trusted host keys of the owner's machines; used only by `nocheh-machines`, never backed up, and erased by a reset with the machines |
| Compose `postgres_data` volume | Nocheh archive database |

`TELEGRAM_ENABLED` defaults to `false`. Configure `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_OWNER_ID` before enabling. `TELEGRAM_GROUP_IDS` is retired: the owner adds
Nocheh to a group in Telegram and turns it on or off in Chats ([telegram](telegram.md#groups)).
An old `TELEGRAM_GROUP_IDS` line in `.env` is ignored and not shown. It never
makes Settings ask for Apply after the upgrade, whether it is empty or lists
groups.
`NOCHEH_GUARD_MODE` is `on` (default) or `off`; legacy `auto` values convert to
`on`. See [guarded-copy operations](guard.md).
`NOCHEH_BOX_LIMIT` and the generated `NOCHEH_BOX_TOKEN` set up the sealed job box,
whose image each workspace builds as `<prefix>-box:local`; see [the security service](security-service.md).
The generated `NOCHEH_MACHINE_TOKEN` lets `nocheh-app` ask `nocheh-machines` to run
jobs on the owner's machines; only those two services get it. It has at least 32
characters and differs from every other Nocheh key.
`init`, `up` and
`make dev` generate it when it is missing. Without it, Settings › Machines says
machine control is unavailable and nothing else changes. `nocheh-machines` runs
from the management image, which carries the SSH client and a user for
`NOCHEH_UID`: `./bin/nocheh up` builds it, `make dev-build` rebuilds it for
`make dev`, and after `NOCHEH_UID` changes it needs a rebuild, or the service
reports unhealthy because `ssh` cannot run. On each machine, Nocheh can use any
login that has bash, also your own, since Stop ends only the programs a job started.
With coreutils' `timeout` (on macOS, Homebrew's `gtimeout`, on the PATH that SSH
commands get, for example from `~/.zshenv`), a command past its time limit also ends
on the machine; with bash 4 or later too, a command's reply ends when its script does,
even when it leaves a program running. The setup command the Machines page copies
also sets `Subsystem sftp internal-sftp` in the machine's `sshd_config`, in place of its
`sftp` line (it asks for the password once, keeps the old file as `sshd_config.nocheh`
and puts it back if `sshd -t` refuses the change): Nocheh reads
the login's start-up files and tools over SFTP before and after each job, and with this
setting no program of the login runs to answer, so nothing a job left there can change
what Nocheh reads. A Test also checks whether the login can act as admin (`sudo -n true`),
which every job card for that machine then says. For a VM on the same computer, use `host.docker.internal`, not `localhost`:
`nocheh-machines` connects from its own container. On Linux, `host.docker.internal`
reaches the host through Docker's host gateway; a host firewall can still block it.
An address, port or login changes with Edit in Settings › Machines; the machine then
needs a new Test, and its key stays. See
[ADR-0231](adr/0231-owner-approved-jobs-work-on-the-owners-machines-over-ssh.md).
Settings › Telegram › Mini app saves the mini app address and tunnel token; with both set and Telegram on,
`up` also starts `nocheh-miniapp` and `nocheh-tunnel`. See [Telegram](telegram.md#mini-app).
The API binds only to loopback; PostgreSQL has no host port.

`SERVICE_TOKEN` is Nocheh's master key: the admin bearer of its own services and the
key that signs every pass. Only `nocheh-app`, `nocheh-security` and, for now,
`nocheh-telegram` get it. The generated `AGENT_KEY` is the agent login: Nocheh and
Hermes call each other with it, and on Nocheh's side it reaches only the routes the
agent needs. `nocheh-app`, `nocheh-security`, `hermes` and `hermes-agent-sb` get it, and
Hermes refuses to start with `SERVICE_TOKEN` in its environment. The generated
`NOCHEH_HERMES_SESSION_TOKEN` opens Hermes's own dashboard pages; only `hermes` gets it,
and the dashboard reads it from `.env`. Both have at least 32 characters, and no two of
`SERVICE_TOKEN`, `AGENT_KEY`, `NOCHEH_HERMES_SESSION_TOKEN`, `NOCHEH_BOX_TOKEN` and
`NOCHEH_MACHINE_TOKEN` may be equal. Settings neither shows nor counts them, so a new
one never asks for Apply. See [ADR-0295](adr/0295-agent-login-replaces-the-master-key-in-hermes.md).

The `.env` is ignored by Git, excluded from image builds and written with mode 0600.
Environment values are visible to someone who can inspect Docker containers. The
previous file-based Compose secrets were another storage choice, not encrypted
storage or an architectural requirement. See [ADR-0024](adr/0024-single-environment-configuration.md)
and [model providers](provider.md).

The one-time configuration update preserves the old root `.env` privately in
`data/local/previous-configuration/legacy.env`; unrelated provider keys are not
imported. Existing rebuild database and service credentials are retained.

A new installation has no model provider. Add one in Settings › Models (an
OpenAI or Anthropic API key, or a custom OpenAI-compatible HTTPS provider) and
apply; until then replies and memory work wait with `provider_not_configured`.

## Daily commands

```bash
./bin/nocheh test
./bin/nocheh logs nocheh-app
./bin/nocheh status
./bin/nocheh down
./bin/nocheh up
./bin/nocheh rotate-keys
```

`rotate-keys` makes a new `SERVICE_TOKEN`, `AGENT_KEY` and Hermes session token,
applies them as Settings › Apply does and restarts the dashboard and executor, which
read keys once. If the services do not come back, the old keys are put back. The box
and machine tokens stay. It says:

> New SERVICE_TOKEN, AGENT_KEY and Hermes session token are in use. Anything signed with the old key stops working: turns and scheduled or background runs in progress fail, Answer privately buttons on replies still being delivered fail (buttons already sent may too), and replies Nocheh was still delivering are not sent. Ask again where needed.

`down` retains all persistent state. Do not add `--volumes` unless intentionally
resetting the database. Direct Compose reads the root `.env` too, and a workspace other
than `personal` saves its project there, so it reaches that workspace's stack; prefer the
wrapper for validation, ports and isolated state:

```bash
docker compose ps
```

For an isolated rehearsal, set `NOCHEH_STATE_DIR` to a separate absolute directory
and `COMPOSE_PROJECT_NAME` to a separate project name, in the shell or in that state's
`.env`, and give that `.env` a free `NOCHEH_PORT`: ports come from `.env` only. A fresh environment requires
its own `.env` in that state directory and its own login; do not duplicate a refresh token between concurrently running stacks.

## Backup and restore

```sh
./bin/nocheh backup --output data/backups/my-snapshot
./bin/nocheh restore data/backups/my-snapshot \
  --state data/restored --project nocheh-restored
```

A restore's project is `nocheh-` plus a name that is neither `personal` nor a listed
workspace's. Without
`--port` it takes the first ten free ports no workspace or stack holds, and a
`--port` whose block overlaps one is refused. It runs this checkout's images.

Backup stops Telegram ingress first, then archive writers. It takes a PostgreSQL
custom-format dump and copies the file store, durable spool, native Hermes state and
separate dashboard preferences,
configuration and credentials while those writers are stopped. It records file
checksums and deterministic fingerprints of archive, policy, receipt and workflow
tables. Version 5 also includes Honcho database fingerprints, a database dump,
protected configuration and the embedding spending ledger. Honcho cache is rebuildable. It then
restarts the existing containers for previously running services, including
the executor, without recreating them from the current checkout's Compose
image tags. Backups are private local directories
under ignored `data/backups/`; they contain original data and credentials. Keep
their access permissions when copying them. Generated plugin symlinks are recorded
and recreated by the integration. Native `.cache/uv` dependency caches are recorded
as excluded and rebuilt when needed. A link inside a profile's workspace, current or
retired, is kept as a link: it is listed with its target, never followed, and made last
on restore. Any other unknown state symlink stops the backup with
`backup_unsupported_link`. FIFOs, sockets and devices are skipped and listed, and
workspace entries a command made unreadable are left out and listed.

Restore requires a new state directory and a new Compose database volume. It
validates every saved file before extraction, restores the database, compares all
table fingerprints, and starts the same images. Unsafe archive paths, links that
are not listed or point elsewhere, anything below a link, missing files and checksum
mismatches fail validation. A report is written under
the restored state's `reports/` directory. The restored Telegram policy is
disabled; a saved native Hermes login is held outside its active path.
`spool/.restore-inactive`, `admin/tools/inactive` and `hermes/scheduler-inactive`
hold archive workers, controlled tools and scheduled runs. No second bot, executor
or login is activated by the rehearsal. Diagnostics expose these holds.
Backups leave out the machines' keys in `machines/`. A restored installation keeps
its machines in Settings › Machines but not their keys. They still show Ready from
their last Test, but the next Test, command or cleanup fails with "Nocheh has no key
for this machine" (`machine_key_missing`), and from then on the machine shows Test
failed, so no new job can ask for it: remove each machine, add it again and put its
new public key on the machine.

The dashboard also backs up automatically once a day, by default at 04:00 in the
owner's time zone (Settings › General; UTC until set), through the same path as
System › Backups › Back up now. Settings › Privacy & data turns this off or sets
the time and number of automatic backups kept (default 7). While Nocheh cannot
answer, the schedule uses the time zone it last read. Older automatic backups are deleted; backups started by hand
are never deleted. A machine that was off at the set time backs up at the
dashboard's next five-minute check, and a backup is skipped while free disk
space is under twice the newest automatic backup (at least 1 GiB). Copies stay
on the same disk. See [ADR-0187](adr/0187-daily-automatic-backups.md).

To survive losing the machine, turn on Off-site copies in the same settings.
Each new automatic backup is then sent to storage you choose. The passphrase
is optional and can be any length. With one, each copy is encrypted on this
machine first, so the storage only holds scrambled data; keep the passphrase
somewhere other than this machine, because without it no encrypted copy can be
opened. Without one, copies are not encrypted and anyone who can read the
storage can read them; the page warns about this.

Pick the storage under Storage:

- **Cloudflare** (R2, free up to 10 GB): press Connect Cloudflare. A window
  shows two steps: Open Cloudflare opens Cloudflare's token page with the
  permissions already chosen (or copy its link), then you paste the token and
  press Connect. A line at the bottom says what Nocheh is waiting for. Nocheh makes its own bucket (`nocheh-backups`, or
  that name plus a random ending when the account already has one), locks each
  copy for 7 days so it can't be deleted early, keeps a key for that bucket only,
  tests it and deletes the setup token. If connecting stops with an error, the
  setup token stays so you can try again; delete "nocheh-offsite-setup" in Cloudflare's
  API tokens once you are done with it. Turn on R2 in Cloudflare first if you
  never used it.
- **Backblaze** (B2, free up to 10 GB): create a private bucket, set its
  Lifecycle Settings to "Keep only the last version" so removed copies free their
  space, and create an application key with Read and Write access to that bucket
  only. Paste the key ID and the key and press Connect. Nocheh reads the address
  and bucket from Backblaze and tests the key.
- **Other S3**: fill in the storage address, bucket, region and keys yourself.

Then type a passphrase if you want one, and Save. See
[ADR-0236](adr/0236-off-site-storage-from-one-pasted-credential.md).

System › Backups shows the last copy, sends
one now, and tests that the newest copy opens and checks out. A copy is
written to this disk before upload, so it is skipped while free space is under
the backup's size plus 1 GiB. On a new machine, install the Python
`cryptography` package (for example `pip install cryptography`), then get a
backup folder back and restore it; the passphrase is asked for when the copy
is encrypted:

```sh
export NOCHEH_OFFSITE_ENDPOINT=https://… NOCHEH_OFFSITE_BUCKET=… NOCHEH_OFFSITE_REGION=… \
  NOCHEH_OFFSITE_ACCESS_KEY_ID=… NOCHEH_OFFSITE_SECRET_ACCESS_KEY=…
./bin/nocheh offsite list
./bin/nocheh offsite fetch --output ./recovered-backup
./bin/nocheh restore ./recovered-backup --state ./data/restored --project nocheh-restored
```

For Cloudflare, create an R2 API token with Object Read for the bucket the dashboard
named (`nocheh-backups` unless it added an ending) in Cloudflare's R2 settings: it
shows the S3 address and both keys, and the region is `auto`. For Backblaze, use a key for the bucket; the region is the
part of the address after `s3.`, such as `us-west-004`.

`offsite list` shows the copies in the bucket, `offsite fetch` takes the newest one
unless `--key` names another, and `offsite decrypt COPY --output DIR` opens a copy you
downloaded yourself. `personal` keeps its copies in `nocheh-backups/`, and each other
workspace in its own folder, `nocheh-backups/<workspace>/`; each lists and prunes only
its own; `list` and `fetch`
read this folder's workspace (`personal` on a new machine) unless
`--workspace NAME` names another. See [ADR-0229](adr/0229-encrypted-off-site-backup-copies.md).

For a planned cutover, use `backup --leave-stopped` to keep the source writers
stopped after its final snapshot. First reconcile pending work against deliveries
and receipts after the snapshot; verify the source is stopped. Commands for the
restored project use both environment variables:

```sh
NOCHEH_STATE_DIR="$PWD/data/restored" COMPOSE_PROJECT_NAME=nocheh-restored ./bin/nocheh diagnose
```

Only after reconciliation and an approved cutover should the operator remove the
execution holds, including `workflows/inactive`,, obtain a fresh dedicated login, review `restored.env`, enable
the intended policy and restart using those same variables. This is intentionally
not automated. A backup cannot know about deliveries made after it was taken. Ordinary
restarts use durable delivery receipts and never automatically resend ambiguous
results. Restore is deliberately inactive until the owner resolves that gap.

## Portable archive and memory

System › Backups › **Export archive and memory** creates an authenticated ZIP download.
The same export is available without the dashboard:

```sh
./bin/nocheh export --output data/exports/my-portable-copy
```

The destination must be new. `archive/` preserves the existing NDJSON/file replay
format with originals and derived provenance. `native/` contains registered
profiles' exact notes, scope markers and consistent SQLite copies, including
committed WAL state, plus each profile's scheduled jobs (`cron/jobs.json`), staged
inactive. `owner/` carries the owner's own records: tasks with their comments,
reminders, people, links, files and history, project assignments, sharing rules,
learning consent, hidden sources, the chats Nocheh knows with their ids and the
names the owner gave them, edited built-in texts, Notion and background-work settings
and each chat's tool switches. On import, nothing acts by itself: a chat arrives off,
sharing rules arrive off, a switch that was on arrives inherited, and a past-due
reminder arrives skipped ([ADR-0230](adr/0230-portable-export-carries-owner-work.md)).
The chats arrive before the archive, so imported history keeps their ids
([ADR-0252](adr/0252-chats-get-nochehs-own-ids.md)).
The completion manifest includes sizes and SHA-256 hashes.
Operational auth/configuration files are excluded; secrets typed into conversations
remain part of those original conversations. This read-only export is not one
global snapshot and does not include every setting, policy or retired custom
profile. Use a full backup for installation recovery.

## Hermes updates and rollback

```sh
./bin/nocheh compatibility status
./bin/nocheh compatibility check
./bin/nocheh compatibility check --revision FULL_40_CHARACTER_COMMIT
```

Candidates build into separate image tags with no production state mounts or
provider credentials. Native contract tests run without network on a read-only
filesystem; the native dashboard must build against the candidate. Private reports
are under `data/local/reports/compatibility/`. These commands never update the pin
or activate an image. Native self-update is not an alternate update mechanism.

For an update, review upstream changes and compatibility anchors, update the saved
pin and adapter metadata together, run the full regression suite and the candidate
check, then rehearse a backup in a separate inactive project. Save the previous
code revision and image IDs before changing live images. Live model and
[real Telegram acceptance](release-acceptance.md) still apply; an offline pass is
not permission to cut over. For rollback, use the matching prior code/images and
a verified snapshot in a new inactive project. Never downgrade a live database
in place or activate copied pending actions without reconciliation.

### The file reader

`nocheh-reader` parses every document, picture and recording Hermes is asked to
read ([ADR-0285](adr/0285-files-are-parsed-by-a-separate-reader.md)). It runs from
the Hermes image as root with only the rights to switch and end logins, no network
and a read-only root; each file is read under one of the logins in
`NOCHEH_READER_UIDS` (default `61001,61002`), which must be unused by any other
service. Hermes reaches it only through the socket in the `reader_socket` volume.
While it is down, files wait and are read once it is back.

## Pauses, backlogs and release checks

`diagnose` shows container health, model provider configuration, Telegram state,
service heartbeats and archive job counts. `healthy` describes service availability;
it does not mean credentials are configured or a quota-limited model can answer.

Archive capture precedes inference. Database outages leave updates in the durable
spool; retries commit them idempotently after recovery. Attachment extraction
failures retain their source and failure state. A reply waits for its voice note's
transcript; without a voice provider key the note is archived only. Quota failures pause work for retry;
they do not switch to another provider. Required guard failures send zero
requests to the protected destination. Unknown outbound outcomes stay ambiguous.
Action receipt polling backs off for 30 seconds after an uncertain RPC response.

Release evidence is tracked in [TASK.md](../TASK.md). The container tests cover
database recovery, duplicate delivery, quota pauses, guard failure, scoped reads,
replay suppression and approval boundaries. Actual Telegram DM/group/voice,
intentional silence, approved delivery and reconnect checks remain required before
release. Git integration has its own verification gates.

## Later VPS deployment

Use the same Compose files and scripts on a Linux host with Docker, Python 3 and Node 26.x.
Transfer owned data using backup/restore, assign the proper host UID/GID, and run
container acceptance there before enabling the bot. On Linux, `init`, `up` and a
restore save the Docker socket's group as `NOCHEH_DOCKER_GID`, so the dashboard and
executor can reach Docker for Settings Apply and backups. On macOS the line stays
out and Compose's default 0 applies. `init` and `up` also make every folder the
services mount, so Docker never makes one as root; `up` stops with a `chown` command
when one already belongs to another user, such as an agent folder from an older
install. Keep the API on loopback unless
an authenticated transport is intentionally configured. VPS provisioning and its
live checks are deferred until a server exists.
