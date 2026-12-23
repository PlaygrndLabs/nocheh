# ADR-0460: A read sees the reactions on a group's messages

<status>
Proposed on 2026-12-22, after an owner told how their team works: whoever opened a pull request puts a green tick on the
message that names the branch once it is merged. Extends
[ADR-0438](0438-a-read-sees-the-chat-before-its-message.md) (a read's chat),
[ADR-0458](0458-a-push-or-a-pull-request-is-read-with-each-groups-chat.md) (reads of the code),
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) and
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md) (history scans and rebuilds),
[ADR-0413](0413-each-group-has-a-learned-workflow-note.md) (the workflow note) and
[ADR-0447](0447-the-task-tracker-reads-a-groups-imported-history.md) (imported history). Accepted once the owner merges it.
</status>

<context>
- A reaction Nocheh receives starts a read of its own, with the message it is on. Nothing else was shown it: the chat
  before a later message, a history scan, a rebuild and the workflow note left every reaction out. A Telegram Desktop
  export lists the reactions on each message, with who put them and when. They were archived, and nothing read them.
- A team can say with a reaction what no message says, often days after the message it is on. A list built from the words
  alone keeps such work open, and a note learned from the words alone cannot say what the reaction means.
- A tick is not one of Telegram's own reactions, so a team's tick is a custom emoji, which Telegram names by an id alone,
  and an export by a file. A read of one saw no emoji and passed it over as a message with no words. Read as just "a
  custom emoji", a tick looks like any other picture.
- The message a reaction is on, or a reply answers, often names its work in words of its own, such as a branch.
- Telegram sends a group's reactions only to a bot that is an admin there. In a basic group any other bot sees at most an
  edit that changes nothing ([ADR-0436](0436-an-edit-that-changes-nothing-is-not-read-again.md)).
</context>

<decision>
- The chat of a read, of a message or of the code, a history scan's window and the messages a workflow note is learned
  from hold the reactions on their messages. Each is an entry of its own at the time it was put: `at`, `topic`, `from`
  and `person` as for a message, `reaction`, its emoji, and `about`, the message it is on: when it was sent, by whom,
  again with `from` and `person`, and its first 200 characters. Besides the messages, one question holds the newest 60.
- They are shown as they stood. An export lists what stood when it was made. Of the ones Nocheh received, a person's
  newest on a message replaces their earlier ones, and one taken back is gone. One put after the message that is read has
  not happened yet, and a read of a reaction is not shown that one as chat.
- A history scan reads a reaction in the window it was put in, with the message it is on, also when an earlier window read
  that message. Its last window goes up to the end of the scan. A reaction Nocheh received has its own read, which a
  rebuild runs again.
- A custom emoji is shown as the plain emoji it stands for, such as ✅. Nocheh asks Telegram the first time it sees each
  (`getCustomEmojiStickers`, which is sent the ids alone). While Telegram cannot be asked, the read of such a reaction is
  tried again later, and a chat is read with it as `custom emoji`. So is one that Telegram does not know. An export's is
  known by its picture ([ADR-0464](0464-a-message-is-kept-once-however-often-its-chat-is-exported.md)).
- What a new message replies to, or is a reaction to, comes with when that was sent and with `tasks`: the listed tasks it
  was about when it was read, in any of its versions. Each read keeps the tasks it changed and those it was plainly about
  (`task_reads.tasks`), as news of a branch already did. That message is shown as the chat shows it, so one that only an
  export brought is there too, although memory learns nothing from it: a tick on it was passed over as a message with no
  words before.
- What a reaction means is the team's to say: the instructions give it the meaning that the group's note or the owner's
  text for the project ([ADR-0459](0459-the-owner-says-how-a-project-works.md)) has for it, whatever the message it is
  on asks. Only where they say nothing of it, one that shows agreement on a question or a proposal is a yes, as before
  ([ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md)). The work of a message someone reacts to is
  most likely on the list already, so a read and a history scan look for a task on the same work in other words before
  they add one. A learned note is asked which reaction the team uses as a sign, who puts it on which messages, and what
  has happened to their work by then. How a team usually works gives way to what the chat before a message says of this
  time, as it already did to the message itself.
- A reaction is shown only with a message the read may be shown, after the secret check of both. Nocheh's own are left out.
- A scan's window shows a message as a read's chat does, so a voice note or a file is there with what it says.
</decision>

<consequences>
- Where the bot is no admin, a reaction put after the export was made is not known. Such a team's merge is then seen from
  the pull request itself, when the project's code is connected.
- The bot's service has one more route, `/internal/telegram/custom-emoji`, which works with polling off.
- A reaction an export only counts, with nobody named, is left out.
- An export writes local times. A message's own time is there both ways, and the difference gives the time of its reactions.
- Reactions add no model call to a scan. A rebuild reads each reaction on its own, as ADR-0464 says of an export's.
- Three more ways to have a team's own words followed were tried on the made-up cases and left out. A model that thinks
  longer before it answers makes as many wrong changes. With the words right before the new message, after a long chat, a
  read adds a second task for listed work far more often. In front of the project's list they are overlooked more often than
  after it, where they now stand (ADR-0459).
- Checks: `test/store-task-reactions.test.ts` (an export with reactions put minutes and days later, in the note, both
  windows of a scan and a later read's chat; live ones that are replaced, taken back, or put later than the message that is
  read; one on, and a reply to, a message that only an export brought; custom emojis with Telegram there, away, and not
  knowing one), `test/store-task-reads.test.ts` (the tasks of an
  answered and a liked message), `test/store-task-code-reads.test.ts` (with the topic it is in),
  `services/telegram/test_telegram_http_fixture.py` (the names, from a fake Telegram), and the made-up `reaction_*` cases,
  `reply_named_task` and `note_learns_reaction` of `tools/acceptance/task_read_eval.py`.
</consequences>
