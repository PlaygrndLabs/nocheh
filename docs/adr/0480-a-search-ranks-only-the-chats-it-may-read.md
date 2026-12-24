# ADR-0480: A search ranks only the chats it may read

<status>

Proposed on 2026-12-23, after a check of an archive of 99,000 made-up messages in eight groups: 8 of 14 searches from a
group said that nothing was found although that group had up to 2,475 messages with the words. Accepted once the owner
merges it. Refines [ADR-0425](0425-a-file-has-a-short-summary-and-is-found-by-its-name-and-text.md); extends the
narrowing of [ADR-0262](0262-member-private-chat.md) and [ADR-0267](0267-share-group-chats.md) to every group and to a
private answer ([ADR-0249](0249-answer-privately.md)).

</status>

<context>

An archive search reads the best 200 messages that have every query word, then drops those the reader may not read. A
member's private chat and a group that shares its project's chats already searched only their own chats. An ordinary
group and a private answer did not: the 200 were the best of all chats, so where more than 200 messages of other chats
rank higher, the group's own never came up. The agent then told the group that nothing was found. No other chat's
message was ever shown. The bigger the archive, the more often it happens.

The searched text is the checked copy, in a database of its own that does not name chats. The narrowing of the two
readers above first took the chats' best 5,000 messages by the archive's own text, then searched the copies among them.
A copy also carries the sender's name and its files' names, which the archive's text does not: a search by a file's name
found nothing there. It carries the app's field names too, such as `file` and `date`, so ranking all copies and then
picking the chats asked is no way out: for such a word every photo counts as a match. And it carries its group's title
and the message it answers: for a word of the title every message of the group counts as one.

</context>

<decision>

- A search that not every chat takes part in takes two steps. First, as before for the two readers, the asked chats' best
  5,000 messages whose own text has any of the words, and of these the best 200 whose checked copy has them all. Then the
  newest 20,000 matching copies of all chats, and of the asked chats' messages among them the newest 200 whose own text
  has every word and the newest 200 that need their sender's or their file's name for it. The copies themselves are read
  for this, 1,000 at a time. Messages found by a file's text are picked from the newest 20,000 too, the asked chats'
  newest 100.
- The chats asked are, under every id each has had: an ordinary group itself; a group that shares, its project's groups;
  a member's private chat, or the owner's ask about a member, the groups it reads and that chat; a private answer, the
  groups frozen in its record; a machine job, its card's chat. The owner's own turns and the dashboard search everything.
- Access does not change. `canRead` still decides each hit, and this only stops messages it would drop from taking the
  places of messages it would keep.
- Rejected: storing the chat beside each checked copy. It would need every copy written again, and a second place that
  says which chat a message is in.

</decision>

<consequences>

- In the same archive all 14 searches find the group's messages. A search takes about as long as before, 0.5 to 2 s where
  it was 0.6 to 1.5 s. The slowest, for a word that every copy has, such as a field name, takes 3 to 5 s where it was
  9 s.
- A message found by its own words is found whatever other chats hold. One found only by its sender's name, its file's
  name, a file's text or the owner's correction of its copy can still be missed where more than 20,000 newer copies of
  all chats match the same words, their group's title and answered message included.
- A topic with a memory of its own is narrowed only to its group, and `canRead` drops the rest as before.
- The search of a member's private chat finds a message by its file's name.
- Checks: a group, a sharing group, a private answer and a member each find their own message by its words, its sender
  and its file's name with 260 better matches in another group, and see none of those; the word `file` finds the message
  that says it among 210 documents of the same group; a word of a group's title, or the name of someone answered often,
  finds the text, the file and the sender that have it among 420 newer messages; a corrected copy is found by its new
  words and not by its old ones; a private answer whose record no longer stands finds nothing. The first of them fails on
  the code before.

</consequences>
