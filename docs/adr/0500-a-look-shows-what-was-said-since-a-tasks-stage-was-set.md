# ADR-0500: A look shows what was said since a task's stage was set

<status>
Proposed on 2026-12-25, after the first looks at a long list found few of the ends that its chat tells. Replaces, of
[ADR-0498](0498-a-scan-looks-once-more-at-each-open-task.md), the talk that a question shows and the rule on what is too old.
Extends [ADR-0468](0468-a-task-says-since-when-it-stands-as-it-does.md) (since when a task stands as it does). Accepted once the
owner merges it.
</status>

<context>
- A look went by the last news of a task: it showed the talk from five messages before that, and left out what it said from an
  older message. Last news is the newest message that a scan or a read found to be about the task, also one that changed nothing.
- People talk on about finished work: they ask how it works, or say thanks. Where the end of a task was passed over and somebody
  wrote of its work later, that later message was its last news. So the look began after the end, or showed the end and its change
  was left out, without being counted. Such work stayed open for good.
- The question itself told the model the right moment: `since`, when the task's stage, or who it waits on, was last set
  (ADR-0468). A look changes nothing else.
- The made-up chats that the look was tried on had no message about a task after its end, so they could not show this.
</context>

<decision>
- **What a look says is too old only when it is older than the task's stage and who it waits on**, by the minute. It is counted
  among what was left out. The windows of a history scan keep their rule: each was shown only its own messages, so a task with
  later news stays as it is ([ADR-0414](0414-a-history-scan-fills-the-backlog.md)).
- **A look shows what was said of a task since then.** For each task that is the five messages before that moment and the 30 after
  it, the same around its last news, and, for each message since that is about it, the five before and the eight after, the newest
  first. An answer to a message about it is about it too, and so is an answer to that one. The reactions on all of these come with
  them, and the later ones on the messages that brought the task.
- A question takes no more of that talk, and no further task, once it holds 150 messages. Another task still joins only while its
  last news lies within the talk after that of the one before it. A question that fails is asked again with half as many tasks and
  half that room.
- The instruction says that messages are left out where the times jump. It says that the newest message that tells how far the
  work has come counts, and that later talk of the work takes nothing of that back, unless it says that something is still to do
  or broke again. This is a way to read any chat, and names no word or sign
  ([ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md)).
- A look never sets back when a task was last mentioned, by which old work is closed
  ([ADR-0497](0497-the-owner-closes-old-open-work-at-once.md)).
- The log gets a line for each task of a look, `task_look`: for each of the five answers the stage it sets, whether it changes
  who the task waits on, whether it is sure, the message it goes by and the ones it names as what was told, all by their ids.
  No word of the chat or of an answer is in it. So an end that no answer saw can be told from one that too few of them took.
- `POST /v1/tasks/look-again` takes `days`: then it looks only at the open tasks that had news in that many last days, so a second
  look at a long list costs no more than the part that still matters.
</decision>

<consequences>
- A task that was talked about much fills a question alone, so a busy list takes more questions than before. The count before a
  look already gives the most it can take, one question for each task.
- An end that comes more than 30 messages after the stage was last set, and more than eight after every message about the task, is
  still not found, and neither is one that nobody told.
- With 11,000 messages and 433 open tasks, all made up, and eight later messages about each of the tasks looked at, a question is
  ready in 0.3 to 1.4 seconds.
- Rejected: all messages since the stage was set, which are hundreds for an old task, and a look with up to 300 of them found few
  ends (ADR-0492); only the talk around that moment, since an end is often told in answer to a later question about the work.
- Rejected: to take work that was told built as finished once nobody came back to it for months. Nobody said that it ended, and
  built work that was given up looks the same. The owner closes such work at once, as Dropped and with one undo (ADR-0497).
- Checks: `test/store-task-rebuild.test.ts`, where work ends before the last message about it, and `look_talk_goes_on` in
  `tools/acceptance/task_read_eval.py`, where one work that people talk on about is finished and another one broke again. Its
  `--stages first` asks the same with the stages that every project has until its owner sets others, which have no review.
</consequences>
