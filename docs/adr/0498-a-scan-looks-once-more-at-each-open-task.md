# ADR-0498: A scan looks once more at each task it leaves open

<status>
Proposed on 2026-12-24, after a list rebuilt from a long history was checked against that history. Replaces the reads of
[ADR-0492](0492-the-last-words-on-open-work-are-read-alone.md) and the questions of
[ADR-0496](0496-the-reactions-that-no-task-got-are-asked-about-once-more.md). Extends
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (history scans) and
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md) (rebuilds). Accepted once the owner merges it.
</status>

<context>
- A history scan asks of about 40 messages at once what they change. What its answers pass over leaves no trace, and the task it
  was about stays open. In a list rebuilt from a long history many open tasks had ended long ago.
- Where those ends stood: half of them in plain words, a few messages after the last news of the work, in an answer to something
  else or together with other news. Some stood on the very message that the task last moved by, or in the same minute. The others
  were ticks put later, on the task's message or on another one.
- ADR-0492 reads alone what answers, or is put on, a message that open work came from, and ADR-0496 asks about the reactions that
  no task got. Neither finds an end told in plain words elsewhere, and for a busy group the two take hundreds of questions.
- A second look at each open task was tried before, on made-up chats, and found few of the ends there (ADR-0492). It showed one
  task with up to 300 messages after it, and the ends were single words, such as a "done" with no name of the work near it.
</context>

<decision>
- **Once a history scan has read the messages of all its groups, it looks once more at each task that is still open**, group by
  group, the one with the oldest last news first. The question is turned round: not what these messages change, but what became of
  this work.
- **A question holds up to five tasks and one stretch of talk.** For each task that is the five messages before its last news and
  the 30 after it. With them come the later answers to the messages that brought the task, and the reactions on all of these, a
  late one on such a message too. Each message and reaction names the tasks it was about when the list was filled.
- Another task joins a question only while its last news lies within the talk shown after the one before it. So when a look moves
  a task on, the talk after that was looked at too, or the task comes up again.
- **The answer says first what the messages tell of each task, and then what follows from it**: a stage, or who acts next. A look
  adds no task, and changes no title and no notes. A task that stands right is named with nothing to change, which is no say on
  it. This has an instruction of its own, `tasks.look`, which the owner can edit like the others.
- **Work that the people it is for can use by now is finished**, also when nobody wrote of the steps before that, such as its merge.
  Before the instruction said so, some answers left such work at its review, because the team had written that a merge ends it. Work
  that is only put up to be tested is not in use.
- It is asked as a window of messages is: five times at once, and a change counts when three answers make it
  ([ADR-0476](0476-a-history-scan-counts-what-three-of-five-answers-make.md)). A question that fails is asked again with half as
  many tasks ([ADR-0486](0486-a-window-that-fails-is-asked-again-in-halves.md)).
- **What a look changes is as old as the message that shows it.** A change from a message older than the last news of its task, by
  the minute, is left out: the list has newer news.
- A task that stands for a topic, and one that no message of the group brought, such as one added by hand, are not looked at.
- `POST /v1/tasks/look-again` has it done for a list that a scan built before. It counts the open tasks, and the model calls that
  takes at the least and at the most. With `apply` it starts a scan that only looks, which Tasks › Updates shows with Stop, or
  answers 409 `task_scan_running` while one of the project runs. It takes the place of `POST /v1/tasks/last-words`.
- Of ADR-0492 this stays: the task that a message is tied to is shown in full. Of ADR-0496 this stays: a tie to a task in the
  trash counts as none, and the 60 tasks in full are the ones that had news nearest to the time of the question.
</decision>

<consequences>
- The model calls of the looks come on top of the count that is shown before a scan or a rebuild, since only the scan can tell
  which tasks it leaves open: one question, asked five times, for each one to five of them. A scan's card says so. New messages
  wait until they are over.
- An end that comes more than 30 messages after the last news of its work, and is no answer to its messages and no reaction on
  them, is not found, and neither is one that nobody told. The owner closes such old work at once
  ([ADR-0497](0497-the-owner-closes-old-open-work-at-once.md)).
- A question about one task that fails five times ends the scan as failed. Asked for again, it starts with the oldest open task.
- With 11,000 messages and 433 open tasks, all made up, a question is ready in 0.3 to 1.1 seconds.
- Rejected: the windows of messages once more, with the open tasks in the question, since that is the question that passed over
  the ends; every untied message or reaction read alone, hundreds of questions more; a rule that picks the words or signs of an
  end, which the reader finds from the chat ([ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md)).
- Checks: `test/store-task-rebuild.test.ts`, `test/store-task-reads.test.ts`, `test/store-task-reactions.test.ts`,
  `services/hermes/test_task_reads.py`, `test/dashboard-pages.browser.mjs`, and the `look_*` cases of
  `tools/acceptance/task_read_eval.py`.
</consequences>
