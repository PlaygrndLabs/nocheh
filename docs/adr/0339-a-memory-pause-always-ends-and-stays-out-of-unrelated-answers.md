# ADR-0339: A memory pause always ends and stays out of unrelated answers

<status>
Accepted on 2026-12-02. Found by the real-model live chat run: after the owner hid some messages, two approval-card
replies ended with "memory is still syncing after a correction … treat the printer's name as unconfirmed". Amends the
agent side of [ADR-0221](0221-limited-memory-is-context-not-reply-text.md) and the note of
[ADR-0148](0148-honcho-reads-wait-for-epoch-correction.md); extends [ADR-0335](0335-a-deleted-honcho-session-is-gone-only-when-honcho-removed-it.md).
</status>

## Context

An owner change, such as hiding a message, pauses long-term memory in every chat until the change's correction sweep
is done and Honcho has removed every replaced session (ADR-0148, ADR-0149, ADR-0335). Meanwhile each turn gets no
long-term memory and the note "Long-term memory is being corrected after an owner change, such as a retired message".

Measured on the development install (read-only): a change waited 1 s to 9 min for its sweep, and a replaced session
waited up to 5 min for Honcho to remove it, 25 to 80 min on two busy November days. In the live chat run each hide
paused memory for about 9 to 13 minutes. The agent read the note as news that some earlier fact had changed and cast
doubt on an unrelated answer.

Code review also found three ways a pause never ends:

1. **A moved epoch closes the job.** A sweep page and a deletion check work at the epoch current when they run. When the
   epoch moves during one, for example on a reaction, `guard_context_changed` closed the job as superseded. A reaction
   asks for no sweep of its own, so nothing ran again until the next owner change. A deletion is asked for once, so its
   row stayed pending for good.
2. **Detached memory closes a deletion.** Detaching while a deletion was running closed it as retired. Detached memory
   keeps its workspace, so after attaching again the row stayed pending for good.
3. **Honcho never retries a failed deletion.** Its task is marked processed with the error, and a second `DELETE` of an
   archived session finds no session. The session stays archived, so it never reads as gone.

## Decision

1. **The note names no change.** While paused, a turn reads: "Long-term memory is paused for a few minutes of routine
   upkeep; it does not mean any fact changed. Current context, native notes and archive search remain available."
   `limited_memory` and `syncing` stay as they are.
2. **The agent mentions memory status only when it matters.** `reply.common` says: when long-term memory is limited or
   paused, mention it in a few words only if the answer needed long-term memory it could not read, never cast doubt on
   other answers because of it; syncing needs no mention.
3. **A sweep or deletion step that meets a moved epoch runs again** a second later (`holding` in
   `src/stores/workflow-operations.ts`). A sweep always works at the current epoch, so running again is always right.
4. **A deletion waits while memory is detached** rather than closing; a fresh start still retires the workspace and its
   deletion rows.
5. **The plugin queues a failed deletion again.** While a session is archived, each check calls
   `POST /nocheh/session-delete-again`. When no deletion task of the session waits, it queues one with Honcho's own
   `enqueue_deletion`, at most three times while Honcho keeps the failed ones (30 days). A failed call only waits.

## Consequences

- An approval card, or any answer that needs no long-term memory, no longer mentions a pause.
- Every pause ends once its work is done, without a later owner change. A deletion that fails three times in a row
  still waits; the pending count on Memory › Long-term shows it.
- How long a pause lasts is unchanged. It still covers every chat, a restore pauses as a hide does, and each epoch
  starts the sweep again from the first receipt. Shortening it is a separate decision.
- Checks: `test/honcho-workflow.test.ts`, `test/memory-engine.test.ts`, `test/store-native-memory.test.ts`,
  `services/honcho/test_provenance.py`. The agent side is checked by the routine real-model live chat run (the approval
  cards come right after a hide).
