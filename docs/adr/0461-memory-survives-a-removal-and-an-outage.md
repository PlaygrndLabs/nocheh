# ADR-0461: Long-term memory survives a removal and an outage

<status>
Proposed on 2026-12-22, after removing one message on a running install emptied its chat's long-term memory. Accepted
once the owner merges it. Extends [ADR-0357](0357-an-edit-replaces-only-its-own-message-in-memory.md) from edits to
removed messages and changes its points 3, 6 and 8; repairs
[ADR-0100](0100-durable-embedding-egress-cooldown.md) (what counts as one more failure); adds runs by itself to
[ADR-0153](0153-owner-reruns-and-replaces-honcho-memory.md)'s Retry failed learning; extends [ADR-0388](0388-the-owner-marks-a-failed-task-as-seen.md) (Mark as seen); keeps
[ADR-0405](0405-an-old-message-marked-otr-is-removed-for-good.md) and
[ADR-0456](0456-a-removal-reaches-every-copy-of-a-message.md) (a removed message leaves every copy).
</status>

<context>
Four things together emptied the chat:

- A hide of a message that memory had learned replaced its whole session in Honcho. The old session and every fact
  learned from the chat were deleted first; then every message was written again, in one burst.
- The burst met a short provider outage. The memory gateway pauses embeddings after a failed call and doubles the pause
  after each further failure in a row. It counted seven calls of one burst that failed within seconds as seven in a
  row, so the pause was an hour instead of a minute.
- Honcho gives a learning task up for good on the first answer it gets from a paused gateway, and never runs it again.
- Nothing said so. Nocheh's own work had ended well, so Health showed Ready; only Memory › Long-term › Re-run counted
  the failed learning.

An edit already forgets only its own earlier text (ADR-0357). That was not enough for a removal: the tombstoned message
stayed in Honcho's tables, its words stayed in the session's summaries, and Honcho's next batch could still read it.
</context>

<decision>

```
hide, consent withdrawn, removal for good ──► correction sweep finds each write that may not stay
     ──► is a write left in that session that may stay?
           no  ──► the session is replaced, as before
           yes ──► the write alone is forgotten; memory reads wait until it is
                   ├─► a summary or a dream running? ──► wait
                   ├─► learning is reading it? ──► what it wrote is not saved; it learns the rest again
                   ├─► delete: the message, its embedding, citations and queued tasks, the facts resting on it
                   │          or on a batch that read it, corrections of those, the summaries that may hold it
                   └─► learn again: of each fact that went, the newest other message by the person it is about;
                       Honcho makes the summaries again

model outage ──► failures in flight together count once ──► learning waits (1 min, doubling to 1 h), deletions go on
     task still fails after its tries ──► failed ──► runs again after 10 min, 1 h, 6 h, 24 h ──► then waits for the owner
     task refused by the provider ─────► failed ──► waits for the owner
     Health: "Long-term memory couldn't finish N learning tasks"
```

1. The correction sweep forgets each write that may no longer be in memory by itself, in the same job an edit uses. A
   source that may still be learned, only not as it was written, such as a message that quoted a hidden one, is learned
   again. A session with no write left that may stay is still replaced. No removed write is forgotten before the sweep is
   done, as it may still find another removed message; then up to 500 of one session go together, so that none of them
   is learned again for another.
2. The plugin's `POST /nocheh/message-forget` does one session's messages in one transaction: it deletes the messages
   with all that Honcho keeps of them, instead of a tombstone. `removed` says that the words must not stay anywhere.
   Then each conclusion whose batch read the message goes too, also as one of the earlier messages that learning is
   shown, with the owner's correction and the wall copies made of it, and so does every summary made after it. An edit
   does not ask for this, so its chat keeps them; it notes on each such conclusion, and on a correction of one that
   went, that it read the replaced text. The call waits for a running summary, dream or wall copy, but not for learning:
   before learning saves what it wrote, it looks whether every message it read is still there. If one has gone, it saves
   nothing and learns the rest of its batch again. A save and a removal never overlap. An error of Honcho's never counts
   as forgotten: the job asks again.
3. A removal also forgets again every text of that message that an earlier edit had replaced, whether or not its last
   text was ever learned: a summary or a noted conclusion may still hold it.
4. Reads of long-term memory wait until every removed write is forgotten, as they waited for a replaced session.
5. The gateway counts a failure as one more only when its call was let through after the failure before it was counted.
6. The learning worker waits through an outage. No model work starts during the wait, and the task goes back without a
   mark against it when the pause or a spending limit is the cause, else up to six times. A summary waits the same way,
   and so does learning that was saved for the speaker and not for a memory wall, or the other way round: Honcho itself
   says nothing of either. Deletions, copies into a memory wall and other work that asks no model go on. Honcho embeds
   what it learned only after it paid the model for it. So after a failure the worker embeds one word first: while that
   fails, learning waits, pays for nothing, and no try counts. Nocheh's own learning of a message (Facts) waits for
   Honcho's at most an hour, then goes on without it, as a spending limit can hold Honcho's for days.
7. A learning task that fails for good is marked and run again up to four times, ten at a time. One refused by the
   provider (a 4xx answer) is not, as it would be refused again. Tasks that failed before this version carry no mark:
   learning costs money, so they wait for the owner's Retry.
8. Health counts the learning that failed, says how much of it Nocheh runs again by itself, links to Memory, and lets
   the owner mark it as seen. The mark is on each failed task, so a task that fails after it shows. The count is asked
   of Honcho at most once a minute.
</decision>

<consequences>
- Removing one message costs the learning of a few messages, not of its chat, and the chat's other facts stay while it runs.
- A fact that rests on the removed message and on others goes, as its words may come from the removed one. The newest
  other message by the person it is about is learned again, which may not bring the same fact back. The same holds for
  the few facts learned just after the removed message, which had read it.
- Facts already lost by earlier rebuilds do not come back by themselves; the owner's Retry or Re-learn does that.
- The plugin now writes Honcho's own tables. `--only upstream --files plugin` runs its deletes and the worker's waits on
  Honcho's real tables and queue code, and the Upgrade checks run it when these files change.
- An engine without `forgetWrites` keeps the session replacement.
- Checks: a store test removes one message of a chat and asserts that no session is replaced; tests on Honcho's real
  tables cover the deletes, the summaries, a busy worker, an outage, a refusal and the runs after it.
</consequences>
