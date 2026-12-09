# ADR-0357: An edit replaces only its own message in memory

<status>
Proposed on 2026-12-09, after a check of a live install found every message edit relearning its whole chat.
Accepted once the owner merges it. Amends [ADR-0154](0154-message-edits-replace-honcho-writes.md); extends
[ADR-0335](0335-a-deleted-honcho-session-is-gone-only-when-honcho-removed-it.md) and
[ADR-0348](0348-each-message-is-learned-once-and-names-its-sender.md).
</status>

## Context

- Honcho has no call that removes one message, so ADR-0154 replaced every session that held an edited message's
  earlier text. A conversation session holds its whole chat, so one edit deleted the chat's session, wrote every
  message again and had Honcho learn them all again.
- While a replaced session waits for Honcho to remove it, all long-term memory reads pause.
- On one live install, 17 edits (to-do list ticks and edits of older messages) caused 11 rebuilds of 3 chats, one
  chat 3 times in a minute. 57 of 80 facts were learned again, at model cost, and a batch of facts Honcho saved into a
  session deleted a moment earlier was lost.
- An edit was written with Telegram's `edited_message` and `edit_date`, so Honcho learned facts such as "X edited a
  message".
- A session deletion recorded 0 facts removed, because it counted only facts other sessions derived from it, not the
  session's own.

## Decision

```
edit ──► wait until its message has had no newer edit for 5 min
     ──► retire the earlier text's receipts ──► unwrite job per receipt
     └─► write the edit to the same sessions, as a plain message

unwrite job ──► Honcho still learning from it? ──► wait
            ──► delete the facts resting on it (Honcho's own delete), page by page
            └─► mark the message deleted (Honcho's tombstone) ──► done
```

1. An edit of a live message waits until that message has had no newer edit for `editSettleMs` (5 minutes), so a
   burst of edits, such as ticks on a to-do list, is learned once. A message as first received and an imported copy
   are learned at once.
2. The earlier text's receipts are retired and each gets an `unwrite:` job and a `memory_write_deletions` row. The
   edit is written to the same sessions. No session is replaced and memory reads do not pause.
3. The Honcho plugin's `POST /nocheh/message-forget` waits while Honcho has unfinished queue work for the message. It
   then returns the live facts that cite it or came from its batch, with their descendants. Nocheh deletes them with
   Honcho's own conclusion delete. Once none remain, the plugin sets the message's `deleted_at`, which every Honcho read
   already honors.
4. A write whose answer was lost is looked up by its receipt; one never sent has nothing to forget.
5. An edit reads to memory as the message it now is: `edited_message` becomes `message` and `edit_date` is left out.
6. A correction sweep that meets an earlier revision forgets that write the same way, instead of replacing its
   session.
7. A session deletion counts the session's own live facts as removed when it starts.
8. An engine without `forgetWrites` keeps ADR-0154's session replacement. The owner's "Re-learn chats" and owner
   changes such as a hide still replace sessions as before.

## Consequences

- An edit costs Honcho one message's learning, not its chat's, and leaves the chat's other facts in place.
- Facts that rested only on the earlier text go; a fact Honcho drew from several messages of the same batch goes too
  and may not come back from the edit alone.
- An edit reaches memory 5 minutes after it is made, or later while edits continue.
- Facts already learned twice by earlier rebuilds stay until the owner replaces long-term memory.
