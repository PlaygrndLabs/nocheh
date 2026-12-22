# ADR-0455: The owner chooses the off-the-record hashtags

<status>
Proposed on 2026-12-22, at the owner's request: `#credential` must be covered by default like the off-the-record tag, and
the owner must be able to add and remove tags. Changes the one tag of
[ADR-0404](0404-a-message-marked-otr-is-never-kept.md) and [ADR-0405](0405-an-old-message-marked-otr-is-removed-for-good.md)
into a list, and closes gaps in what a tag covers. Accepted once the owner merges it.
</status>

<context>
- Only `#OTR` marked a message. People mark a password with `#credential`, and write "off the record" as `#OFR` as well.
  Such a message was saved, and a hashtag that is not known fails quietly: nothing tells its writer that it was kept.
- The Telegram service reads its owner settings from its environment at start. An import runs in the management service,
  which reads the saved settings.
- An import kept the uploaded `result.json` whole in the archive, so the messages it left out as off the record still
  sat in that file.
- A marked message could still come in with another one: under a pressed button, two quotes deep, as a photo of an album
  whose caption is on another photo, in a notice about a ticked to-do list, in a poll or a rich message, or in Telegram's
  answer to a reply of Nocheh's, which is kept too.
</context>

<decision>
- `NOCHEH_OFF_RECORD_TAGS` is one comma-separated list of hashtags without their `#`: `OTR,OFR,credential` on a new
  install, and on an older one that never set it. Every tag does the same. An empty list is kept and marks nothing.
- A tag is what Telegram makes a hashtag of: letters, digits, underscores and the Persian half-space, with at least one
  letter, so "PR #1" can never match. At most 20 tags of 32 characters. Case, full-width forms and Persian letters typed
  on an Arabic keyboard make no difference. Only the whole hashtag counts: `#credentials` is not `#credential`, and the
  end of a web address such as `https://example.com/#credential` is no hashtag.
- `services/off_record.py` holds the defaults, reads the list and matches it, for the Telegram service, imports and the
  settings' own check. Saving writes the list back plain (`#OTR, otr` becomes `OTR`); a list with something that is no
  hashtag is refused.
- Settings › Privacy & data has an "Off the record" card with the hashtags, each with a remove button, and a box to add
  one. It works after Save, which restarts the Telegram service alone.
- The Telegram service reads every word a message holds: its text or caption, its rich message, poll or to-do list. It
  cuts a marked message to its id wherever another one carries it, at any depth, and in Telegram's answers to its sends
  before they are written. A notice about a marked list or poll, or about an item that is marked, is left out like the
  list itself. A reply to a marked message of another chat keeps only its own words.
- An album is off the record whichever of its photos has the caption. A photo kept before the caption came is taken back
  by a mark, like an edited message, and a reply of nothing but a hashtag takes back the whole album it answers. The
  service remembers its last 500 albums, until it restarts.
- Such a reply is text alone. A photo or file whose caption is only a hashtag is itself off the record and takes back
  nothing else, and in a forum topic a hashtag sent on its own never takes back the topic's opening, which Telegram names
  as the message it answers.
- An import leaves out the same: each marked message, the message that a reply of nothing but a hashtag answers, and the
  rest of their albums. An export names no albums, so files without words that one sender sent at the same second, next
  to one left out, are its album. It doesn't say who was a member either, so such a reply counts from anyone. The notices
  of items added to a list or poll don't say which one, so all of them go when a marked one is left out.
- An import reads the saved list when it reads the export, and keeps that list to its end, so its count and its batches
  agree. Its preview says how many messages are left out. If the list changed before the import starts, it stops with
  `off_record_tags_differ`, its uploaded copy is deleted, and the owner starts a new import. The same export under another
  list is another import; the messages it shares with the first count as duplicates.
- When an export holds messages off the record, the archive keeps a copy of the export without them, chats the owner has
  left included, instead of the uploaded file. An export with none is kept as it is, byte for byte.
</decision>

<consequences>
- A change to the list counts for messages from then on. A message saved before stays, until an edit or a reply marks it.
- A tag that people use for something else takes their messages out as well, and nothing of them can be brought back.
- Export files kept by imports before this change still hold the messages those imports left out, and removing a message
  for good (ADR-0405) does not reach into any kept export file.
- An upload that was checked but never imported stays on the disk, and in backups, with its marked messages.
- The WhatsApp door still leaves nothing out.
</consequences>
