# ADR-0401: A task's group hears about its branches, when the owner turns it on

<status>
Proposed on 2026-12-17, as a step of a status tracker for a workspace's groups. Extends
[ADR-0400](0400-a-task-shows-its-branches-from-gitlab.md) (a task shows its branches) and follows the rule of
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md) that Nocheh sends a group nothing for the tracker unless
the owner turned it on. Accepted once the owner merges it.
</status>

<context>
- People want news of a push or a merge request in the topic the work is discussed in, not in a channel of its own.
- A task names its branches and belongs to a group or topic, so the task says where a branch's news belongs.
- Messages from the bot make groups noisy. Every tracker message is off until the owner turns it on.
- A bot cannot read another bot's messages, so a notice bot that already posts in a group cannot be reused.
</context>

<decision>
- A connected project has two switches, both off: tell the group about merge requests, and tell it about pushes
  (`task_code_projects.notices`; `POST /v1/tasks/code {project, notices}`).
- When GitLab's call changes a branch, each group or topic of a task that names the branch gets one short message, at
  most three places per event. A branch no task names, and a task in no group, tell nobody.
- A merge request is news when it is new or its state changed: opened, merged, closed. An update that keeps its
  state is not. Each push is news.
- The text is built when the call comes in, from the repository's own words and the task's title, with signs between
  them (`noticeText`, `src/stores/task-code.ts`). The one word of Nocheh's own, what became of the merge request, is
  an editable text (`tasks.group_texts`). A merge request's link is on its own line; no preview is shown.
- A message waits in `task_code_notices` and the worker sends it within seconds through a new Telegram operation,
  `telegram.group_notice`, which posts one plain message in a served group, in the topic named, once by its id. The
  Telegram service binds the request to that chat, topic and text.
- Nothing is posted twice: a refusal is final, and an answer that never came is not asked again. A message Telegram
  could not be reached for is tried four times, and one older than thirty minutes is dropped. A group that left the
  project, or a switch turned off meanwhile, drops it too.
- A run of pushes that is still waiting for the same place is one message, the newest.
- The message is a notice: it is never learned as Nocheh's words, and its send record says "Branch notice".
</decision>

<consequences>
- With both switches off, which is how a connection starts, nothing changes in any group.
- A push notice arrives with sound, as any message does. A busy branch posts once per push.
- What a repository says is outside text. It reaches the group as plain text, with no formatting, button or preview,
  and goes to no model.
- A branch's news goes where its task is. Moving the task to another topic moves the news.
- Checks: `test/store-task-code.test.ts`, `services/telegram/test_group_notice.py`, and the GitLab browser test in
  `test/dashboard-pages.browser.mjs`.
</consequences>
