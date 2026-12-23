# ADR-0468: A task says since when it stands as it does

<status>
Proposed on 2026-12-23, after a report posted two days late moved a task back that had gone on since. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (auto update),
[ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md) (what a change is kept with) and
[ADR-0438](0438-a-read-sees-the-chat-before-its-message.md) (the chat before a message). Accepted once the owner merges it.
</status>

<context>
- A message can tell of an earlier time than its own. Someone posts today what they did the day before yesterday; the work has
  gone on since, was handed in for review and waits on somebody else. The report is right, and old news.
- A read is shown how each task stands, and was not shown since when. A teammate notices that the report is older because they
  remember when the task moved on. The reader has no such memory.
- The chat before the message does not always tell it. A team may post its reports in a topic of their own, where nothing else is
  written, and a read sees the chat of its own topic alone. The message that moved the task on stands in another one.
- A message can also be read after a newer one: it waited for a file, or a service was away for a minute.
</context>

<decision>
- **Each task a read is shown in full says `since`**: when its stage or who it waits on was last set. It is told as the times of the
  question's messages are, so the two compare at sight. Every question about the list has it: a message's, a reaction's, one about
  news of the code, and a history scan's.
- **It is the time of what the change came from**, not of the read: when the message was sent, the reaction was put, the branch was
  pushed. A history scan reads messages that are months old, and what it sets is as old as they are. The history entry keeps that
  time beside the message it already names (`source.at`). A change a person made counts from when they made it. The latest of them
  all is the task's.
- A change of the title, the notes, the priority, the day or the blockers does not count: it says nothing of how far the work is.
- **The code compares nothing.** Which day a report is about, and whether it says more than the list knows, is in its words. The
  reader judges that, as a teammate would.
</decision>

<consequences>
- A change made before this has no time of its own source: it counts from the read, which is minutes later, or from the scan that
  made it, until the list is built again.
- A question grows by about ten tokens for each task shown in full, at most 60 of them.
- A report that brings something new about a task still changes it, however late it comes.
- Checks: `test/store-task-reads.test.ts`, `test/store-task-code-reads.test.ts`, `test/store-task-reactions.test.ts`, and the
  made-up cases `late_*`, `read_after_newer*`, `log_*` and `scan_late_*` of `tools/acceptance/task_read_eval.py`, half of them with
  the report in a topic that holds nothing else.
</consequences>
