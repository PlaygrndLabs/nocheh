# ADR-0426: One message per task, showing from what to what

<status>
Proposed on 2026-12-19, after a re-read of a day's group messages sent the owner several messages about the same task
within minutes. Refines [ADR-0416](0416-unsure-task-changes-come-to-the-owners-private-chat.md) and
[ADR-0415](0415-one-waiting-change-per-task-and-reported-work.md). Accepted once the owner merges it.
No new message is made since [ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md): auto update asks nobody.
</status>

<context>
- Only the newest suggested change per task waits (ADR-0415), but each one still came as a new message. A burst of reads
  about one task left a row of messages, most of them only saying a later message replaced them.
- A message showed only the new value ("Waits on: A"), not what it replaced, and a long guessed reason. The owner could
  not tell what would change.
- Someone saying they would do more work after a release was read as the task now waiting on them, although it still
  waited on someone else's review.
</context>

<decision>
- `task_update_cards.shown_as`: a newer change whose task's earlier change was replaced, and whose message was first
  shown less than a day ago, edits that message in place with its own Apply and Dismiss. The replaced change is settled
  without an edit of its own. A message the gateway cannot edit, such as one the owner deleted, gets a new one; an
  answered change keeps its message, so the next change for that task is a new message.
- A press on a replaced change's old buttons answers nothing and leaves the message as it shows now.
- While any message waits to be read, a change waits up to ten minutes before it is sent, so a re-read or a burst ends
  in the newest change per task.
- A read keeps, beside each change, what the task said before (`was`), by name. The message shows each field as
  "before → after", and cuts the reason at 200 characters. The first line asks "Should I make this change?" with the
  group and project, without an emoji.
- `tasks.auto_update`: work someone says they will do later, once another step is over, does not change who a task
  waits on now or its stage; the reason is at most 20 words and says what in the message shows the change.
- `tools/acceptance/task_read_eval.py`: case `later_work_keeps_waits` (51 cases); a wanted change can be optional, and
  `never` can name a list.
</decision>

<consequences>
- The owner gets one message per task a day for suggested changes; an edited message does not notify, so the
  dashboard's Tasks › Updates still lists every waiting change.
- Changes read before this kept no `was`: their message shows only the new value.
- Checks: `test/store-task-reads.test.ts`, the real-model check on the 51 cases.
</consequences>
