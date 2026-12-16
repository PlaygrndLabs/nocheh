# ADR-0392: A project can have its own stages

<status>
Proposed on 2026-12-16, as the second step of a status tracker for a workspace's groups: each project's work goes
through its own steps, so one list of statuses for every task is not enough. Extends
[ADR-0167](0167-tasks-like-a-notion-table.md) (statuses the owner names) and
[ADR-0276](0276-a-projects-tasks-are-one-list.md) (a project's tasks are one list). Accepted once the owner merges it.
</status>

<context>
- The owner names the statuses in Settings › Tasks. They are one list for every task: personal tasks and every
  project's.
- The owner asked that stages can be set per project, because each project's workflow differs (such as Design, Build,
  Review, Test in one, and Draft, Edit, Publish in another).
- A second field beside the status ("status: in progress, stage: review") would say the same thing twice.
</context>

<decision>
- A project's stages are its own list of statuses. The task settings gain `project_statuses`, a list per project id;
  a project not named there uses the owner's statuses, as every personal task does.
- A project's list follows the same rules as the owner's: up to 20, unique ids and names, and at least one of each
  kind (not started, in progress, done, dropped), so a task always has somewhere to be and Finish, Reopen and Drop
  always mean one stage.
- A task's status is one of the list of the project it is in. A request names it by id or by name, read against that
  list when the task is written; a status of another list answers 400 `invalid_task_status`.
- A task that changes list (moved by the owner, with its parent, or with its group to another project) keeps its
  status when the new list names it with the same meaning; otherwise it takes that list's first status of the same
  kind. It stays open, done or dropped as it was, and its history shows the change of status.
- Saving the settings treats each list on its own: a removed stage sends that project's tasks to its first stage of the
  same kind, and a project that gains or gives up its own stages moves its tasks the same way.
- Readers get the right list: the members' app names the stages of the board's project, a project's chat reads its
  project's stages as the statuses, the dashboard's board, row and drawer use the list of the task's project, and a
  repeating task's next copy starts at its project's first stage.
- Settings › Tasks › Statuses has a "Stages for" choice: every list (the owner's statuses) or one project. A project
  starts its own stages from a copy of the owner's, and can go back to them.
</decision>

<consequences>
- One field says where a task is, whatever the project calls its steps.
- The Board with every list shown has the owner's statuses as columns; a task of a project with its own stages sits in
  the first column of the same kind, and a drop on a column gives it its own project's stage of that kind.
- History that names a stage of a list the task has left still reads, as long as some list names that stage.
- Checks: `test/store-member-app.test.ts` (stages test), `test/dashboard-pages.browser.mjs`.
</consequences>
