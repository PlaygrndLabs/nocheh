# ADR-0477: A window of past messages shows the talk before it

<status>
Proposed on 2026-12-23, before a list was built again from more than a year of chat. Refines
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (a history scan reads a group's past in windows) and follows
[ADR-0438](0438-a-read-sees-the-chat-before-its-message.md) (a read sees the chat before its message). Accepted once the owner
merges it.
</status>

<context>
- A history scan reads a group's past in windows of 40 messages. The cut between two windows falls anywhere, also between a
  question and its answer.
- A read of a new message sees a week of chat before it, because a short "done" or "yes" says nothing alone. A window saw none
  of the talk before it: only the task list, and the one message that a reply or a reaction names.
</context>

<decision>
- **A window is shown the 15 messages right before it**, as `before`, the way a read is shown its chat (ADR-0438): what the group
  may read, oldest first, with the reactions put on them by then. Each names the listed tasks that the scan found it to be about.
- **They change nothing themselves.** The list holds what they said already, and a change can only name a message of the window.
- The first window of a group has none before it.
</decision>

<consequences>
- A "done" or a "yes" at the start of a window is read by what it answers.
- A window's question grows by about 2,600 characters, a few percent of what the window costs, and storage takes about a tenth of a
  second more for it.
- Checks: `test/store-task-rebuild.test.ts`, and the windows `scan_before_*` in `tools/acceptance/task_read_eval.py`.
</consequences>
