# ADR-0375: A review covers others only once every fragment ran

<status>
Proposed on 2026-12-11, from a code reading of ADR-0373 before it went live. Accepted once the owner merges it.
Amends decision 2 of [ADR-0373](0373-a-window-of-messages-gets-one-notes-review.md).
</status>

## Context

- A long notes review runs as fragments. Each fragment reads only its own slice of the input, but every fragment records
  the whole window of messages.
- ADR-0373 counted one started fragment as covering the whole window. After a 9-photo album, one done fragment from each
  of several photos would have withdrawn the waiting fragments of the photo kept to be reviewed, so about 5 of its
  8 slices would never have been read. Two partly run copies could also withdraw each other.

## Decision

1. A source's review covers another source only when every one of its fragments in this generation counts: started,
   finished or uncertain, or, when a source is queued, waiting under the current binding.
2. A source with a paused or failed fragment covers nothing.
3. A waiting fragment is still withdrawn before it starts only by a review whose every fragment started or finished.

## Consequences

- The window is always read whole by at least one review before any copy is dropped.
- Copies queued before ADR-0373 that already ran in part keep running until one copy has run whole; the rest are then
  dropped. A paused copy stays paused until the owner resumes it.
