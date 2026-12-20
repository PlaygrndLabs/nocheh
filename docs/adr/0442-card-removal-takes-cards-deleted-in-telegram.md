# ADR-0442: Removing old cards for good takes those deleted in Telegram too

<status>
Proposed on 2026-12-20, when the removal of old task update cards left out the cards the owner had already deleted in
Telegram, and the owner wants those gone from the database too. Refines
[ADR-0434](0434-old-task-update-cards-are-removed-for-good.md). Accepted once the owner merges it.
</status>

<context>
- When the owner deletes a card in Telegram, the card worker's next edit of it fails with `message_not_found`, and
  Nocheh hides the message under authority `telegram` (ADR-0319). The removal of ADR-0434 hid a card as off the record
  only when nobody had decided about it yet, so such a card stayed hidden but archived: the off-record purge (ADR-0405)
  removes only messages hidden as off the record.
- The removal also deletes the card rows, so a later run no longer finds those messages by their cards.
</context>

<decision>
- `SourceRetirementRepository.removeOwnNotices` takes a message Nocheh hid because Telegram said it is gone: its hide
  becomes `off_record` in a new revision with a history row, so the purge removes it a few minutes later. Any other
  decision stands: the owner's hide or Undo, and a hide already off the record.
- `POST /v1/tasks/update-cards/remove` takes `events` besides: up to 100 event ids of Nocheh's own messages that memory
  never learns (ADR-0256), such as a card whose row is gone. A named event that is not such a message is refused with
  `not_own_notice`; one the purge already removed counts as done.
- A count (`apply` false) reports how many messages it would hide, so the owner sees what a run takes before saying yes.
</decision>

<consequences>
- One run removes every old card, whether or not the owner deleted it in Telegram first; a person's message can never
  be removed this way.
- Checks: store tests for a card hidden after Telegram said it is gone (counted, then taken as off the record with no
  memory pass), a person's message refused, and the owner's Undo left as it is.
</consequences>
