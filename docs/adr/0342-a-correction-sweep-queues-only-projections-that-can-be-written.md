# ADR-0342: A correction sweep queues only projections that can be written

<status>
Accepted on 2026-12-05. Found by measuring memory pauses on the development install after
[ADR-0339](0339-a-memory-pause-always-ends-and-stays-out-of-unrelated-answers.md). Narrows the learned stage of the
correction sweep in [ADR-0148](0148-honcho-reads-wait-for-epoch-correction.md).
</status>

## Context

An owner change pauses long-term memory until its correction sweep is done and Honcho has removed every replaced
session (ADR-0148, ADR-0335, ADR-0339). The sweep's learned stage queues a `projection:` job for each learned entry that
has no live write of its active revision. Honcho, memory review and organization share one background slot.

Measured read-only on the development install (four bursts of owner changes on 2026-11-28 and 11-29):

- Pauses lasted 2 to 11.5 minutes. Honcho runs waited 86 to 225 s at the median, and up to 18.5 min, before their first
  step.
- Each sweep queued about 290 `projection:` jobs, and every one ended refused (`learned_memory_not_found`, closed as
  superseded). The entries' evidence could not be learned or read in their space, so the same entries were queued
  again by the next sweep.
- Those jobs drained over about 25 minutes. The next change's sweep waited about 6 minutes behind them.

## Decision

1. **The sweep asks first.** Before it queues a projection, the learned stage calls `memory.projectable(id, binding)`.
   It runs the projection's own reads (`projectionRead` in `src/stores/native-memory.ts`): the entry, the space of its
   first evidence, and `learned.read` with the same evidence check.
2. **Only a lasting refusal skips the job.** `learned_memory_not_found` or `memory_refresh_required` means the job
   would be refused until an owner change moves the epoch, and that change sweeps again (one exception below). Any
   other refusal or error,
   such as a source not yet in a chat or a guarded copy still being prepared, still queues the job as before, so the
   check can never stop the sweep. Only a moved epoch fails the sweep step, as before, and it runs again (ADR-0339).
3. **Nothing else changes.** The projection job keeps its own checks, and every other caller of `queueProjection`
   works as before.

## Consequences

- A sweep no longer fills the background slot with jobs that are always refused, so the next change's sweep and its
  deletions start sooner. The gain is largest when the owner hides several messages in a row.
- A refusal can also end without an epoch move: Nocheh added back to a group it was removed from (ADR-0253). Its
  skipped entries then wait for the next sweep. Before, they were written only when the add came before their refused
  jobs ran.
- Each unwritten entry is read twice when it can be written: once by the sweep and once by its job. Both reads are
  plain database reads.
- Not changed: the memory review's full re-check during a pause, the deletion of a long chat's old copy waiting behind
  its new copy, the pause covering every chat, and the one shared background slot. The pause is measured again before
  any of these changes.
- Checks: `test/honcho-workflow.test.ts`, `test/store-native-memory.test.ts`.
