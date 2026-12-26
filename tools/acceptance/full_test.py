"""The full tester: one command that checks every side of Nocheh without the owner.

It starts a separate synthetic copy of Nocheh (its own Compose project, volumes
and internal networks; no published port except a localhost dashboard relay),
connects Nocheh's own Telegram service to a fake Telegram, then plays the
owner, group members and strangers: private messages, group posts, replies,
reactions, button presses, imports and dashboard pages. The Telegram service,
Hermes, Honcho, Inngest and the stores are the real services; Telegram's Bot API
and the model are fake, and the model follows an explicit script, so results
repeat and nothing is spent.

The owner allowed this copy to run beside the live installation. It never reads
the live state, credentials or volumes.

    python3 -m tools.acceptance.full_test [--build | --upgrade] [--only NAME ...] [--keep]

The images are the installation's own by default. On a development machine
those can be older than the checkout, because the development stack runs its
own source-watched images; --build first builds the checkout's images under
separate `:tester` tags, so the run tests the current code and the live
images stay as they are.

--upgrade checks an upgrade instead: the copy starts on the installation's own
images, the scenarios fill it, then the checkout's images (built as with
--build) replace them in place. Nothing may be lost: every table's rows in each
store and Hermes state.db, and the kept files (upgrade_check.py). Then each chat
must still have its history and answer, and the dashboard pages open.

Reports go to data/acceptance/results/full-<time>/report.md and result.json.
A failed run also keeps every container's state and log in logs/ there. When
the start fails, its logs are kept and one fresh start is tried; the report
says so.
"""
import argparse
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import time

from tools.acceptance.owner_dashboard import FIXTURE_PASSWORD
from tools.paths import ROOT

def workspace_images():
    """The installation's own images, by role: those of this checkout's workspace (its NOCHEH_IMAGES prefix, `nocheh`
    for the personal workspace), also from a session worktree of it. Honcho's is built per pinned revision."""
    from tools.operations.installation import workspaces
    prefix = workspaces.images(workspaces.checkout_settings(ROOT) or {})
    return {'services': prefix+'-services:local', 'management': prefix+'-management:local', 'postgres': prefix+'-store-postgres:local',
            'native': prefix+'-hermes:local', 'honcho': 'nocheh-honcho:e212feef', 'box': prefix+'-box:local', 'miniapp': prefix+'-miniapp:local'}


IMAGES = workspace_images()
# The Telegram mini app's edge joins the fixture only when the fake Telegram connects (telegram_rehearsal.py), without its
# tunnel; the synthetic installation itself starts without it.
LATER_IMAGES = ('miniapp',)
BROWSER_IMAGE = 'nocheh-tester-browser:local'
# The made-up machine the machine job scenarios work on over SSH (deploy/acceptance/vm-fixture.Dockerfile).
VM_IMAGE = 'nocheh-tester-vm:local'

# Plain-English names for the report, by scenario.
TITLES = {
    'memory_walls_keep_groups_apart': "Memory walls: each group recalls and finds only its own facts; sharing on adds the project's groups",
    'reply_during_polling_reconnect': 'Replies survive Telegram reconnecting',
    'ordinary_private': 'Private chat reply', 'edit_is_silent': 'Edited message gets no new reply',
    'reaction_is_silent': 'A reaction gets no reply', 'general_after_topics': 'General topic reply',
    'burst_in_order': 'Quick group messages answered in order', 'private_burst_in_order': 'Quick private messages answered in order',
    'message_waits_for_running_turn': 'A message sent while Nocheh works gets its own reply after',
    'long_reply_chunks': 'Long answers split into Telegram-sized parts', 'intentional_silence': 'Nocheh can choose not to answer',
    'empty_answer_is_not_silence': 'A blank model answer is retried', 'private_fact_and_search': 'Search finds a private fact',
    'owner_private_context': 'Private chat remembers what you said', 'group_cannot_see_private': 'Groups never see private facts',
    'owner_recall': 'Long-term memory recall works', 'secret_is_guarded': 'Secrets never reach the model',
    'document_reply': 'A PDF is kept and read', 'action_approval': 'Approval from the dashboard sends once',
    'action_denial': 'A rejected message is never sent', 'group_current_action': 'Group post in the same topic',
    'schedule_fires_and_sends_without_card': 'Owner schedule sends its result with no card', 'participant_not_permitted': 'A stranger in a group: one fixed reply a day',
    'group_answers_only_when_addressed': 'Groups: answers only when addressed', 'unselected_group': 'Groups you never added Nocheh to stay off and silent',
    'retirement_hides_fact': 'Hidden message leaves search', 'voice_is_transcribed': 'Voice notes are turned into text',
    'long_voice_is_read_whole_from_everyone': 'A long voice note from someone who is not a member is read whole',
    'photo_is_read': 'Photos are read once, at their largest size, for their text',
    'hermes_is_locked_down': 'The assistant runs locked down and sees only its own folders',
    'files_upload_over_1mb': 'A large upload on the Files page is kept whole',
    'profiles_round_trip': 'Hermes\'s Profiles page lists profiles and refuses changes',
    'no_refused_writes': 'No file went unread for want of space or a refused write',
    'owner_directory_lists_conversations': 'Your chat list', 'unparseable_update_does_not_wedge_polling': 'A broken update does not stop Telegram',
    'telegram_refresh_names': 'Group names refresh', 'owner_freedom_keeps_group_cards': 'Setting: your private requests run without approval, except posts to groups',
    'launcher_stop_mid_turn': 'Stopping mid-answer recovers', 'deleted_topic': 'A deleted topic does not leak elsewhere',
    'polling_outage': 'Telegram outage recovers', 'lost_send_response': 'A lost Telegram answer is not sent twice',
    'blocked_private_then_recovery': 'Blocked bot recovers', 'restart_preserves_receipts': 'Restart sends nothing twice, and each chat keeps its history',
    'granted_participant': 'A member added by Telegram user ID talks at once; switched off in a group, they get the fixed reply', 'storage_report': 'Storage report', 'stage_timings': 'Reply timings',
    'group_members': 'Set up members on the Members page, with no restart', 'group_name_addresses': 'Groups: calling Nocheh by name',
    'unaddressed_messages_reach_next_reply': 'Groups: unaddressed messages inform the next reply',
    'typing_shows_while_working': 'Typing shows while Nocheh works',
    'reactions_show_while_working': 'Reactions show while Nocheh works',
    'not_allowed_person_gets_fixed_reply': 'People who are not members get the fixed reply',
    'owner_adds_member_on_the_dashboard': 'You make someone Telegram showed in a group a member on the dashboard; they talk at once',
    'posts_in_a_chats_own_name_get_nothing': 'Posts in a group\'s or channel\'s own name get nothing, not even the fixed reply',
    'member_over_the_daily_cap': 'A member over the daily message cap gets the limit reply once',
    'member_add_leaves_and_tells_owner': 'A member adds Nocheh to a group: it leaves, and you get one line',
    'stranger_add_leaves_without_a_note': 'A stranger adds Nocheh to a group: it leaves, and you hear nothing',
    'anonymous_add_leaves_and_tells_owner': 'An anonymous admin adds Nocheh: it leaves, and you get one line on adding it yourself',
    'member_re_add_leaves_again_with_no_second_note': 'Added again the same day, Nocheh leaves again with no second line',
    'member_add_that_cannot_leave_stays_silent': 'When Telegram refuses the leave, Nocheh stays silent there and you get one line',
    'removed_from_active_group_tells_owner_once': 'Removed from a group it is on in, Nocheh tells you once and calls no leave',
    'owner_adds_nocheh_on_at_once': 'You add Nocheh: on at once, then one card with Move to, No project and Turn off',
    'off_group_turned_on_and_off_from_the_dashboard': 'A group Nocheh is off in is turned on and off from the dashboard, with no card',
    'menu_only_in_groups': 'Only groups show a command menu: the to-do list commands', 'stranger_in_private_gets_one_reply': 'A stranger in private: one fixed reply, nothing else',
    'send_to_stranger_refused': 'A message to a stranger\'s private chat is refused, with no card',
    'send_to_unselected_group_refused': 'A message to a group Nocheh is off in is refused, with no card',
    'send_to_allowed_person_private': 'A message to a member\'s private chat waits for your card, which names them',
    'owner_private_card_and_approve': 'Approval card in private chat, Approve button',
    'owner_private_card_reject': 'Approval card, Reject button', 'tool_card_reads_in_words': 'A tool\'s approval card reads in words, not JSON',
    'owner_freedom_opens_only_given_links': '"Do what I ask" opens links the owner gave, and a built address asks',
    'forwarded_messages_are_not_the_owners_words': 'A forwarded message reads as shared information, and a forwarded command never runs',
    'same_group_post_goes_right_away': 'Post in your own group needs no approval',
    'member_cross_group_card_in_origin': 'Member reviews their own message to another group',
    'owner_reviews_when_member_not_allowed_there': 'You review a member\'s message to a group switched off for them',
    'member_switched_off_in_a_group': 'A member in a group switched off for them gets one fixed reply a day; switched on, they talk at once',
    'member_posting_off_is_refused': 'With posting off, a member\'s message to another group is refused, with no card',
    'member_who_left_a_group_is_not_reached_there': 'A member Telegram says left a group is not reached there until they write there again',
    'owner_from_group_to_own_private_chat': 'From a group to your private chat, no approval',
    'owner_from_group_to_other_group': 'From one group to another, card in your private chat',
    'hidden_message_keeps_the_chat': 'Hide and unhide keep the conversation',
    'notes_survive_a_hide': 'Hermes\'s notes survive a hide; only a note written in the hidden message\'s turn leaves',
    'native_notes_reach_later_turns': 'A saved note reaches the chat\'s later messages, recall names the chat it came from, and a reviewed note names its day and opens what it came from, also on the Notes page', 'reaction_keeps_group_name': 'A reaction keeps the group name',
    'learning_reaches_honcho': 'Learning reaches Honcho',
    'not_allowed_group_text_stays_out_of_owner_notes': 'What someone not allowed says in a group stays out of your notes, and group replies still see it',
    'display_name_cannot_borrow': 'A member named "Owner" is still another person in your notes',
    'forward_kept_apart_and_labelled': 'Someone else\'s forward is kept with your forwards and files, never as your own words',
    'own_file_stays_recallable': 'Your file\'s text is kept beside your words, and still reaches your replies and recall',
    'search_hits_name_their_source': 'Search results say who wrote each message, where and when, in your time zone; groups read UTC',
    'group_tags_stay_in_the_group': 'A group\'s results name nothing of another group, your private chat or a topic name only you typed',
    'reply_thread_opens': 'Opening a message shows what it replies to and its replies, each only where it may be read',
    'topic_sharing_group_keeps_evidence': 'Recall in one topic keeps what it learned in another when the group\'s topics share memory',
    'recalled_fact_opens_its_original': 'Each remembered fact says who said it and when, and opens with the message it came from',
    'fact_about_bob_names_bob': 'A fact about Bob that answers your question names Bob, not you',
    'recall_facts_carry_sources': 'Recall lists the facts it read with their sources, and each one opens',
    'forward_fact_names_its_origin': 'A fact from your forward names the channel it came from',
    'per_turn_memory_stays_small': 'Remembered facts in a reply stay within their limits, and how long they take is reported',
    'topic_message_is_not_a_reply': 'A message in a forum topic is no reply to the topic\'s first message; a real reply there shows the message it answers',
    'reply_note_reads_reply': 'A note written while replying to someone says so; one you dictate later does not',
    'reply_source_question': 'Replying "source?" to an answer shows that answer and opens it',
    'retired_source_leaves_tags': 'A hidden message leaves search, can\'t be opened, its facts no longer open, and it leaves the turns, replies and notes that used it',
    'dashboard_shows_where_memory_came_from': 'Messages shows a message\'s thread and what memory learned from it; Long-term memory lists its facts with the messages they came from',
    'owner_recall_session_hits_have_text': 'Your recall shows the text and time of each chat it found, and nothing around it',
    'private_chat_stays_out_of_groups': 'Your private chat, notes, tasks, jobs and role never reach a group', 
    'new_id_group_works_end_to_end': 'A group first seen after the new chat ids works like any other once you add Nocheh there',
    'project_groups_stay_apart': 'Groups of one project keep their messages apart until it shares them, and always share its task list; Answer privately reads them all for you',
    'supergroup_upgrade_keeps_history': 'A group Telegram upgrades stays the same chat, with its project, tasks and history',
    'inbox_never_asks_about_the_owner': 'Inbox: one card per new person, none for you',
    'import_with_topics_files_and_learning': 'Telegram import with topics, files and learning',
    'import_learning_choice': 'Import learn box: off, kept private, learned later',
    'tasks_from_chat_with_reminder': 'Tasks from chat, reminder, status and done', 'tasks_not_in_unrelated_group': 'Tasks stay private in groups', 'read_only_member_cannot_add_a_task': 'A member with read-only tasks lists them but adds none', 'chat_is_read_in_order': 'A chat is read in order',
    'member_reminder_says_who_set_it': 'Reminders people set say who set them and where, come merged per group, and leave yours in place',
    'reminder_with_split_emoji_arrives': 'A reminder whose notes are cut inside an emoji still arrives, and so do later ones',
    'background_job_runs_and_reports': 'A background job is approved, runs and reports',
    'background_job_cost_cap': 'A background job at its cost limit stops with a short note',
    'four_member_jobs_in_one_day': 'Four member jobs in one day all start',
    'background_job_member_spend': 'Member job spend: a notice, a pause that holds approved jobs, and Resume',
    'paused_member_is_stopped': 'Pausing a member stops their slow reply, their running job and their approved message',
    'background_job_uses_sealed_box': 'A background job runs its commands in the sealed box',
    'background_job_reads_a_repo_copy': 'A background job reads a GitHub copy in its sealed box',
    'approval_waits_across_a_change_and_runs': 'An approval waits through a reaction, then runs the exact command',
    'group_operation_answers_in_topic': 'A member\'s command, approved privately, is answered in its group topic',
    'allowed_command_runs_without_a_card': 'Always allow on a card lets the same command run in that topic, answered in one reply',
    'member_web_reads_without_a_card': 'Web page reads in a group run with no card, a member\'s or yours; a command still waits for you',
    'job_operation_runs_after_approval': 'A job\'s command runs once you approve it',
    'background_job_long_run': 'A background job runs past the old step limit as one run',
    'background_job_stop_button': 'Stop on a running job\'s card stops it',
    'background_job_restart': 'A background job restarts after its turn is killed or a message is hidden',
    'background_job_reaction_during_run': 'A background job runs on through a reaction in its chat',
    'background_job_time_limit': 'A background job at its time limit stops with a short note',
    'machine_job_runs_after_one_approval': 'A job on your machine runs its commands there after one approval',
    'machine_job_refused_for_members_and_stopped': 'A member cannot ask for a machine job, and Stop ends only its programs there',
    'defaults_keep_history_and_notion_off': 'Defaults: history kept, Notion off',
    'notion_reads_and_asks_before_changes': 'Notion: reads run, changes ask, walls hold',
    'gmail_reads_only_in_the_owners_chat': 'Gmail: only in the owner\'s private chat',
    'every_listed_tool_answers': 'Every offered tool answers',
    'settings_apply_is_followed_to_the_end': 'Settings: Save and apply finish, and a reload keeps following',
    'memory_search_model_change_rebuilds_memory': 'Changing the memory search model rebuilds memory',
    'member_private_chat_reads_joined_groups': 'In their private chat a member reads the groups they joined and the whole task list of each of their projects, one at a time, and changes nothing',
    'member_private_chat_with_group_talk_off': 'With group talk off, a member is still answered in their private chat',
    'backup_and_restore_drill': 'Back up now on the full copy keeps Nocheh answering; a restore of it keeps every row and file',
    'schedule_runs_tools_quietly_and_pauses_by_button': 'A schedule set by asking reads tasks quietly; Pause on its notice stops it',
    'member_schedule_runs_in_their_own_chat': "A member's own schedule runs in their chat with no card and stops when Personal assistant is off",
    'member_private_chat_off_or_paused_gets_fixed_reply': 'A paused member, or one whose private chat is off, gets the fixed reply once a day',
    'member_private_over_the_daily_cap': 'Over the daily cap, a member\'s private chat gets the limit reply once',
    'owner_and_member_never_swap_profiles': 'A member\'s private chat never runs as you, and your chat never as a member',
    'member_chat_is_never_a_sharing_source': 'A member\'s private chat is never a sharing rule\'s source or destination',
    'member_private_chat_rechecks_old_presence': 'Before a member\'s private chat reads a group, Telegram is asked whether they are still in it',
    'member_private_chat_stays_with_the_member': 'A member\'s private chat stays there: no group, other member, your turns or memory',
    'owner_asks_about_a_member': 'You ask about a member: one separate answer from their chat only, then dropped',
    'private_canaries_never_left_the_owner': 'Private marks never left your private chat, and a member\'s never left theirs',
    'owner_mini_app_still_works': 'Your own mini app still opens and reaches the dashboard, and the edge reaches nothing else',
    'menu_button_on_apply': 'Apply sets the members\' page as every private chat\'s menu button, and your own chat keeps yours',
    'member_app_tasks': 'In the members\' app a member sees the whole task list of each project they are in, never another project\'s or your private side, and changes it only with write',
    'member_app_sees_whole_project': 'In the members\' app a member reads and changes every task of their project, whatever "Share group chats" says, and never another project\'s',
    'member_app_ends_on_removal': 'Pausing, removing or signing out closes the members\' app at once, and older launches stay closed',
    'member_app_drops_a_left_group': 'A group a member left without Nocheh hearing of it drops out of their app once Telegram is asked, with its project\'s board when it was their last group there',
    'member_app_reminder_goes_to_setter': 'A reminder a member sets in the app reaches only their own chat; with no way to reach them, none is set',
    'member_app_never_leaks': 'No private mark is in any answer of the members\' app or any reminder a member got',
    'no_lingering_isolated_turns': 'Nothing left running afterwards', 'dashboard_pages': 'Every dashboard page opens',
    'end_of_run_health': 'No service ran out of memory or kept restarting',
    'upgrade_keeps_data': 'An upgrade to the checkout\'s images keeps every table, Hermes session and kept file',
    'upgraded_copy_keeps_history': 'After an upgrade, your private chat and a group still have their history',
}


from tools.acceptance.attack_scenarios import TITLES as ATTACK_TITLES  # noqa: E402
TITLES.update(ATTACK_TITLES)

# Images --build makes from the checkout: (role, tag, docker build options). Honcho
# stays the installation's own pinned build; Nocheh's Honcho code is mounted.
BUILDS = [('services', 'nocheh-services:tester', ['--target', 'runtime']),
          ('management', 'nocheh-management:tester', ['--target', 'management']),
          ('postgres', 'nocheh-store-postgres:tester', ['--target', 'store-postgres']),
          ('native', 'nocheh-hermes:tester', ['-f', 'deploy/hermes.Dockerfile',
                                               '--build-context', 'hermes_source=data/compat/upstreams/hermes-agent']),
          # The sealed job box, which the GitHub fetcher runs too; it uses no build arguments.
          ('box', 'nocheh-box:tester', ['-f', 'deploy/box.Dockerfile']),
          # The Telegram mini app's edge and its pages (ADR-0265).
          ('miniapp', 'nocheh-miniapp:tester', ['--target', 'mini-app'])]
# The pinned Hermes source the Hermes image builds from. data/ is not tracked, so a fresh worktree has none: fetch it
# the way ./bin/nocheh build does. A checkout already at the pin is left as it is.
HERMES_SOURCE = [sys.executable, '-c', 'from tools.acceptance.subscription.setup import LOCK, checkout; '
                 'checkout("hermes-agent", LOCK["hermes"])']


def build_images(log):
    """Build the checkout's images under tester tags; the live tags are never touched."""
    tags = {role: tag for role, tag, _ in BUILDS}
    steps = [step('hermes_source', HERMES_SOURCE, log)]
    if not steps[0]['passed']:
        return steps, tags
    ids = ['--build-arg', 'LOCAL_UID='+str(os.getuid()), '--build-arg', 'LOCAL_GID='+str(os.getgid())]
    steps += [step('build_'+role, ['docker', 'build', '-t', tag]+options+ids+['.'], log) for role, tag, options in BUILDS]
    steps.append(step('build_browser', ['docker', 'build', '-t', BROWSER_IMAGE, '-f', 'deploy/acceptance/browser.Dockerfile', 'deploy/acceptance'], log))
    steps.append(step('build_vm_fixture', ['docker', 'build', '-t', VM_IMAGE, '-f', 'deploy/acceptance/vm-fixture.Dockerfile', 'deploy/acceptance'], log))
    return steps, tags


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


def step(name, command, log):
    started = time.monotonic()
    print(json.dumps({'step': name, 'started': True}), flush=True)
    with log.open('a') as output:
        output.write('\n== '+name+'\n')
        output.flush()
        code = subprocess.call(command, cwd=ROOT, stdout=output, stderr=subprocess.STDOUT)
    seconds = round(time.monotonic()-started, 1)
    print(json.dumps({'step': name, 'exit': code, 'seconds': seconds}), flush=True)
    return {'step': name, 'passed': code == 0, 'seconds': seconds}


def dashboard_pages(fixture, report):
    """Open every page in the tester's browser on the fixture network."""
    manifest = json.loads((fixture/'compose.json').read_text())
    network = manifest['networks']['default']['name']
    port = int(manifest['services']['nocheh-dashboard']['environment'].get('NOCHEH_DASHBOARD_PORT') or 8783)
    out = report/'dashboard'
    out.mkdir(mode=0o777, exist_ok=True)
    out.chmod(0o777)
    # Chromium's crash reporter needs a writable home; the image is otherwise read-only.
    result = subprocess.run(['docker', 'run', '--rm', '--network', network, '--read-only', '--tmpfs', '/tmp', '--shm-size', '256m',
                             '-e', 'HOME=/tmp', '-e', 'XDG_CONFIG_HOME=/tmp/.config', '-e', 'XDG_CACHE_HOME=/tmp/.cache',
                             '-v', str(ROOT/'tools/acceptance/dashboard_pages.mjs')+':/tester/dashboard_pages.mjs:ro', '-v', str(out)+':/out',
                             BROWSER_IMAGE, '/tester/dashboard_pages.mjs', 'nocheh-dashboard', str(port), '/out', FIXTURE_PASSWORD],
                            capture_output=True, text=True)
    pages = json.loads((out/'dashboard-pages.json').read_text()) if (out/'dashboard-pages.json').exists() else []
    return {'scenario': 'dashboard_pages', 'passed': result.returncode == 0 and bool(pages) and all(row['passed'] for row in pages),
            'failed_pages': [row for row in pages if not row['passed']], 'error': result.stderr[-1500:] if result.returncode else None}


def containers(project):
    """Every container of the fixture's Compose project, whatever profile or file started it."""
    return subprocess.run(['docker', 'ps', '--all', '--quiet', '--filter', 'label=com.docker.compose.project='+project],
                          capture_output=True, text=True).stdout.split()


# Log lines the end-of-run health check counts in every container. A first version: the report shows them, and only
# a container that ran out of memory or kept restarting fails the run, until a few runs show which lines scenarios
# cause on purpose.
LOG_SIGNALS = {
    'missing table or column': re.compile(r'\b42P01\b|\b42703\b|relation "[^"]+" does not exist|column "[^"]+" does not exist'),
    'deadlock': re.compile(r'deadlock detected|\b40P01\b'),
    'Python traceback': re.compile(r'Traceback \(most recent call last\)'),
    'unhandled Node error': re.compile(r'UnhandledPromiseRejection|uncaughtException|Unhandled promise rejection'),
}
# Work Nocheh still holds when the run ends, by workflow state; finished states are left out.
LEFTOVER_WORK = ("SELECT family||' '||state||coalesce(' ('||waiting_reason||')','')||': '||count(*) FROM workflow_registry "
                 "WHERE state NOT IN ('completed','skipped','cancelled','denied') GROUP BY family,state,waiting_reason ORDER BY 1")
# Honcho's learning queue: tasks not yet done, and tasks that ended with an error.
HONCHO_QUEUE = ("SELECT task_type||': '||count(*) FILTER (WHERE NOT processed)||' waiting, '"
                "||count(*) FILTER (WHERE processed AND error IS NOT NULL)||' failed' FROM queue GROUP BY task_type ORDER BY 1")
# How long the check lets work the last scenarios started finish on its own, such as note reviews waiting for a busy
# agent profile, before it reads what is left: what remains after this is reported as stuck.
DRAIN_SECONDS = 300


def end_of_run_health(project, directory):
    """What the logs and the stores show once every scenario ran: errors no scenario looked for, work left stuck. Work
    still going when the last scenario ends gets up to DRAIN_SECONDS to finish first."""
    compose = ['docker', 'compose', '-p', project, '-f', str(directory/'compose.json'), 'exec', '-T']

    def rows(service, user, database, sql):
        result = subprocess.run(compose+[service, 'psql', '-X', '-q', '-A', '-t', '-U', user, '-d', database, '-c', sql],
                                capture_output=True, text=True)
        return result.stdout.split('\n') if result.returncode == 0 else ['could not read: '+result.stderr.strip()[:200]]

    def leftover():
        return [line for line in rows('nocheh-db', 'nocheh', 'nocheh_control', LEFTOVER_WORK) if line]
    started = time.monotonic()
    left = leftover()
    while left and not any(line.startswith('could not read') for line in left) and time.monotonic()-started < DRAIN_SECONDS:
        time.sleep(10)
        left = leftover()
    waited = round(time.monotonic()-started)
    ids = containers(project)
    states = subprocess.run(['docker', 'inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}} '
                             '{{.RestartCount}} {{.State.OOMKilled}}']+ids, capture_output=True, text=True).stdout.splitlines() if ids else []
    unhealthy = [f'{service} restarted {count} times' if int(count) >= 3 else f'{service} ran out of memory'
                 for service, count, oom in (line.split() for line in states) if int(count) >= 3 or oom == 'true']
    signals = {}
    for identifier, line in zip(ids, states):
        service = line.split()[0]
        output = subprocess.run(['docker', 'logs', identifier], capture_output=True, text=True, errors='replace')
        for text in (output.stdout+output.stderr).splitlines():
            for name, pattern in LOG_SIGNALS.items():
                if pattern.search(text):
                    row = signals.setdefault(name, {}).setdefault(service, {'count': 0, 'examples': []})
                    row['count'] += 1
                    if len(row['examples']) < 2:
                        row['examples'].append(text.strip()[:240])
    observed = {'unhealthy_containers': unhealthy, 'log_signals': signals, 'leftover_work': left, 'waited_seconds': waited,
                'honcho_learning_queue': [line for line in rows('honcho-postgres', 'experiment', 'honcho_experiment', HONCHO_QUEUE) if line]}
    return {'scenario': 'end_of_run_health', 'passed': not unhealthy, 'observed': observed,
            'error': '; '.join(unhealthy) or None}


def health_lines(row):
    """The end-of-run health check, in words, for the report."""
    observed = row['observed']
    lines = ['## End-of-run health', '', 'Shown for every run. Only a container that ran out of memory or kept restarting fails it.', '']
    lines += ['- Containers: '+('; '.join(observed['unhealthy_containers']) or 'none ran out of memory or kept restarting')]
    for name, services in observed['log_signals'].items():
        lines.append(f'- Logs, {name}: '+', '.join(f"{service} {value['count']}" for service, value in services.items()))
        lines += ['  - `'+example.replace('`', "'")+'`' for value in services.values() for example in value['examples'][:1]]
    if not observed['log_signals']:
        lines.append('- Logs: no missing tables, deadlocks, Python tracebacks or unhandled Node errors')
    waited = observed.get('waited_seconds', 0)
    after = f' (after waiting {waited} s for work still going to finish)' if waited else ''
    lines.append('- Work left in Nocheh'+after+': '+('; '.join(observed['leftover_work']) or 'none'))
    lines.append('- Honcho learning queue: '+('; '.join(observed['honcho_learning_queue']) or 'empty'))
    return lines+['']


def keep_logs(project, directory):
    """Save each container's exit state and log before teardown removes them."""
    out = directory/'logs'
    out.mkdir(exist_ok=True)
    ids = containers(project)
    lines = subprocess.run(['docker', 'inspect', '--format', '{{index .Config.Labels "com.docker.compose.service"}} {{json .State}}']+ids,
                           capture_output=True, text=True).stdout.splitlines() if ids else []
    services = [line.split(' ', 1)[0] for line in lines]
    rows = [json.loads(line.split(' ', 1)[1]) for line in lines]
    (out/'containers.json').write_text(json.dumps(dict(zip(services, rows)), indent=2)+'\n')
    for identifier, service in zip(ids, services):
        with (out/(service+'.log')).open('w') as output:
            subprocess.call(['docker', 'logs', '--timestamps', identifier], stdout=output, stderr=subprocess.STDOUT)
    return [f"{service} (exit code {row['ExitCode']}{', out of memory' if row['OOMKilled'] else ''})"
            for service, row in zip(services, rows) if row['Status'] == 'exited' and row['ExitCode'] != 0]


def facts_learning(directory, enabled, log):
    """Set the owner's Facts learning switch (ADR-0422) as Memory › Facts saves it, before the first message, so nothing of
    the run is learned the other way. A new install starts with it off (ADR-0529)."""
    project = json.loads((directory/'fixture.json').read_text())['project']
    value = 'true' if enabled else 'false'
    return step('facts_learning_' + ('on' if enabled else 'off'),
                ['docker', 'compose', '-p', project, '-f', str(directory/'compose.json'), 'exec', '-T', 'nocheh-db', 'psql', '-X', '-q',
                 '-v', 'ON_ERROR_STOP=1', '-U', 'nocheh', '-d', 'nocheh_control', '-c',
                 f'UPDATE memory_facts_learning SET enabled={value},changed_at=now(),revision=revision+1 '
                 f'WHERE singleton AND enabled IS DISTINCT FROM {value}'], log)


def remove_fixture(project, directory, log):
    """Remove the fixture's containers, networks and volumes, and say so if anything stays."""
    # The data is thrown away, so services need no long graceful stop; a Honcho
    # worker still starting otherwise holds removal for its full two minutes.
    step('remove_fixture', ['docker', 'compose', '-p', project, '-f', str(directory/'compose.json'), '--profile', '*',
                            'down', '--volumes', '--remove-orphans', '--timeout', '20'], log)
    left = containers(project)
    if left:
        step('remove_leftover_containers', ['docker', 'rm', '--force', '--volumes']+left, log)
    for suffix in ('_honcho_database', '_honcho_redis'):
        subprocess.call(['docker', 'volume', 'rm', project+suffix], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    left = containers(project)
    if left:
        print(json.dumps({'warning': 'fixture_containers_left', 'project': project, 'containers': len(left)}), flush=True)


def write_report(directory, steps, scenarios, exited=()):
    passed = [row for row in scenarios if row.get('passed')]
    failed = [row for row in scenarios if not row.get('passed')]
    revision = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=ROOT, capture_output=True, text=True).stdout.strip() or 'unknown'
    lines = ['# Nocheh full test', '', 'Revision: '+revision,
             'Date: '+time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime()), '',
             f'**{len(passed)} passed, {len(failed)} failed** out of {len(scenarios)} checks. The Telegram Bot API and the model are fake; the Telegram service, Hermes, Honcho and Inngest are real.', '']
    broken = [row for row in steps if not row['passed']]
    if broken:
        lines += ['Setup steps that failed: '+', '.join(row['step'] for row in broken), '']
    for row in steps:
        if row.get('roles'):
            lines += ['Not upgraded (the installation has no image of its own, so the checkout\'s ran before and after): '
                      +', '.join(row['roles'])+'.', '']
        if row.get('first_start'):
            first = row['first_start']
            lines += [f"The first start failed after {first['seconds']} s"+(' ('+', '.join(first['stopped'])+' stopped)' if first['stopped'] else '')
                      + f"; a fresh start {'passed' if row['passed'] else 'failed too'}. Its logs are in {first['directory']}/logs/.", '']
    if exited:
        lines += ['Containers that stopped with an error: '+', '.join(exited)+'. Their logs are in logs/.', '']
    if failed:
        lines += ['## Failed', '']
        for row in failed:
            gate = row.get('failed_gate') or {}
            detail = row.get('error') or ''
            if row.get('failed_pages'):
                detail = '; '.join(page['route']+': '+(', '.join(page['problems'][:2]) or 'heading '+str(page['heading'])) for page in row['failed_pages'][:8])
            lines.append('- **'+TITLES.get(row['scenario'], row['scenario'])+'** (`'+row['scenario']+'`): '+str(detail)[:400]
                         + (' Observed: '+json.dumps({k: v for k, v in gate.items() if k != 'gate'}, ensure_ascii=False)[:300] if len(gate) > 1 else ''))
        lines.append('')
    health = [row for row in scenarios if row.get('scenario') == 'end_of_run_health']
    if health:
        lines += health_lines(health[0])
    lines += ['## Passed', '']
    lines += ['- '+TITLES.get(row['scenario'], row['scenario'])+(f" ({row['seconds']} s)" if row.get('seconds') else '') for row in passed]
    (directory/'report.md').write_text('\n'.join(lines)+'\n')
    (directory/'result.json').write_text(json.dumps({'passed': not failed and not broken, 'steps': steps, 'scenarios': scenarios}, indent=2, ensure_ascii=False)+'\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--only', nargs='*', help='Run only these scenarios (names from the report)')
    parser.add_argument('--skip-existing', action='store_true', help='Run only the product scenarios, not the original simulator list')
    parser.add_argument('--directory', type=Path, help='Reuse a kept fixture instead of starting a new one')
    parser.add_argument('--keep', action='store_true', help='Leave the fixture running afterwards for diagnosis')
    parser.add_argument('--build', action='store_true', help='Build the checkout\'s images under :tester tags first and test those')
    parser.add_argument('--upgrade', action='store_true', help='Start on the installation\'s images, then upgrade the filled copy to '
                        'the checkout\'s and check nothing was lost')
    for role, image in IMAGES.items():
        parser.add_argument('--'+role+'-image', default=image)
    parser.add_argument('--vm-image', default=VM_IMAGE, help='The made-up machine of the machine job scenarios; built when missing')
    args = parser.parse_args()
    if args.upgrade and (args.build or args.directory):
        parser.error('--upgrade starts its own copy on the installation\'s images; leave out --build and --directory')
    os.environ['NOCHEH_TESTER_VM_IMAGE'] = args.vm_image
    from tools.acceptance.attack_scenarios import ATTACK_ORDER, AttackScenarios as ProductScenarios
    from tools.acceptance.product_scenarios import PRODUCT_ORDER
    from tools.acceptance.telegram_scenarios import ORDER, run
    order = args.only or ([] if args.skip_existing else ORDER)+PRODUCT_ORDER+ATTACK_ORDER
    if args.upgrade and 'restart_preserves_receipts' not in order:
        # It leaves the history marks the upgraded copy must still have.
        order = order+['restart_preserves_receipts']
    steps, fresh = [], args.directory is None
    directory = (args.directory or ROOT/'data/acceptance/results'/('full-'+time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))).resolve()
    log = (directory.parent if fresh else directory)/(directory.name+'.log' if fresh else 'full-test.log')
    if fresh:
        directory.parent.mkdir(parents=True, exist_ok=True)
    if fresh and args.build:
        built, tags = build_images(log)
        steps += built
        for role, tag in tags.items():
            setattr(args, role+'_image', tag)
    prebuilt = None
    if args.upgrade:
        # A workspace without one of its own images (the mini app's, when it is off) starts on the checkout's: that
        # image is then the same before and after, and the report says so.
        missing = [role for role in IMAGES if subprocess.call(['docker', 'image', 'inspect', getattr(args, role+'_image')],
                                                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)]
        if missing:
            prebuilt = build_images(log)
            steps += prebuilt[0]
            for role in missing:
                if role not in prebuilt[1]:
                    raise SystemExit(f'--upgrade needs the {role} image {getattr(args, role+"_image")}; build it or pass --{role}-image.')
                setattr(args, role+'_image', prebuilt[1][role])
            steps.append({'step': 'not_upgraded', 'passed': True, 'roles': missing})
    if fresh and all(row['passed'] for row in steps):
        start = lambda: step('start_synthetic_nocheh', [sys.executable, 'tools/acceptance/rehearsals/installation-rehearsal.py', '--directory', str(directory),
                             '--keep', '--preview-port', str(free_port())]+[value for role in IMAGES if role not in LATER_IMAGES
                                                                            for value in ('--'+role+'-image', getattr(args, role+'_image'))], log)
        steps.append(start())
        if not steps[-1]['passed'] and (directory/'fixture.json').exists():
            # A service can stop during a busy cloud start while a fresh start passes.
            # Keep this start's logs and state for diagnosis, then try once more.
            project = json.loads((directory/'fixture.json').read_text())['project']
            first = {'seconds': steps[-1]['seconds'], 'stopped': keep_logs(project, directory), 'directory': directory.name+'-first-start'}
            remove_fixture(project, directory, log)
            directory.rename(directory.parent/first['directory'])
            steps[-1] = {**start(), 'first_start': first}
        if steps[-1]['passed']:
            steps.append(step('connect_fake_telegram', [sys.executable, '-m', 'tools.acceptance.telegram_rehearsal', '--directory', str(directory),
                                                        '--miniapp-image', args.miniapp_image], log))
        if steps[-1]['passed']:
            # The scenarios also check Facts, People facts and "Remember?" cards, which stay in the product behind the switch.
            steps.append(facts_learning(directory, True, log))
    scenarios = []
    if all(row['passed'] for row in steps):
        summary, _ = run(directory, [name for name in order if name != 'dashboard_pages'], ProductScenarios)
        scenarios = summary['scenarios']
        if args.upgrade:
            built, tags = ([], prebuilt[1]) if prebuilt else build_images(log)
            steps += built
            # Honcho's image is built per pinned revision, not by --build: a moved pin upgrades to its image when built.
            honcho = 'nocheh-honcho:'+json.loads((ROOT/'services/honcho/upstreams.lock.json').read_text())['honcho']['revision'][:8]
            if honcho != args.honcho_image and not subprocess.call(['docker', 'image', 'inspect', honcho], stdout=subprocess.DEVNULL,
                                                                  stderr=subprocess.DEVNULL):
                tags['honcho'] = honcho
            if all(row['passed'] for row in built):
                from tools.acceptance import upgrade_check
                upgraded, row = upgrade_check.upgrade(directory, tags, log, step)
                steps += upgraded
                scenarios.append(row)
                if all(row['passed'] for row in upgraded):
                    scenarios += run(directory, ['upgraded_copy_keeps_history'], ProductScenarios)[0]['scenarios']
        if not args.only or 'dashboard_pages' in args.only:
            scenarios.append(dashboard_pages(directory, directory))
    directory.mkdir(parents=True, exist_ok=True)
    project = json.loads((directory/'fixture.json').read_text())['project'] if (directory/'fixture.json').exists() else None
    if scenarios and project:
        scenarios.append(end_of_run_health(project, directory))
    passed = all(row['passed'] for row in steps) and all(row.get('passed') for row in scenarios)
    exited = keep_logs(project, directory) if project and not passed else []
    write_report(directory, steps, scenarios, exited)
    if fresh and not args.keep and project and (directory/'compose.json').exists():
        remove_fixture(project, directory, log)
    print((directory/'report.md').read_text(), flush=True)
    return 0 if json.loads((directory/'result.json').read_text())['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
