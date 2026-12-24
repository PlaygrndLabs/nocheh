# Dashboard

The dashboard is where you set up Nocheh, decide what waits on you and look inside its memory.
Talk to Nocheh in Telegram: the dashboard has no chat page until Nocheh has its own
([ADR-0289](adr/0289-chat-page-off-and-hermes-reads-passes-without-the-master-key.md)).
How it is built and tested: [dashboard-dev.md](dashboard-dev.md).

## Open it

```sh
./bin/nocheh up                     # start Nocheh
./bin/nocheh dashboard              # open the dashboard
./bin/nocheh dashboard --no-open    # start it without opening a browser
./bin/nocheh dashboard --stop       # stop only the dashboard
```

It opens at <http://127.0.0.1:8783/> for the `personal` workspace; `./bin/nocheh workspaces`
shows each other workspace's address. Ports bind only to localhost. **Assistant console**
in the menu opens Hermes's own pages (sessions, profiles, files, models, skills, cron);
they only read, and Hermes's chat tab is hidden. If Hermes is down, the rest of the
dashboard still works.

## Pages

```mermaid
flowchart LR
  subgraph DAY["Daily work"]
    HOME["Home<br/>what needs you"] --> INBOX["Inbox<br/>approvals, history"]
    HOME --> TASKS["Tasks"]
    HOME --> PROJ["Projects<br/>groups, role, connections"]
    HOME --> SCHED["Schedules"]
  end
  subgraph CM["Chats and memory"]
    CHATS["Chats<br/>who sees what"] --> MSG["Messages<br/>originals, import"]
    CHATS --> MEMBERS["Members"]
    CHATS --> MEM["Memory<br/>facts, people, notes"]
  end
  subgraph SH["Setup and health"]
    CONN["Connections"] --> KEYS["Keys<br/>stop everything"]
    CONN --> USAGE["Usage"]
    CONN --> SYS["System<br/>health, backups"]
    CONN --> SET["Settings"]
  end
  DAY --> CM --> SH
```

| Page | Use it for |
| --- | --- |
| Home | One line on how Nocheh is, four numbers for today, **Needs you** with a button on each row, what was done this week, and a **Get started** checklist until setup is done. |
| Inbox | **Waiting**: approvals, memory-access requests and organization changes. **Allowed actions**: standing permissions you can revoke. **History**: earlier decisions, why each action ran and how it ended. |
| Tasks | Your personal list and one list per project: Open, Today, Upcoming, Backlog, Board, Topics, Updates, Done, Dropped, Archive and Trash. **Backlog** holds a project's open tasks that nobody touched for 30 days (Settings › Tasks sets the days; 0 turns it off): Open and Board show the current tasks, and a task comes back by itself when something happens to it ([ADR-0410](adr/0410-quiet-tasks-wait-in-a-backlog.md)). **Close old tasks** on that tab moves the open tasks that nobody mentioned for 60 days, or another number you type, to Dropped in one go: it shows first how many would close, and the same window opens them all again ([ADR-0497](adr/0497-the-owner-closes-old-open-work-at-once.md)). Every chat of a project sees the project's whole list ([ADR-0276](adr/0276-a-projects-tasks-are-one-list.md)). A task's **History** says who made each change, with **Undo** for one change and **Restore this version** to go back to how the task was then ([ADR-0390](adr/0390-a-task-change-can-be-undone.md)). **Topics** has one row for each group or topic you track: pick a project and a topic to start, change its stage in the row, and see who it waits on and its priority ([ADR-0393](adr/0393-a-task-tracks-its-topic.md)). A tracked Telegram topic shows its stage at the end of its name, such as "Login page · Review", with no message from Nocheh; Nocheh must be an admin of the group that can manage topics, and the row says so when it is not ([ADR-0394](adr/0394-a-tracked-topics-stage-shows-in-its-name.md)). On a project's list, **Pin the task list in a group** has one switch for each of the project's Telegram groups: on, Nocheh pins one message there with the group's open tasks by stage and edits it in place; it is off until you turn it on ([ADR-0396](adr/0396-a-group-keeps-one-pinned-status-message.md)). The same switch is on the group's own page in Chats, as **Pin task list in this group**. The message's **Open board** button comes with it and opens the project's board on the phone for the group's members; it shows once the bot has a main Mini App, and the row says what to set ([ADR-0398](adr/0398-a-status-message-can-open-the-board.md), [ADR-0402](adr/0402-one-switch-pins-a-groups-task-list.md)). With **Update tasks from group messages** on in Settings › Tasks, Nocheh reads each message, edit and reaction in a project's groups and keeps that project's tasks current: stage, priority, who a task waits on and what blocks it. It reads each push to the project's GitLab and each change of a pull request on GitHub the same way, with the group's chat ([ADR-0458](adr/0458-a-push-or-a-pull-request-is-read-with-each-groups-chat.md)). Each change is in the task's History as made by Nocheh, with the message, push or pull request it came from, one reason and Undo. **Updates** lists the changes it was not sure of, with **Apply** and **Dismiss**, and every change it made under All changes ([ADR-0395](adr/0395-tasks-follow-what-the-groups-say.md)). A group's page in Chats shows **How this group works**, the note Nocheh learned from the group's messages and reads each message with; rewrite it, or press **Learn again** ([ADR-0413](adr/0413-each-group-has-a-learned-workflow-note.md)). What holds in all groups of a project goes in **How this project works**, on the project's page: your own words, empty until you write them. Where the two differ, a group's note goes first when you wrote it, and your project's text when Nocheh learned the note ([ADR-0459](adr/0459-the-owner-says-how-a-project-works.md)). **Updates** also lists each scan of a project's past messages you approved in your private chat, how far it got and what it added, with **Stop** ([ADR-0414](adr/0414-a-history-scan-fills-the-backlog.md)). A task's **Branches** names the branches its work is on; once the project's GitLab is connected, each shows its last push and merge request, and branches pushed lately are one tap away ([GitLab](gitlab.md)). |
| Projects | Every project with what it is for, its chats and its open tasks, and **Automatic organizing**. A project opens as a page with **Groups**, **Role and skills**, **Connections** (its Notion, sheets and repositories, and its GitLab project, [GitLab](gitlab.md)) and **What Nocheh knows**. |
| Schedules | Every chat's schedules in one table, with Pause, Resume, Run now, Delete and each schedule's runs ([Schedules](#schedules)). |
| Chats | One page per chat or topic: who can talk there, what it remembers, which tools it may use, its role, skills and project, and the switch that turns Nocheh on or off in a group. Also your sharing rules between groups. |
| Messages | Every original message with its masked copy, files, transcripts, reactions and thread. **Hide from assistant** and Undo. Other people's private chats sit under **Members' chats**. **Import** brings in Telegram Desktop exports. |
| Members | Everyone besides you who may talk to Nocheh, with their switches and the daily message cap ([Telegram › Members](telegram.md#members)). |
| Memory | **Facts** and **People**; **Assistant notes** per chat; **Long-term memory** (Honcho today) with its budget and the facts it learned. |
| Connections | **Yours** (your Notion, Gmail, Google Sheets and GitHub repositories), **Projects** (each project's connections, with whether its GitLab is on) and **GitHub app** ([ADR-0271](adr/0271-connections-page.md), [ADR-0332](adr/0332-google-sheets-for-you-or-a-project.md)). |
| Keys | Each person's open keys: every reply or run gets its own short-lived key that ends with it. **Stop everything now** ends every key, waiting card, follow-up, run and job at once, then gives the agent a new login ([ADR-0307](adr/0307-keys-list-and-stop-everything-now.md)). |
| Usage | Model calls, tokens and cost by part and model, and reply speed by stage. |
| System | **Health** (a red count in the menu shows what needs a look), **Background work**, **Sent to apps**, **Machine log**, **Backups**, **Databases** (read only). |
| Settings | General (your time zone, the dashboard's light or dark theme), Features (each part of Nocheh with its state and where it is switched, and which pages show in the menu), Telegram, Models, Speed, Privacy & data, Assistant, Tasks (statuses, each project's own stages, priorities, your columns, whether a tracked topic's stage shows in its Telegram name, and after how many quiet days a task moves to the backlog), Machines and Advanced. |

Old links such as `#activity`, `#archive`, `#sharing` or `#memory?view=projects` open the page that now holds that
content. On a phone the menu is behind the button at the top left, and a table's rows stack.

## A shorter menu

**Settings › Features** shows what this install uses: each part of Nocheh with its state and a
link to the page that switches it. Under **Pages in the menu**, turn off a page you don't use,
or press **Tracker pages only** to keep the pages a task tracker needs, then **Save**. Hiding a
page turns nothing off: its work goes on, and its address, links and the search still open it.
Home, Inbox, Tasks, Chats, System and Settings always show
([ADR-0397](adr/0397-the-owner-chooses-the-pages-of-the-menu.md)).

## Save changes

Every settings edit is a draft. **Save** and **Discard** sit in the page header, turned off
until something is unsaved. Save writes the settings, applies them to the running services
and waits until the apply ends. A failed apply restores the previous settings and keeps your
edits. Edits stay while you switch tabs; a tab with unsaved edits shows a dot. Actions on one
item, such as approve, hide a message or correct a fact, happen at once.

## Sign-in

One Nocheh password signs in to the dashboard and the Telegram mini app. The first visit
asks you to create it. A browser stays signed in until it signs out or goes 30 days unused.

- **Change it** in Settings › Privacy & data › Password. Every other browser and phone then signs in again.
- **Sign out everywhere else** ends every other session at once.
- **Wrong passwords**: after five in a row, sign-in pauses for 15 minutes, doubling up to a day. Each browser and each phone counts on its own. `./bin/nocheh dashboard --clear-pause` ends every pause.
- **Forgot it**: stop the dashboard, remove `admin/owner-lock.json` from its state folder, and create a new password on the next visit.

## Approvals

The assistant proposes; you decide. **Inbox › Waiting** shows the exact command, page
address, outside tool input or message, and where it was asked. Approve or deny there, on
the card in your private chat, or with `/actions`, `/approve ID` and `/deny ID` there.
Group messages cannot approve.

An approval can allow the same operation again in that chat, for a few uses and up to 30
days. Revoke it in **Inbox › Allowed actions**. An unclear result waits in Inbox until you
say whether it ran; nothing is repeated on its own.

Tool switches (**Commands**, **Web pages**, **Outside tools**) are set for every chat in
**Settings › Assistant**, and for one chat or topic on its page in **Chats**
([ADR-0233](adr/0233-data-tools-over-mcp.md)). A switched-off tool is refused.
**Sealed box for jobs**, on by default, lets jobs you approve run commands and Python in a
sealed box ([ADR-0205](adr/0205-owner-approved-jobs-work-in-a-sealed-box.md)).

## Machines

**Settings › Machines** keeps your own machines, such as a VM, that approved jobs can work
on over SSH ([ADR-0231](adr/0231-owner-approved-jobs-work-on-the-owners-machines-over-ssh.md)).

1. **Add machine**: a name, an address (use `host.docker.internal` for a VM on this computer, not `localhost`), a port and a login.
2. Press **Copy setup command** and run it on the machine as that login. It adds Nocheh's public key.
3. Press **Test**. The first good test trusts the machine's host key.

A machine job is asked for in your private chat or a project's group, and its one plan card
comes to your private chat. Stop ends only the programs the job started. **Machine control**
turns all machine work off at once. **System › Machine log** lists every command jobs ran.

## Schedules

Ask in your private chat, for example "every weekday at 8, send me a short brief".
Nocheh replies with the schedule's name, time and next run, with **Pause** and **Delete**.
Schedules run in your time zone (Settings › General). A run with nothing new sends nothing,
and a group's results wait for your yes
([ADR-0266](adr/0266-schedules-set-by-asking.md), [ADR-0290](adr/0290-nocheh-grants-schedule-changes-and-fires.md)).

The **Schedules** page lists every chat's schedules with Pause or Resume, Run now, Delete and
**Runs** (the last 50, with how each ended). A run more than 60 seconds late is recorded as
missed and not replayed. Hermes's own Cron page only reads.

## Memory

- **Assistant notes** shows one chat's Hermes notes. A label under each note says where it came from: green for your own words, blue for Nocheh's own work, amber for other people's words, files or outside reads ([ADR-0257](adr/0257-learned-memory-names-its-source.md)).
- **Original message** links under a note or fact open the messages it came from ([ADR-0261](adr/0261-recalled-facts-and-search-hits-name-their-source.md)).
- **Long-term memory** shows the engine in use, its budget, **Re-run or replace**, and **Facts it learned**, each with its source messages. **Clean up** has **Hide replaced facts** and **Hidden facts** with **Bring back**; **Facts** has **Hide unused facts**. Both hiding ways are off by default ([ADR-0298](adr/0298-retire-old-facts.md), [ADR-0299](adr/0299-hide-unused-facts.md)).
- Other people's private chats with Nocheh are never learned.

Your notes review takes only messages from you, from people allowed where they wrote, and
Nocheh's own learned messages. A message from anyone else is recorded as kept out. Long-term memory and learning still take it, so in System › Background work its Memory
notes step shows as Done, with the reason under it and under **Note** in its
details: "From someone not allowed there: kept out of your notes, still in group
memory", or "A reaction to someone not allowed there: kept out of your notes,
still in group memory".

## Messages

Open a message to see its read-only original beside its masked copy. You can edit the
masked wording; History restores an older revision as a new one. **Thread** shows what it
replies to, its topic and its replies; **Learned into memory** shows what long-term memory
learned from it.

**Hide from assistant** stops all future use and learning of a message. Nocheh's direct
replies to it come ticked, so they are hidden with it unless you untick them; **Undo hiding**
brings them back ([ADR-0329](adr/0329-hiding-a-message-hides-its-direct-replies.md)).

**Import** takes a Telegram Desktop JSON export, folder or ZIP. Review chats, counts and
missing files, then start; an import can stop and resume. A chat can be imported again at any
time: messages Nocheh already has are not kept twice. Imports send no replies, and
learning from them is off unless you tick **Let the assistant learn from this history**.
Details: [import-export.md](import-export.md).

## Backups and health

**System › Backups** makes a backup now, exports a portable archive, restores a backup into
a new inactive copy (it never overwrites the running one), and, once **Off-site copies** is
set up in Settings › Privacy & data, sends and tests an off-site copy. Restored Telegram and
credentials stay off. More: [deploy.md](deploy.md).

**System › Health** lists services, connections, storage and each problem.
**Mark as seen** on a failed or uncertain line stops those tasks counting until they fail again; their
records stay.
A **Memory labels** failure keeps its step, code and last time beside its count, never any content:
the `causes` and `failed_at` columns of `memory_problem_days` (control store) and `note_daily`
(Hermes's `usage.sqlite`). The logs name each one as `memory_step_failed` or `note_step_failed`.
**Background work** shows jobs (with Stop), workflow totals and history, with retry,
cancel and **Mark as seen**. **Scheduler console** opens the workflow engine's own read-only run history.
**Sent to apps** lists every send to a chat app, with a **Problems** filter
([Telegram › Send records](telegram.md#send-records)).

## Command line

Every page has a command-line twin. Secret values are asked for with a hidden prompt, never
as an argument.

```sh
# Settings and imports
./bin/nocheh config show
./bin/nocheh config set NOCHEH_GUARD_MODE on
./bin/nocheh config apply
./bin/nocheh import telegram /absolute/export/result.json
./bin/nocheh jobs list
./bin/nocheh jobs show JOB_ID

# Approvals
./bin/nocheh approvals list
./bin/nocheh approvals show ACTION_ID
./bin/nocheh approvals approve ACTION_ID --fingerprint DISPLAYED_FINGERPRINT
./bin/nocheh approvals deny ACTION_ID --fingerprint DISPLAYED_FINGERPRINT
./bin/nocheh approvals grant ACTION_ID --fingerprint DISPLAYED_FINGERPRINT --uses 3 --minutes 60
./bin/nocheh approvals revoke PERMISSION_ID
./bin/nocheh approvals status

# Memory
./bin/nocheh memory list
./bin/nocheh memory show --scope CHAT_ID
./bin/nocheh memory show --scope CHAT_OR_TOPIC --profile NATIVE_PROFILE_ID
./bin/nocheh memory show --scope CHAT_ID --session SESSION_ID --offset 50
./bin/nocheh memory preferences --scope CHAT_ID
./bin/nocheh memory spaces
./bin/nocheh memory policy --space=TOPIC_ID
./bin/nocheh memory policy --space=TOPIC_ID --set policy.json --revision REVISION
./bin/nocheh memory share --space=TOPIC_ID --file shared.txt --revision REVISION
./bin/nocheh memory revoke SHARE_ID --revision REVISION
./bin/nocheh memory preview --space=TOPIC_ID --query Juniper
./bin/nocheh memory recall Juniper
./bin/nocheh memory reviews
./bin/nocheh memory pause JOB_ID --revision REVISION
./bin/nocheh memory resume JOB_ID --revision REVISION
./bin/nocheh memory review EVENT_ID --approve
./bin/nocheh memory graph --scope CHAT_ID --output graph.json
./bin/nocheh memory graph --scope CHAT_ID --after EVENT_ID --output next-page.json

# Long-term memory (Honcho)
./bin/nocheh honcho doctor
./bin/nocheh honcho workspace list
./bin/nocheh honcho peer inspect PEER_ID -w WORKSPACE_ID
./bin/nocheh honcho conclusion list --observer PEER_ID -w WORKSPACE_ID
./bin/nocheh honcho session view SESSION_ID -w WORKSPACE_ID --page 2 --size 50

# Hermes runtime, preferences and schedules (read only, except policy writes)
./bin/nocheh runtime profiles
./bin/nocheh runtime status
./bin/nocheh runtime show --profile PROFILE
./bin/nocheh policy show --profile PROFILE
./bin/nocheh policy set agent.max_iterations 8
./bin/nocheh policy inherit agent.max_iterations --profile PROFILE
./bin/nocheh cron list --profile all
./bin/nocheh cron show JOB_ID --profile PROFILE
./bin/nocheh cron runs JOB_ID --profile PROFILE
```

Writes that take `--revision` refuse a stale revision: use the one the matching `show`,
`policy` or `reviews` command printed. A minimal memory policy file is `{"mode":"approved"}`.
