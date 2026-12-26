# Telegram

Telegram is Nocheh's first front door. Nocheh's own service, `nocheh-telegram`, is the bot:
it alone holds the bot token, receives messages and sends them. The agent (Hermes today) only
writes the replies ([ADR-0235](adr/0235-nocheh-owns-the-telegram-bot.md)).

## Set up

1. Create a bot in [BotFather](https://t.me/BotFather). For group conversation, turn off its
   Group Privacy (`/mybots` › your bot › Bot Settings › Group Privacy › Turn off) or make it a
   group admin; otherwise Telegram sends it only some group messages. A group already holding
   the bot sees the change only once you remove the bot and add it again. While Telegram says
   Group Privacy is on, Home's **Get started** and Settings › Telegram say so; Nocheh asks
   Telegram again every 10 minutes.
2. In **Settings › Telegram**, paste the bot token (or set `TELEGRAM_BOT_TOKEN` in `.env`), then
   run `./bin/nocheh up`. Keep the token out of chat, command lines and Git.
3. Send your bot a private message, press **Find my ID** and save it as the owner, then turn Telegram on.
4. Add the bot to a group from your own Telegram account. Nocheh is on there at once ([Groups](#groups)).

Set your owner ID before you add the bot to any group: an add Nocheh sees first counts as
someone else's, and Nocheh leaves that group. Once saved, the owner ID changes only from the
command line:

```sh
./bin/nocheh config set TELEGRAM_OWNER_ID 123456789
./bin/nocheh config apply
```

To turn the assistant off, set `TELEGRAM_ENABLED=false` and run `up`. A file over Telegram's
20 MB bot download limit is saved as a reference only; import older history and large files
from Telegram Desktop ([import-export.md](import-export.md)).

## Who can talk where

```mermaid
flowchart LR
  OWNER["You"] -->|"your private chat,<br/>every group"| N["Nocheh"]
  MEMBER["Member"] -->|"their groups,<br/>their private chat"| N
  OTHER["Anyone else in a group"] -.->|"saved and read,<br/>no turn"| N
  STRANGER["Stranger, private"] -.->|"one fixed reply a day"| N
```

- **You** talk to Nocheh everywhere it is on. Your private chat reads all your groups and connections, but not other people's private chats.
- **Members** talk in the groups they joined and in their own private chat ([Members](#members)).
- **Anyone else in a group** is saved, read as context, learned by that group's memory and
  searchable ([ADR-0264](adr/0264-groups-are-read-whole-from-everyone.md)). If they address
  Nocheh, they get one fixed reply a day per group, with no model. Strangers writing privately
  get one fixed reply a day too.

Not allowed does not mean unheard. Such a message stays out of one place only: your own notes
(Memory › Assistant notes), together with your reactions to it. A message left out stays out even if that person later becomes a member, or is switched on there; **Memory › Assistant notes** counts them.
Posts in a chat's own name, anonymous admins and other bots count as not allowed
([ADR-0257](adr/0257-learned-memory-names-its-source.md)).

## Groups

Only you add Nocheh to a group ([ADR-0253](adr/0253-only-the-owner-adds-nocheh.md)).

- **Your add**: Nocheh is on at once. About 30 s later your private chat gets one card: the group
  is in a new project named after it, and the buttons move it to another project, take it out of
  projects or turn Nocheh off there.
- **Anyone else's add**: Nocheh stays silent and leaves. If the adder is a member, or Telegram
  hid who added it, you get one line saying so.
- **Removal**: you get one line, and the group reads Removed.

Each group in **Chats** shows its state: On, Off, Leaving, Left, Removed, Couldn't leave or
Imported history. Turn Nocheh on or off there; it applies at once. To bring Nocheh back to a
group it left, add it again yourself. A group Telegram upgrades to a supergroup stays the same
chat ([ADR-0252](adr/0252-chats-get-nochehs-own-ids.md)).

In a group, a message starts a turn only when it addresses Nocheh: a reply to one of its
messages, its @username, or one of its names opening the message (**Names that call Nocheh**).
Other messages reach the next reply as context ([ADR-0157](adr/0157-group-turns-see-recent-unaddressed-messages.md)).
A group and its topics share one Hermes profile, with the group's notes; each topic keeps its own
conversation, and the group answers one message at a time
([ADR-0330](adr/0330-one-hermes-profile-per-group.md)). Topics share recall by default (**Topic
memory** in Settings › Telegram keeps each topic's long-term memory and search apart).

While Nocheh works on a message it shows "typing…" and reacts 👀, then 👍 once the reply is sent
or 👎 when it failed. In a private chat, once the agent starts a tool, a short line such as
"🔎 Searching messages…" shows instead of typing, with a **Stop** button; the answer replaces it, and
Stop ends the reply with no answer. Groups keep typing. Edit the lines in Settings › Instructions
([ADR-0343](adr/0343-a-private-chat-shows-the-agents-step-with-a-stop-button.md)).
**Show typing while working** and **React while working** turn these off.
**Quiet hours**, off by default, sends private-chat messages silently at night; reminders still
ring ([ADR-0297](adr/0297-quiet-hours.md)).

## Members

Members are the people besides you who may talk to Nocheh
([ADR-0260](adr/0260-members-in-groups.md)). Manage them on the **Members** page. Every switch
saves and applies at once.

| Switch | Default | What it allows |
| --- | --- | --- |
| Talk to Nocheh in groups they joined | On | Turns in their groups. Under it: **Small jobs**, **Post to their other groups** (with their own card) and **Web pages and outside tools** |
| Tasks | Read and write | Their project's task list in groups and the members' app; **Read only** changes nothing. **Reminders to themselves** sits under it |
| Each of their groups | On | A per-group switch, with what Telegram last said about them there when it is not the usual |
| Private chat with Nocheh | On | Their own private chat, even when group talk is off |

**Pause**, in the list and on a member's page, stops everything for them, private chat included,
until you press **Resume**. **Remove** keeps their tasks and messages. Both ask first. **Limits for
every member** holds **Messages a day**, how often each member may ask Nocheh per UTC day across all
their chats (200 by default, 1 to 10,000), and **Schedules each**; the page's **Save** saves both.
**Add a member** picks someone seen in your groups or takes a Telegram user ID.

What a member asked for is checked again just before it happens, so a pause or a switch turned
off stops it. A member's web read or outside tool in a group runs without a card only when the
model put no data in it; anything else waits for your card
([ADR-0291](adr/0291-group-tools-run-only-what-carries-no-data.md)).

## Member private chat

A member's private chat with Nocheh only reads: that chat and the groups they joined, the
archive, long-term memory search and their projects' tasks. It never posts, sends, starts a
job, opens a web page or changes a task ([ADR-0262](adr/0262-member-private-chat.md)). Before
each private turn Nocheh asks Telegram whether they are still in their groups; a group they
left is no longer read.

Nothing in a member's private chat is learned, sent to long-term memory or shown to anyone
else's turns. You read these chats in **Messages › Members' chats**, or with **Read this chat** on the
member's page.

**Asking about a member**: in your private chat, ask what a member said to Nocheh privately,
by their Telegram name or @username. A separate read-only turn reads only that chat, and its
answer comes as its own message. The answer is never learned or kept in your conversation.

## Members' app

Once the [mini app](#mini-app) is set up, every private chat with Nocheh has a menu button that
opens the members' page at `<mini app address>/m/` ([ADR-0265](adr/0265-member-mini-app.md)).
Telegram signs each launch, so there is no password; only active members get in.

- **Tasks**: one board per project that holds a group they joined, never your personal tasks.
  With **Read and write** they add, edit, finish, comment, trash and restore, and set
  **Remind me**. With **Read only** the board has no buttons. An opened task shows the messages
  it comes from as a chat, only those of groups they are in
  ([ADR-0524](adr/0524-an-opened-task-shows-its-messages-as-a-chat.md)).
- **Board**: the topics their project tracks, one line each under its stage, with who it waits
  on and its priority. With **Read and write** the stage changes from the line.
- **Groups**: their groups, with each group's board and open tasks.
- **Chat**: coming later.
- **Settings**: where their reminders go, **My reminders** and **Sign out**.

The app is English only.

## Mini app

The mini app shows Tasks, Inbox, Schedules and More inside Telegram, from the button next to the
message box in your private chat. Tasks shows your open tasks in two ways, with one switch: **List**
puts each under its project and group, **Board** puts the same tasks by stage. Drag a task by the
dots at its end to change its place in its list, or to another stage on the Board; tap the dots for
the same without dragging. The picker at the top chooses a list, a project or one of its groups. An
opened task shows the messages it comes from as a chat. To follow a whole topic as one task, tap
**Add a task**, then **Track a topic instead**. Only your Telegram account gets in, and it asks for
your dashboard password once per phone ([sign-in](dashboard.md#sign-in)). It runs as a small service
with no credentials, reached through a Cloudflare tunnel, so no port opens on your computer.

1. In Cloudflare Zero Trust, open Networks › Tunnels and create a tunnel of type Cloudflared. Copy its token; skip the install step.
2. Add a public hostname to the tunnel, such as `nocheh` on your domain, with service type HTTP and URL `nocheh-miniapp:8788`.
3. In **Settings › Telegram › Mini app**, enter the address (such as `https://nocheh.example.com`) and paste the token. Save.
4. Outside `make dev`, build the image once with `./bin/nocheh build`, then Apply.

Apply starts the mini app and the tunnel and sets the menu buttons: yours opens your mini app,
every other private chat opens the members' page. Clearing both fields and applying stops them.

### Dashboard from anywhere

The same tunnel can also take you to the whole dashboard, at home and outside, at an address of
its own. Cloudflare Access asks for a code sent to your email first, so no one else reaches the
Nocheh password ([ADR-0334](adr/0334-the-dashboard-from-outside-behind-cloudflare-access.md)).

1. Create your Nocheh password on the Nocheh computer first. It can't be created from outside.
2. Add a second public hostname to the tunnel, such as `dashboard` on your domain, with service type HTTP and the URL
   the card shows (`nocheh-dashboard:` and the dashboard's port).
3. In Cloudflare Zero Trust › Access › Applications, add a self-hosted application for that address. Give it one
   policy that allows only your email, with the one-time code login. Copy its Application Audience (AUD) Tag.
4. In **Settings › Telegram › Mini app › Dashboard from anywhere**, enter the address, your team name (from Zero Trust ›
   Settings, the part before `.cloudflareaccess.com`) and the tag. Save. It works within a minute, with no Apply.

## Approvals and sends

The assistant may propose a message to another chat; it cannot approve one. Approve on the card
in your private chat, in **Inbox**, or with `/actions`, `/action ID`, `/approve ID` and `/deny ID`
in your private chat. A post into the same group it was asked in needs no card. Imported history
and other group messages can never approve.

Nocheh sends only to chats it serves: your private chat, the groups it is on in, their topics,
and the private chats of members Telegram has shown in those groups. A send to a member's
private chat waits for your card. Any other destination is refused
([ADR-0254](adr/0254-sends-go-only-to-chats-nocheh-serves.md)). An uncertain send is never resent
on its own.

## Task reminders

A reminder goes to whoever set it, at its time. A member's goes to their own private chat,
saying "Set by you". The rest come to your private chat; one a member set, or you set in a
group, names who set it and where. People's reminders due together in one group arrive as one
message, at most one per group every 10 minutes. The lines are editable in Settings › Assistant
([ADR-0255](adr/0255-reminders-say-who-set-them.md)).

## Tracked topics

A topic you track on the Tasks page's **Topics** tab shows its stage at the end of its name, such
as "Login page · Review". Nocheh renames the topic and sends no message; Telegram's own line says
the name changed. Make the bot an admin of the group with the right to manage topics, or nothing
is renamed and the Topics tab says so. Rename the topic yourself whenever you like: Nocheh keeps
your name and puts the stage after it. A topic you stop tracking gets its own name back. Turn
this off in **Settings › Tasks**
([ADR-0394](adr/0394-a-tracked-topics-stage-shows-in-its-name.md)).

## Tasks that follow the group

Nocheh reads each message, edit and reaction in a project's groups, and keeps that project's
tasks current: the stage, the priority, who a task waits on and what blocks it. It sends no
message. Only what you and your members write moves a task, and a member's message counts also
when their talk with Nocheh in the group is off. Each change is in the task's history
as made by Nocheh, and you can undo it there. A request becomes a task also when it names nobody; an
idea or a wish does not ([ADR-0507](adr/0507-an-ask-needs-no-name-to-be-work.md)).
Before it changes a task, or when it only guesses at a change, it asks its model the same question a
second time, and a third time when the two answers differ: only what two answers are sure of is done,
and finished work is opened again only when none of three doubts it
([ADR-0467](adr/0467-a-change-counts-when-two-answers-make-it.md),
[ADR-0504](adr/0504-an-answer-that-only-guesses-is-asked-for-again.md),
[ADR-0505](adr/0505-finished-work-opens-again-only-when-no-answer-doubts-it.md)). A change it is not sure of is
left out. It stands on the Tasks page's **Updates** tab, under **Left out**, where you may still apply it. Turn all this
off with **Update tasks from group messages** in **Settings › Tasks**
([ADR-0395](adr/0395-tasks-follow-what-the-groups-say.md)).

Nocheh also learns how each group works from its own messages: who hands work to whom, what a
tick or a word means for the team, how it sets priority. Once a group has 30 messages it writes a
short note on that, learns it again about once a week, and reads every new message there with it.
The note is on the group's page in Chats under **How this group works**: rewrite it when it is
wrong, and Nocheh keeps your words; **Learn again** asks Nocheh to write it afresh
([ADR-0413](adr/0413-each-group-has-a-learned-workflow-note.md)). What holds in all groups of a
project, such as who reviews or when work is done, you write once on the project's page in Projects,
under **How this project works**. Nocheh reads it beside each group's note. Where the two
differ, a note you wrote goes first, and your project's text goes before a note Nocheh learned. After
you change the project's text, Nocheh learns its own notes again beside it, and keeps in them only
what adds to your text, which may be nothing. A few general lines are enough: Nocheh finds the rest
in the messages. When your team changes something after you saved your text, that counts: Nocheh sees
it in the chat, and keeps it with the day at the end of its own note
([ADR-0459](adr/0459-the-owner-says-how-a-project-works.md)).

Nocheh reads a group's messages with the reactions on them: who put which one, and when, also in
the history you imported. A tick put days later on an old message counts from that day. A tick on a
picture without a caption is read with the words its sender wrote right before or right after the
picture ([ADR-0494](adr/0494-a-picture-is-read-with-the-words-it-was-sent-with.md)). Of a picture it
sees first what the picture shows, then the text in it
([ADR-0495](adr/0495-a-picture-is-shown-by-what-it-shows-first.md)). Say in the group's note what a
reaction means for your team, such as "Mira's ✅ on a branch message means that it is merged". A custom
emoji from Telegram Premium reads as the plain emoji it stands for. Telegram sends new reactions only to
a bot that is an admin of the group
([ADR-0460](adr/0460-a-read-sees-the-reactions-on-a-groups-messages.md)). To bring the ones put before
that, export the chat again, with stickers, and import it to the same chat: messages Nocheh already has
are not kept twice ([ADR-0464](adr/0464-a-message-is-kept-once-however-often-its-chat-is-exported.md)).

A report can come late, such as the hours of Monday posted on Wednesday. Nocheh knows since when each
task stands as it does, so a report of an earlier day does not move back a task that has gone on since
([ADR-0468](adr/0468-a-task-says-since-when-it-stands-as-it-does.md)). A message can also be read after a newer
one, when its file takes longer to read. Then the stage and the turn stay as the newer one left them
([ADR-0501](adr/0501-an-older-message-moves-no-task-that-went-on-since.md)). In an edited message it sees which
words the edit brought and when the message was first sent, so correcting a word in an old request does
not start its work again ([ADR-0506](adr/0506-an-edited-message-shows-what-the-edit-brought.md)).
It knows finished work for a month, so a
summary of the week or a release note does not add it once more, and somebody who only asks for it does not
open it again ([ADR-0472](adr/0472-work-is-dated-by-its-messages-and-stays-known.md)).

What a task says is what your team said. Nocheh copies the words that tell the work out of the messages,
from several when nobody says it in one, and makes the title of them and of nothing else. A later
message that changes the work, or somebody's no to a decision, is added to these words, and the title
follows. It writes no notes: those are yours. You can write a title yourself, and only what is said
after that may change it. Open a task to see the messages it comes from
([ADR-0530](adr/0530-a-task-says-what-its-messages-say.md)).

When the project's code is connected, on [GitLab](gitlab.md) or GitHub, each push and pull request is
read the same way with the group's chat, so a task moves also when nobody writes about it
([ADR-0458](adr/0458-a-push-or-a-pull-request-is-read-with-each-groups-chat.md)).

To build a project's full list from what its groups said before, ask Nocheh in your private chat,
such as "read the Launch groups' history and fill its task list". Nocheh posts one card that says
which groups it reads, how many messages and how many model calls that takes. Nothing is read until
you approve. Then it reads the messages a few dozen at a time, each group of them with the talk right
before it, and adds the work they show, finished work too, each dated by its messages. What it finds
waits in the backlog, so the pinned list stays short; a task comes back to it once someone talks
about it. It never changes a task that changed after those messages, and each change is in its task's
history with Undo and a link to the message that shows it
([ADR-0465](adr/0465-a-reply-shows-what-it-answers-and-a-change-its-message.md)). Among so many messages
it passes over some of what became of the work, such as an end told in passing or by a reaction. So once
it has read them all it looks once more at each task that is still open, up to five at a time, with the
talk since its stage was last set, and moves the ones whose end or next step it finds. That takes up to
five more model calls for each of them ([ADR-0498](adr/0498-a-scan-looks-once-more-at-each-open-task.md),
[ADR-0500](adr/0500-a-look-shows-what-was-said-since-a-tasks-stage-was-set.md)).
While it runs, Tasks › Updates shows on top how far it got, with **Stop**
([ADR-0414](adr/0414-a-history-scan-fills-the-backlog.md)).
Old work whose end nobody told stays open there. To clear it, press **Close old tasks** in Tasks ›
Open › Backlog: tasks that nobody mentioned for a while move to Finished › Dropped, and you can open them all again
([ADR-0497](adr/0497-the-owner-closes-old-open-work-at-once.md)).

A Telegram to-do list in the group is read too. Each item becomes a task with the item's words as
its title, unless a task with that title is already there. Ticking an item finishes its task and
unticking opens it again; rewording an item renames its task; a new item adds a task. When the
list's title says what a tick means for your team, for example whose turn is next, Nocheh follows
that instead ([ADR-0406](adr/0406-a-to-do-list-in-a-group-is-read-as-tasks.md)). So it does when you
wrote it in "How this project works" or in the group's own note, for a tick on a message or on a
list alike ([ADR-0459](adr/0459-the-owner-says-how-a-project-works.md)).

## Status message in a group

Open the group in **Chats**, go to its **Tasks** tab and turn on **Pin task list in
this group**. The same switch is on the Tasks page's **Topics** tab, on each group's own line. Nocheh sends one message there that lists the group's open tasks by stage. The
project's name and each stage are bold. Each task has a line with its title and, under it, who it
waits on, a high priority and what blocks it. Someone with a Telegram username is written as
@username, so Telegram links them
([ADR-0409](adr/0409-a-task-list-reads-as-a-plain-formatted-list.md)). It pins the message and edits it in
place as tasks change, without sound. This is off until you turn it on, and it is the only message
Nocheh sends for it. Make the bot an admin of the group with the **Pin messages** right: Telegram
lets a bot pin only as an admin, and the members' "Pin messages" permission is not enough. You can also
pin the message yourself: Nocheh keeps editing that same message and counts it as pinned
([ADR-0408](adr/0408-a-task-list-pinned-by-hand-counts-as-pinned.md)). Without either
the message stays unpinned and the switch says so; once the bot has the right, Nocheh pins the
message by itself within 10 minutes. A group with no task of its own is shown its project's open
tasks. The list holds the current tasks only: an open task nobody touched for 30 days (Settings ›
Tasks sets the days) waits in the backlog, and the list's last line counts those, such as
"Backlog: 12" ([ADR-0410](adr/0410-quiet-tasks-wait-in-a-backlog.md)). Tasks show in the order you
or a member dragged them into, until the group posts a newer to-do list
([ADR-0525](adr/0525-a-list-has-one-order-changed-by-dragging.md)); otherwise by priority, and within
one priority in the order of the group's newest to-do list
([ADR-0412](adr/0412-a-groups-newest-to-do-list-orders-its-tasks.md)). Turn the switch off and Nocheh removes the message
([ADR-0396](adr/0396-a-group-keeps-one-pinned-status-message.md)).

### Open board button

The status message has one button, **Open board**. Anyone in the group taps it and the
project's board opens on their phone, so a task moves with a tap and nobody has to write. A member
sees the project's tracked topics by stage, or its open tasks by stage when it tracks no topic. You
are passed on to your own page, which shows its current open tasks by stage; quiet ones wait in the
backlog, under **More**. Anyone else sees a closed page.

Telegram opens a page from a group only through the bot's main Mini App, so set that once:

1. Set up the [mini app](#mini-app) first.
2. In Telegram, open @BotFather and pick your bot. Open **Mini Apps › Main App** and turn it on.
   BotFather's chat menus name the same setting **Bot Settings › Configure Mini App › Enable Mini
   App**.
3. Give it the **Members' app** address from **Settings › Telegram › Mini app**, such as
   `https://nocheh.example.com/m/`. Leave the bot's menu button as it is. Your own address works
   too: each of the two pages passes the other's people on.

The button has no switch of its own. It appears within 10 minutes under every pinned task list,
and a group has it only together with that message. Change its label in **Settings ›
Instructions**, under **Task tracker words in a group**
([ADR-0398](adr/0398-a-status-message-can-open-the-board.md),
[ADR-0402](adr/0402-one-switch-pins-a-groups-task-list.md)).

## Task commands in a group

Two commands work in a project's group or topic. Nocheh answers them at once, without the agent,
and only for you and the members who may use Nocheh in that group.

| Command | What it does |
| --- | --- |
| `/status` | Shows the group's current open tasks by stage and counts its backlog, as the status message does |
| `/track Fix the login page` | Adds a task with that title, in the group or topic you sent it in |
| `/track` as a reply to a message | Adds a task titled with that message's first line |
| `/track` alone in a topic | Starts tracking the topic, by its name |

A member whose tasks are **Read only** can use `/status` only. Everything else needs no command:
write in the group as usual, or tap the board. Change the three replies that have words in
**Settings › Instructions**, under **Task tracker words in a group**
([ADR-0399](adr/0399-two-commands-for-a-groups-tasks.md)).

## Answer privately

A group answer uses only that group and the groups of its project that share memory with it, which
is all of them until you keep one apart on the project's page. When you ask in a group that does not
read all of its project's groups, the answer carries **🔒 Answer privately**. Tap it, and Nocheh answers
again in your private chat from all the project's groups. Only you can use it, the button lasts a
day, and the private answer only reads ([ADR-0249](adr/0249-answer-privately.md)).

## Hide a message

In **Messages**, **Hide from assistant** stops all future use and learning of a message,
including what was learned from it. Nocheh's direct replies to it are hidden with it unless you
untick them; **Undo hiding** brings them back
([ADR-0329](adr/0329-hiding-a-message-hides-its-direct-replies.md)). A reply already sent can't
be taken back. When Telegram says a message is gone (a reply, reaction or edit fails with
`message_not_found`), Nocheh hides it by itself, with Undo
([ADR-0319](adr/0319-hide-a-message-telegram-says-is-gone.md)).

## Off the record

Put `#OTR`, `#OFR` or `#credential` in a message, as a word of its own in any case, and Nocheh never
saves, reads or answers it. The words of a to-do list or a poll count too. An album whose caption
has one is left out whole. A reply to such a message is kept, cut to the message's id. To take back
an older message, edit it to add one of the hashtags, or reply to it with only the hashtag, no photo
or file; a reply counts from you, an active member or whoever wrote the message. Nocheh hides it
with its direct replies within seconds, then removes it for good two minutes later: the message, its
files, what memory learned from it and its copy inside replies and pins. Backups keep it until they
expire, and the delivery logs until **Keep delivery logs** in **Settings › Privacy & data** lets them
go (0, the default, keeps them forever). A task made from it stays. WhatsApp messages can't be marked
yet
([ADR-0404](adr/0404-a-message-marked-otr-is-never-kept.md),
[ADR-0405](adr/0405-an-old-message-marked-otr-is-removed-for-good.md),
[ADR-0456](adr/0456-a-removal-reaches-every-copy-of-a-message.md)).

Add and remove the hashtags in **Settings › Privacy & data**, or with
`./bin/nocheh config set NOCHEH_OFF_RECORD_TAGS OTR,OFR,credential` and then
`./bin/nocheh config apply`. Only the whole hashtag counts: `#credentials` needs its own entry. Once
applied, a change counts for the messages that come from then on; with an empty list every message
is saved. An imported Telegram Desktop export leaves out the messages marked with a hashtag of the
list, the rest of their albums, and a message that someone answered with only the hashtag. The copy
of the export that Nocheh keeps leaves them out too
([ADR-0455](adr/0455-the-owner-chooses-the-off-the-record-hashtags.md)).

To remove what was saved before a hashtag was on the list, count it first, then use the code that
the count prints:

```sh
./bin/nocheh archive remove-off-record
./bin/nocheh archive remove-off-record --commit CODE
```

The first command changes nothing and shows no message text. The second removes exactly what was
counted, for good, and can't be undone
([ADR-0457](adr/0457-older-messages-with-a-hashtag-are-removed-once.md)).

To remove chosen messages that have no hashtag, name them in a file, one archived id on each line, and
pass the same file to both commands:

```sh
./bin/nocheh archive remove-off-record --messages /absolute/list.txt
./bin/nocheh archive remove-off-record --messages /absolute/list.txt --commit CODE
```

Every saved copy of each listed message goes with it. In a basic group or a private chat Telegram can
date the copy that Nocheh received a second or so apart from the one in an export: list both then
([ADR-0470](adr/0470-an-exported-message-is-found-a-few-seconds-apart.md)). A message that was removed
for good, by a list or by a hashtag, is left out when its chat is exported and imported again. In a
basic group or a private chat that holds only for one that an import had brought, since an export
numbers those that Nocheh received itself otherwise
([ADR-0469](adr/0469-a-list-of-messages-is-removed-and-stays-out.md)).

## Send records

Every request `nocheh-telegram` sends to Telegram, reactions included, leaves one record with no
text in it: the kind, the chat, the outcome (sent, failed, uncertain or not sent) and a reason
code. "typing…" is not recorded. **System › Sent to apps** lists them with a **Problems** filter,
and failed or uncertain sends of the last day show on Health
([ADR-0238](adr/0238-record-every-send-to-a-chat-app.md)).

Each message Nocheh sends also carries a send class. Answers, follow-ups, private answers, job
reports, schedule results and approved posts are learned. Cards, notices, refusals and reminders
are kept and searchable but never learned; your answer about a member's private chat is never
learned at all ([ADR-0256](adr/0256-nochehs-own-messages-carry-a-send-class.md)).

## Test it

`./bin/nocheh test` and the fake-Telegram tester cover the Telegram paths offline
([telegram-simulation.md](telegram-simulation.md)). Live checks before release are in
[release-acceptance.md](release-acceptance.md).
