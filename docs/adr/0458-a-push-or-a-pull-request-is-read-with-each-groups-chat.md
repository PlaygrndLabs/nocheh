# ADR-0458: A push or a pull request is read with each group's chat

<status>
Proposed on 2026-12-22, after an owner asked for a solution to a merged pull request moving no task until someone
writes in the chat, and then that nothing about it be hard coded or written into the prompt as a rule. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (auto update),
[ADR-0400](0400-a-task-shows-its-branches-from-gitlab.md) (a project's GitLab calls Nocheh) and
[ADR-0450](0450-task-reads-see-a-projects-pull-requests.md) (Nocheh reads a project's pull requests), and changes
their "a call changes no task" and "a pull request merged with no message about it moves no task". Accepted once the
owner merges it.
</status>

<context>
- A list that follows only the chat falls behind the code: a developer pushes for a day, a review is given, a pull
  request is merged, and nobody writes a word about it.
- Teams work differently with their code. One pushes to a fork on one host with no merge request there, and opens the
  pull request by hand on another. For one a merge ends the work, for the next it is then tested on staging. One task
  may take several pull requests, and one pull request may hold several tasks. So a table of what a push, an approval
  or a merge does to a task is wrong for some team, whether it stands in code or in a prompt.
- What it takes to judge this is what a read of a message already has: the project's list with each task's notes, how
  the group works, and the chat.
- A read of a group sees that group's chat alone, while the project's groups share one list
  ([ADR-0276](0276-a-projects-tasks-are-one-list.md)).
- GitLab's call names the repository, the branch, who pushed, how many commits there were and up to 20 of them, and
  says what was done to a merge request. It sends no missed call again. GitHub is read every 5 minutes.
</context>

<decision>
- News of a project's code starts a read of its task list, as a message does: a push to a branch, a merge request that
  is opened, reopened, made a draft or ready, approved, merged or closed, and a pull request to which the same
  happens, or whose review is asked for, no longer asked for or given. The host's fixed fields are kept: the
  repository's name, the branch, the time, who did it, a push's number of commits and their first lines, a merge or
  pull request's number, title, state and address. Code, file names, descriptions and comments never are. A deleted
  branch, a tag, a new label or a review by an app is no news.
- Each group of the project reads the news once, with its own chat (a row of `task_reads` with `code`, in one queue
  with the reads of messages, one after the other). So no group's chat reaches another group's read, a new task gets
  the group that knows the work, and the second read sees what the first one changed.
- A read waits until its branch has been quiet for 3 minutes, or its merge or pull request for 1 minute, and at most
  15 minutes in all. What happens to the same one meanwhile joins it, the newest 20 things. A group has at most 300
  such reads a day. News more than 3 days old starts none, nor does what a repository held before it was connected.
- The question (`tasks.read` with `mode: "code"`) holds the project's list as a message's read has it, how the group
  works, the project's other pull requests, the group's chat with all its topics (the last week and at least its last
  30 messages, each under its topic's name), and the news. `same_branch` names the tasks that name the branch or that
  earlier news of it was about, since a push may say no more than "fix tests". Like all outside text, it goes through
  the secret check first.
- The instruction, `tasks.code`, says what each part is and asks what the news changes, if anything, as a teammate who
  read the whole chat and also follows the code would. It says that what a push or a pull request means for a task is
  the reader's to judge, from the task's own work and where it stands, the chat and how the team works, and that the
  same event can mean one thing for one team and another for the next. Neither the instruction nor the code ties an
  event to a stage. How a team works stays in the group's note and in the owner's text for the project
  ([ADR-0459](0459-the-owner-says-how-a-project-works.md)).
- What holds for a message holds here too: any field may change and a task may be added, only sure changes are made,
  at most 5 for one read and 2 of them new tasks, a guess is left out and kept in Updates, and each change can be
  undone. The task's history and Updates name the push or the pull request, who did it, a link to it and one reason.
- A group where nobody wrote in the last 30 days reads no news: it has no chat to judge by, and no message under whose
  one-time key the model could be asked.
- A rebuild ([ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md)) reads the news again among the
  messages, by its time, with the chat and the pull requests as they stood then.
- A project's code may be in several GitLab projects, such as an app and its library. Each one's webhook takes the
  same address and secret, and the card names the ones that called.
- It follows the switch of auto update and has none of its own. Until a project's GitLab or GitHub is connected,
  nothing changes for it.
</decision>

<consequences>
- A project with several groups costs one model call for each of them per piece of news. A read is about the size of a
  message's.
- A push shows on the list about 4 minutes after the last one, and what happens to a pull request on GitHub within
  about 7 minutes.
- A push that GitLab could not deliver, because the install was off, is lost. The next one names only its own commits.
- The reader can be wrong about what a push means. Its reason is on the task with Undo, and the group's note, not a
  new rule, is where the owner says how the team works.
- A pull request's description would say more about its work, but it is long outside text; its title, its branch and
  the chat have to do.
- Checks: `test/store-task-code-reads.test.ts`, `test/store-task-code.test.ts`, `test/store-github-pulls.test.ts`,
  `test/gitlab-hook.test.ts`, `services/hermes/test_task_reads.py`, browser tests in
  `test/dashboard-pages.browser.mjs`, and the 43 made-up `code_*` cases of `tools/acceptance/task_read_eval.py`, in
  which one event means different things by the chat, the task and the group's note.
</consequences>
