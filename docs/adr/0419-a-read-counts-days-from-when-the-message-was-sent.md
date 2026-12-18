# ADR-0419: A read counts days from when the message was sent

<status>
Proposed on 2026-12-18, when the owner chose to read a day's group messages again with newer rules. Refines
[ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md). Accepted once the owner merges it.
</status>

<context>
- A read told the model today's date at the time of reading. A message read again later, or read after a delay,
  would put "tomorrow" on the wrong day.
</context>

<decision>
- The question's `today` is the day the message was sent, in the owner's time zone; a message without a send time
  uses now.
</decision>

<consequences>
- Reading old messages again sets the same due days as reading them when they came.
- Checks: `test/store-task-reads.test.ts`.
</consequences>
