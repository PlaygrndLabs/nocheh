# ADR-0457: Older messages with a hashtag are counted, then removed once

<status>
Proposed on 2026-12-22, at the owner's request: messages saved before a hashtag was on the list are removed too, once, after
the owner has seen how many there are. Follows [ADR-0455](0455-the-owner-chooses-the-off-the-record-hashtags.md) and
[ADR-0456](0456-a-removal-reaches-every-copy-of-a-message.md). Accepted once the owner merges it.
</status>

<context>
- A hashtag counts for messages from when it is on the list. What was saved before stays, also a password marked
  `#credential` months ago.
- Export files that earlier imports kept still hold the messages those imports left out.
- A removal for good cannot be undone, so nobody should start one without knowing what it takes.
</context>

<decision>
- `./bin/nocheh archive remove-off-record` counts and changes nothing. It prints the numbers and a code, never a word of a
  message. `--commit CODE` removes exactly what was counted: if anything was added or changed since, it stops.
- It reads the archive with the same rules as the Telegram service and imports: the newest version of each message, albums,
  and a reply of nothing but a hashtag. A message that is saved only inside another one counts as well, marked or answered
  so by its writer, the owner or a member.
- What came live decides over an export's copy of the same message.
- Nocheh's direct replies go with their message. A message the owner had hidden goes; one the owner brought back stays,
  with its replies.
- The messages are hidden in one step, and the removal worker removes them a few minutes later (ADR-0456).
- An import's kept export with marked or removed messages is replaced by a copy without them, and the old one is removed. An
  uploaded export that was never checked with these hashtags is deleted, and must be uploaded again.
- It stops while an import runs.
- It is a command, not a button. The owner needs it once for each change of the list.
</decision>

<consequences>
- Tasks made from a removed message stay. The count says how many there are.
- It does not reach Telegram itself, WhatsApp and browser messages, backups made before it, delivery logs, or what a
  carried message without a chat or number holds; the last are counted as `unnamed`. A kept export whose upload stopped partway can't be read, so it is only
  counted, as `exports_unread`.
- Long-term memory pauses while it forgets them, and Nocheh checks its archive again in the background. Both happen once
  for all of them, as they do for one hidden message.
</consequences>
