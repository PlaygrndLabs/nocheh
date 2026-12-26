# ADR-0514: A rich message holds the words in its blocks as text

<status>
Proposed on 2026-12-26, after messages with headings and lists were found to count as messages without words. Extends
[ADR-0354](0354-a-to-do-list-holds-its-title-and-items-as-text.md) (a to-do list holds its title and items as text). Accepted once
the owner merges it.
</status>

<context>
- Telegram has messages with headings, lists, tables and folded parts (the Bot API's `rich_message`). Such a message has no `text`
  and no `caption`: its words stand in blocks, one inside another.
- Nocheh took a message's words from its text, its caption or its to-do list. A rich message was kept whole, but as one without
  words: Messages showed none, search did not find it, and the task tracker passed over it and over each edit of it.
- An export of Telegram Desktop holds the same blocks under partly other names, and an empty text.
- When the agent is asked something in such a message, it reads the words with a function of its own. That one knows only the form
  that a bot receives and shows no ticked box, and what is archived stays without words.
</context>

<decision>
- **One function reads the words**, `messageText` in `src/rich-message.ts`: a line for each heading, paragraph, caption, list item
  and table row, in the order they are shown. A list item starts with its box, ticked or not, its number or a dash. An item inside
  another is set in. The cells of a row stand between bars.
- It goes by the fields that hold words, not by the kinds of block. So a message says the same whether a bot received it or an
  export brought it, and a kind that Telegram adds later keeps its words too.
- **The words become the message's text when the archive takes it in**, from the front door and from an import. What it came with
  as text or caption goes first. The payload stays exactly as it came.
- **A message archived before gets no text**, since its identity includes its text: the same export can be imported again. The task
  tracker reads the words of such a message from its payload, which the secret check has read as well: in a read, in the chat that
  a read is shown, in a history scan and for the note on how a group works. An edit of one is compared with these words
  ([ADR-0506](0506-an-edited-message-shows-what-the-edit-brought.md)).
- What Nocheh sends itself as a rich message, its pinned task list, stays without text
  ([ADR-0449](0449-a-groups-pinned-list-is-a-rich-message-by-whose-turn.md)).
</decision>

<consequences>
- Messages, search, the assistant and long-term memory get the words of each new rich message through the same secret check as any
  text, with no change to them. Of one archived before they still have none.
- A list that somebody keeps in such a message, ticking a box or adding a line by an edit, moves its tasks like any edited message.
- A link behind words shows only the words, as in a plain message. `/todo` and `/track` in answer to a rich message find no words
  in it, as with a to-do list.
- An export's rows are written without these words. So in a basic group, whose numbers differ for each member, a received rich
  message is found by its sender and its time alone.
- Rejected: to take the words in Python at both doors, as for a to-do list. The tracker needs them in the app as well, for what was
  archived before.
- Rejected: to let an import add the words to a message that Nocheh received. That helps only where an export is made later.
- Checks: `test/rich-message.test.ts`, `test/store-exported-messages.test.ts`, `test/store-task-reads.test.ts`.
</consequences>
