# ADR-0378: A message written again gets a new receipt

<status>
Extends [ADR-0357](0357-an-edit-replaces-only-its-own-message-in-memory.md) and [ADR-0365](0365-an-edit-that-changes-nothing-leaves-memory-alone.md).
Proposed on 2026-12-12, after four long-term memory source runs on a running install waited 31 hours, rechecking every
35-45 s with no attempt. Accepted once the owner merges it.
</status>

## Context

- A write's receipt id is `digest(session, logical)`. When an edit replaces a message's write, the earlier receipt is
  retired, its Honcho write is forgotten, and the session stays (ADR-0357).
- Four messages were each edited once without changing their text. Since ADR-0365 such an edit no longer counts, so the
  original is the message again. A clean-up retired the edits' writes and queued the originals once more.
- Each original's write got the same receipt id as its retired receipt. `INSERT ... ON CONFLICT DO NOTHING` kept the
  retired row, its `receipt:` job ended as superseded, and the source run waited for that receipt to be done and live.
  It never would be, so the run rechecked forever and neither version of the message was in Honcho.
- Each recheck read the message's people and projects again, and the upserts behind that set `updated_at` even when
  the name was the same, so four People and project rows were rewritten every minute or so.

## Decision

1. A record written again in a session where its earlier write with the same identity is retired gets the next identity:
   `digest(session, logical, 'after', retired id)`, followed until an id that is live or unused. The same record always
   finds the same id, so a retry reuses its receipt.
2. An unchanged person name, project name or project label rewrites nothing; only a real change moves `updated_at`.

## Consequences

- A message that becomes current again is written to Honcho again under a fresh receipt, and its source run finishes.
  The old write's forget step and its deletion record stay as they were.
- On the running install the four waiting runs finish on their next recheck after the update: the four messages are
  written back to Honcho and learned again once (a few cents). Repeats add no new Fact or claim (ADR-0358).
- Rereading a message no longer touches People or project rows.
