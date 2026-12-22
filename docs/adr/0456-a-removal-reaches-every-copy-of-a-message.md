# ADR-0456: A removal for good reaches every copy of a message, and no other message

<status>
Proposed on 2026-12-22. Repairs the removal of [ADR-0405](0405-an-old-message-marked-otr-is-removed-for-good.md) before
the owner's one-time removal of older messages ([ADR-0457](0457-older-messages-with-a-hashtag-are-removed-once.md)).
Accepted once the owner merges it.
</status>

<context>
Reading the removal worker against what the databases really keep showed copies it left:

- Telegram's answer to a send repeats the message that the send answers. It is kept beside the archived message and in the
  record of the send. The poll batch that brought a reply or a pin holds the message too. Only the payload was cut.
- A message only an import brought has no live row, so replies to it were never cut. A message under a pressed button, in
  a reply from another chat, in a notice of a to-do list or poll, or two quotes deep was not looked for.
- A copy in which the secret check wrote `***` did not match the message's own words. A Fact kept the quote it was
  learned from, and its subject. What auto update suggested, waiting task changes and People cards kept words as well.
- The Telegram service replays its send journals at every start, which saved a removed reply of Nocheh's again.

And what it broke in other messages:

- It emptied each record that names the message, so a Fact only learned beside it lost its text and stayed active. Every
  later message of that chat then failed to be learned.
- It emptied any record with the same longest run of words, such as a schedule or another message with the same link.
- A reply's changed copy no longer matched what memory had learned with it, so memory rebuilt the whole chat.
- One removal that failed held up every later one. Work still waiting for a removed message was tried again forever.
</context>

<decision>
**What is found**

- A message is found by its chat and Telegram's number for it, so one only an import brought is found too. An export of a
  private chat or a basic group numbers its messages apart, so for those nothing is looked for.
- What carries it is cut as the Telegram service cuts a marked message, at any depth and in Telegram's answers, and its
  poll batches go. What only names a message, such as a reaction, stays.
- Nocheh's direct replies are found in every part, not only the newest three.
- Words are searched as the message, its checked copies, its transcripts and its carriers' quotes say them.

**What goes**

- Saved contexts, results and caches that name it or hold its words, and in the control database what auto update read or
  suggested, task changes that were not made, waiting People cards, and the question about a member.
- Facts and People claims that rest on it, alone or with other messages, with their quote and subject. So do those of a
  message that quotes or pins it, unless the owner wrote them: memory learns that message again without it, and the others those rested on.

**What stays**

- A Fact that was only learned beside it, a schedule, a task, and another message's own words and files. What was learned
  beside a reply that was cut still counts, so memory rebuilds nothing.

**How it runs**

- The owner's Undo counts until the removal of that message starts, and not after.
- A removal waits while a reply, a review or a job that was given the message is still running, for at most a day.
- A message to send, a command, a job or a proposal that lost its words is closed and no longer listed: nobody could read
  it to decide. Learning that was asked but had not started reads its messages again.
- Telegram puts the whole message into each later reply to it. What was saved since the last round is read, and such a
  reply is cut within about a minute or two.
- Every message that is due goes in one round. One that fails is tried again and holds up no other. A search may take 15
  minutes, not one, so a large archive finishes.
- A message that a journal saved again goes again by its ids, after the new ones, without another search. An import that
  waits to be approved for learning goes on without it.
- `off_record_purges.reach` says how far a removal reached. Removals of the earlier worker are done once more.
- Files are deleted while the archive still names them, so a stopped removal leaves none behind.
- Work for a removed message ends as skipped. A read of an emptied copy says that its source is not found.
</decision>

<consequences>
- What is on disk outside the databases is not searched: the delivery logs, kept until **Keep delivery logs** lets them go
  (0, the default, keeps them forever), and a chat's agent history and notes, which drop the message at that chat's next
  turn. Backups keep it until they expire.
- For up to a minute after the Telegram service starts, a removed reply of Nocheh's can be back in the archive, hidden.
- A message whose longest run of words is shorter than 24 characters is found only by its id. A short password that
  someone repeated in another message stays there, and so do words that a model put differently in a record without its id.
- For a removal the earlier worker did, the words are gone, so only copies that name the message or its place are found.
- An archived message that carried it no longer matches its own hash, as since ADR-0405.
- An import's kept export file is not touched. The one-time removal cuts those (ADR-0457).
- With Facts learning off, the Facts of a message that quoted it are not learned again.
</consequences>
