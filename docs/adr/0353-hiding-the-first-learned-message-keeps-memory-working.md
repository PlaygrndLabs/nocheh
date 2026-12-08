# ADR-0353: Hiding the first learned message keeps memory working

<status>
Proposed on 2026-12-08, after a check of a fresh install found long-term memory stopped by one hide. Accepted once the
owner merges it. Extends [ADR-0109](0109-standard-honcho-entity-model.md) and
[ADR-0335](0335-a-deleted-honcho-session-is-gone-only-when-honcho-removed-it.md).
</status>

## Context

- Honcho memory has one workspace per installation. Nocheh's own memory requests run as an owner reader whose turn is
  a message: Honcho's model and embedding calls through the provider gateway, the space-owner write of a group's
  message, and the dashboard's recall and search. That message was always the workspace's `root_reference`, the first
  message the memory learned from.
- Every prepared request checks that its reader can read its turn's message. Once the owner hid that first message
  (here Nocheh's own group-join notice, hidden during a clean-up), every such request was refused with
  `turn_source_denied`: Honcho could neither learn nor recall anything, and its learning tasks failed.
- The same happened if the first message became unreadable any other way, such as its group no longer being served.

## Decision

```
current(workspace) ──► anchor(binding)
                         ├─ first learned message, owner can read it, not a reaction ──► that message
                         └─ else earliest learned message (receipts, oldest first) the owner can read, not a reaction
                                                         ──► that message (the first message again if none)
```

1. `NativeMemoryRepository.anchor` chooses the turn of Nocheh's own memory reader: the first learned message while
   the owner can read it, else the earliest other message the workspace learned (`memory_ingestion_receipts`, by
   first receipt) that the owner can read, by `access.readable` as `canRead` decides it. A reaction is never chosen:
   a later reaction makes it unreadable with no owner change.
2. The choice is kept per workspace and guard binding. A hide, its undo, and any other owner change that could make the
   choice unreadable move the guard epoch, so the choice is made again then. Every process makes the same choice from
   the same data.
3. `root_reference` itself is unchanged: it still names the workspace's first message and stays the source of its
   stored memory results, which needs only that the archive holds it.
4. When no learned message can be read, the first message stays the turn and requests are refused as before. A check
   that fails (for example, the epoch moved meanwhile) keeps the first message for that call, logs
   `memory_anchor_unchecked` and is tried again on the next call.

## Consequences

- Hiding any one message, the first included, leaves long-term memory learning and recalling; undoing the hide brings
  the first message back as the turn.
- Learning tasks Honcho already failed before this fix stay failed until they are run again.
- The first choice in each epoch reads a few rows; later calls in that epoch read none.
