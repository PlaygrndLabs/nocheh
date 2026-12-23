# ADR-0470: An exported message is found a few seconds apart

<status>
Proposed on 2026-12-23, after an import of a basic group stored nine messages a second time that Nocheh had received itself.
Refines [ADR-0464](0464-a-message-is-kept-once-however-often-its-chat-is-exported.md) (how a message of an export is found).
Accepted once the owner merges it.
</status>

<context>
- Telegram numbers a basic group's messages for each member, so the archive finds one that Nocheh received by who sent it, the
  second it was sent and its words (ADR-0464).
- Telegram also dates such a message for each member. Most copies have the same second. In that import nine had not: Nocheh's
  copy was a second later than the one in the export. Each was stored again, and the reactions an export lists went to the
  second copy.
- Looking in more seconds does not do by itself. People send several photos without words, or say the same twice, within the same
  seconds. A message taken for its neighbour is lost when Nocheh lacks it, and puts a reaction on the wrong photo when it does
  not.
</context>

<decision>
- **Side by side.** The importer, which sees the whole chat, tells beside each message the row that its sender sent close
  together: each by its second and the start of its words' digest, and which of them it is. The archive lays that row beside
  what it holds of the same sender in those seconds.
- **What goes together** keeps its order and was sent at most 3 seconds apart. As many as can be are paired by their words, then
  the rest in other words, such as an edited message or a to-do list, which an export writes differently. Of several ways to pair
  as many, the nearest in time counts.
- This takes the place of the exact second, of a message's place among several alike, and of the message that is its sender's only
  one of its second.
- A row ends at a pause of more than 6 seconds, which no message can bridge, and after 100 messages.
- A message is looked for by its number first, as before: in a supergroup or channel its number alone tells, and one that an
  earlier export brought is known by the number that export gave it.
</decision>

<consequences>
- Checked on both exports of that chat beside the 330 messages Nocheh had received there itself, counts only: all nine are found,
  each a second apart, and no message is taken for two. What is not found is another bot's, which Telegram passes to no bot,
  and one service notice.
- What an earlier import stored twice stays there twice until the owner hides one of the two.
- A message Nocheh lacks is taken for another one only when its sender sent another within 3 seconds that Nocheh has and that is
  gone from Telegram since.
- Where one side lacks a photo of an album, the photos after it may still be taken for their neighbours (ADR-0464).
- ADR-0464 says that a reaction Nocheh receives on a message only an import brought starts no read. That no longer holds: it is
  read with that message, as any other ([ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md)).
- Removing a listed message for good still looks for its copies in the exact second
  ([ADR-0469](0469-a-list-of-messages-is-removed-and-stays-out.md)). A copy dated a second or more apart stays, unless it is
  listed too. That command deletes, so a wider search there is a decision of its own.
- Checks: `test/store-exported-messages.test.ts` (an album that Nocheh received in two seconds, photos a second apart that are all
  dated later, an edited message right after another, one that Nocheh missed between two alike, one gone from Telegram since)
  and `services/hermes/test_archive.py` (the rows).
</consequences>
