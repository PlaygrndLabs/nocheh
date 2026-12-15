# ADR-0387: A quiet epoch waits for a running notes review

<status>
Amends [ADR-0200](0200-waiting-approvals-survive-reaction-epochs.md) and
[ADR-0208](0208-running-jobs-carry-across-quiet-epochs.md). Proposed on 2026-12-15, after notes reviews of edited
messages on a running install started and never finished, and ended uncertain. Accepted once the owner merges it.
</status>

## Context

- An edit's learning retires the Facts its message's earlier text gave (ADR-0363). A retirement, like any automatic
  revision of a Fact, starts a new, quiet guard epoch. So does a reaction change.
- The edit's notes review runs at about the same time. Its one-time key is bound to the epoch it started in, and it is
  not a background job's run, so it does not carry across a quiet epoch: the broker refuses its next model call
  (`audience_context_changed`).
- A review whose first model call already wrote a note, and whose next call is refused, ends with its notes changed and
  not done. Hermes cannot tell whether it finished, so Nocheh asks again eight times and leaves it uncertain. The rest of
  that review's notes are never written.
- A reply already holds a quiet epoch until it finishes. A notes review, which also writes the owner's notes, did not.

## Decision

A quiet epoch waits for a running notes review:

- An automatic learning batch that moves the epoch (a revision or a retirement) waits with
  `learning_publication_pending` while a notes review runs under the current epoch. It keeps its saved reasoning result
  and tries again, as it does for a reply.
- A reaction change waits the same way, through its deferred `reactions:<epoch>` step.
- A review counts as running when its row is `running`, not paused, bound to the current generation and epoch, and was
  updated in the last five minutes (`notesReviewRunning`). A review runs for a few minutes at most and is observed at
  least every minute, so a lost row never holds a change for good.
- A learning batch that only adds new Facts moves no epoch and does not wait.

## Consequences

- An edit's notes review finishes under the epoch it started in; the edit's Fact retirement publishes right after.
- A Fact revision or a reaction can wait a few minutes while reviews run back to back. Nothing is lost: the change
  publishes once no review runs.
- Owner changes, hides and other non-quiet epochs still end a running review at once, as before.
- Reviews already left uncertain stay as they are.
