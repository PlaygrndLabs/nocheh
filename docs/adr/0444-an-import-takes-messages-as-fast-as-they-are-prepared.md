# ADR-0444: An import takes messages as fast as they are prepared

<status>
Refines [ADR-0440](0440-imported-history-yields-its-slots-to-live-work.md) and [ADR-0352](0352-a-big-export-imports-and-a-file-over-the-limit-is-left-out.md).
Proposed on 2026-12-20, after a running install's workflow engine wrote about 9,000 rows a minute while a Telegram
history import ran, and its free disk fell by about 26 MB a minute. Accepted once the owner merges it.
</status>

## Context

- An import takes 50 messages a batch, one batch after another: about 100 messages a minute. Each message it takes is
  then prepared (files read, secrets checked) by its own workflow run. While live chat runs, imported history is
  prepared one message at a time (ADR-0440): about 20 a minute on that install.
- So the messages taken but not prepared grew by about 80 a minute, to thousands. Each one asked the engine for a slot
  every 10 s, and the engine stores every ask as rows of its run history: about 300,000 rows in 33 minutes for about
  20 prepared messages a minute, where the quiet hour before wrote 420.
- Cancelling an import stops only the taking: every message already taken is still prepared, at the same cost.
- The owner's work history window ([ADR-0144](0144-keep-history-by-default.md),
  [ADR-0111](0111-complete-workflow-history-retention.md)) already removes the engine's rows, its spans included, once
  they are older than its days; it does not stop them from being written.

## Decision

1. An import takes its next batch only while fewer than 100 of the messages it took are not prepared. Otherwise it
   looks again 30 s later. Prepared means finished, failed, skipped or cancelled, as for the import's own progress.
   Once it took every message, the import never waits so: what is left only allows learning.
2. Imported history refused a slot asks again after 20 to 30 s, spread at random, instead of 10 s. Messages an import
   brought together then do not keep asking together, and one of them is nearly always there to take a freed slot.
3. Live work, memory work and the slots each may take are unchanged.

## Alternatives

- Only the import waits (1 without 2): rows fall by about two thirds, but the messages a batch brought ask in step, the
  slot often stands free between their asks, and preparation slowed from about 19 to 14 messages a minute in the
  probe below.
- Each waiting run asks at its share of the lane, as background runs do (ADR-0376): it needs a count of the waiting
  runs in every refusal; with at most about 150 waiting, a fixed spread does the same.
- A 10-15 s spread: as fast, but about twice the rows of 20-30 s.
- A smaller limit: a batch is 50 messages, so preparation would run out of work between batches.

## Consequences

Measured with a probe that runs the real admission code and engine functions on a local engine with the same database
and queue as an install: an import of 50 messages every 30 s, each prepared in 2.5 s, a live message and reply every
minute, 10 minutes each.

| | Prepared a minute | Engine spans a minute | Spans a prepared message | Taken, not prepared, at the end |
|---|---|---|---|---|
| Before | 18.8 | 12,771 | 679 | 762, growing by about 80 a minute |
| Import waits only (alternative 1) | 13.9 | 4,591 | 330 | 111 |
| Import waits, asks spread over 10-15 s (alternative 3) | 21.3 | 3,500 | 164 | 87 |
| This decision (asks spread over 20-30 s) | 19.9 | 1,922 | 97 | 101 |

- The engine's other run history (history, traces) fell in step: all its rows together from about 23,000 to 3,500 a
  minute. Preparation runs as fast as before: 22-23 a minute once each run settled, the most one 2.5 s preparation at a time allows.
- The import takes messages about as fast as they are prepared, so it takes longer to finish taking them, but its
  messages are ready no later: preparation was the slower step and does not slow down.
- A cancelled import leaves at most about 150 messages to prepare.
- When 100 of an import's messages cannot be prepared for a while, for example a provider is down, the import waits
  with them and goes on by itself once they are prepared or closed in Health.
