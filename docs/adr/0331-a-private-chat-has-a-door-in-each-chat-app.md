# ADR-0331: A private chat has a door in each chat app

<status>
Accepted on 2026-11-30. The owner chose one shared profile and one daily session per person across chat apps, linking
by a one-time code, and ids that never clash by name, then "Start WhatsApp now". Extends
[ADR-0252](0252-chats-get-nochehs-own-ids.md) (chats get Nocheh's own ids) and
[ADR-0235](0235-nocheh-owns-the-telegram-bot.md) (Nocheh owns the bot); keeps
[ADR-0288](0288-one-agent-session-per-chat-per-day.md) and [ADR-0330](0330-one-hermes-profile-per-group.md).
This is step 1 of WhatsApp: the core accepts any chat app; nothing a person sees changes.
</status>

## Context

- Telegram was the only chat app. Storage, the archive, chat records, turn checks, Hermes and the served list read
  `channel==='telegram'`, `kind==='telegram_update'` and one owner Telegram id.
- WhatsApp comes next, Slack later. The owner wants one person to be one profile, with one daily session, whatever app
  they write from.

## Decision

```
   Telegram door ─┐                          ┌─ WhatsApp group (lives in WhatsApp only)
                  ├─► owner's private chat ◄─┤
   WhatsApp door ─┘   one Nocheh chat id:    └─ Telegram group (lives in Telegram only)
                      one profile, one daily
                      session, one queue
```

1. **One private chat, one door per app.** A person's private chat (the owner's, a member's) is one Nocheh chat. Each
   app it is reached through has one current `chat_ids` row (`unique current per chat and app`). Its home app is the
   app it was first seen in (`chats.connection_id`). Groups and topics live in one app; a `chat_ids` row of another app
   on a group or topic is refused when the directory loads. Everything keyed by the chat id (owner, profile, daily
   session, lane, role, memory) is shared by its doors with no change.
2. **Ids never clash.** Each app's ids have their own shape (`src/chat-app-ids.ts`): Telegram's are numbers, WhatsApp's
   front door writes `pn:<digits>`, `lid:<digits>` and `g:<id>`. An id is always read with its app (`resolve(app, id)`),
   so a Telegram default never finds a WhatsApp chat: it fails closed.
3. **The owner per app.** On Telegram the owner is `owner_id`. In another app the owner is the owner chat's door id
   there (a private chat's id is its person's). `ownerIn`, `isOwnerIn`, `isOwnerInChat` and `groupAccount` answer per
   app; the served list carries `owner_accounts`, one per app, for the bot and Hermes.
4. **Replies go back through their door.** A turn's channel is its app. Its pass binds `{app, chat, topic}` of the door
   the message came in (`appBindingOf(space, app)`), and Hermes checks it against `body.channel`. A message Nocheh starts
   goes to the chat's home app until a person can choose a main app.
5. **One message shape.** Every front door writes its app's messages in the Telegram update shape under
   `channel=<app>`, `kind=<app>_update` and `<app>_delivered_message`. `isChatMessage`, `isChatKind`, `chatUpdateSql`
   and `chatKindsSql` replace the Telegram-only filters in dispatch, continuations, member asks, chat records, files,
   memory, recall, schedules, knowledge and the dashboard's archive views. Source objects use `platform=<app>`. Only
   the apps with a front door (`doorApps`: Telegram and WhatsApp) skip a source descriptor and have their files
   fetched; Slack originals still bring their own descriptor.
6. **Front doors behind one adapter.** `frontDoors` routes each front-door operation by its input's `app` (Telegram when
   absent) and strips it. An app with no door refuses with `front_door_unavailable`. Workflows keep the family name
   `telegram` (`chatFamily`) for every chat app.
7. **Telegram-only for now.** Approval card presses, private answers, member reads, the Telegram directory, albums,
   desktop imports, message-deletion checks and the members' app stay Telegram's until their own WhatsApp steps.

## Consequences

- The Health page lists WhatsApp and Slack among the agent's channels (WhatsApp on, Slack off).
- Step 2 adds the WhatsApp front door, step 3 linking by code (a new door on a person's existing private chat), step 4
  approval cards as numbered replies.
- The member directory still knows one owner account (Telegram's); it becomes per app when the owner's WhatsApp door
  can be linked (step 2).
