# ADR-0351: Imported people are named by Telegram

<status>
Accepted on 2026-12-08. Before importing two large group exports, the owner chose to have Telegram name the people
those exports show, over using the exports' own names, so long-term memory never knows them only by a participant id. Extends
[ADR-0348](0348-each-message-is-learned-once-and-names-its-sender.md)'s `sender_name`; keeps
[ADR-0261](0261-recalled-facts-and-search-hits-name-their-source.md)'s rule that an export's names reach only the owner.
</status>

## Context

- A Telegram Desktop export writes each sender under the name the exporting account sees. For a saved contact that is
  the name the owner gave them, which only the owner may read. So ADR-0348 gave someone known only from an export no
  `sender_name`.
- Telegram tells the bot each account's own name, the one everyone in the group sees (`getChatMember`), the same name a
  live message carries.

## Decision

```
imported message ─► sender has a People or live name? ── yes ─► sender_name
                                  │ no
                                  ▼
             asked before? ── no ─► telegram.member_status(group, user id) ─► name ─► People entry + sender_name
```

1. When an imported message of one Telegram account in a group is written to long-term memory and its sender has no
   People name and no live name, Nocheh asks Telegram once, in that group, for the account's own name
   (`ImportedNames`, `src/stores/imported-names.ts`). Only the group's and the account's Telegram ids are sent.
2. `telegram.member_status` returns the asked account's `name` and `username` with its status (`public_name` in
   `services/telegram/gateway.py`), never another account's or a bot's.
3. The name becomes the person's People entry name the way a live message's does: only an untouched identity still
   named by its automatic name takes it (`EntityRepository.nameIdentity`). The owner's People name still wins.
4. Each account is asked once (`telegram_name_lookups`). No name from Telegram is asked again after 7 days. Flood
   control on the bot fails the write, which retries later. Any other failure, or Telegram not connected, writes the
   message unnamed, and the next message asks again.
5. The export's own names are never used outside the owner's views.

## Consequences

- Facts from a group import name people as the group sees them, and People lists them by name.
- A deleted account, or one Telegram will not show the bot, stays unnamed until the owner names it in People.
- A large import asks Telegram once per person, spread over its learning.
