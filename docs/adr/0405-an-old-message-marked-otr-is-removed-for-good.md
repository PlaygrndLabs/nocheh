# ADR-0405: An old message marked #OTR is removed for good

<status>
Proposed on 2026-12-17, at the owner's request: a message edited or replied to with `#OTR` must be removed fully, not
hidden. Completes [ADR-0404](0404-a-message-marked-otr-is-never-kept.md). Amends the archive's append-only rule for this
one case only. Accepted once the owner merges it.
</status>

<context>
- ADR-0404 hides an old message once an edit or a reply marks it. A hide keeps the original, and the owner can undo it.
- The owner asked that such a message not exist anywhere afterwards, not even in the archive's message store.
- The app's own database roles can only add archive rows; they cannot delete or rewrite one. Retention already removes
  rows from a local worker beside the database, under the installation administrator.
- A message's words also live outside its own rows: guarded copies, readings, saved contexts, Facts and People claims,
  the poll batch that carried it, and the copy Telegram puts inside every reply to it or pin of it.
</context>

<decision>
- A worker beside the database (`src/stores/off-record-purge.ts`, started by the store's entrypoint) checks every minute
  for messages hidden under authority `off_record` more than two minutes ago and not yet removed. The two minutes let a
  reply that was running for the message stop first.
- For each one it first records the message's event ids (`off_record_purged_events`), so every hidden check still holds
  if it stops halfway; the next round finishes.
- Replies and pins that carry the message keep it only as its id, chat and date; a reply's quote of it is dropped. Their
  guarded copies are recut to match, so they still match their archive row.
- Every derived record, guarded copy, fragment or prepared value that names one of its ids, or holds its longest run of
  words, loses its content. Facts and People claims learned from it are retired with their words emptied. The rows stay,
  so nothing pointing at them breaks.
- Its source observations, revisions, file records, events and the poll batches that carried it are deleted from the
  archive in one transaction. Its files are deleted when no other row uses them. `off_record_purges` records what was
  removed, by object id and counts only.
- The owner's own hide is never removed this way, and an owner decision on a message still wins over a mark.
</decision>

<consequences>
- A removed message cannot be brought back; Undo has nothing to restore.
- Memory forgets it through the hide itself: Honcho's sessions are rebuilt without it and the old ones deleted
  ([ADR-0335](0335-a-deleted-honcho-session-is-gone-only-when-honcho-removed-it.md)); a chat's agent history drops it at
  that chat's next turn ([ADR-0123](0123-retired-sources-leave-native-history.md)).
- Backups taken before the removal still hold it until they expire: nightly ones after three nights, manual ones when
  deleted. Workflow run history and logs never held message text.
- A copy whose words were changed (a summary, a translation) that names neither its id nor a long run of its words is not
  found.
- An album marked later loses only the photo whose caption was edited.
- The database container now mounts the file store, to delete the message's files.
