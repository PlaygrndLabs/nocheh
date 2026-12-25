# ADR-0502: Work that was left out is found by its message

<status>
Proposed on 2026-12-25, after a group's messages were read one at a time and each change, made or left out, was checked against
the chat. Extends [ADR-0428](0428-a-read-sees-the-new-tasks-waiting-for-the-owner.md),
[ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md),
[ADR-0465](0465-a-reply-shows-what-it-answers-and-a-change-its-message.md) and
[ADR-0491](0491-a-long-list-shows-the-work-touched-last.md). Accepted once the owner merges it.
</status>

<context>
- Most changes were right. What was missed was mostly new work that its read was not sure of, such as a wish that names nobody.
  It was left out (ADR-0433), and never reached the list.
- Later someone put a green tick on that message, or answered it. Its read was shown the message without a word on the work left
  out of it. It saw a sign on something that no task covers, and changed nothing. So work that was asked for and finished showed
  nowhere.
- Each read is shown the ten newest pieces of work that reads of the project left out, by title (ADR-0428), but not which
  message each comes from. An older one is not shown at all.
</context>

<decision>
- **Work that a read left out stays tied to the message it was said in.** A message that answers that one, a reaction on it and
  an edit of it are shown this work first, however old it is; the project's newest left-out work fills the rest, ten in all as
  before.
- **The message says which work that is**: its "tasks" name it by its short name ("s1") beside the tasks it is about, as they do
  for a listed one. This also holds for a reaction that only an export lists.
- **The reader judges what it means**, as for any other message. When it changes such work, a task is added with the title and
  the notes it was left out with, unless the new message says them better, and at the stage and with the person the new message
  tells. So a tick can add work as finished.
- **Left out once more, it stays one piece of work.** The newer entry takes the place of the older one and keeps every message
  the work was said in.
- **Once it is on the list, each of these messages is about its task** (`task_scan_links`), also when the owner added it with
  Apply.
- When a message is removed for good, the work left out of it goes too, in every read that kept it.
</decision>

<consequences>
- The instruction stays as it is, and no question is asked more. A question grows by one short name.
- Work that its read did not see at all is not found this way. A rebuild
  ([ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md)) reads the messages again and starts without what
  earlier reads left out.
- Rejected: to add the work in code once someone ticks its message. What a sign means is the reader's to judge
  ([ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md)).
- Rejected: to name the tasks and the left-out work on every message of the chat that a read is shown. On made-up chats that
  gave nothing for listed tasks.
- Checks: `test/store-task-reads.test.ts`, `test/store-task-reactions.test.ts`, `test/store-off-record-learning.test.ts`, and
  the made-up cases `left_out_*` of `tools/acceptance/task_read_eval.py`.
</consequences>
