# ADR-0404: A message marked #OTR is never kept, and an old one marked later is hidden

<status>
Proposed on 2026-12-17, at the owner's request: messages marked off the record are not read, processed or archived.
Amends [ADR-0264](0264-groups-are-read-whole-from-everyone.md) (groups are read whole) and the archive's rule that every
observed message is kept. Reuses the hide of [ADR-0319](0319-hide-a-message-telegram-says-is-gone.md) under a new
authority. Removing an old message for good, rather than hiding it, is a later decision. Accepted once the owner merges it.
</status>

<context>
- People in a group sometimes say something that must not be remembered: a price, a password, a private remark. They
  need a way to say so in the chat itself, without the dashboard.
- Everything a chat app sends lands in the spool, the archive, memory, notes reviews and task reads within seconds, and
  the agent answers from it. A filter after capture would leave copies behind, so the cut has to be at the door.
- Telegram attaches the full message a reply answers, or a pin pins, inside the new message. A message kept for good
  could then carry a skipped one's words.
- An earlier message can only be taken back by an edit or a reply; Telegram never says which messages were deleted.
</context>

<decision>
- A message is off the record when its text or caption holds `#OTR` as a hashtag of its own, in any case, or the same
  keys typed on a Persian keyboard (`#خفق`), after NFKC (`services/off_record.py`).
- The Telegram service leaves such a message out before it writes anything (`Capture.off_record`,
  `services/telegram/capture.py`). The Telegram library and the stored wire batch get only its `update_id`, so polling
  advances and nothing answers, reacts or reads it. Every photo of an album whose caption is off the record is left out,
  also when it comes in a later poll. Health counts how many were left out since the service started.
- A message that replies to, quotes or pins a message that is off the record is kept, with that message cut to its id,
  chat and date, and the quote dropped.
- An edit that puts the tag on a message, or a reply that is only the tag, leaves a content-free mark: an operation of
  kind `telegram_off_record` keyed by chat, message id, update id and, for a reply, the replier's account. Within
  seconds `SourceRetirementRepository.hideOffRecord` hides that message as the owner's hide does, with Nocheh's direct
  replies to it, under authority `off_record`; each mark is checked once (`telegram_off_record_checks`). A reply's mark
  counts only when its sender wrote the message or is the owner. A message the owner already decided about keeps the
  owner's decision; the owner's Undo stands. A mark whose message is not archived yet waits five minutes for it.
- An edit that takes the tag off a message that was never kept is kept from then on, as any edit.
- A Telegram Desktop export's messages that are off the record are never imported.
</decision>

<consequences>
- Nothing of a new #OTR message is stored, not even in the wire batch, so it cannot be brought back.
- An old message marked later stays in the archive, hidden from the agent, memory and task reads, until it is removed
  for good by a later decision. Like any hide, it pauses memory learning for a while.
- A reply with words beside the tag keeps only itself out; it does not take back the message it answers.
- Copies of an old message inside replies kept before it was marked stay in those replies' originals; the agent never
  reads them, since learning and turns drop `reply_to_message` and a hidden message is never quoted.
- The WhatsApp door does not yet leave such messages out.
</consequences>
