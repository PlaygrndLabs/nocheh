# ADR-0349: Nocheh's own join is not learned, and an @username names its person

<status>
Proposed on 2026-12-08, after a check of a fresh install found two learning mistakes. Accepted once the owner merges it.
Extends [ADR-0346](0346-a-bare-command-and-its-reply-are-not-learned.md) and
[ADR-0219](0219-repeat-names-wait-on-one-card.md).
</status>

## Context

- When the owner adds Nocheh to a group, Telegram sends a group message with `new_chat_members` naming Nocheh's own
  account. It holds no one's words, but it was learned like any message: long-term memory kept "the owner added the
  bot", the notes review wrote notes about it, and learning suggested the bot as a person to remember. It repeats on
  every group the owner adds.
- A message from someone in a group named the owner by their @username. The learning model knew the owner only by name
  and ID, so it could not tell the @username was the owner: it suggested the @username as a new person and kept
  facts with the @username as their subject instead of the owner.

## Decision

```
new_chat_members ∋ Nocheh ─┐
left_chat_member = Nocheh ─┼─► access.notLearned ──► nocheh_membership ──► kept, searchable, not learned
group_chat_created        ─┘

"@alex_k please check" ──► chat_accounts (username) ──► person ──► entities.usernames [{username, id, name}]
```

1. `ownMembership` (`src/send-classes.ts`) says a chat message is the app's note that Nocheh's own account joined or
   left a group, or that a group was made with it in. Nocheh's account is the account the update came to (the
   archive's `bot_id`), compared by equality. `access.notLearned` answers `nocheh_membership` for it, in the same place
   as `nocheh_message` and `bot_command`, so the notes review, the long-term memory write, the interpretations and every
   requeue skip it alike. The owner's yes on one note still makes it learnable.
2. A note that adds other people together with Nocheh is skipped whole. Who is in a group is still recorded from it.
   A note about anyone else joining or leaving, another bot included, is learned as before.
3. `EntityRepository.namedPeople` finds each @username in the learning turn's message (a Telegram username, not part
   of an email address) that a person's Telegram account in `chat_accounts` has, the owner's and members' included, and
   the person Nocheh keeps for that account. An account that never wrote has no person yet and names no one; a bot
   names no one.
4. The learning context lists them as `entities.usernames`, only when there is at least one, so other messages ask
   what they asked before. The learning prompt says that @username is that person: use their ID, and their name, never
   the @username, as a subject. Facts about them may use their ID like any known person's, and their name is no new
   person.
5. Long-term memory writes are unchanged: a person named by @username is not added as a subject of the message, so no
   extra memory session is written for them.

## Consequences

- Adding Nocheh to a group leaves nothing to learn; the note stays in the archive and search.
- What memory already learned from earlier joins, and facts kept under an @username before this, stay; the owner can
  hide those facts.
- A person mentioned only through Telegram's link to an account with no username (a text mention) is not resolved.
