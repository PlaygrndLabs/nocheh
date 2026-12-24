# ADR-0488: An answer about many old messages may take longer

<status>
Proposed on 2026-12-24, before a first task list is built from a whole chat over a provider other than Anthropic. Changes how long
a call of a history scan ([ADR-0414](0414-a-history-scan-fills-the-backlog.md)) may take. Accepted once the owner merges it.
</status>

<context>
- Every call to a model had 90 seconds, because a person or a new message mostly waits for it.
- A question of a history scan holds up to 40 messages, and nobody waits for its answer. Asked about a made-up chat over another
  provider, single answers took 58 seconds in the middle and up to 86, and 1 of 66 did not come in time. About as many
  tokens had taken 42 seconds in the middle half an hour before: a provider's speed changes through the day.
- A late answer is paid for and has no say. When three of a window's five are late, the window is asked again in halves
  ([ADR-0486](0486-a-window-that-fails-is-asked-again-in-halves.md)). In a slow hour that would be many windows.
</context>

<decision>
- **One answer to a window of a history scan has 150 seconds**, and all five of them together 180, so one that failed within 20
  seconds can still be asked for again.
- A read of a message, of news of the code and of how a group works keeps 90 seconds, and 120 in all.
</decision>

<consequences>
- In an hour in which the provider is slow, a scan takes longer and loses no answer.
- When a provider does not answer at all, a window notices it a minute later. It is asked four times before it waits.
- A gateway may end a call sooner by a limit of its own. Then the smaller windows help, as before.
- Checks: `services/hermes/test_task_reads.py` and `test/store-task-rebuild.test.ts`.
</consequences>
