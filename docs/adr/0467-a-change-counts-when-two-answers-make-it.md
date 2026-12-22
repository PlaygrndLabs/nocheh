# ADR-0467: A change counts when two answers make it

<status>
Proposed on 2026-12-22, after the made-up cases of [ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md) and
[ADR-0459](0459-the-owner-says-how-a-project-works.md) were asked many times each. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (auto update),
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (history scans),
[ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md) (a guess is left out) and
[ADR-0458](0458-a-push-or-a-pull-request-is-read-with-each-groups-chat.md) (news of the code). Accepted once the owner merges it.
</status>

<context>
- Asked the same question twice, a model does not always answer the same. Better words in the instruction and in the question
  took away what it misread each time. What stayed were slips: a case that is right nine times out of ten, and once finishes a
  task that only sounds like the one the message is about.
- Nobody checks a change before it is made (ADR-0433), so a slip stands in the list until someone sees it there. In a history
  scan hundreds of messages are read with nobody watching.
- An answer already says of each change whether it is sure. A slip is as sure as a right change.
</context>

<decision>
- **An answer that changes nothing stands**, as most do. So does one that only says that a listed task is talked about.
- **One that changes something is asked for again**: the same question, by the same model, which sees nothing of the first answer.
  When the two make the same changes, they stand. When they differ, a third answer is asked for.
- **What two answers make counts**, each field with the value that two of them give it. Everything else is a guess, kept as
  ADR-0433 keeps one: left out, and shown under Updates › Left out.
- **The same change** is one to the same task that sets the same stage, people, day, priority and blockers. Which item of a to-do
  list a listed task stands for is one more thing to agree on, and no reason to count two answers on that task apart. A title and
  notes are free words: two answers agree on them when both write them, and the words of one stand. New work has no id yet: it is
  the same when both name the same message, or when their titles share half their words.
- It holds for every read of a message, a reaction or news of the code, and for a history scan, with no switch. A workflow note is
  asked for once: it changes no task.
- One place does it, `services/hermes/second_opinion.py`, for the product and for its check with a real model alike.
</decision>

<consequences>
- A read that changes something costs two or three model calls instead of one, and takes that much longer; all its answers share
  the two minutes a read may take, after which it is asked again later. The card of a history scan, and the count before a
  rebuild, say how many calls it may take, as "3 to 9".
- What a model misreads each time stays wrong: two answers then agree on it. Only better words or more context help there, so
  the check keeps counting what each first answer alone would have done.
- A change that the first answer misses whole stays missed.
- Checks: `services/hermes/test_second_opinion.py`, `services/hermes/test_task_reads.py`, and every made-up case of
  `tools/acceptance/task_read_eval.py`, whose summary counts the first answers alone beside what two answers make.
</consequences>
