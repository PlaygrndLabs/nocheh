# ADR-0506: An edited message shows what the edit brought

<status>
Proposed on 2026-12-25, after a test with messages that were edited when their work had gone on. Extends
[ADR-0468](0468-a-task-says-since-when-it-stands-as-it-does.md) and
[ADR-0501](0501-an-older-message-moves-no-task-that-went-on-since.md). Accepted once the owner merges it.
</status>

<context>
- An edit that changes the words of a message is read like a new message, at the time of the edit. The reader sees what the message
  says now ([ADR-0451](0451-the-agent-reads-a-message-as-it-is-now.md)), and not what in it is new.
- Whoever corrects a word in a request of last week asks for nothing new. To the reader it was a request of this minute, so work
  that was finished, or in other hands, since then could go back to where the old words had it.
- In two real groups 98 edits in nine days changed what a message says. 71 came within five minutes and 13 after more than an hour.
</context>

<decision>
- **The question marks what an edit brought**: in the words of the message as they are now, each part that the version before it did
  not have stands between `{+` and `+}`, the way a word diff shows it. A tick set in a written list is such a part.
- **It gives two times**: `at`, when the message was edited, and `first_sent`, when it was first sent.
- The instruction says what that means: the marked parts are the news, and the rest is as old as `first_sent`, so a task may stand
  for it already, or have moved on since. What the news means for a task is for the reader to judge.
- **The version before is only compared with.** Nothing of it is shown, so ADR-0451 holds, and words that an edit took out leave no
  trace.
- When Nocheh does not have the version before, or its read was given up or still waits, nothing is marked and there is no
  `first_sent`: all of the message is news to the list.
- A to-do list gets neither: each of its items says what was just done to it.
</decision>

<consequences>
- 32 made-up messages were edited 90 minutes to five days after they were sent. Before, 9 of them put work back to where the old
  words had it. Now none does, and no tick or line that an edit brought is missed.
- Rejected: the two times alone, with a sentence that what an edit must have added is new. The reader then missed ticks that were
  set late in a written list, for it could not tell which words were new.
- Rejected: to take an edit for as old as its message. An update added to a report would count for nothing.
- Rejected: to show the reader what the message said before. The agent never reads an earlier version.
- Checks: `test/edited-words.test.ts`, `test/store-task-reads.test.ts`, and the made-up cases `edit_*` of
  `tools/acceptance/task_read_eval.py`.
</consequences>
