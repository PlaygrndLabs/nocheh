# ADR-0509: An export gives a topic its place and its name

<status>
Proposed on 2026-12-26, after a check before the import of a group with topics found that nobody would read what was said in some
of them. Extends [ADR-0171](0171-desktop-forum-messages-keep-their-topics.md) (an exported message knows its topic) and
[ADR-0252](0252-chats-get-nochehs-own-ids.md) (Nocheh's own list of chats). Accepted once the owner merges it.
</status>

<context>
- The importer files an exported message under its topic. Whoever reads it finds it there through the topic's entry in the list of
  chats, and only a live update made such an entry.
- So a topic that Nocheh had heard nothing from live had none. What was said in it was stored, but search and the task tracker left
  it out, without a word, while the count before a rebuild of the group's tasks still had it.
- After the next start of the app such a topic had an entry, but no name.
- A topic that was renamed before Nocheh joined kept its first name: Telegram repeats that one with the topic's messages, and tells
  a rename only once.
</context>

<decision>
- **An exported message that names its topic is recorded in the list of chats, as a live one is.** A topic without an entry gets
  one, in the state of its group.
- **The topic is called by its newest name in the archive**, from an opening or a rename, received live or exported. Telegram
  numbers the messages of such a group once for everyone, so the highest number is the newest, in whatever order they come in.
- The owner's own name for a topic stays, and Telegram's is kept beside it, as before.
- What was said in a topic counts from when it was sent, not from when it came in. The dashboard lists a topic by it.
- **An export makes no chat and shows no person this way.** One that is not added to its own group, one of a group that Nocheh does
  not have, and what was said outside every topic leave the list of chats as it is.
- What was imported before is recorded too, by the first sweep after a start, which takes up every original without a chat record.
</decision>

<consequences>
- A rebuild of a group's tasks is shown every message that it counts, with the topic's name beside it.
- A rename is followed only where the export links it to its topic. Otherwise the topic keeps the name it was opened with until it
  is renamed live.
- Memory search and approval cards look at a topic's live messages first. For a topic that was renamed before Nocheh joined, they
  can still say its first name.
- Rejected: to write a name only where a topic has none. A topic that was renamed before Nocheh joined would keep its first name.
- Rejected: to make the entries when an import ends. Until then nobody would read these messages, and never after an import that
  was stopped.
- Checks: `test/store-chat-records.test.ts` and `test/store-task-imported-history.test.ts`, the latter with the product's own list
  of chats, since one that a test installs has a place for every topic.
</consequences>
