# ADR-0464: A message is kept once, however often its chat is exported

<status>
Proposed on 2026-12-22, after the owner asked to import a group's newer messages again, so that the reactions on them are
included. Extends [ADR-0156](0156-desktop-exports-share-proven-telegram-identities.md) and
[ADR-0171](0171-desktop-forum-messages-keep-their-topics.md) (exports and live messages),
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md) and
[ADR-0448](0448-a-rebuild-can-redo-one-group.md) (rebuilds) and
[ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md) (reactions). Accepted once the owner merges it.
</status>

<context>
- Telegram never tells a bot of a reaction put before the bot became an admin of the group. An export lists them, so the way
  to them is a new export of a chat that Nocheh already has, in part or whole.
- An exported message was known by all that the export writes on it. One more reaction on it, or a new name of its sender, made
  it a new version: stored again, prepared again and, with the owner's yes, learned again.
- The copy of a message Nocheh received itself was kept as evidence beside it. A basic group's copy was a message of its own,
  since Telegram numbers a basic group's messages for each member, so everything said there since Nocheh joined was there twice.
- A read was shown an exported reaction from the archived copy it is written on. A history scan showed one in its time only in
  the windows it read, and a rebuild scans only what no read holds. So one on a message Nocheh received was at most part of
  the chat before a later message, never news of its own.
- An export names a custom emoji by a file alone. One picture may have several files, and another export may name them otherwise.
</context>

<decision>
- **Once.** A message of an export that the archive holds, because Nocheh received or sent it or an earlier export brought it,
  is not stored again. It counts as a duplicate, sends no file, and nothing prepares, checks, learns or reads it anew. An
  imported message whose words changed since still gets its newer version, as before; what Nocheh received keeps the words
  Nocheh received.
- **Its file.** A copy is stored all the same when the export has a photo or file that the archive lacks: as evidence beside a
  message Nocheh received, and as the newer version of an imported one. It stands under the number and in the topic of the
  message that is held, since an export tells a topic only by its replies.
- **How it is found.** A supergroup or channel numbers its messages once for everyone, so there the number alone tells.
  Elsewhere it is who sent it, the second it was sent and its words. Several alike, such as the photos of an album, go by their
  place among them. A message that is its sender's only one of that second is found in other words too, such as an edited one,
  or a to-do list, which an export writes differently. The importer, which sees the whole chat, says the place and whether it
  is alone beside each message. This also finds what was said before a group became a supergroup, which an export of the
  supergroup numbers below zero.
- **The reactions** are the one thing taken over from a message that is held. `exported_reactions`, in the control store as the
  archive is never changed, has one row for each message and person: their emojis, and when they were put. What an import lists
  on a message takes the place of what an earlier one did, so a reaction taken back since is gone. A person's reaction that
  Nocheh received itself stands for the one an export lists.
- **A custom emoji** is known by the content of its file: by the emoji of a message that uses the same picture in its words,
  else by the emoji an animated one gives as its own name. One that nothing names stays `custom emoji`.
- **A rebuild** reads each of these reactions on its own, as it does a received one: as of the second it was put, with the
  message it is on, the tasks that message was about, and the chat before it. That holds from the oldest message that a read
  holds; the history scan shows its windows the earlier ones, however old the message is that they are on. The rebuild's count
  has them among its reads. The history of a change names who reacted and opens the message. A reaction of someone who is
  neither the owner nor an active member moves nothing, as their message would not.
- **Refused.** In a basic group a number that belongs to another message here shows that the export comes from another account
  than an earlier one. Messages that are kept under another chat show that it was mapped otherwise. Either stops the import,
  which says so in plain words.
- The import page now names the matching live chat of a basic group too.
- Removing a message for good as off the record removes the reactions an export lists on it, and what was read in them.
</decision>

<consequences>
- A chat can be exported and imported whole at any time. It costs what is new in it.
- An edit that Nocheh missed, on a message it received or one that has another number here, and another photo put in place
  under the same words, are not noticed.
- An export lists by name only some of the people who reacted when they are many. The others are a count, and left out.
- An export from another account is noticed only at the first number that belongs to another message. What it brought until then
  was found, or was new.
- Where one side lacks a photo of an album in a basic group, the photos after it are taken for their neighbours, so a reaction
  may stand on the next photo of the same album.
- A message that Nocheh knows only by an edit is not found by its second in a basic group, and is stored beside it.
- In a basic group, a newly stored message that answers one that is held under another number does not show which it answers.
- A reaction Nocheh receives on a message that only an import brought is read with that message
  ([ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md)).
- A message removed for good as off the record leaves nothing to know it by. In a basic group it comes back with an export in
  which its mark is gone.
- A backup holds `exported_reactions`; a portable export does not. Importing the chat's export again brings them back.
- Checks: `test/store-exported-messages.test.ts` (a basic group with an album, an edit, a notice and a to-do list; a group that
  became a supergroup; other accounts and other chats; reactions as the last import showed them),
  `test/store-desktop-import-identity.test.ts` (a supergroup, a missing photo, topics), `test/store-task-reactions.test.ts` (a
  rebuild that counts and reads such reactions in their turn), `test/store-off-record-removal.test.ts`,
  `test/dashboard-import-plan.test.mjs`, `services/hermes/test_archive.py` (places, and custom emojis by their picture) and
  `services/hermes/test_import_jobs.py`.
</consequences>
