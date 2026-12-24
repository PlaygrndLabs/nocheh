# ADR-0497: The owner closes old open work at once

<status>
Proposed on 2026-12-24, after a list rebuilt from a long history still held hundreds of open tasks that nobody had mentioned for
months. Extends [ADR-0410](0410-quiet-tasks-wait-in-a-backlog.md), [ADR-0390](0390-a-task-change-can-be-undone.md) and
[ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md). Accepted once the owner merges it.
</status>

<context>
- An open task that nobody mentions waits in its project's backlog (ADR-0410), so it does not stand in the way of this week's work.
  It stays open, however old it gets.
- A list built from what a group said before ([ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md)) holds many
  such tasks. Most were finished long ago: their end was told in words that no read ties to them, or it was never told.
- A backlog of hundreds is one that nobody looks through, and each read of a message is shown its titles
  ([ADR-0491](0491-a-long-list-shows-the-work-touched-last.md)). The owner could only drop them one by one.
- That nobody talks about work does not say that it ended. So no read may close it for that, and neither may a rule in the code.
</context>

<decision>
- **The owner closes, in one go, the open tasks that nobody mentioned for a number of days**: those of a project, of one of its
  groups with its topics, or of every active project. The owner gives the days, and sees first how many tasks would close and how
  many would stay open. Nothing does it by itself.
- Each task becomes Dropped, as if the owner had dropped it by hand. Its history says "Nobody mentioned it for 60 days.", and it
  is dated by its last mention, not by today, so it does not stand among the work that ended lately.
- An old task stays open when it has a start or due day within those days or later, a repeat or a reminder to come, when it is an
  item of a group's newest to-do list or the task of a topic, and when a task that stays open is its parent, its part, or waits for
  it.
- **One undo takes a closing back.** Each of its tasks gets the stage it had and its place in the list. One that got another end
  since keeps that one, and the answer counts those.
- `GET /v1/tasks/close-old?scope=&group=&days=` counts, and names the newest closing that can be taken back.
  `POST /v1/tasks/close-old` with the same fields and an `operation_id` closes; asked again with that id, it goes on where it
  stopped. `POST /v1/tasks/close-old/undo` takes back the `closing` with that id.
- In the dashboard, the Backlog tab has **Close old tasks** for a project or for all, with 60 days to start from.
</decision>

<consequences>
- When somebody comes back to such work more than 30 days after its last mention, a read does not know it any more
  ([ADR-0472](0472-work-is-dated-by-its-messages-and-stays-known.md)) and adds it as new work.
- A closed task is not looked at again, so a list just built from old messages is put right first, and closed after that.
- Each task is one change of its own, as by hand: 550 of 600 made-up tasks close in 3.4 seconds, and open again in 3.5.
- Rejected: auto update closes them after a while, since silence is no sign that work ended; the trash, since an old ask is still
  one that was made, and is found under Dropped; Done, since nothing says that it was finished.
- Checks: `test/store-task-status.test.ts`, `test/store-owner-api.test.ts`, `test/dashboard-pages.browser.mjs`.
</consequences>
