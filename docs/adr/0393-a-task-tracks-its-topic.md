# ADR-0393: A task tracks its topic

<status>
Proposed on 2026-12-16, as the third step of a status tracker for a workspace's groups: the latest state of each
topic's work in one place. Extends [ADR-0276](0276-a-projects-tasks-are-one-list.md) (a project's tasks are one list
and a task's group is a label), [ADR-0392](0392-a-project-can-have-its-own-stages.md) (a project's own stages) and
[ADR-0390](0390-a-task-change-can-be-undone.md) (history, undo and restore). Accepted once the owner merges it.
</status>

<context>
- A workspace runs each piece of work in its own group topic. People need to see, for every topic, the stage its work
  is at, who it waits on and how urgent it is, without reading the topic.
- A task already has all of that: a status from its project's stages, assignees, a priority, a manual order, and a
  history where each change can be undone.
- A second kind of record for a topic would repeat the task's fields, its history, its rules for who sees and changes
  it, and its pages.
</context>

<decision>
- A tracked topic is a task marked `tracks_topic`. Its group label is the topic (or the whole group) it tracks. Its
  status is the topic's stage, its assignees are who the topic waits on, and its priority and order are the topic's.
- Such a task is a project's task at the top of its list, with a group. Asking for the mark on any other task, or
  taking the project, the group or the top place away while it is marked, answers 400 `task_topic_required`.
- A topic has at most one such task in a project, among the tasks that are not archived or in the trash (a partial
  unique index). A second one answers 409 `task_topic_tracked`, on a new task, on a change, and on bringing a task
  back from the archive or the trash.
- The mark is a task field like any other: the owner and the members' app set it (`tracks_topic` in the request), the
  history shows it, and undo and restore put it back. A put-back that would track a topic another task tracks now
  answers 409 `task_version_unavailable`.
- Listing: the owner's `GET /v1/tasks?topics=1` and the members' `GET /tasks?topics=1` give only the marked tasks. In
  the members' app such a task carries `topic`: the chat it tracks and its Telegram title.
- A group's tasks that move with it to another project keep the mark, unless that project already tracks the same
  topic: then the moved task stops tracking and stays an ordinary task.
- The dashboard's Tasks page has a Topics tab: one row for each tracked topic with its stage as a choice in the row,
  who it waits on, its priority and when it last changed. Picking a project and a group or topic starts tracking it,
  with a task named after it at the project's first stage. Stopping takes the mark off and keeps the task.
- The owner's mini app has a Board tab between Tasks and Inbox (`dashboard/mini/board.tsx`), made of the phone
  building blocks of [ADR-0391](0391-the-mini-apps-tasks-page-is-made-for-a-phone.md): one line for each tracked
  topic, by stage for one project and by project for all of them. A tap on a line's stage changes it or stops
  tracking, + tracks a topic, and the line opens the task's phone page. The phone's Tasks page and task page offer a
  project's own stages ([ADR-0392](0392-a-project-can-have-its-own-stages.md)).
</decision>

<consequences>
- Everything a task has works for a topic's row: reminders, comments, subtasks, history with undo and restore, and
  the same rules for who sees and changes it.
- Nothing is sent to a chat by tracking a topic or by changing its row.
- Branches and the last push of a topic, updates read from the topic's messages, and the board page in the members'
  app are later steps; they read and write the same task.
- Checks: `test/store-member-app.test.ts` (topic test), `test/member-app-contract.test.ts`,
  `test/dashboard-pages.browser.mjs`.
</consequences>
