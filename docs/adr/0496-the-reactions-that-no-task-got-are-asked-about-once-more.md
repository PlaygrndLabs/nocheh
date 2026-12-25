# ADR-0496: The reactions that no task got are asked about once more

<status>
Proposed on 2026-12-24, from a look at the ticks that a rebuilt list has no task for. Extends
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (history scans) and
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md) (rebuilds), and changes what the route of
[ADR-0492](0492-the-last-words-on-open-work-are-read-alone.md) starts and which tasks
[ADR-0491](0491-a-long-list-shows-the-work-touched-last.md) shows in full. Accepted once the owner merges it.
</status>

<context>
- A window of a history scan asks about 40 messages and the reactions put meanwhile at once. Its answers say something about most
  messages that tell of work, and pass over most reactions: a sign says little, and the message it stands on may be days older than
  the window. In a list that was built this way most ticks belonged to no task, and many of them stood right beside the messages of
  work that was still open.
- [ADR-0492](0492-the-last-words-on-open-work-are-read-alone.md) reads alone what was last said on a message that open work came
  from. A tick on another message of the same talk, such as the picture sent an hour later, is not among that.
- To read each such reaction alone takes a question of its own, hundreds of them for one busy group. To pick the ones that look like
  an end would be a rule on what a sign means, which the reader finds from the chat
  ([ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md)).
</context>

<decision>
- **Once a history scan has read the messages of all its groups, it asks once more about the reactions there that no task got**,
  whatever their sign: those that only an export lists, that have no read of their own, and whose message nothing ties to a task. It
  asks group by group, about ten at a time, in the order they were put, and with the whole list as it stands by then.
- **The question is a scan's, with the same instruction.** Its messages are the reactions, each with the message it is on as a read
  of it alone is shown that one ([ADR-0494](0494-a-picture-is-read-with-the-words-it-was-sent-with.md)). The talk before them is the
  talk around those messages: the five before and the five after each, within a day and sent before the reaction, each with the
  tasks it was about, and the other reactions on all of them that were put by then. Ticks come in rows, so a question that holds the
  end of one shows its start too.
- **Each of these reactions counts by itself.** What it changes is as old as it, and work that has later news than it stays as that
  news left it.
- Then the last words on open work are read alone, as before.
- `POST /v1/tasks/last-words` has both done for a list that a scan built before. It counts the windows and the reads as the list is
  now. With `apply` it starts a scan that reads no messages, which Tasks › Updates shows with Stop, or answers 409
  `task_scan_running` while one of the project runs.
- The count shown before a scan or a rebuild holds these windows too, as many as all reactions would take.
- A tie to a task that a rebuild put in the trash counts as none: the new list has that work anew.
- The 60 tasks that a question shows in full are the ones that last had news nearest to its time, as the 240 titles already were.
  For a question about old messages the newest work is the wrong work to show.
</decision>

<consequences>
- A rebuild takes one more question for ten reactions, and messages wait that much longer.
- A tick that came before the last news of its work finishes nothing, also when that news did not speak of the end.
- A reaction that no task gets now either is left. It is asked about again when the owner has the route run again.
- Checks: `test/store-task-rebuild.test.ts`, `test/dashboard-pages.browser.mjs`.
</consequences>
