# WhatsApp

WhatsApp is Nocheh's second front door. Nocheh's own service, `nocheh-whatsapp`, is a linked device of a spare
WhatsApp number, like WhatsApp Web: it alone holds the link's keys, receives messages and sends them. The agent only
writes the replies ([ADR-0333](adr/0333-the-whatsapp-front-door-is-a-linked-device.md)).

```
 you (your own WhatsApp) ──► spare number ◄── linked device: nocheh-whatsapp ──► Nocheh
```

## Set up

1. Get a spare phone with its own SIM and WhatsApp. Use it normally for a few days first, and keep it charged and
   online: a new number that only answers like a bot is more likely to be banned.
2. Set up Telegram first ([telegram.md](telegram.md)): your private chat with Nocheh starts there, and WhatsApp is a
   second door to it. Then in **Settings › WhatsApp**, enter your own WhatsApp number (the one you write from) and turn
   WhatsApp on.
3. Under **Linked phone**, enter the spare phone's number and press **Get code**. On the spare phone open WhatsApp ›
   Settings › Linked devices › Link a device › Link with phone number instead, and type the code.
4. Write to the spare number from your own WhatsApp. Your private chat with Nocheh is the same chat as on Telegram: one
   profile, one daily session.

From the command line:

```sh
./bin/nocheh whatsapp-link pair +15550000001   # prints the code
./bin/nocheh whatsapp-link status
./bin/nocheh whatsapp-link unlink
```

Once saved, your own number changes only from the command line:

```sh
./bin/nocheh config set WHATSAPP_OWNER_ID +15550000002
./bin/nocheh config apply
```

## What works

- Private chats, and groups where someone mentions Nocheh or replies to it.
- Replies that quote your message, 👀 then 👍 or 👎, "typing…", and blue ticks on the message it answers.
- Voice notes, photos, documents, audio and video are saved and read as on Telegram.
- Approved sends into a WhatsApp group, and leaving a group.

Still Telegram-only: approval cards, notices and reminders (they go to your private chat on Telegram), member reads,
answer privately and albums. A WhatsApp request that needs one of them says so instead.

## Staying safe

WhatsApp may ban a number that acts like a bot. Nocheh only replies, never writes to a stranger first, answers a
stranger at most once a day, sends at most one message every 1.5 seconds, and never relinks by itself. When WhatsApp
ends the link (logged out) or refuses it, Nocheh stops and Settings › WhatsApp says why; after 10 failed reconnects in a
row it waits 30 minutes. A restored copy starts with WhatsApp off and the link's keys set aside, so two installs never connect one linked
device; link the spare phone again there with a new code.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `WHATSAPP_ENABLED` | `false` | Connect the linked device |
| `WHATSAPP_OWNER_ID` | empty | Your own number, saved as `pn:<digits>` |
| `WHATSAPP_TYPING` | `true` | Show "typing…" while the agent works |
| `WHATSAPP_REACTIONS` | `true` | 👀 on start, 👍 or 👎 at the end |
