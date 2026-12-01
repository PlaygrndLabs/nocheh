# ADR-0333: The WhatsApp front door is a linked device

<status>
Accepted on 2026-11-30. The owner chose a linked device on a spare number, private chats first, and no big groups. Builds
on [ADR-0331](0331-a-private-chat-has-a-door-in-each-chat-app.md) (a private chat has a door in each chat app) and
mirrors [ADR-0235](0235-nocheh-owns-the-telegram-bot.md) (Nocheh owns the bot). This is step 2 of WhatsApp.
</status>

## Context

- WhatsApp has no bot API for a personal number. The Business API needs a business account, templates and a review.
- A linked device (like WhatsApp Web) works with any number, but WhatsApp may ban a number that acts like a bot.

## Decision

```
 spare phone (WhatsApp, online)
        │ linked device (pairing code)
        ▼
 nocheh-whatsapp ──spool/pending──► nocheh-app ──► Hermes
   :8791          ◄──reply/action──  (frontDoors: app = whatsapp)
   /whatsapp-state: keys, messages, people, link.json
```

1. **A linked device through Baileys.** `nocheh-whatsapp` runs `node dist/src/whatsapp/main.js` from the app image and
   alone holds the linked device's keys (`/whatsapp-state`). Baileys is pinned exactly (`deploy/upstreams.lock.json`);
   its known faults have workarounds in `src/whatsapp/link.ts` (macOS Chrome browser, no full history, media downloads
   from the main media host).
2. **Linking by pairing code.** The owner enters the spare phone's number in Settings › WhatsApp (or
   `./bin/nocheh whatsapp-link pair <number>`) and types the 8-character code on that phone under Linked devices. No QR
   code, so no image library. Unlink ends the link and wipes its keys.
3. **The owner's number.** `WHATSAPP_OWNER_ID` (`pn:<digits>`) seeds the WhatsApp door of the owner's private chat. It is
   set once on the dashboard; later it changes only from the command line, as the Telegram owner ID does, and a change
   moves a guard epoch (it is part of the admitted setup). A number no longer the owner's goes back to a private chat of
   its own, so nobody writing from it later is filed in the owner's chat. WhatsApp can be turned on only with Telegram
   on: the owner's private chat starts there.
4. **The Telegram shape.** The door writes each message, edit, reaction and group change as a `whatsapp_update` in the
   Telegram update shape, and each message it sent as `whatsapp_delivered_message`. Ids are `pn:`, `lid:` and `g:`. A
   person keeps the first id seen for them (`People`); the owner's number always wins over its private id.
5. **The same contract as the bot.** Reply, action, refusal, leave, presence and file routes check the same pass,
   served list and delivery check as `nocheh-telegram`, with `claims.app = {app:'whatsapp', chat, topic:null}`. Its
   receipts live in `spool/whatsapp-dispatch/`, apart from the bot's. Each send leaves a send record.
6. **Ban-risk rules.** Reply only: never message a stranger first, and at most one fixed "not allowed" reply per person
   per UTC day. One message per 1.5 s across the door, typing while the agent works, the answered message marked read.
   Never relink by itself. Stop for good on logout (401: keys wiped), refused (403, 405) or replaced (440). Reconnect with
   backoff from 2 s to 5 min; after 10 failures in a row wait 30 min, written down so a restart cannot skip it.
7. **Telegram-only still.** Approval cards, notices and reminders (they go to the owner chat's home app), member reads,
   answer privately and albums stay Telegram's. A WhatsApp turn that needs one fails closed: `frontDoors` refuses the
   operation, and a door's 409 settles the work instead of retrying it.
8. **One door per number.** A restore turns WhatsApp off (`WHATSAPP_ENABLED=false`) and sets the link's keys aside
   (`whatsapp/auth.restore-pending`), as it does Hermes's login: a linked device that connects from two installs is
   ended by WhatsApp. The restored copy is linked again with a new code.

## Consequences

- Health and Settings show the link state (`unlinked`, `pairing`, `connected`, `recovering`, `paused`, `logged_out`,
  `failed`), never the pairing code outside Settings › WhatsApp.
- The spare phone must stay online with WhatsApp used normally; the door cannot reach WhatsApp without it for long.
- Step 3 links a member's WhatsApp to their existing private chat by code; step 4 turns approval cards into numbered
  replies; step 5 adds a fake WhatsApp tester and a live test.
