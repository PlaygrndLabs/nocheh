# ADR-0410: A project's quiet open tasks wait in a backlog

<status>
Proposed on 2026-12-18, after an owner asked for one full list of every task in any state while the lists people
read every day stay short. Extends
[ADR-0276](0276-a-projects-tasks-are-one-list.md) and
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md). Accepted once the owner merges it.
</status>

<context>
- A project's list is one list (ADR-0276). A group's pinned task list, the `/status` reply and the Open tabs showed
  every open task of it.
- A team that has worked for long has many open tasks nobody touches: old ideas, things that may be done, things
  nobody decided. Shown with this week's work, they make the list too long to read, so people stop reading it.
  Leaving them out of Nocheh loses them.
- Each task already keeps when it last changed (`updated_at`): any change to it, a comment on it, or a move made by
  auto update (ADR-0395) sets it. Nocheh's own bookkeeping does not.
</context>

<decision>
- Every open task stays on its project's one list. The list has two parts, and a task's part is worked out when the
  list is read, never stored:
  - **Current**: something happened to the task in the last `current_days` days (a change, a comment, or a change to
    one of its subtasks), or its priority is the highest, or its start or due day lies between `current_days` days ago
    and two weeks ahead.
  - **Backlog**: every other open task of a project.
- A personal task and a finished task are never in a backlog.
- `current_days` is one task setting for the installation: 30 by default, at most 365, and 0 turns the backlog off.
- A task moves between the parts by itself: left alone it goes to the backlog, and anything that happens to it
  brings it back. Nobody files a task into the backlog or takes it out by hand.
- What people read every day holds the current part only: a group's pinned task list and the `/status` reply, the
  Open tab and the Board of the dashboard and of the owner's phone page, and the members' open list and Board. Open
  counts count the current part.
- The backlog is one tap away and is counted where the current part is shown: a Backlog tab in the dashboard, a
  Backlog entry under More on the owner's phone page, a Backlog choice in the members' app, and one last line in a
  group's task list with the owner's word for it and how many (`tasks.group_texts` `backlog`). A group whose open
  tasks are all in the backlog is shown that count, not its project's list and not "No open tasks.".
- A list is asked for one part with `focus=current` or `focus=backlog` (`GET /tasks`; the members' app asks
  `state=backlog`). Without `focus` a list holds both, so the agent's own reads and auto update still see every task.
</decision>

<consequences>
- No stored data changes and nothing is moved: the rule reads `updated_at`, the priority and the days a task has.
- A task whose only activity is talk about it in a group, with no change, still goes quiet. Auto update will mark
  such a task as touched in a later change.
- After an update a group's list is edited once when it has a backlog, as its text gains the count line.
- An owner who saved their own `tasks.group_texts` reads the new word as its default until they write it.
- A parent task counts its subtasks' changes; a subtask is listed with its parent whatever its own age.
- Checks: `test/store-task-status.test.ts`, `test/store-member-app.test.ts`, `test/task-settings.test.ts`,
  `test/dashboard-pages.browser.mjs`.
</consequences>
