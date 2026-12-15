# ADR-0382: A paused notes review looks again hourly

<status>
Amends [ADR-0376](0376-a-waiting-background-run-asks-again-at-its-share-of-the-lane.md). Proposed on 2026-12-15, after a
running install's workflow engine database grew about 3 GB a day while 60 paused notes reviews were the only waiting
work. Accepted once the owner merges it.
</status>

## Context

- A notes review the owner pauses keeps its workflow open. Its workflow asked again every 30 s, held to its share of the
  background lane (ADR-0376).
- Each look is one engine step. The engine keeps every step's spans, trace and history rows in its own database, and
  those are kept forever unless the owner sets a history retention.
- With 60 paused reviews and nothing else waiting, they used the whole lane budget of about 1.6 looks a second: about
  138,000 looks and 800,000 spans a day, about 3 GB of disk a day, for work that cannot run.
- A look at a paused review never starts it. A resume opens a new workflow for the review, which starts at once.

## Decision

A notes review's workflow that finds the review paused looks again after an hour instead of 30 s. Every other wait,
including a family the owner paused as a whole, keeps its time.

## Consequences

- 60 paused reviews take 1,440 looks a day instead of about 138,000.
- A resume still starts the review at once, through its new workflow. The old workflow closes at its next look, as before.
- Workflows of reviews paused before this change move to hourly looks at their next look; nothing needs to be changed by
  hand.
- History already written stays until the owner's history retention removes it.
