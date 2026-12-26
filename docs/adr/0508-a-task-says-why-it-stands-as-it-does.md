# ADR-0508: A task says why it stands as it does

<status>
Proposed on 2026-12-26, after logs of an earlier day's hours still took work back from its reviewer. Extends
[ADR-0468](0468-a-task-says-since-when-it-stands-as-it-does.md) (since when a task stands as it does) and
[ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md) (the reason in its history). Accepted once the owner merges it.
</status>

<context>
- A task tells the reader since when it stands as it does. That keeps most late reports from moving it, but not all. In a topic that
  holds nothing but logs of hours, the log of Sunday, posted on Tuesday, still took work back from the reviewer it had gone to on
  Monday, in 3 of 16 made-up questions.
- The time does not say what happened then. The message that moved the task stands in another topic, which the reader of this one is
  not shown.
- Nocheh knows what happened. Each change that a read makes keeps a reason of one line in the task's history.
- That line is written for people, and now and then it calls its task by the short name it has in that one question, such as "t31".
  About one reason in sixty did, on made-up questions. A later question gives that name to another task.
</context>

<decision>
- **Each task that a read of a message or a reaction is shown in full says `because` after its `since`**: the reason its history has
  for that last change of its stage or of who it waits on.
- **Only a change of the last week has one**, as far back as the chat before the message goes. What older work is about, its notes
  tell.
- **None is made up.** A change that a person made by hand has no reason, so none is shown. Neither is one whose message was hidden,
  taken off the record or removed since.
- It stands in the task's own entry beside the notes, so it is seen where they are seen and nowhere else.
- **The instruction only says what it is**: "what was said then". It is one earlier reader's line and can be wrong, so what it is
  worth beside the chat and the new message is for the reader to judge.
- **Words that are kept call their task by its title.** In the reason for a change and in the notes it writes, the short name of
  that task gives way to its title. Another task's short name stays: one text in twelve hundred had one, and its title could be of
  a group that the readers of this history are not in.
- History scans, looks and news of the code are asked as before.
</decision>

<consequences>
- On 306 made-up questions in two languages, each asked without and with the reason, 1 change was wrong instead of 3, and 5 were
  missed both times. The gain is small: it comes from 12 logs that were known to be hard, 3 wrong before and none now. On 22 new
  ones it was none before and 1 now.
- Where an earlier read had moved a task wrongly, so that its reason was wrong too, the next message put it right as often as
  without a reason: in 10 of 12 questions.
- An old request that was edited after somebody else had taken the work over went back to its first person in 3 of 20 tries instead
  of 10, on two questions in one language. That stays a known limit of how an edit is read
  ([ADR-0506](0506-an-edited-message-shows-what-the-edit-brought.md)).
- Rejected: to tell the rule on earlier times more firmly. No late log moved a task then, but work that was finished before somebody
  asked for it stayed open.
- A question grows by at most 200 characters for each task that moved in the last week.
- Checks: `test/store-task-reads.test.ts`, and the made-up cases `late_*`, `log_*` and `edit_*` of
  `tools/acceptance/task_read_eval.py`, which fails when a task of the last week has no reason.
</consequences>
