# ADR-0489: A group's pinned list stays as it is while a rebuild scans

<status>
Proposed on 2026-12-24, from a look at what a group would see during its first rebuild. Adds to the pinned list of
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md) and the rebuild of
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md). Accepted once the owner merges it.
</status>

<context>
- A rebuild puts a group's tasks in the trash and makes them again from its whole chat, the oldest messages first. The scan of a
  long chat takes hours.
- The pinned list is edited whenever the group's tasks change. So for all those hours people would have seen an empty list, then
  one that only counts a growing backlog. Right after the start, when the group has no task of its own, it would have shown the
  tasks of its project's other groups ([ADR-0403](0403-the-tracker-reads-every-member.md)).
- No new message is read during that scan. The list from before shows what Nocheh knew when the rebuild began, which is the best
  there is until the scan is over.
</context>

<decision>
- **While a rebuild's scan of a group runs, the group's pinned list is not edited**, whatever changes a task meanwhile. Once the
  scan is over, whether it is done, was stopped or failed, the next pass writes the list as it is then.
- A pinned list the owner turns off is still removed at once. Other groups' lists go on, and so does the list of a group whose
  scan only adds old work to its backlog.
- `/status`, the board and the dashboard show the tasks as they are, also during the scan.
</decision>

<consequences>
- People see the old list until the new one is there. The messages of the last week, which are read after the scan, then move it on.
- A change by hand during the scan shows in the pinned list only afterwards.
- While no model answers, a scan waits up to a day ([ADR-0483](0483-a-message-waits-while-no-model-answers.md)), and the pinned
  list with it.
- Check: `test/store-task-status.test.ts`.
</consequences>
