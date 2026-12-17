# ADR-0400: A task shows its branches, and a project's GitLab says what happened on them

<status>
Proposed on 2026-12-17, as a step of a status tracker for a workspace's groups. Extends
[ADR-0276](0276-a-projects-tasks-are-one-list.md) (a project's tasks are one list),
[ADR-0265](0265-member-mini-app.md) (the members' app and its listener) and
[ADR-0390](0390-a-task-change-can-be-undone.md) (a task change can be undone). The owner chose that GitLab calls
Nocheh, over Nocheh asking GitLab on a timer. Accepted once the owner merges it.
</status>

<context>
- People who track work in tasks also want to see the code side of a task where the task is: which branches it is
  on, the last push, and the merge request.
- GitLab can call an address on each push and merge request (a project webhook), with a secret the project's owner
  sets. It does not send a missed call again, and it turns a webhook off after repeated failures.
- The mini app's server is the only part of Nocheh that can be reached from outside. It holds no credential, and it
  already hands members' calls to a listener that sees nothing else of Nocheh.
- A project is the unit that has connections; a group has none.
</context>

<decision>
- A task names up to ten branches (`owner_tasks.branches`). It is an ordinary field of the task: the owner and a
  member who may change tasks set it, each change is in the task's history, and it can be undone.
- A project can be connected to one GitLab project. The owner turns it on in the dashboard, on the project's page.
  Nocheh makes a secret, shows it once and keeps only its hash (`task_code_projects`). Turning it on again makes a
  new secret; turning it off forgets the secret and what GitLab said.
- GitLab calls `POST <mini app address>/hooks/gitlab/<project id>` with the secret in `X-Gitlab-Token`. The mini
  app's server keeps only what a task shows (`src/gitlab-hook.ts`): a push to a branch (who, how many commits, the
  head commit's first line) and a merge request (number, title, state, source branch, link). It drops everything
  else, code and file names included, and hands the rest to the members' listener, which checks the secret
  (`TaskCodeRepository.hook`, `src/stores/task-code.ts`).
- Nocheh keeps one row per branch of a connected project: its last push and its merge request, the newest winning
  (`task_code_branches`). A branch no task names is forgotten after 30 days. The time of an event is when the call
  came in.
- A task's detail carries its branches with their last push and merge request, and the branches pushed lately that
  no task of the project names, so linking one is a tap. Any other branch name can be typed. A branch is matched by
  its exact name.
- Every refusal looks the same from outside: an unknown project, a project that is off and a wrong secret all
  answer 404. Only a failure of Nocheh's own answers 5xx.
- Nocheh never calls GitLab and holds no GitLab token. The address is a setting of the install, so a GitLab the
  workspace hosts itself is connected the same way.
</decision>

<consequences>
- The owner pastes an address and a secret into the GitLab project once (Settings › Webhooks), with Push events and
  Merge request events ticked. The project's card says when GitLab last called.
- A call made while the install is off or cannot be reached is lost. The branch shows its earlier state until the
  next push or merge request change. If GitLab turned the webhook off, the owner tests it on GitLab to turn it on.
- The connection needs the mini app's public address. Without one saved, it cannot be turned on.
- Anyone who has the secret can say what happened on a project's branches, and nothing more: a call changes no
  task and reads nothing.
- No message is sent to a group. Notices in a topic are a later step, off by default.
- Checks: `test/store-task-code.test.ts`, `test/gitlab-hook.test.ts`, and two browser tests in
  `test/dashboard-pages.browser.mjs`.
</consequences>
