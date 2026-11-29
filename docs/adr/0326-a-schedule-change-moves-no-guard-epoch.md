# ADR-0326: A schedule change moves no guard epoch

<status>
Accepted on 2026-11-29, after a live test: the owner asked in their private chat to stop a schedule. The pause moved the
guard epoch, so every reply running at that moment, in the owner's chat, a group and a member's chat, the owner's own
one included, failed with `guard_context_changed` and ran again. Replies took up to two minutes, their 👀 was cleared
and sent again, and a false "assistant runtime unavailable" problem notice went out. The paused schedule then showed as "not saved".
Amends [ADR-0290](0290-nocheh-grants-schedule-changes-and-fires.md) and the schedule line of
[ADR-0292](0292-chat-notes-carry-into-new-guard-epochs.md).
</status>

## Context

- A schedule's new execution version (a change by asking, a pause, a resume or a removal) advanced the guard epoch,
  requested a Honcho and memory review refresh and recorded the epoch as keeping every chat's notes.
- A reply, a browser run and a scheduled run hold their exact epoch (ADR-0200, ADR-0208), so any epoch stops them all.
  Reactions and learning batches wait while a reply runs (`foregroundReplyActive`); a schedule change did not, and it is
  usually made from inside a running reply.
- A schedule's definition is in no chat's context. What the epoch revoked, that schedule's own fires, the same
  transaction already stops by itself: captured fires are cancelled, running ones get `cancel_requested`, their runtime
  turns close (`runtime_turn_changed`) and their one-time keys close (ADR-0305). A result is withheld for a cancelled
  run or an old execution version (`requestScheduled`).
- Nocheh saved the pause and then moved the epoch. The broker checks the turn's pass again as it relays the answer, so
  Hermes got a 409 (`audience_context_changed` or `runtime_turn_changed`) for a change Nocheh had saved. Hermes counted that as a refusal for good: the
  job stayed inert, shown as not saved, though Nocheh held it paused.
- The other epoch sources were checked. Setup changes move it only for the owner id and the on/off switch; members,
  group on/off and keys use `{epoch:false}`; hides, corrections, project, sharing and people changes, mode changes and
  replaced guarded copies change what chats may read, so they keep their epoch.

## Decision

1. Recording a schedule's new execution version moves no guard epoch and requests no Honcho or memory review refresh.
2. It still stops that schedule's own captured and running fires, closes their runtime turns and their one-time keys,
   in the same transaction, as before.
3. Hermes counts `audience_context_changed` and `runtime_turn_changed` on a schedule post as an answer lost, like
   `guard_context_changed`: its scheduler loop posts the same body again. Nocheh answers it as a duplicate when the turn
   saved it; when it did not, it refuses the body without the turn's grant, and the job shows as not saved after the
   three minutes a lost answer is retried, as before.

## Consequences

- Pausing, resuming, changing or deleting a schedule no longer restarts replies in flight, the one that made the change
  included.
- A running fire of the changed schedule still stops, and sends nothing.
- A change saved just before any other epoch move (a hide, a project change) is no longer shown as not saved, and it
  keeps running. The turn's model hears "Nocheh has not confirmed this schedule yet" instead of "did not save".
- The schedule left "not saved" by the live test stays so until it is resumed or deleted from the Schedules page.
