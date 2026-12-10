# ADR-0364: An edit that changes nothing leaves memory alone

<status>
Proposed on 2026-12-10, after a read-only check of a running install found two group messages "edited" with nothing
changed: the edit carried the same message, field for field, with only an edit time added. Accepted once the owner merges
it. Extends [ADR-0357](0357-an-edit-replaces-only-its-own-message-in-memory.md) and
[ADR-0363](0363-an-edit-replaces-its-message-s-own-facts.md).
</status>

## Context

- Telegram can send an edit of a message whose content did not change. On the running install, two such edits each
  took the message out of Honcho with the conclusions resting on it, wrote it again, and asked a learning question about
  it, at model cost. Before ADR-0363 each also left a second Fact.
- Every memory step finds an edit through the message's list of revisions: the latest one is written and learned, and
  earlier ones are forgotten.

## Decision

1. A message's revisions, as memory reads them, leave out a live edit whose message, without its edit time, is the same
   as the revision before it.
2. Such an edit is still captured and kept in the archive; only memory passes over it. A later edit that does change the
   message counts as before.

## Consequences

- An edit that changes nothing costs nothing: no forget, no write, no learning question, and no Fact is retired or added.
- An edit that changes only what the message object holds outside its words, such as a tick on a to-do list or a new
  link preview, still counts, as the message differs.
