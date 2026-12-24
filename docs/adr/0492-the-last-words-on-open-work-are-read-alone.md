# ADR-0492: The last words on open work are read alone

<status>
Proposed on 2026-12-24, from a look at the work that a rebuild leaves open. Extends
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (history scans),
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md) (rebuilds) and
[ADR-0464](0464-a-message-is-kept-once-however-often-its-chat-is-exported.md) (a read of one exported reaction), and changes how
[ADR-0491](0491-a-long-list-shows-the-work-touched-last.md) shows the task a message is tied to. Accepted once the owner merges it.
</status>

<context>
- A window of a history scan holds 40 messages and the reactions put meanwhile, and its reader passes over some of them. What it
  passes over leaves no trace: the task stays open although a tick stands on its very message, or "it is online" under it.
- The hardest are those that say little by themselves: a tick on the picture that was sent with an ask, or an answer to an answer.
- One message or reaction read alone, with the week of chat before it, is what the reader does all day, and there it misses little.
  So a rebuild reads the last week one by one, but that takes too long for a whole history.
- Tried before: more words of instruction for a scan, smaller windows, and a second look at each open task. None found more
  without new mistakes, or it found few of the ends it was meant for.
</context>

<decision>
- **When a history scan has read the last message of a group, the last words on open work are read alone.** These are the answers,
  and the reactions that only an export lists, that nothing ties to a task and that came after the last news of the work. They
  stand on a message the work came from, on the rest of that one's post, or on such an answer in turn.
- The rest of a post is what the same person sent in a row with it, within three minutes, in answer to the same message or to none,
  and that nothing ties to a task. What stands between two posts about other work is part of neither.
- **The question is the one of a live read**, with no new instruction: the message or reaction as of its own time, what it is on
  with the tasks that one was about, the chat before it, and the list. A picture with no words is shown by the message it was sent
  with. A part of a post that has words of its own is shown without the tasks, since it may be about something else.
- **It changes only the work that it may be about.** Like the scan it counts whoever said it, and what it changes is as old as the
  word. It is left out when the work has later news by the time it is read, or when the message it is on was itself read and is
  about something else.
- **These reads wait until no other read waits**, so new messages go first. Each is asked for once, at most 500 in a group, the
  newest. A scan of the messages since some day has the words since that day read. A new rebuild reads all of it again in its scan.
- The owner can have this done for a list that a scan built before: `POST /v1/tasks/last-words` counts the reads, and with `apply`
  asks for them.
- The task a message is tied to is shown in full, also when more than 60 open tasks were touched after it.
</decision>

<consequences>
- The model calls of these reads, one to three each, come on top of the count that is shown before a scan or a rebuild, since only
  the scan can tell which words it passes over.
- Work whose end stands in a message that neither answers it nor is a reaction on it stays open, as does work whose end nobody told.
- Work that the scan finished in error is not looked at again.
- Checks: `test/store-task-rebuild.test.ts`, `test/store-task-reads.test.ts`.
</consequences>
