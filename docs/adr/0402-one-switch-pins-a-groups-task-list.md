# ADR-0402: One switch pins a group's task list, and its button opens a board that every project has

<status>
Proposed on 2026-12-17, as a step of a status tracker for a workspace's groups. Replaces two points of
[ADR-0398](0398-a-status-message-can-open-the-board.md) (the button's own switch, and the tab the button opens) and
extends [ADR-0396](0396-a-group-keeps-one-pinned-status-message.md) (where the switch is) and
[ADR-0393](0393-a-task-tracks-its-topic.md) (what the Board lists). Accepted once the owner merges it.
</status>

<context>
- The owner turned a group's status message on and found it too complex: two switches for one message, on a tab of
  the Tasks page that is named for topics, also for a group that has none.
- The owner pressed "Open board" in a group without tracked topics and got the Tasks tab. A button should open what
  its name says.
- On the phone, a task's page was left with a "Close" link, which reads as closing the task.
</context>

<decision>
- A group has one switch, "Pin task list in this group". On, Nocheh keeps the one pinned message of ADR-0396 there.
  It stays off until the owner turns it on.
- The "Open board" button has no switch. It comes with the message whenever the bot has a main Mini App, and is left
  out while it has none. While the bot's name is not known, the group waits, as before.
- The switch shows in two places that change the same setting: the group's own page in Chats, on its Memory and
  project tab, and the project's Topics tab on the Tasks page. The group's page asks by the group
  (`GET /v1/tasks/status-messages?group=`), so it needs no second question for the project.
- The button always asks for the Board (`b`). A start value that asks for the Tasks tab (`t`) is still read, for a
  button pinned earlier.
- The Board shows one project's tracked topics by stage, as before. A project that tracks no topic shows its open
  tasks by stage instead, on the members' Board and on the owner's phone Board, so every project has a board. Such a
  line is named by its task, moves between stages the same way, and has no tracking to stop.
- The task page on the owner's phone is left with a back arrow. The members' task sheet already has an X.
</decision>

<consequences>
- A group that had the message on and the button off gets the button on its next pass, once the bot has a main Mini
  App. The stored button switch is no longer read.
- Turning one switch on is now the whole of it for a group: message, pin and button.
- With every project together, the owner's phone Board still lists tracked topics only.
- Checks: `test/store-task-status.test.ts`, `test/dashboard-pages.browser.mjs`.
</consequences>
