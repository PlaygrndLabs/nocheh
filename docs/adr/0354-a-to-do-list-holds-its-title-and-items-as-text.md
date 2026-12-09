# ADR-0354: A to-do list holds its title and items as text

<status>
Proposed on 2026-12-08, after the owner found that Telegram to-do lists showed as "Message without text". Accepted once
the owner merges it. Extends [ADR-0051](0051-platform-independent-sources.md) and
[ADR-0171](0171-desktop-forum-messages-keep-their-topics.md).
</status>

## Context

- A Telegram to-do list (Bot API `checklist`, a Telegram Desktop export's `todo_list`) has no `text` or `caption`. The
  front door took a message's words only from those two fields, so a list's event `text` was empty.
- Everything that reads a message's words reads that `text`: the archive's search words, the Messages page, the
  assistant's turn and recent group lines ("[A message without text]"), a reply's quoted message, the secret check's
  text and the text beside each long-term memory record. A list's title and items reached only the raw payload.
- Live, ticking an item edits the list (`edited_message` with the item's `completion_date` and `completed_by_user`)
  and adds a separate notice (`checklist_tasks_done`, `checklist_tasks_added`) holding the list as it is then.
- An export's `todo_list` has `title` and `answers` (`text`, `id`) only: no item says whether it is done or who did
  it. Its `todo_completions` and `todo_append_tasks` service messages name task ids but not the list they belong to.

## Decision

```
live message ── text? ── caption? ── checklist? ──► "<title>\n☑ done item\n☐ open item"
export message ── text? ── todo_list? ──────────► "<title>\n- item\n- item"
```

1. The Telegram front door (`services/telegram/capture.py`, `message_text`) takes a message's text, else its caption,
   as before, else its checklist: the title, then one line per task, `☑` when the task has a completion date or a
   completer and `☐` when not. An edit of the list is a new revision whose text shows the ticks then.
2. The importer (`tools/operations/archive/archive.py`, `desktop_text`) takes an exported message's text, else its
   `todo_list`: the title, then one `- ` line per item with text. It never draws a box, since the export does not say
   what is done.
3. Tick and add notices keep no text. The list they carry may hold someone else's words, which `SourceFacts.held`
   already marks and the owner's notes review may cut from the payload; text built from it would get past that cut.
4. The payload stays exactly as received. No words are added in a fixed language.

## Consequences

- Search, the Messages page, the assistant and long-term memory read a list's title and items, through the same secret
  check as any text, with no change to them.
- A list's newest live revision shows which items are done; an imported list shows its items without done marks.
- Lists captured or imported before this keep no text. Importing the same export again after this changes those
  messages' text, which their archive identity includes, so the archive refuses them as a conflict: an export with
  lists is best imported after this change.
- Polls, whose added options may be someone else's words, are unchanged.
