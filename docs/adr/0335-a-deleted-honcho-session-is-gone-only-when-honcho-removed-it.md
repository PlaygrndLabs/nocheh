# ADR-0335: A deleted Honcho session is gone only when Honcho removed it

<status>
Accepted on 2026-12-01. Fixes a gap in the reads hold of
[ADR-0148](0148-honcho-reads-wait-for-epoch-correction.md) found by the first real-model live chat run.
</status>

## Context

Hiding a message replaces each Honcho session that held it: the valid writes move to a new
session, and the old session is deleted with the facts derived from it. Memory reads wait until
that deletion is done (ADR-0148).

Nocheh marked a deletion done as soon as Honcho answered its `DELETE /sessions/{id}`. Since
Honcho 3.x that call only archives the session (`is_active=false`) and queues the real deletion.
Until the queue runs it, the archived session's messages and facts stay in Honcho, and peer chat
and search still read them: Honcho checks only its own tombstones there, not `is_active`.

In the live chat run, the owner hid every message naming a printer and its replies, the test
waited for memory to stop holding, and a recall in a new session still answered the name,
quoting a hidden message word for word. A hand test that asked hours after a hide passed,
because Honcho's queue had long finished by then.

## Decision

1. A new Nocheh Honcho route, `POST /nocheh/session-state`, answers `live`, `archived` or `gone`
   for one session, from Honcho's `sessions` row. Honcho removes the row in the same transaction
   as the session's messages and facts, so `gone` means nothing of it can be read.
2. Each deletion step of the Honcho engine first reads that state:
   - `gone`: the deletion is done.
   - `archived`: Honcho's queue still has it; the step waits (`waiting`) and looks again later.
   - `live`: facts other sessions derived from it are deleted first, a page at a time, as
     before; then `DELETE` archives it and the step waits.
3. `memory_session_deletions` stays `pending` until the session is `gone`, so the memory hold of
   ADR-0148 lasts until Honcho has really removed it. A waiting step costs one row lookup; the
   workflow looks again after a second.

## Consequences

- Recall and turn-start context can no longer read a hidden message in the short time between
  the hide and Honcho's queue removing the old session.
- Memory stays held a little longer after an owner change: until Honcho's queue reaches the
  deletion, usually seconds, longer while it learns a large rebuilt chat.
- If Honcho's deletion task ever fails for good, the session stays archived and memory stays
  held, as for any unfinished correction. Nothing hidden is read, and the memory status
  (`deletions`) lists the deletion as pending.
- The full tester's `retired_source_leaves_tags` now also checks that Honcho holds none of a
  retired message once memory stops waiting.
