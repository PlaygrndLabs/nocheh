# ADR-0473: A rebuild reads only the last week one by one

<status>
Proposed on 2026-12-23, after the owner found five hours too long for one group's rebuild. Refines
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md) (which messages a rebuild reads again on their own),
[ADR-0464](0464-a-message-is-kept-once-however-often-its-chat-is-exported.md) (the reactions it reads) and
[ADR-0467](0467-a-change-counts-when-two-answers-make-it.md) (when a scan asks again). Accepted once the owner merges it.
</status>

<context>
- While a rebuild's scan runs, no message is read in any project, and new messages wait until the rebuild's old ones are read.
- A rebuild's scan reads forty messages with one question, but it read only the messages no read holds. Every other one was read
  again on its own, with a week of its chat: a group with forty messages a day that auto update has followed for two weeks makes
  560 questions, where fourteen would do.
- A week-old message needs no closer look. Its work went on since, and what counts is where the last messages leave it.
- A scan asked for its second answer only once the first had come, and for a third after both. Nearly every window changes
  something, so nearly every one waited two or three times.
</context>

<decision>
- **A rebuild reads the messages of the last seven days one by one, and older ones in its scan.** Seven days is as far back as a read
  is shown its chat. A message with a version of the last seven days, such as an edit, counts as one of them.
- **The reads of those older messages go**, so the scan finds them as it finds any message no read holds, also one whose read was
  left out because auto update was off or the group was in no project.
- **Three kinds of older messages keep their own read**, as it knows more of them than a window shows: a to-do list and what was
  ticked on it, since a read keeps which item stands for which task; a reaction Nocheh received, since a scan shows the ones an
  export lists alone; and a message of someone who may not move tasks, which its read leaves out and a scan would not.
- **A reaction that only an export lists** is read on its own when it was put in the last seven days, and shown by the scan otherwise.
- **A history scan asks for its answers at the same time**; how many, and what counts of them, is
  [ADR-0476](0476-a-history-scan-counts-what-three-of-five-answers-make.md)'s. Every other read asks one after another: most messages
  change nothing, and there one answer is enough.
</decision>

<consequences>
- The count before a rebuild shows it: fewer reads, and a few more windows.
- A window shows the first 500 characters of a message, where a read shows 4,000.
- A to-do list older than a week is read after the scan has read newer messages. Each task says since when it stands as it does
  (ADR-0468), so an old list takes none of them back.
- A window costs all its answers, also when the first two agree.
- A read that went is not made again, for a message asks for its read only when it comes in. What the scan makes of the message is
  in its task's history like any change.
- Checks: `test/store-task-rebuild.test.ts`, `services/hermes/test_second_opinion.py`, `services/hermes/test_task_reads.py`.
</consequences>
