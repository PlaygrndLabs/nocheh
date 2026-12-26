# ADR-0515: A rich message's words count as any message's own words

<status>
Proposed on 2026-12-26, after a check of what still read only a message's text or caption. Extends
[ADR-0514](0514-a-rich-message-holds-the-words-in-its-blocks-as-text.md) (a rich message holds the words in its blocks as text) and
corrects one sentence of its context. Accepted once the owner merges it.
</status>

<context>
- The words of a message with headings, lists or tables are its text in the archive (ADR-0514). A few places do not go by that text
  but read the message as Telegram sent it: whether a group message is for Nocheh, the task commands, the links that the asker gave,
  the words an approval names as its reason, the member the owner asks about, and what a removal looks for in other records.
- There such a message still had no words. One with a list that named Nocheh by its @username in a group got no answer. `/todo` with
  a list under it was no command, and `/todo` or `/track` in answer to one found nothing to add.
- ADR-0514 says that the agent reads such a message with a function of its own. That function is not on the way a message takes:
  the agent gets the words that Nocheh hands it. Until ADR-0514 it was only told that a message without text came.
</context>

<decision>
- **One function gives a message's own words**, `messageWords` in `src/rich-message.ts`: its text, its caption, or what its rich
  message says. Each place above uses it.
- A rich message brings no `entities`. **A @username in its words, alone or behind a command, names an account**, as Telegram marks
  one in a text. One that is part of an email or web address does not.
- A link counts as given by the asker where its address can be seen. One behind a word needs an approval, since the words do not
  show where it leads.
- `/todo` and `/track` in answer to a rich message from a bot find no words. That is Nocheh's own pinned list, and its lines are
  tasks already ([ADR-0449](0449-a-groups-pinned-list-is-a-rich-message-by-whose-turn.md)).
</decision>

<consequences>
- A command in such a message is run once: auto update leaves the message alone, as any command.
- `/todo` adds a task for each line, so a heading over the list becomes one too, as it does in a plain text.
- A @username in a piece of code counts as well, which Telegram does not mark in a text.
- Rejected: to go by the marks that Telegram puts on parts of a rich text, such as `mention`. The words show the same names, and
  the nested blocks need no second walk.
- Checks: `test/rich-message.test.ts`, `test/store-telegram-dispatch.test.ts`, `test/store-task-commands.test.ts`,
  `test/link-check.test.ts`, `test/action-because.test.ts`, `test/owner-member-asks.test.ts` and
  `test/store-source-retirement.test.ts`.
</consequences>
