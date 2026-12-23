# ADR-0469: Messages named by a list are removed for good, and later imports leave them out

<status>
Proposed on 2026-12-23, after the owner asked to remove imported messages that look like keys but have no hashtag. Extends
[ADR-0457](0457-older-messages-with-a-hashtag-are-removed-once.md), and changes what
[ADR-0464](0464-a-message-is-kept-once-however-often-its-chat-is-exported.md) says of a removed message in a new import.
Accepted once the owner merges it.
</status>

<context>
- `remove-off-record` finds messages by a hashtag alone. An old password that nobody marked had no way out of the archive.
- A reply of only a hashtag, sent now, removes a message Nocheh received itself. It does not reach one that only an import
  brought.
- An export is a file that people keep. Imported again, it brought a removed message back: hidden, and removed again a few
  minutes later, but the import's kept export went on holding its words.
- A message exported again with one more reaction has another archived id, so an export was not cut by the first one.
</context>

<decision>
- `./bin/nocheh archive remove-off-record --messages FILE` takes the messages that the file names, one archived id on each line,
  and looks at no hashtag. It counts and prints a code, and `--commit CODE` with the same file removes exactly that, as before.
- Every copy of a listed message goes: each version, the copy that came live or with another export, and what another message
  carries of it. The copies are known by the message's number. In a basic group or private chat, where each member has other
  numbers, they are known by the chat, who sent it, the second it was sent and its words. One id is enough for all of them.
- An id that names no saved message stops the command, so a wrong list removes nothing.
- Any upload still kept for an import is deleted too, since it was not checked with the list.
- **It stays out.** An import asks which messages were removed for good, whether by a list or a hashtag, and leaves them out: no
  message, no file, and not in the export it keeps. Its preview counts them with those off the record. They are known by their
  number, whatever else the export now says of them.
- The kept exports of earlier imports are cut the same way, and there a listed message is known by its words as well.
</decision>

<consequences>
- What stays to know a removed message by is its id in the archive, a hash of its chat and number. Nothing says its words.
- An export of a basic group from another account numbers its messages otherwise, and so does one made after the group became a
  supergroup. There a removed message comes back, or stays in a kept export, and another account's export loses the
  message that has the removed one's number.
- In a basic group or private chat, a message that Nocheh received itself has another number in an export. When no import had
  kept a copy of it under that number, nothing is left to know it by, and a new import brings it back. One that a hashtag
  removed also stays in a kept export that does not hold the mark.
- There, two messages of one sender with the same words in the same second are taken for one. A file without words is known
  by its number alone, so a copy of it under another number stays.
- An import that was checked before a removal and starts after it needs a new upload.
- The limits of ADR-0457 hold here too: it does not reach Telegram, backups or delivery logs.
- Checks: `services/hermes/test_off_record_cleanup.py`, `services/hermes/test_import_jobs.py`,
  `test/store-off-record-removal.test.ts`.
</consequences>
