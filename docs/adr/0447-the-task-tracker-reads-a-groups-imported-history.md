# ADR-0447: The task tracker reads a group's imported history

<status>
Proposed on 2026-12-21, after a dry run of a rebuild on a live install counted none of a group's imported history.
Refines [ADR-0441](0441-a-reads-chat-holds-what-its-group-may-read.md),
[ADR-0414](0414-a-history-scan-fills-the-backlog.md), [ADR-0413](0413-each-group-has-a-learned-workflow-note.md) and
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md). Accepted once the owner merges it.
</status>

<context>
- The tracker's queries took a group's messages by the chat apps' update kinds alone (`chatUpdateSql`). A Telegram
  Desktop export is archived as `telegram_desktop_message` events in the group's scope, so a read's chat, the history
  scan, a rebuild's count and the workflow note all left it out. ADR-0441 said a read's chat holds the imported
  history; its access rule allowed it, but this filter kept it out.
- A rebuild meant to write a group's list from its imported history would have read only the messages sent after
  Nocheh joined.
- An export holds the group's whole chat, Nocheh's own messages too. It names a sender by name and `from_id` alone,
  and Nocheh's bot only by its account id ([ADR-0385](0385-an-imported-message-of-nochehs-own-bot-is-nochehs.md)). Nocheh's live
  messages are never in the tracker's chat.
</context>

<decision>
- `chatHistorySql` takes a chat app's updates and Telegram Desktop export messages (`telegram_desktop_message`). The
  tracker's five queries use it: a read's chat, the workflow note, the scan's count and windows, and a rebuild's count.
  Other export kinds, such as service messages, stay out. What else reads `chatUpdateSql` is unchanged.
- A message's sender is read from a received update's `from`, or from an export's name and `from_id`, whose user
  number is the account People knows; so an imported message names the person the same way a live one does.
- An exported message of Nocheh's own bot account, as its connection knows it, is left out of all three readers.
- Access, the secret check and the rest of what each reader takes are unchanged.
</decision>

<consequences>
- A rebuild's scan reads a group's imported history, oldest first, before its reads run again; its count says how
  many messages and model calls that takes. Scan windows are dated by those messages.
- A read's chat holds the imported messages within its window, so the first live messages of a group are read with
  the chat that came before them.
- The workflow note reads imported messages when its newest 400 messages reach back to them.
- A rebuild's count includes Nocheh's own exported messages, which the scan then passes over.
- Checks: a store test with an imported history, one message of Nocheh's own bot and one of another group: the note,
  a read's chat and the scan read the history with each sender and the person People knows, never the other two, and
  the rebuild counts it.
</consequences>
