# ADR-0383: The owner's chat profile is named after the owner

<status>
Proposed on 2026-12-15, after the owner opened the native Hermes dashboard, saw members' chats listed as
`member-<name>-<code>` and their own as `private-chat`, and asked for a profile with their own name. Amends the
owner's label in [ADR-0227](0227-hermes-lists-chats-by-their-names.md); keeps member labels from
[ADR-0277](0277-members-own-schedules.md). Accepted once the owner merges it.
</status>

<decision>
- The runtime profile catalog lists the owner's private chat the same way as a member's: `owner-<name>-<code>`, shown
  with the owner's name. The name is the owner's chat account name (or username) as the chat app last showed it; the
  code is the chat's own code, longer only when another label already has it. A name with no Latin letters leaves the
  code alone, `owner-<code>`.
- `private-chat` still resolves to the owner's chat, like `default` and `current`, so a saved selection keeps working.
- Owner-made profiles may not use an `owner-` prefix.
- Only the label changes. The chat link (`logical_profile`), the native profile, sessions, notes and memory are the same.
</decision>

<consequences>
- The dashboard shows `this dashboard (owner-<name>-<code>)` for the owner's chat.
- A change of the owner's name in the chat app renames the label at the next listing; nothing stored follows the label.
</consequences>
