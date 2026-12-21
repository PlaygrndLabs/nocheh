# ADR-0451: The agent reads a message as it is now

<status>
Proposed on 2026-12-21, after the owner asked that the history Nocheh keeps of changed messages is not used when the
agent searches, and then chose that every read of the agent shows only the current text. Extends
[ADR-0357](0357-an-edit-replaces-only-its-own-message-in-memory.md),
[ADR-0261](0261-recalled-facts-and-search-hits-name-their-source.md) and
[ADR-0425](0425-a-file-has-a-short-summary-and-is-found-by-its-name-and-text.md). Accepted once the owner merges it.
</status>

<context>
- The archive keeps every captured revision of a message as its own record: the message as it was sent, then each edit
  Telegram sends. Each has its own search words and its own checked copy.
- Archive search matched every record, so words an edited message no longer has still found it, and a message was
  found once for each revision. A chat page listed the message as sent and then each edit. Opening a record, the
  recent group messages a turn sees and what a reply quotes all read the record they were given, often the first one.
- Memory search finds what Honcho holds. An edit replaces its message there only five minutes after the message's last
  edit (ADR-0357), so until then a hit could be the earlier text.
</context>

<decision>
- For a message captured more than once, `SourceRetirementRepository.versions` gives its current version, `now`: its
  last revision, in the order memory already reads them (`revisions()`: exported copies first, then live updates in
  Telegram's order). It also gives where the message stands, `at`: its first live revision, else its first exported
  one, since an exported copy is left out once the message was captured live.
- Everything the agent reads shows a message as it is now, as Telegram shows it:
  - archive search and memory search leave out every revision `now` replaced, so a message is found only by the words
    it has now, once;
  - a chat page (`archive_page`, and a job box's copy of a chat) shows the message once, at `at` and its time, with
    `now`'s copy, as `type: message` with `edited: true`; its other revisions are not shown;
  - `archive_read` of any revision opens `now`, with `edited: true` when it is an edit;
  - a recent group message in a turn reads `now`'s text;
  - what a message replies to, the replies to a message and the message a reaction is for are read as `now`, so a
    reply quote and a page's `reply_source` name it.
- The owner's dashboard keeps every revision: Messages search, memory hits, pages, opened records and threads.
- The message a turn answers is read as captured; an edit never starts a turn.
</decision>

<consequences>
- The agent cannot find or read words a sender took back, and sees each edited message once, where it was sent.
- A message whose original fell before a page's start shows on the page that holds its original, not where it was
  edited.
- An edit's file text is searched once that edit's own copy of the file is read; until then a search by the file's
  text does not find the message.
- Each read asks the archive once for the versions of the records it holds.
- Checks: a store test that the agent's search, memory hits, chat pages, opened records and reply quotes show an edited
  message only as it is now, a message never edited as before, and the owner every revision; the chat page store test
  reads an edit where its message was sent.
</consequences>
