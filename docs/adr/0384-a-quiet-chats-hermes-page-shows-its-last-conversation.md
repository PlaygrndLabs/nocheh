# ADR-0384: A quiet chat's Hermes page shows its last conversation

<status>
Proposed on 2026-12-15, after the owner saw "No sessions yet" on the native Hermes dashboard for a member who had
written in their private chat, and chose that the page should show a quiet chat's latest conversation. Extends
[ADR-0227](0227-hermes-lists-chats-by-their-names.md) and the carry of
[ADR-0163](0163-chat-conversation-carries-into-new-guard-epochs.md); keeps retired sources withheld as turns do
(`retired_history.py`) and the dashboard's inspection read-only.
</status>

<context>
- Each guard epoch gives a chat a new Hermes profile. The profile is made, and the chat's conversation carried into it,
  only when a turn or a notes review next runs in that chat.
- The dashboard opens the profile of the current guard epoch. Guard epochs change often (each memory change), so a chat
  quiet since the last one showed "No sessions yet" although its conversation sat in an earlier copy.
- An earlier copy can still hold a message hidden since: a turn withholds those before it runs, a read does not.
</context>

<decision>
- When a chat's current profile has no conversation store yet, the dashboard's session reads (list, messages, export)
  read the conversation its next turn would carry: the newest earlier-epoch copy of the same chat's own profile that
  holds one (`profile_history.newest_copy`, matched like the carry, never a private answer's, the owner's ask about a
  member's or a filtering copy).
- The read uses a private copy of that store, made for the one request and removed after it, brought current with
  retired sources the way a turn does (`withhold_retired`). No profile of the chat is written or created.
- If retired sources cannot be checked, the page shows no conversation, as before.
- Session edits (rename, delete) still act on the chat's current profile only.
</decision>

<consequences>
- A quiet chat's Hermes page shows its latest day's conversation instead of an empty list.
- Each such read asks storage which sources are retired, as a turn does.
</consequences>
