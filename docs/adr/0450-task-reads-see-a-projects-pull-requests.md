# ADR-0450: A project's task reads see its GitHub pull requests

<status>
Proposed on 2026-12-21, after an owner asked that a team's task lists read its code for more context, and chose its
pull requests first. Extends [ADR-0210](0210-github-access-goes-through-nochehs-own-github-app.md) (Nocheh's own
GitHub app), [ADR-0269](0269-github-per-project.md) (a repository linked to one project),
[ADR-0435](0435-the-reader-reads-like-a-teammate.md) and [ADR-0438](0438-a-read-sees-the-chat-before-its-message.md)
(what a read is shown) and [ADR-0414](0414-a-history-scan-fills-the-backlog.md) (a history scan). Accepted once the
owner merges it.
</status>

<context>
- A read of a group message sees the project's lists, the group's workflow note and the chat before the message. A
  team that works in pull requests says little in its chat about where each one stands: "done" may mean done on the
  author's side while another person still reviews and merges it, and a short "fixed the comments" names no task.
  A teammate who also follows the code reads those messages by the pull requests.
- Nocheh's GitHub app reads Contents and Metadata only, and live lookups read code, never pull requests
  ([ADR-0270](0270-github-live-lookups.md)). A project's GitLab can report branches to its tasks by webhook
  ([ADR-0400](0400-a-task-shows-its-branches-from-gitlab.md)); no read sees that.
- GitHub lists a repository's pull requests by last update. A pull request's timeline holds its review requests,
  reviews, merge, close, reopen and draft changes. A key GitHub makes for an installation can be limited to one
  repository and to reading pull requests, and its timeline needs no more.
</context>

<decision>
- The app Nocheh makes asks for Pull requests: read beside Contents and Metadata. An app made before asks GitHub for
  pull requests only once the owner allows them on GitHub; until then GitHub refuses each read, and the dashboard
  says so.
- Every 5 minutes the management service reads the pull requests of each repository linked to an active project
  (`github.pulls`), with its own lock, never during a backup, a restore or an update, for at most about 200 seconds,
  the repository read least lately first. Each read uses a key GitHub makes for that one repository, reading only
  pull requests and metadata, which expires within an hour.
  - The first read goes back to 7 days before the first message of the project's groups, newest change first, a
    page at a time across runs, then takes the pull requests still open. Later reads take what changed since the
    newest change they saw, with one minute of overlap. An earlier first message starts the first read again.
  - Of each pull request it keeps a number, title, author's login, branch, base, draft, state (open, closed or
    merged) and when it opened, closed, merged and last changed. Of each one that changed, from its timeline: review
    asks and their removal, for a person or a team; reviews (approved, changes requested or commented, by whom and
    when; a dismissed review is left out); merge, close, reopen, ready for review and back to draft, by whom and
    when; the last 300. People's GitHub names are read once. A bot's pull request is left out. Code, descriptions,
    comments and diffs are never read, and nothing is written to GitHub.
  - Storage keeps them in `github_pull_reads` (per repository: from when, how far the first read got, when it
    finished, when it last read and why it last failed), `github_pulls` and `github_people`, through
    `GET`/`POST /v1/github/pulls`, which only the management service reaches. A repository that is unlinked, or
    whose project is archived, loses its rows at the next read; Disconnect deletes them all.
- Each read of a group message gets `pull_requests`, before its chat: the pull requests of the project's linked
  repositories as they stood when the message was sent. A history scan's window gets them as they stood at its last
  message. They are the ones open then and the ones merged, closed or reviewed in the 7 days before, newest activity
  first, at most 25 within 12,000 characters. Each has its repository's name, number, title, branch, who opened it
  (GitHub name and login) and when, its state then (open, draft, merged or closed, and when it ended), who is asked
  to review it while it is open, and the reviews given by then.
- The reader's and the scan's instructions stay as they were. They already read everything a question holds as what
  to read the message by, and change only what the message says. With them, a pull request for the work a message
  talks about shows which task it is, how far its work got and whose turn it is: someone's "done" hands the work on
  while its pull request waits on a review, a merged one finishes the work its message reports, and a pull request no
  message talks about adds no task and changes none. Sentences that said so in both instructions were tried and left
  out: the made-up cases passed without them, and an unrelated case did a little worse with them. Like everything a
  read sends, the pull requests' text goes through the read's secret check first.
- Under each repository linked to a project, the GitHub app's list and the project's GitHub card say how the reads
  of its pull requests stand: how many were read and when last checked, how far the first read got, or why GitHub
  refused, with a link to the app's permissions when it refused pull requests.
</decision>

<consequences>
- The owner allows Pull requests: read on an app made before (a new one asks for it), installs the app on the
  repositories and links each to its project. A repository in an organization needs an app that organization owns
  (ADR-0210).
- A pull request merged with no message about it moves no task until a message talks about that work.
- People are named on GitHub by their GitHub name and login, which the reader matches to the project's people as a
  teammate would.
- A read with many active pull requests sends up to about 3,000 more tokens.
- Each run asks GitHub for about one call per 50 changed pull requests, one per changed pull request's timeline page
  and one per new person, well within what an installation key may ask in an hour. A large repository's first read
  spreads over several runs.
- Not yet read from GitHub itself: the checks use made-up pull requests. The real-model eval's 12 made-up cases
  (`pr_*` and `scan_pr_*` in `tools/acceptance/task_read_eval.py`, half of them in Persian) passed 60 of 60 rounds
  on the production model with the instructions unchanged, with no wrong change; with the tried sentences they passed
  the same, and the whole eval 292 of 294 rounds with no wrong change.
- Checks: `test/store-github-pulls.test.ts`, `test/store-task-reads.test.ts`, `services/hermes/test_github_pulls.py`,
  `services/hermes/test_github_connection.py`, `test/dashboard-github.test.mjs` and a browser test in
  `test/dashboard-pages.browser.mjs`.
</consequences>
