# Nocheh implementation status

<about>

This page holds current status, open items and next steps only. [SPECS.md](SPECS.md) defines
the product and [ADRs](docs/adr/README.md) explain decisions.

</about>

<current>

Nocheh is in development mode and not yet released. Everything below is built and merged on `main`.

- Parts: Hermes is the agent behind the agent socket ([ADR-0273](docs/adr/0273-the-brain-is-called-the-agent.md)); Honcho is long-term memory
  behind the memory socket; Nocheh's own `nocheh-telegram` service holds the bot; Inngest runs
  durable workflows; data tools reach the agent over Nocheh's MCP server.
- Chats: groups reply only when addressed and capture every message and file from everyone
  ([ADR-0264](docs/adr/0264-groups-are-read-whole-from-everyone.md)); held messages are all answered; reactions show progress. A message
  sent while the agent works waits and gets its own reply ([ADR-0321](docs/adr/0321-a-message-waits-for-the-running-turn.md)); each chat is its own queue, a member's private chat too ([ADR-0327](docs/adr/0327-each-chat-is-its-own-queue.md)); a group and its topics share one Hermes profile and queue, each topic with its own session ([ADR-0330](docs/adr/0330-one-hermes-profile-per-group.md)). A message Telegram says is gone when Nocheh
  replies, reacts or edits is hidden with Nocheh's reply, with Undo ([ADR-0319](docs/adr/0319-hide-a-message-telegram-says-is-gone.md)).
  Hiding a message in Messages hides Nocheh's direct replies to it too unless the owner unticks them, and Undo brings
  them back ([ADR-0329](docs/adr/0329-hiding-a-message-hides-its-direct-replies.md)). Voice notes, round videos and the
  speech in normal videos (up to an hour) are transcribed, live and imported
  ([ADR-0350](docs/adr/0350-the-speech-in-a-video-is-transcribed.md)). A Telegram to-do list's title and items are its
  text, ticked when done in a live list ([ADR-0354](docs/adr/0354-a-to-do-list-holds-its-title-and-items-as-text.md)), and so is
  what a message with headings, lists or tables says ([ADR-0514](docs/adr/0514-a-rich-message-holds-the-words-in-its-blocks-as-text.md)),
  also for who it addresses, a command or a link in it ([ADR-0515](docs/adr/0515-a-rich-messages-words-count-as-any-messages-own-words.md)).
- Members: owner-added members use their joined groups and their own private chat; in a group
  Nocheh answers from that group only; the mini app is English only (members steps 1 to 5,
  [ADR-0242](docs/adr/0242-private-chats-stay-out-of-group-sharing.md) to [ADR-0265](docs/adr/0265-member-mini-app.md)).
- Workspaces: several installs run side by side on one machine ([ADR-0245](docs/adr/0245-several-workspaces-on-one-machine.md)).
- Memory: fact sources and People pages ([ADR-0261](docs/adr/0261-recalled-facts-and-search-hits-name-their-source.md)); memory search stays on
  `text-embedding-3-small` until the owner picks another model ([ADR-0181](docs/adr/0181-memory-search-model-change-rebuilds-memory.md)); a group's recall, search and learning read
  through a memory wall that only holds its own chats ([ADR-0286](docs/adr/0286-memory-walls.md)); "Retire old facts" (Honcho dreams) is an owner setting, off by default, and keeps retired facts hidden with "Bring back" ([ADR-0298](docs/adr/0298-retire-old-facts.md)), and so is "Hide unused facts" after a set number of days ([ADR-0299](docs/adr/0299-hide-unused-facts.md)); each project ticks which of its groups share memory ([ADR-0287](docs/adr/0287-projects-tick-the-groups-that-share-memory.md)); a recall answers with what is ready by its deadline and names what memory did not answer in time ([ADR-0429](docs/adr/0429-a-memory-recall-answers-with-what-is-ready-by-its-deadline.md)), not yet seen on a live install; memory lookups may run on their own model, off by default, not yet tried on real questions ([ADR-0431](docs/adr/0431-memory-lookups-may-use-their-own-model.md)). Hermes's own notes
  carry through safety changes, minus what rests on a hidden message, and start fresh only after a change that takes
  something away from a chat ([ADR-0292](docs/adr/0292-chat-notes-carry-into-new-guard-epochs.md)).
- People: the name the owner sets in Memory › People is the person's name everywhere, and each
  person has a private note only the owner reads
  ([ADR-0274](docs/adr/0274-people-names-everywhere-and-private-notes.md)), also in the owner's speaker and reply lines
  stored before the rename ([ADR-0341](docs/adr/0341-others-read-people-by-their-people-name-also-in-stored-text.md)); members'
  old lines, typed words, tool results, notes and recalled memory still keep the names they were written with. Honcho 3.6.2 reads
  Nocheh's records by fixed reading instructions, and mentioned people keep no unread copies
  ([ADR-0275](docs/adr/0275-honcho-3-6-2-and-reading-instructions.md)); each message is learned once and names its sender,
  and learned notes stay out of Honcho ([ADR-0348](docs/adr/0348-each-message-is-learned-once-and-names-its-sender.md)); what memory reads back
  names people, not participant ids ([ADR-0355](docs/adr/0355-memory-reads-name-people-not-participant-ids.md)). An edit replaces only its own
  message in Honcho, 5 minutes after its last edit, with no pause
  ([ADR-0357](docs/adr/0357-an-edit-replaces-only-its-own-message-in-memory.md)). Memory thinking is priced as it
  runs and has an optional monthly dollar limit, off by default, in place of the request count
  ([ADR-0279](docs/adr/0279-memory-thinking-has-a-dollar-limit.md)).
- Assistant: a "what matters now" list and a morning brief through Hermes notes and its
  scheduler; a schedule approved once sends to the owner's private chat without a card.
  Members with "Personal assistant" on set their own schedules the same way in their private
  chat, up to the owner's cap, and each run reads only what that chat reads
  ([ADR-0277](docs/adr/0277-members-own-schedules.md)). A member's private chat reads, with no
  card, the Notion and GitHub of each project holding a group it reads
  ([ADR-0278](docs/adr/0278-member-private-chat-reads-project-connectors.md)). A member's new
  schedules run in their own time zone, set in the members' app or by asking
  ([ADR-0281](docs/adr/0281-members-own-time-zone.md)). The owner sets their one time zone in
  Settings › General or by asking, and every part follows it, daily backups included
  ([ADR-0312](docs/adr/0312-one-owner-time-zone-in-settings-general.md)). An open repeating task reminds at
  every repeat until it is done, with no extra task copies
  ([ADR-0322](docs/adr/0322-an-open-repeating-task-reminds-at-every-repeat.md)). The Schedules page reads when each schedule
  runs in words, shows its state, and filters by state, chat and name; a member's private chat there carries their
  People name.
- Connections: a service connects to a project (shared) or a person (private). Notion per
  project or owner ([ADR-0268](docs/adr/0268-notion-per-project-or-person.md)), GitHub per project with live read-only lookups
  ([ADR-0269](docs/adr/0269-github-per-project.md), [ADR-0270](docs/adr/0270-github-live-lookups.md)), a Connections page ([ADR-0271](docs/adr/0271-connections-page.md)), the owner's Gmail read
  only ([ADR-0272](docs/adr/0272-gmail-read-only.md)), Google Sheets for the owner or a project, with picked or all sheets
  and per-person rules for changes ([ADR-0332](docs/adr/0332-google-sheets-for-you-or-a-project.md)), picked from a list of
  the account's sheets ([ADR-0337](docs/adr/0337-pick-sheets-from-a-list.md)). Each Notion sign-in shows its workspace and the signed-in
  account's name and email, from Notion's notion-get-self tool.
- Approvals: cards with scopes once, here and always this site; approved answers return to the
  asking chat ([ADR-0212](docs/adr/0212-approved-operations-answer-in-the-chat-that-asked.md), [ADR-0214](docs/adr/0214-allow-a-site-or-command-in-one-chat.md), [ADR-0215](docs/adr/0215-an-allowed-operation-answers-in-the-same-turn.md)); only addresses no model built open without a
  card ([ADR-0263](docs/adr/0263-only-addresses-no-model-built-open-without-a-card.md)); "Do what I ask" runs a
  command with no card only from the owner's own typed words, with nothing outside in the message, the day's
  conversation or the turn's reads before it ([ADR-0293](docs/adr/0293-do-what-i-ask-runs-commands-only-from-the-owners-typed-words.md)); Inbox › History says why each action ran, and a card for a request made
  in another chat quotes who asked ([ADR-0294](docs/adr/0294-show-why-each-action-is-allowed.md)). A message the person asked to see first
  waits for its card in every freedom mode ([ADR-0340](docs/adr/0340-a-message-shown-first-waits-for-its-card.md)). A new schedule's notice shows its
  instruction, and one set by a reply that read outside content is saved paused until Start.
- Security: the 2026-11 security review's fixes parts 1 to 5 are merged; machine jobs read only their
  card's chat, period and named Notion pages ([ADR-0283](docs/adr/0283-machine-jobs-read-only-their-card.md)), and
  watch start-up files and admin rights ([ADR-0284](docs/adr/0284-machine-jobs-watch-start-up-files-and-admin.md)); files are
  parsed by a separate reader with no network and no key ([ADR-0285](docs/adr/0285-files-are-parsed-by-a-separate-reader.md)).
  Per-person keys, step 1: the dashboard chat page is off and Hermes reads passes without the
  master key ([ADR-0289](docs/adr/0289-chat-page-off-and-hermes-reads-passes-without-the-master-key.md)); Nocheh
  grants every schedule change and fire, and Hermes's Cron page is read-only
  ([ADR-0290](docs/adr/0290-nocheh-grants-schedule-changes-and-fires.md)); an agent login replaces the master key in
  Hermes, which reaches only its own routes, and `rotate-keys` renews the master key, the agent login and Hermes's session token
  ([ADR-0295](docs/adr/0295-agent-login-replaces-the-master-key-in-hermes.md)). Step 1, part B: every pass is a one-time key for one
  reply or run, naming its person and the agent plugged in now, written as a row and closed once the reply is delivered or
  the run ends; each kind of key reaches only its own routes, review and filter keys no data tool, and Hermes keeps no pass on
  disk ([ADR-0305](docs/adr/0305-one-time-keys-per-reply.md)). Part C: machine runs search and are offered only their
  card's chat and tools, each key's use is counted and logged with its person, and a
  paused member's keys close ([ADR-0306](docs/adr/0306-close-key-read-gaps-and-log-key-use.md)); the dashboard's Keys page
  lists each person's keys, and "Stop everything now" ends everything under way and gives the agent a new login
  ([ADR-0307](docs/adr/0307-keys-list-and-stop-everything-now.md)). Next: app keys (step 2). A group's
  tools permission runs only what carries no data, within ten reads a message; the rest asks
  ([ADR-0291](docs/adr/0291-group-tools-run-only-what-carries-no-data.md)).
- Dashboard: compact tables and sub-tabs on every page (table-first plan, steps 1 to 5);
  Connections, Members and Sent to apps pages; a Cmd+K search for pages, settings and the owner's data; one shared
  on/off card, switch first and settings inside, for Notion, off-site copies, automatic backups, machines, Telegram and
  hiding replaced facts.
- Dashboard: every page, the owner's mini app and the members' app are built from shadcn/ui parts in one neutral look;
  the menu has three groups, and Projects is a page of its own
  ([ADR-0466](docs/adr/0466-the-whole-dashboard-is-built-from-shadcn-ui-parts.md)). Projects, groups and topics show as
  a tree in the menu and on every page that lists them, a name opens the thing itself, and each page was put in order
  again ([ADR-0523](docs/adr/0523-things-inside-each-other-show-as-a-tree.md)); checked in the preview, not yet on a
  live install or in a real Telegram app. A task is dragged to its place in its list, and each list has one order on
  every page, in the members' app and in the pinned list
  ([ADR-0525](docs/adr/0525-a-list-has-one-order-changed-by-dragging.md)); not yet tried in a real Telegram app.
- An opened task shows the messages it comes from as a chat, on the dashboard, in the mini app and in the members' app
  ([ADR-0524](docs/adr/0524-an-opened-task-shows-its-messages-as-a-chat.md)); checked in the preview, not yet on a live
  install or in a real Telegram app.
- What a task says is copied out of its messages, and its title is made of these words alone, in a call of its own whose
  answer code checks; Nocheh writes no notes any more. Open tasks from before get theirs in one run that the owner asks for
  ([ADR-0530](docs/adr/0530-a-task-says-what-its-messages-say.md)). Not on a live install: a first run with a real model did
  not hold, and the call for titles was built anew after it.
- Mini app: light by default with a Look choice; opens on a Tasks page made for a phone (one list picker, a
  List / Board switch, number tiles, short rows with a tick, an add sheet that needs only a title, a full-page task); Health, archive and trash and signing out are
  under More ([ADR-0391](docs/adr/0391-the-mini-apps-tasks-page-is-made-for-a-phone.md)). The members' app opens on
  one numbered to-do list with a menu, adds many to-dos at once, and lets members with write access reorder the list
  and hand a task's turn ([ADR-0452](docs/adr/0452-the-members-app-is-one-to-do-list.md)), built from shadcn/ui parts
  ([ADR-0454](docs/adr/0454-the-members-app-is-built-from-shadcn-ui-parts.md)); checked in the preview, not yet on a
  live install or in a real Telegram app. `/todo` adds a pasted list as tasks and `/list` shows the list, each
  with an "Open list" button, and groups' command menu lists them
  ([ADR-0453](docs/adr/0453-a-group-adds-to-dos-and-opens-its-list-by-command.md)); not yet sent in a live group.
- Operations: daily backups, export and import, an encrypted off-site copy (off until the owner
  turns it on), problem notices in the owner's private chat, and a Usage page. Failed and uncertain
  background tasks can be marked as seen on Health and Background work, so they stop counting
  ([ADR-0388](docs/adr/0388-the-owner-marks-a-failed-task-as-seen.md)). Old work history is removed in small steps, so a
  heavy import day no longer stops the daily clean-up; command-line backups are kept to the same number as automatic
  ones; Health › Storage shows the free disk and what uses it ([ADR-0478](docs/adr/0478-old-work-history-goes-by-rows-and-command-line-backups-are-kept-to-a-number.md)).
- Tasks: a change can be undone and an earlier version restored from a task's history, in the dashboard and the
  members' app ([ADR-0390](docs/adr/0390-a-task-change-can-be-undone.md)). It is the first step of a status tracker for a
  workspace's groups. A project can have its own stages ([ADR-0392](docs/adr/0392-a-project-can-have-its-own-stages.md)).
  A task can track its topic, and the dashboard's Tasks page lists the tracked topics with their stage, who they wait
  on and their priority ([ADR-0393](docs/adr/0393-a-task-tracks-its-topic.md)); the members' app reads and writes the
  same tasks. The members' app has a Board page for them, and the owner's mini app marks them in its task list. A tracked topic's stage shows at the end of its Telegram topic name,
  with no message ([ADR-0394](docs/adr/0394-a-tracked-topics-stage-shows-in-its-name.md)); not yet checked on a live
  group. Tasks follow what the groups say ([ADR-0395](docs/adr/0395-tasks-follow-what-the-groups-say.md)): the reader,
  its switch in Settings › Tasks, on by default, and the Tasks › Updates tab are built. `tools/acceptance/task_read_eval.py`
  asks a real model about synthetic group messages and counts wrong and missed changes: it found none of either in
  66 reads. It reads a Telegram to-do list as one task per item, moved by ticks, unticks and edits
  ([ADR-0406](docs/adr/0406-a-to-do-list-in-a-group-is-read-as-tasks.md)); with the list cases the check found no wrong
  or missed change in 93 reads. Not yet measured on a live group's messages. A project's quiet open tasks wait in a backlog, which the pinned list, `/status`, the open lists and the boards only count ([ADR-0410](docs/adr/0410-quiet-tasks-wait-in-a-backlog.md)); talk about a task brings it back, a read finds a project's older tasks by title, catches asks between people, reads an agreeing reaction as a yes and sets a due day ([ADR-0411](docs/adr/0411-a-read-finds-older-tasks-and-asks-between-people.md)); the real-model check with the new cases is not yet run. Each project group's workflow note, learned from its own messages and read with each message, is built ([ADR-0413](docs/adr/0413-each-group-has-a-learned-workflow-note.md)) and learned on a live install; the real-model eval checks its instruction with made-up cases since ADR-0445. A history scan that fills a project's backlog from its past messages, started from the owner's private chat and approved on a card, is built ([ADR-0414](docs/adr/0414-a-history-scan-fills-the-backlog.md)); its instruction needs a real-model sample on real messages, with its cost, before it runs on a company install. Only the newest suggested change per task waits, and reported work with no task becomes one ([ADR-0415](docs/adr/0415-one-waiting-change-per-task-and-reported-work.md)); each waiting change comes to the owner's private chat with Apply and Dismiss ([ADR-0416](docs/adr/0416-unsure-task-changes-come-to-the-owners-private-chat.md)), one message per task that a newer change edits in place, showing each field from what to what ([ADR-0426](docs/adr/0426-one-message-per-task-shows-from-what-to-what.md)); the owner can choose one language for the titles auto update writes, and the phone lines show every detail and the priority in words ([ADR-0427](docs/adr/0427-task-titles-in-a-chosen-language-and-full-phone-lines.md)); a read sees the new tasks waiting for the owner, so the same work is not added twice ([ADR-0428](docs/adr/0428-a-read-sees-the-new-tasks-waiting-for-the-owner.md)); an answered question hands a waiting task back ([ADR-0432](docs/adr/0432-an-answered-question-ends-a-wait.md)). Auto update now asks nobody: a guess is left out, no message goes to the owner's private chat, and each change's history entry shows the message it read and its reason ([ADR-0433](docs/adr/0433-auto-update-asks-nobody-and-history-says-why.md)); not yet seen on a live install. The owner removes the messages it sent before for good, also those already deleted in Telegram ([ADR-0434](docs/adr/0434-old-task-update-cards-are-removed-for-good.md), [ADR-0442](docs/adr/0442-card-removal-takes-cards-deleted-in-telegram.md)). The reader reads every message against what each task's work is; a list item may name the listed task that covers it; the reader's and the scan's instructions are general judgement with no rule for one case ([ADR-0435](docs/adr/0435-the-reader-reads-like-a-teammate.md)); a first wording failed the real-model eval (13 wrong changes in 198 reads: unsure in plain cases, ticks sent to review with no note asking for it); the reworded instruction passed it with no wrong change. A decision on a task's work, such as holding it back from a release, is part of what its work is ([ADR-0443](docs/adr/0443-a-decision-on-a-tasks-work-goes-into-its-notes.md)); its eval passed with no wrong change. A workflow note learned again keeps what it already says, such as a review order the owner wrote, unless the messages contradict it ([ADR-0445](docs/adr/0445-a-workflow-note-learned-again-keeps-what-it-was-told.md)); its eval passed 39 of 40 made-up rounds with no wrong note; not yet live. An edit that leaves a message as it was is no longer read as a new message ([ADR-0436](docs/adr/0436-an-edit-that-changes-nothing-is-not-read-again.md)); live since 2026-12-20, not yet seen on a real edit. A read is shown the chat before its message, the last week and at least its last 30 messages, each with when it was sent, and the owner can try a read again with another amount of chat ([ADR-0438](docs/adr/0438-a-read-sees-the-chat-before-its-message.md)); the eval chose a week (no wrong change in three rounds, against two or three a round with the old window), and a replay of real messages on the company install still measures its cost and time. That chat holds every message the group may read ([ADR-0441](docs/adr/0441-a-reads-chat-holds-what-its-group-may-read.md)); the imported history only since ADR-0447, which also has the workflow note, the history scan and a rebuild's count read it, leaving out Nocheh's own exported messages ([ADR-0447](docs/adr/0447-the-task-tracker-reads-a-groups-imported-history.md)); not yet live. A project's list can be rebuilt from its groups' messages on the owner API: a count first, then every task but a topic's to the trash with Undo, a scan of the messages no read holds while reads wait, and every read again in message order ([ADR-0437](docs/adr/0437-the-owner-rebuilds-a-projects-list-from-its-messages.md)), for the whole project or one of its groups ([ADR-0448](docs/adr/0448-a-rebuild-can-redo-one-group.md)); not yet run on a live install. A group's pinned status message is built, off until the owner turns it on for a group ([ADR-0396](docs/adr/0396-a-group-keeps-one-pinned-status-message.md)); not yet checked on a live group. Its "Open board" button comes with the message and needs the bot's main Mini App set in BotFather ([ADR-0398](docs/adr/0398-a-status-message-can-open-the-board.md)); one switch per group pins the list, and the button opens a Board that also shows a project without tracked topics ([ADR-0402](docs/adr/0402-one-switch-pins-a-groups-task-list.md)); not yet checked on a live group after that change. Auto update reads every active member's messages whatever their talk switches, a group with no task of its own is shown its project's open tasks, a reply to the pinned list gets no fixed refusal, an unpinned list is pinned later by itself, and the owner's phone page passes a member on to the members' app ([ADR-0403](docs/adr/0403-the-tracker-reads-every-member.md)); not yet checked on a live group. The members' app opens from any chat, so the "Open" button beside the bot in Telegram Desktop's chat list works whichever chat is open ([ADR-0430](docs/adr/0430-the-members-app-opens-from-any-chat.md)); not yet tried on a live install. The pinned list is a Telegram rich message grouped by whose turn it is, with a high priority first, links that show their own address and the last 7 days' finished tasks folded, while `/status` keeps the plain list by stage ([ADR-0409](docs/adr/0409-a-task-list-reads-as-a-plain-formatted-list.md), [ADR-0449](docs/adr/0449-a-groups-pinned-list-is-a-rich-message-by-whose-turn.md)); not yet seen in a real Telegram app: how apps render it, whether Telegram edits a plain list into it, and whether an edit that adds a mention notifies the person are not known. A project's task reads and history scans see the pull requests of its linked GitHub repositories as they stood when each message was sent, read every 5 minutes with a key that reads only pull requests ([ADR-0450](docs/adr/0450-task-reads-see-a-projects-pull-requests.md)); with the reader's instructions unchanged, its 12 made-up cases passed 60 of 60 real-model rounds with no wrong change; nothing is yet read from GitHub itself or seen on a live install. A push to a project's GitLab and each change of a merge or pull request start a read of their own by each of the project's groups, with that group's chat, and neither the instruction (`tasks.code`) nor the code ties an event to a stage ([ADR-0458](docs/adr/0458-a-push-or-a-pull-request-is-read-with-each-groups-chat.md)); the owner can write once how a project works, on the project's page ([ADR-0459](docs/adr/0459-the-owner-says-how-a-project-works.md)); the made-up `code_*`, `project_text*` and `short_text*` cases of `tools/acceptance/task_read_eval.py` must pass with the real model, with no wrong change, before it reaches a live install; no real push or pull request has been read this way. A read's chat, a history scan's windows and the workflow note hold the reactions on their messages, live and from an export, each when it was put ([ADR-0460](docs/adr/0460-a-read-sees-the-reactions-on-a-groups-messages.md)); its made-up `reaction_*` cases must pass too before a live list is built again from its history. A reply comes with the message it answers, and each change of a history scan is kept with the message that shows it ([ADR-0465](docs/adr/0465-a-reply-shows-what-it-answers-and-a-change-its-message.md)); its made-up `reply_*` cases must pass as well. A change counts when two answers to the same question make it, in a read and in a scan ([ADR-0467](docs/adr/0467-a-change-counts-when-two-answers-make-it.md)); the check asks the same way and counts the first answers alone beside it. Each task tells a read since when it stands as it does, so that a report posted days late moves nothing back ([ADR-0468](docs/adr/0468-a-task-says-since-when-it-stands-as-it-does.md)); its made-up `late_*`, `log_*`, `read_after_newer*` and `scan_late_*` cases must pass before a live install gets it. A chat can be exported and imported again: a message Nocheh has is kept once, and the reactions the export lists are taken over, each read on its own in a rebuild ([ADR-0464](docs/adr/0464-a-message-is-kept-once-however-often-its-chat-is-exported.md)); checked with made-up exports only. `/status` and `/track` answer in a project's group without the agent ([ADR-0399](docs/adr/0399-two-commands-for-a-groups-tasks.md)); not yet sent in a live group. A task names its branches, and a project's GitLab webhook reports each branch's last push and merge request ([ADR-0400](docs/adr/0400-a-task-shows-its-branches-from-gitlab.md)); not yet called by a live GitLab project. A task's group can be told about its branches' merge requests and pushes, off until the owner turns each on for a project ([ADR-0401](docs/adr/0401-a-tasks-group-hears-about-its-branches.md)); not yet posted in a live group. Settings › Features lists the parts an install uses and chooses the pages of the menu ([ADR-0397](docs/adr/0397-the-owner-chooses-the-pages-of-the-menu.md)); the assistant's own notes and background jobs as a whole have no off switch yet. </current>

<open>

Owner steps:
- Gmail setup is paused by the owner; offer it again later.
- One live check with a real member.
- Machine jobs: the owner's own Stop test on the connected VM.

Checks and follow-ups:
- Secrets without an outside model ([ADR-0517](docs/adr/0517-a-local-finder-reads-beside-the-secret-check.md)): step 1 is built, `nocheh-finder` reads each checked text beside the outside model's check and keeps daily counts in Hermes's `finder/side-by-side.json`. Next: after a few days of real traffic, read that file (found by both, by one only, time per character) on each install. Placeholders and the sealed vault in place of `***` are built ([ADR-0518](docs/adr/0518-a-secret-is-hidden-behind-a-placeholder.md)); after the update, check that `secret_vault` gains rows and new guarded copies show placeholders. The real value put back in Nocheh's tools (browser page reads included) and machine commands, only where the owner approved, is built ([ADR-0519](docs/adr/0519-a-placeholder-gets-its-value-only-where-the-owner-approved.md)). `#credential` messages save their value in the vault for their chat, still never archived or shown to a model, and left in Telegram ([ADR-0520](docs/adr/0520-a-credential-message-saves-its-secret.md)). `NOCHEH_FINDER=on` makes the finder the secret check and keeps secrets out of file summaries ([ADR-0521](docs/adr/0521-the-local-finder-becomes-the-secret-check.md)); turn it on per install after reading its counts and speed there. Keys › Saved secrets lists the vault and each secret's sites and tools ([ADR-0526](docs/adr/0526-a-secret-is-used-only-on-the-sites-and-tools-it-lists.md)). Old guarded copies get placeholders in one batch with `./bin/nocheh archive placeholders --commit CODE` ([ADR-0527](docs/adr/0527-old-copies-get-placeholders-in-one-batch.md)); next: run it on each install after its update and a backup, and read the count again ([ADR-0522](docs/adr/0522-old-copies-are-counted-before-they-get-placeholders.md)); then the specs that describe the outside model's answers retired. Voice notes and pictures still reach their outside models whole.
- Daily clean-up of old work history ([ADR-0478](docs/adr/0478-old-work-history-goes-by-rows-and-command-line-backups-are-kept-to-a-number.md)): untried on an install's own data. After the first pass that removes something, check that the database's log says `workflow_history_retention` with `pruned` and its counts, not `unavailable` with a code.
- Off the record ([ADR-0404](docs/adr/0404-a-message-marked-otr-is-never-kept.md), [ADR-0405](docs/adr/0405-an-old-message-marked-otr-is-removed-for-good.md), [ADR-0455](docs/adr/0455-the-owner-chooses-the-off-the-record-hashtags.md), [ADR-0456](docs/adr/0456-a-removal-reaches-every-copy-of-a-message.md), [ADR-0457](docs/adr/0457-older-messages-with-a-hashtag-are-removed-once.md)): new messages with `#OTR`, `#OFR`, `#credential` or another hashtag of the owner's list are never kept; an old one marked by an edit or a reply of only the hashtag is hidden, then removed for good two minutes later, with every copy. Next: after the update, count older marked messages with `./bin/nocheh archive remove-off-record` and remove them once the owner confirms the number, and the same for messages a list names (`--messages FILE`, [ADR-0469](docs/adr/0469-a-list-of-messages-is-removed-and-stays-out.md)); the WhatsApp door. A reply of nothing but the hashtag marks the message it answers when it comes from the owner, an active member (owner, 12-17) or that message's sender. Backups taken before the removal keep it until they expire.
- WhatsApp ([ADR-0331](docs/adr/0331-a-private-chat-has-a-door-in-each-chat-app.md), [ADR-0333](docs/adr/0333-the-whatsapp-front-door-is-a-linked-device.md)): step 1 (the core accepts any chat app) and step 2 (the WhatsApp front door, a linked device on a spare number, and the owner's WhatsApp door) are built. Next: step 3, linking accounts by code; step 4, approval cards as numbered replies; step 5, a fake WhatsApp tester, then a live test with the spare phone. Still open: one install per linked number is not checked across workspaces.
- Retire old facts ([ADR-0298](docs/adr/0298-retire-old-facts.md)): untried live. Once the owner turns it on, check the first dreams' cost on Usage, that the learning queue keeps up, and that a retired fact shows under Hidden facts and comes back.
- Hide unused facts ([ADR-0299](docs/adr/0299-hide-unused-facts.md)): untried live. Use is tracked from the first start with it, so the rule hides nothing for its first set number of days. Once it runs, check the "Last check" count and that the facts it hid show under Hidden facts.
- Security fixes part 2 ([ADR-0251](docs/adr/0251-fixes-that-lose-nothing.md)): about a week after install, check `./bin/nocheh diagnose`
  for `hermes_page_script_reports` (none) and a passing tester run, then switch the Hermes page
  script policy from Report-Only to enforced in one commit. Later: one shared name cleaner for
  cards, forwards and recall labels, and a notice when an off-site restore check fails.
- "Do what I ask" asks first after outside content ([ADR-0293](docs/adr/0293-do-what-i-ask-runs-commands-only-from-the-owners-typed-words.md)):
  one live check on the owner's install with the setting on: a typed command runs, and the same command after a
  forward in that day's conversation shows its card with the reason line.
- One notes review per window ([ADR-0373](docs/adr/0373-a-window-of-messages-gets-one-notes-review.md),
  [ADR-0375](docs/adr/0375-a-review-covers-others-only-once-every-fragment-ran.md)): once live on
  the company install, read only: the next album or burst of replies queues one set of reviews, and copies queued
  before the update close as superseded without a model run once one of them has run whole.
- The owner's other names are the owner ([ADR-0389](docs/adr/0389-the-owners-other-names-are-the-owner.md)): once
  live on the company install, read only: a group reply that speaks of the owner uses one name, never the People name
  and a nickname as two people.
- A quiet epoch waits for a running notes review ([ADR-0387](docs/adr/0387-a-quiet-epoch-waits-for-a-running-notes-review.md)):
  once live on the company install, read only: notes reviews of edited messages end done, not uncertain, and Fact
  retirements and reactions still publish within minutes.
- A copied note keeps what its source note rested on ([ADR-0424](docs/adr/0424-a-copied-note-keeps-what-its-source-note-rested-on.md)):
  run the Facts-off real-model check again; `retired_fact` and `retired_fact_fresh` must pass. Notes written before
  the change keep only what was recorded then, and notes whose ids the secret check masked cite nothing: on an install
  with such notes, list them read only and ask the owner before removing any.
- Memory pause after an owner change ([ADR-0342](docs/adr/0342-a-correction-sweep-queues-only-projections-that-can-be-written.md)):
  measure the pause again on the owner's install after a few hides. Still slowing it: the memory review's full re-check
  during the pause, and a long chat's old copy waiting behind its new copy before Honcho removes it.
- Each message learned once ([ADR-0348](docs/adr/0348-each-message-is-learned-once-and-names-its-sender.md)): on an
  install that learned before it, only "Replace long-term memory" removes the earlier duplicate and `evidence_…` facts
  ("Re-learn chats" writes the same earlier records again); then check that one group message gives one set of facts.
  Honcho still stores `person_…` in fact text; Memory › Facts and the agent's memory should read names instead
  ([ADR-0355](docs/adr/0355-memory-reads-name-people-not-participant-ids.md)): check once on the owner's install, read only. Imported people are
  named by Telegram ([ADR-0351](docs/adr/0351-imported-people-are-named-by-telegram.md)): on the first big import, check
  that People lists them by name and that Telegram's flood control did not stall learning for long.
- Live step line with Stop in private chats ([ADR-0343](docs/adr/0343-a-private-chat-shows-the-agents-step-with-a-stop-button.md)):
  one live check on the owner's install: a reply that searches shows its step line, the answer replaces it, and Stop on
  another one ends it with no answer. The fake Telegram covers the draft's shape only.
- The speech in a video ([ADR-0350](docs/adr/0350-the-speech-in-a-video-is-transcribed.md)): one check on the
  development install with a real transcription key: a short talking video gets its transcript before the reply, and
  a video with no sound gets the "no speech" status at no cost.
- To-do lists ([ADR-0354](docs/adr/0354-a-to-do-list-holds-its-title-and-items-as-text.md)): one check on the
  development install with a real group list: the list, and its edit after a tick, show their items in Messages and
  search finds an item; a real Telegram Desktop export with a list imports its title and items.
- Messages with headings, lists or tables ([ADR-0514](docs/adr/0514-a-rich-message-holds-the-words-in-its-blocks-as-text.md)): one check
  on the development install with a real one: Messages shows its words, with a tick set later by an edit, an export of the
  chat brings the same words, and in a group one that names Nocheh by its @username gets an answer.
- An edit replaces only its own message ([ADR-0357](docs/adr/0357-an-edit-replaces-only-its-own-message-in-memory.md)): on the
  development install with real Honcho, edit an old group message twice within a minute and tick a to-do list item:
  one forget per earlier text, no session deleted, no memory pause, and the chat's other facts stay.
- Repeats add no new fact or claim ([ADR-0358](docs/adr/0358-a-repeated-message-adds-no-new-fact-or-claim.md)): one
  check on the development install with a real model: the same rule posted three times in a group gives one Fact and
  one People claim, and a later message that changes the rule still shows as a change. Paraphrased claims rest on the
  model following the prompt.
- An edit replaces its message's own Facts ([ADR-0363](docs/adr/0363-an-edit-replaces-its-message-s-own-facts.md)): on
  the development install with a real model, edit an old group message that gave a Fact: one Fact for it afterwards,
  the earlier one shown as retired.
- An edit that changes nothing leaves memory alone ([ADR-0365](docs/adr/0365-an-edit-that-changes-nothing-leaves-memory-alone.md)):
  on the company install, the next unchanged edit shows no receipt retired and no new learning job.
- Learning sees saved guesses ([ADR-0366](docs/adr/0366-learning-sees-saved-guesses-and-never-writes-over-an-unseen-claim.md)):
  one check on the development install with a real model: two related messages in a row give one guessed Fact, revised;
  learning backlog in a busy group drains.
- Learning makes one cached call ([ADR-0380](docs/adr/0380-learning-gets-memory-notes-then-makes-one-cached-call.md)):
  before merge, compare about 40 real messages' saved learning results with the new call's results on the owner's
  machine (ship only if at least as good). After the update, check on the company install that learning results show
  `method: single_call`, that the meter's memory rows show cache reads, and that learning input per message falls.
- Learning checks what it took before saving ([ADR-0418](docs/adr/0418-learning-checks-what-it-took-before-saving.md)):
  after the update, check on the company install that learning results show `check` with items and drops, read the dropped
  items and their reasons for wrongly dropped useful ones, and compare the cost per message with before.
- An import takes messages as fast as they are prepared ([ADR-0444](docs/adr/0444-an-import-takes-messages-as-fast-as-they-are-prepared.md)):
  during the next big import on the company install, read only: the engine's spans a minute and the database's growth
  fall against the 2026-12-20 import, about 100 of its messages wait to be prepared, and preparation keeps its speed.
- A message is kept once ([ADR-0464](docs/adr/0464-a-message-is-kept-once-however-often-its-chat-is-exported.md)): on the company
  install's two imports of 2026-12-23 all messages it had counted as already kept but nine, which Telegram dates a second apart
  for two members ([ADR-0470](docs/adr/0470-an-exported-message-is-found-a-few-seconds-apart.md); on both exports the new
  matching finds them all). Next, read only: the next export of that group stores none twice, and a rebuild's count names the
  reactions it reads.
- An export gives a topic its place and its name ([ADR-0509](docs/adr/0509-an-export-gives-a-topic-its-place-and-its-name.md)):
  during the company install's first import of a group with topics, read only: each topic that its messages name has an entry
  with a name, and the rebuild after it is shown as many messages as it counted.
- Old news moves no task back ([ADR-0468](docs/adr/0468-a-task-says-since-when-it-stands-as-it-does.md),
  [ADR-0508](docs/adr/0508-a-task-says-why-it-stands-as-it-does.md)), and a no to a decision changes what is known of a task's
  work ([ADR-0471](docs/adr/0471-a-no-to-a-decision-changes-a-tasks-notes.md)): once live on the company install, read only:
  reports posted days late leave alone the stage of a task that went on since, a disputed decision shows among the words of its
  task, and no new reason calls its task by a short name such as "t31". The same for what is left out as `task_moved_on`, from a message that was read after a newer one
  ([ADR-0501](docs/adr/0501-an-older-message-moves-no-task-that-went-on-since.md)): it was old news.
- Work that people already use is finished ([ADR-0499](docs/adr/0499-work-that-people-already-use-is-finished.md)): once live on
  the company install, read only: news that work is live or went out finishes its task, and work that is posted, or put up to be
  tested, still goes to its review.
- Less new work is left out ([ADR-0503](docs/adr/0503-one-message-may-add-up-to-five-tasks.md),
  [ADR-0504](docs/adr/0504-an-answer-that-only-guesses-is-asked-for-again.md),
  [ADR-0507](docs/adr/0507-an-ask-needs-no-name-to-be-work.md)): once live on the company install, read only: a request becomes a
  task also when it names nobody, an idea or a wish does not, a message with several requests gives a task for each, and at most a
  quarter of the reads take one or two model calls more than before.
- Finished work stays finished ([ADR-0505](docs/adr/0505-finished-work-opens-again-only-when-no-answer-doubts-it.md),
  [ADR-0506](docs/adr/0506-an-edited-message-shows-what-the-edit-brought.md)): once live on the company install, read only: a
  question about finished work, a word of praise for it, or a corrected word in its old request leaves it finished, and work in
  which something is wrong or missing is open again.
- A task shows its chat ([ADR-0524](docs/adr/0524-an-opened-task-shows-its-messages-as-a-chat.md)): once live on the company
  install, in Telegram on a phone: open a task from a group with topics, one from a group without, and one that comes from an
  import; its pictures open, a voice message plays on the first tap, and "Open in Telegram" leads to the message. A member who is
  in one of the project's groups only sees no message of the others.
- A task says what its messages say ([ADR-0530](docs/adr/0530-a-task-says-what-its-messages-say.md)): before a live install gets
  it, run `tools/acceptance/task_read_eval.py` with a real model (`--titles English` where the titles are in English) and read
  every title it kept against the words beside it. Then, on the install: `POST /v1/tasks/words` for the open tasks from before,
  which counts first and does three tasks a request; read the new titles against their chats; and if they are worse than the old
  ones, `POST /v1/tasks/words/undo` takes the whole run back.
- A rebuild dates work by its messages ([ADR-0472](docs/adr/0472-work-is-dated-by-its-messages-and-stays-known.md)) and reads only
  the last week one by one ([ADR-0473](docs/adr/0473-a-rebuild-reads-only-the-last-week-one-by-one.md)). Its scan counts what three
  of five answers make ([ADR-0476](docs/adr/0476-a-history-scan-counts-what-three-of-five-answers-make.md)), new work also when two
  add it ([ADR-0479](docs/adr/0479-two-answers-are-enough-for-new-work-in-a-history-scan.md)), and shows each window the talk
  before it ([ADR-0477](docs/adr/0477-a-window-of-past-messages-shows-the-talk-before-it.md)). With the first rebuild on
  the company install, which the owner approved, note how long it takes and how many model calls: more than five for each window
  mean that some were asked again in halves ([ADR-0486](docs/adr/0486-a-window-that-fails-is-asked-again-in-halves.md)). Where
  the last week holds hundreds of reads, count with fewer `days` as well before it starts
  ([ADR-0510](docs/adr/0510-a-rebuild-may-read-fewer-days-one-by-one.md)). The
  group's pinned list stays as it is until the scan is over
  ([ADR-0489](docs/adr/0489-a-groups-pinned-list-stays-while-a-rebuild-scans.md)). Then check the new list against the chat: what
  stands as finished this week, open tasks whose message has a tick, and tasks for the same work, above all where the list held
  more than 300 tasks before [ADR-0491](docs/adr/0491-a-long-list-shows-the-work-touched-last.md) was live. Then have each open
  task looked at once more ([ADR-0498](docs/adr/0498-a-scan-looks-once-more-at-each-open-task.md)): count first, with
  [ADR-0494](docs/adr/0494-a-picture-is-read-with-the-words-it-was-sent-with.md) and
  [ADR-0495](docs/adr/0495-a-picture-is-shown-by-what-it-shows-first.md) live, since many ticks stand on a picture (the scan
  itself shows them with the words beside them since [ADR-0513](docs/adr/0513-a-scan-reads-a-picture-with-the-words-it-was-sent-with.md)). Check the
  tasks that it finishes, in a group with topics also that their ends stand in the topic of the work
  ([ADR-0511](docs/adr/0511-a-look-shows-the-talk-of-a-tasks-own-topic.md)), and whether an end that the look missed was shown
  to it ([ADR-0516](docs/adr/0516-a-look-reads-sixty-messages-on-in-a-topic.md)). A list that was looked at before
  [ADR-0500](docs/adr/0500-a-look-shows-what-was-said-since-a-tasks-stage-was-set.md) was live needs a second look at the tasks
  that still matter (`days`): work that people talked on about after its end stayed open. Last, close the open tasks that nobody
  mentioned for 60 days ([ADR-0497](docs/adr/0497-the-owner-closes-old-open-work-at-once.md)): count first, and only now, since a
  closed task is not looked at again. After a rebuild of one group, look also at the tasks of the project's other groups that its
  messages changed. What the owner closed there for silence it never sees
  ([ADR-0512](docs/adr/0512-a-scan-leaves-out-what-another-group-fell-silent-about.md)).
- Messages wait while no model answers ([ADR-0483](docs/adr/0483-a-message-waits-while-no-model-answers.md)): after the next
  time a provider refuses its calls, read only: no read of those hours is `failed` or `not_ready`, and all of them end within a
  few hours after a model answers again. Every provider is offered the schema of an answer
  ([ADR-0487](docs/adr/0487-every-provider-is-offered-the-answers-schema.md)): before a rebuild over one that was not tried yet,
  run `tools/acceptance/task_read_eval.py` against it once. The secret check asks with its schema too
  ([ADR-0493](docs/adr/0493-a-secret-check-gets-a-usable-answer-from-every-provider.md)): after the update with it, read only: a
  day's `secret_check_unusable` lines in the agent's log, by kind. More than a few that name a value which is not in the text
  mean another look at what the model returns, with `tools/acceptance/detector_eval.py`.
- Work waits while the provider account is out of credit
  ([ADR-0485](docs/adr/0485-work-waits-while-the-provider-account-is-out-of-credit.md)): after the next time the account runs
  out, read only: Health says so in those words, and no learning task, notes review, image or voice note of those hours is
  failed. A provider that shows as "HTTP 400" instead says it in words the rule lacks: the memory gateway's log holds
  their start (`honcho_upstream_rejected`); add a made-up answer like it to `test/fixtures/out-of-credit.json`.
- Files of every type ([ADR-0420](docs/adr/0420-files-of-every-type-are-read-and-long-ones-in-parts.md)): after the
  update, read only: an import's estimate counts audio and video sent as files.
- Facts learning can be turned off ([ADR-0422](docs/adr/0422-facts-learning-can-be-turned-off.md)), and is off on a new
  install ([ADR-0529](docs/adr/0529-facts-learning-is-off-on-a-new-install.md)); an install keeps its own setting. The
  real-model reply batches pass with it off as with it on (off: memory 14/14, chats 50/51 once a copied note kept what its
  source rested on, ADR-0424; on: 14/14, 49/51). A four-day trial with it off on the company install cost about 5 cents
  less per live message, with no failed work from it; reply quality could not be read there (one reply in four days). The
  owner kept it off there on 2026-12-24. Live chat batch 8 asks about people who are only mentioned: 9/9 with it on, 8/9
  with it off, and the one miss (a member's private search that failed once) passed on a repeat. Nothing of the layer is
  removed until the owner says so.
- Hide and Correct on long-term facts ([ADR-0423](docs/adr/0423-the-owner-hides-or-corrects-a-long-term-fact.md)): the
  plugin's correction runs Honcho's own way of adding facts. Checked against the pinned Honcho with its own database
  and a wall copy made by Honcho's backfill: the person's fact and the wall's copy carry the new words with an
  embedding, the old ones are listed as corrected, a second correction chains, Hide and Restore move a fact with its
  copy, and re-adding the chat to the wall brings back no old words. People shows each person's newest long-term facts
  with the same buttons (browser-tested on the preview). Left: during the trial, after the owner's first correction,
  check read-only that later replies touching it use the new words.
- File summaries and search by file ([ADR-0425](docs/adr/0425-a-file-has-a-short-summary-and-is-found-by-its-name-and-text.md)):
  reply times with a summary in place passed on real models (one-page and 150-page PDF, close to ADR-0420's), and
  `python3 -m tools.acceptance.file_summary_eval` passed 12 of 12 on the default Secret check model. After the company
  update, read only: Usage shows "File summaries" with no failures, and a saved long file's text starts with its summary.
- The agent reads a message as it is now ([ADR-0451](docs/adr/0451-the-agent-reads-a-message-as-it-is-now.md)):
  store tests cover search, memory hits, chat pages, opened records and reply quotes. After the update, one check on
  the development install: edit a group message's words, then ask the agent in that group about the old words; it
  finds nothing, and reading the chat shows the message once, with its new words.
- A reworded Fact starts no memory sweep ([ADR-0361](docs/adr/0361-a-reworded-fact-starts-no-memory-sweep.md)): on the
  development install, after the update, "Replace long-term memory" reaches Ready, the epoch moves only on rewordings and
  owner changes, and open background work drains; no `invalid_learning_batch` job keeps retrying.
- A search ranks only the chats it may read ([ADR-0480](docs/adr/0480-a-search-ranks-only-the-chats-it-may-read.md)):
  after the update, one check in a group: ask about something from months ago that other groups talk about too; the
  agent finds it.
- The closing answer at the step limit is sent
  ([ADR-0481](docs/adr/0481-the-closing-answer-at-the-step-limit-is-sent.md)): after the update, read only: Usage shows no
  reply that failed as too long because its steps ran out, except where the closing answer itself failed or came back
  empty, and no message Nocheh sent names `max_iterations`.
- Finished originals are not handed off again
  ([ADR-0482](docs/adr/0482-finished-originals-are-not-handed-off-again.md)): after the update, read only: about 40
  minutes after the start the control database does about 15 statements a second when nobody writes, not over a thousand,
  and `workflow_outbox` stays at the size the daily clean-up left.
- A new message is picked up at once ([ADR-0484](docs/adr/0484-a-new-message-is-picked-up-at-once.md)): after the update,
  read only: a reply's stage timings show about 2.5 s less before the agent's first word than the week before; a wait for
  a free place now counts in the step that waited.
- A message stays in memory when its earlier text leaves
  ([ADR-0474](docs/adr/0474-a-message-stays-in-memory-when-its-earlier-text-leaves.md)): after the update, read only: each
  write that a sweep takes out as an earlier text (`removed` false) is followed by a new write of the same message.
- A reaction or a hide asks again only for its own messages
  ([ADR-0462](docs/adr/0462-a-reaction-or-a-hide-asks-again-only-for-its-own-messages.md)): after the update, read only:
  an archive pass that runs while people react reaches its end, and a reaction makes a handful of workflow runs.
- A notes review that runs again is not a failure yet
  ([ADR-0463](docs/adr/0463-a-notes-review-that-runs-again-is-not-a-failure-yet.md)): after the update, read only: the agent's log
  has `memory_review_unfinished` lines. Their counts say what uses up a review's input budget: many `refused` changes would
  mean full notes need another way to make room.
- Development startup order: a full tester run of `project_groups_stay_apart` alone.
- Jobs wait for the agent at a start: after the update, read only: the app's log has one `agent_ready` line at a start, and no
  `workflow_execution_failed` line for `preparation` with the code `ECONNREFUSED` or `ENOTFOUND`.
- A message waits for the running turn ([ADR-0321](docs/adr/0321-a-message-waits-for-the-running-turn.md)): the tester
  covers it (`message_waits_for_running_turn`); left is one live check, two messages in a row while the agent works.
- An open repeating task reminds at every repeat ([ADR-0322](docs/adr/0322-an-open-repeating-task-reminds-at-every-repeat.md)):
  one live check on the owner's install: a daily task left open reminds again the next day.
- A project's tasks are one list ([ADR-0276](docs/adr/0276-a-projects-tasks-are-one-list.md)): a full tester run of
  `project_groups_stay_apart`, `member_private_chat_reads_joined_groups`, `member_app_tasks`,
  `member_app_drops_a_left_group` and `member_app_never_leaks`.
- Members' own schedules ([ADR-0277](docs/adr/0277-members-own-schedules.md)): a full tester run of
  `member_private_chat_reads_joined_groups` and `member_app_tasks`, then one live check with a
  real member setting a morning brief.
- Many entries in the old log end with "a live look on the owner's install after merge". These
  are not listed one by one; the old log in Git history has each one.
- Older October checks are also only in the old log: learning keeps valid items ([ADR-0128](docs/adr/0128-learning-results-keep-valid-items.md)),
  cut-off learning answers ([ADR-0140](docs/adr/0140-truncated-learning-results-keep-whole-items.md)), the scheduled-run simulator rerun, native reviews once
  per source ([ADR-0124](docs/adr/0124-native-review-once-per-source.md)) and during imports ([ADR-0173](docs/adr/0173-waiting-native-reviews-keep-their-place.md)), Honcho recall latency options
  ([ADR-0150](docs/adr/0150-honcho-recall-checks-take-reply-priority.md)), and Inngest storage growth. Many cover parts replaced since; confirm with the
  owner before redoing any.

Next:
- After go-live: members connect their own accounts, then Slack.
- After MVP: undo an import, Notion "Switch account", approval-card rule notes and "No, do this
  instead", Nocheh's own chat page (the dashboard chat page is off until then, [ADR-0289](docs/adr/0289-chat-page-off-and-hermes-reads-passes-without-the-master-key.md)).
- At go-live, production rules start: no data loss, data-keeping schema changes and tested
  upgrades.

</open>
