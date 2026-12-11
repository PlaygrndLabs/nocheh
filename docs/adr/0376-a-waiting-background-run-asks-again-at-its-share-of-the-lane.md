# ADR-0376: A waiting background run asks again at its share of the lane

<status>
Extends [ADR-0105](0105-shared-background-engine-queue.md). Proposed on 2026-12-11, after a running install's memory writes waited up to 36 minutes for their first attempt once
about 190 background runs were waiting at the same time. Accepted once the owner merges it.
</status>

## Context

- Every background family (notes reviews, long-term memory, organizing) shares one engine slot
  (`backgroundConcurrency`, limit 1). A sleeping run holds no slot, but each wake takes it for one step.
- Many runs only wait for another step or for the owner: a notes review waits for current memory writes and for the
  review before it (every 10-15 s), a paused review waits for the owner (every 30 s), and a memory source waits for its
  own writes (every 30 s). Each of them asked again at that fixed interval, however many were waiting.
- After a resume, about 190 such runs asked about 12 times a second in total. That filled the slot, so new runs, such as
  the memory writes those reviews wait for, waited longer and longer for their first step. Nothing was broken or stuck
  for good; the lane was full of checks.
- A local engine with the same setup showed the same thing: with 184 runs checking every 10-30 s, a new run's first
  step waited 84 s after four minutes, and the wait kept growing.

## Decision

1. A background run that waits only on another step or on the owner (`prerequisite`, `owner_paused`) asks again no
   sooner than its share of the lane: half a second for each waiting background run, at most five minutes, spread by up
   to half again so runs that woke together don't stay together.
2. A wait due later than that keeps its own time. A run with work of its own (`receipt_pending`, a guard wait, a running
   review) and every reply-side family keep their times.
3. Each process counts the waiting background runs at most every five seconds.

## Consequences

- However many runs wait, together they ask about twice a second, so new work still gets the slot. With the same local
  engine, new runs started in under 4 s most of the time (worst 60 s) and the wait no longer grew.
- When many runs wait, a waiting notes review notices that its turn came up to a couple of minutes later. With fewer than
  about 20 waiting runs nothing changes.
- A paused review that the owner resumes starts at once, as before: a resume opens a new workflow.
