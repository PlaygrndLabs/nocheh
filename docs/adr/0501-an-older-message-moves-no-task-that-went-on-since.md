# ADR-0501: An older message moves no task that went on since

<status>
Proposed on 2026-12-25, after a check on made-up chats had one wrong answer to a message from before the end of its task.
Replaces, of [ADR-0468](0468-a-task-says-since-when-it-stands-as-it-does.md), that the code compares no times, for a message or a
reaction that is itself older than the task's stage. Accepted once the owner merges it.
</status>

<context>
- Messages are read in the order they come, but none waits for another one. A message whose picture is still being read, or a
  reaction that Telegram cannot explain yet, is read after newer ones, up to a week later
  ([ADR-0483](0483-a-message-waits-while-no-model-answers.md)). It is read with the chat before it, not with what came after.
- Its question says since when each task stands as it does, and the instruction says that a message from before that changes
  neither the task's stage nor who it waits on. The model keeps to it nearly always: of 31 such questions in Persian, one had a
  wrong answer.
- ADR-0468 left the comparing to the reader, since the day that a report posted late is about is only in its words. When the
  message itself is older, both times are known, and no word is needed.
- A history scan ([ADR-0414](0414-a-history-scan-fills-the-backlog.md)) and a look
  ([ADR-0500](0500-a-look-shows-what-was-said-since-a-tasks-stage-was-set.md)) leave out what is older than the task already.
</context>

<decision>
- **A message or a reaction from before the task came to stand as it does moves neither its stage nor who it waits on**, whatever
  the answer says. Storage compares the two times by the minute, as a question tells them.
- **The rest of what it says of the task counts**: its title, notes, priority, day and blockers, and that people talked of it.
- What is left out stands under Left out on the Updates tab with the reason, "The task moved on after this was sent." The owner
  may still apply it.
- **An edit counts from when it was made.** What someone changes in an old message is news.
- News of the code is not timed so. Its read is shown the chat and the pull requests as they stand now, also what came after it.
- A report posted late stays the reader's to judge: it is newer than the task's stage, and only its words tell of an earlier day.
</decision>

<consequences>
- What a person sets on the board holds against every message sent before that.
- When the newer message was the one that added the task, and did not say how far the work is, an older one that does say so no
  longer sets it. The next message about the work does.
- Rejected: more words in the instruction. The rule is there in one sentence, and more words for a rare case cost others.
- Rejected: to hold newer messages back until the older one can be read. One large file would stop the list of the whole group.
- Checks: `test/store-task-reactions.test.ts`, where a picture and a reaction are read after the message that ended the work,
  `test/store-task-code-reads.test.ts`, where news of the code counts though a person changed the task after it, and the made-up
  cases `read_after_newer*` of `tools/acceptance/task_read_eval.py`, which judges an answer as storage takes it.
</consequences>
