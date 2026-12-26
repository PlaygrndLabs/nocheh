# ADR-0531: A portable export leaves out what was removed for good

<status>
Proposed on 2026-12-26, after a review found that the portable export stops on every installation that removed a message.
Follows [ADR-0405](0405-an-old-message-marked-otr-is-removed-for-good.md) and
[ADR-0456](0456-a-removal-reaches-every-copy-of-a-message.md); extends
[ADR-0032](0032-isolated-upgrades-and-portable-memory.md) and
[ADR-0230](0230-portable-export-carries-owner-work.md).
</status>

## Context

- A removal deletes the message but keeps the rows made of it, emptied, so nothing that points at them breaks. Three checks
  of the portable export and import refused exactly that: the export stopped at a row that names the missing message, an
  import refused an emptied row, because its hash is still that of its words, and it refused a reply that carried the
  message, because the hash of what was received cannot be computed again from the reply without it.
- Copies of the message are left in places that catch up later: the removal itself starts two minutes after the hide,
  long-term memory forgets in its own time, and a chat's Hermes history and notes are brought current before its next turn.
- SQLite keeps words that were taken out of a table in its free pages and in its search index until the file is rewritten.

## Decision

1. The export asks Nocheh what was removed (`GET /v1/exports/removals`): the ids of the removed messages, and whether a
   removal is still under way. It stops with `removal_in_progress` while one is, and also when one came in between; then it
   deletes the folder it was writing. An export that takes long-term memory along stops with `memory_still_forgetting`
   while memory still holds a removed message. Memory that the owner disconnected forgets it once it is connected again.
2. Left out are the removed messages themselves, also while a replayed send journal has them back; every record that a
   removal emptied or that rests on a removed message; and in turn every record that needs one of those. A record with
   versions goes whole when its current version goes. The caches of prepared texts stay out as well. The manifest counts
   what was left out. A reference that is missing for any other reason still stops the export.
3. The export file that a chat import keeps stays out, with what was read from it, once any message was removed: it has
   everyone's messages in it, and a removal does not open it (ADR-0456). The manifest names it. The messages that were
   imported from it are exported one by one as ever.
4. A message that carried a removed one is exported as it is now, marked `cut`, with the hash of what was received. The
   import keeps that hash, since everything made of the message names it.
5. The ids of removed messages travel, so the new installation goes on leaving them out, also when a pin, a button press or
   a reply brings one there again. They arrive before the messages. When the new installation still has one of them, from an
   earlier package, the import stops with `removal_in_progress`; it goes on when it is run again a few minutes later.
6. The exported copy of each chat's Hermes history and notes is brought current as its next turn would do it, and its
   database is rewritten. The chat's own files are never changed.
7. A fact that long-term memory forgot, which Honcho cleans up some minutes later, stays behind.
8. A complete package made before a message was removed is refused where the message was removed
   (`portable_package_holds_removed`), before anything is written. An export of the originals alone is taken without the
   message and without the export files that imports kept.
9. What an import keeps beside the tables is exported only for records that no table has any more. The table's own record
   says what holds now, and an import refuses two that differ.

Rejected:

- Keeping emptied rows in the package. Each reader of a package would have to know what an empty row means, and the rows say
  which message was removed and when it was used, but nothing that is of use elsewhere.
- A copy of the kept export file without the removed messages. A basic group and a private chat number their messages
  differently in an export, so a message that came live cannot be told there for sure (ADR-0469).

## Consequences

- An installation that removed messages can be exported, imported, and exported again from there.
- The new installation does not get internal work records whose input held a removed message, such as a prepared context
  and the answer made from it. The answer that was sent is an original of its own and travels.
- A removed message's words can still leave in what the owner keeps: a task made from it, or a message in which someone
  wrote the same words themselves.
- Right after a removal an export is refused for some minutes, longer when it takes long-term memory along.
