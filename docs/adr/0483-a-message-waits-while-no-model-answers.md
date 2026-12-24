# ADR-0483: A message waits while no model answers

<status>
Proposed on 2026-12-24, after a model provider refused every call for hours because its account had no credit left. Changes what
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (an hour to get ready, five tries) and
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (five tries of a window) say of a failed call. Accepted once the owner
merges it.
</status>

<context>
- Auto update asked about a message five times within eight minutes and then gave up on it for good. A message whose own secret
  check was not done within an hour was left unread for good. The secret check needs a model too, so in an outage every message
  older than an hour was lost to the task list.
- A history scan stopped as failed 75 minutes after its model stopped answering. A rebuild that met this halfway left half a
  list, and the reads of the last days then went on from that half.
- A call that is refused says nothing of the message and costs nothing. An answer that cannot be used has been paid for, and so
  would each further one.
- An installation can use any provider with the usual chat address, and only one of them holds its model to the schema of the
  answer. A model held to none may put the same answer in a Markdown code fence or a sentence. The secret check has read such
  answers since it met them; auto update read plain JSON alone, so with such a provider every message could have failed.
</context>

<decision>
- **While no model answers, every read waits, for up to a week.** Refused, out of credit, over a limit or out of reach: the read
  that meets it puts all of them off, by a twentieth of the time they have waited so far and at least half a minute. So one call
  finds out for all of them, more and more seldom, and the oldest message is still read first. The read that met it waits twice
  as long: when a provider refuses that one message alone, the others go on.
- **A message waits just as long for its conversation, its files and its secret check**, looked at again after a twentieth of
  the time it has waited, at least five seconds. So does a reaction whose custom emoji Telegram cannot be asked about.
- A week is what a read is shown of the chat before its message (ADR-0438). After it, the message is left unread as before.
- An answer that cannot be used is still asked for five times, a little later each time.
- **A history scan waits for up to a day** and goes on with the window it was at. A day and not a week, because a rebuild's scan
  holds the reads of all messages meanwhile.
- **An answer inside a code fence or a sentence is read**, when it holds one answer and no other. The check with a real model
  reads answers by the same function, so it shows how a provider without the schema does.
</decision>

<consequences>
- After an outage the messages of that time are read by themselves, after a night's mostly within an hour or two: their own
  secret check comes first and has its own pauses.
- They are read late, each with the chat before it. What they tell of an earlier time moves no newer work back (ADR-0468).
- A message that a provider refuses for its own sake is asked about some eighty times in its week, at no cost, and holds the
  others for half a minute each time.
- A message that can never be ready, such as a reaction to one that Nocheh never saw, is looked at some 200 times in its week,
  fewer than in its one hour before.
- Checks: `test/store-task-reads.test.ts`, `test/store-task-rebuild.test.ts`, `test/store-task-reactions.test.ts`,
  `services/hermes/test_task_reads.py`.
</consequences>
