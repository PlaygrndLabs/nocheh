# ADR-0486: A window that fails is asked again in halves

<status>
Proposed on 2026-12-24. Changes what [ADR-0414](0414-a-history-scan-fills-the-backlog.md) says of a window that failed, and when
the pauses of [ADR-0483](0483-a-message-waits-while-no-model-answers.md) begin. Accepted once the owner merges it.
</status>

<context>
- One question of a history scan holds up to 40 messages. An answer to it takes 40 to 60 seconds with one provider and longer with
  another that thinks more, and every call to a model has 90 seconds.
- A window whose answers take longer than that fails however often it is asked. Late looks like out of reach, so since ADR-0483
  the scan would have asked the same question for a day, paid for each time, while a rebuild's scan holds the reads of all new
  messages. An answer that is cut off for its length fails the same way, and there the scan gave up after five tries.
- How long an answer takes depends on how much there is to tell, and so on how many messages it is asked about.
</context>

<decision>
- **A window that fails is asked again at once with half as many messages**, and half as many characters, up to three times in a
  row: 40, 20, 10, 5. The messages left out come with the next window.
- After a window that works, the next one has all 40 again.
- Only a window of the smallest size waits as before: a longer time after each try while no model answers, up to a day, and up to
  five tries in all when its answers cannot be used. No message is passed over.
- Why it failed is not looked at. When a provider refuses every call, the three smaller questions cost nothing and are over
  within a minute.
</decision>

<consequences>
- A window that is too much for the provider costs one more minute and one more paid question, and the scan goes on.
- When half of all windows are too much, every second question is lost: a scan does not remember which size works. A made-up chat
  asked in real windows shows that before a rebuild.
- `halved` in `task_scans` shows how small the window is that a scan is at.
- Checks: `test/store-task-rebuild.test.ts`.
</consequences>
