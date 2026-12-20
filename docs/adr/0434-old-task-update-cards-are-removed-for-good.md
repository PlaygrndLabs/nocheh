# ADR-0434: The owner removes old task update cards for good

<status>
Proposed on 2026-12-20, when the owner asked that the "Should I make this change?" messages leave the database and
affect nothing later. Follows [ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md). Accepted once the
owner merges it.
</status>

<context>
- Since ADR-0433 auto update asks nobody, but every card it sent before stays archived as Nocheh's message in the
  owner's private chat. Cards are never learned (ADR-0256), yet the archive search and anything that reads the chat can
  still find them, and the changes they asked about are still offered to later reads (ADR-0428).
</context>

<decision>
- `POST /v1/tasks/update-cards/remove` {apply, operation_id}, owner only. With `apply` false it counts: the cards, the
  messages Telegram returned for them, and the changes kept with them. With `apply` true:
  - `SourceRetirementRepository.removeOwnNotices`: every delivered message of the cards' notice ids (found by their
    outbound results' receipts) is hidden under authority `off_record`, unless someone already decided about it, so the
    off-record purge (ADR-0405) removes it from the archive and every copy a few minutes later.
  - The reads those cards came from lose the changes they kept (`task_reads.unsure` emptied), so no later read is shown
    them, and the cards are deleted.
- Telegram keeps the messages in the chat; the owner deletes them there. No route deletes a Telegram message.
</decision>

<consequences>
- After one owner-approved run, nothing of the old cards is left but their hides by id.
- Checks: store tests for the count, the removal and a message already decided about.
</consequences>
