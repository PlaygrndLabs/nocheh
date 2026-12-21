# ADR-0449: A group's pinned list is a rich message grouped by whose turn it is

<status>
Proposed on 2026-12-21, after an owner found a group's pinned task list hard to read on a phone and asked for
Telegram's article format, grouped by whose turn it is. Changes the pinned list's layout from
[ADR-0409](0409-a-task-list-reads-as-a-plain-formatted-list.md), whose layout the reply to `/status` keeps. Extends
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md). Accepted once the owner merges it.
</status>

<context>
- The pinned list was plain text with bold headings: the open tasks by stage, one line per task and its details on a
  second line. On a phone a long list read as a wall of lines, and seeing what waits on whom took reading all of it.
- Telegram's rich messages (Bot API 10.1) show headings, lists and parts that fold, up to 32,768 characters and 500
  blocks. A bot sends one with `sendRichMessage` and edits it with `editMessageText` and `rich_message`. The Telegram
  library the service pins (python-telegram-bot 22.8, Bot API 10.0) has neither, so both go as raw parameters.
- A list already shown in a group is a plain message. Telegram's documentation does not say whether it edits a plain
  message into a rich one.
</context>

<decision>
- The pinned list is one rich message, sent and edited as `blocks`, never HTML or Markdown, so a title can hold any
  character. In order:
  - the project's name as a heading, then how many tasks are open, with "+" when there are more;
  - for each person the shown tasks wait on, a heading with their turn and how many tasks they have, most first and
    then by name, and a list of those tasks; a task that waits on two people is under both;
  - the tasks that wait on nobody last, under their own heading;
  - each task: the name of a high priority (level 3 or more) first, as code; its title; then, in italics, its stage
    unless it is the first one, who else it waits on, and what blocks it;
  - "+N" for the open tasks not shown; the tasks of the same list finished in the last 7 days, counted in a folded
    part that shows up to 15 of their titles; and the backlog's count at the end.
- A web address in a title, in plain ASCII, is a link whose text is its own address without its scheme, a first
  "www." and a last slash. A long one shows its host and the last two parts of its path around "…", or its first 39
  characters and "…". A title shows 200 characters at most, cut between links, never inside one.
- The message stays within 16,000 characters and 400 blocks, well under Telegram's limits, by showing fewer tasks.
- The reply to `/status` stays the plain list by stage of ADR-0409.
- Five more owner-editable words in `tasks.group_texts`: `open` ("open"), `turn` ("{name}’s turn", which must hold
  `{name}`), `nobody` ("Not assigned"), `with` ("with") and `done` ("Done in the last 7 days").
- The Telegram service checks the message before it goes (`status_rich`): blocks only, of the kinds the list uses
  (heading, paragraph, footer, list, folded details), and text that is plain, bold, italic, code, a mention written
  as its @username, or a link whose text is exactly the label storage makes for its address (`link_label`, the same
  rule as storage's `linkLabel`); within Telegram's limits. Its outbound check binds `sendRichMessage` and the edit to
  exactly that content. Link previews are off on both, as on every message the bot sends or edits
  ([ADR-0205](0205-owner-approved-jobs-work-in-a-sealed-box.md)).
- `task_status_messages.rich` records whether a group's message is rich. Storage asks the service to edit a plain one
  with `plain`. When Telegram refuses that edit, the service sends a new rich message, pins it when it may, and
  deletes the plain one, or unpins it when it is too old to delete. A rich message Telegram will not edit is refused,
  never replaced. When Telegram knows no `sendRichMessage`, the send fails as refused, and the same id may ask again.
- A rich message's send is recorded like any message send, with no text.
</decision>

<consequences>
- Every pinned list is edited once into the new layout after an update: its saved digest now covers the rich content.
- How Telegram's apps render the message, and how an app too old for rich messages shows it, is not known until it is
  seen in a real app. Whether Telegram edits a plain list into a rich one is not known either. When it does not, a
  group where the bot may not pin gets a new list that is not pinned, and the old plain one stays pinned until
  someone unpins it: the owner pins the new one once.
- Whether an edit that adds a mention notifies the person is still not known (ADR-0409).
- An owner who saved their own `tasks.group_texts` keeps their words; the new lines read as their defaults until the
  owner writes them.
- Checks: `test/store-task-status.test.ts`, `test/prompts.test.ts`, `services/telegram/test_status_message.py` and
  `services/telegram/test_link_previews.py`. Both sides read `test/fixtures/status-article.json` and
  `test/fixtures/link-labels.json`, so the service accepts what storage builds.
</consequences>
