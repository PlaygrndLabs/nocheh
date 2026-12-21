# ADR-0453: A group adds to-dos and opens its list by command

<status>
Proposed on 2026-12-21, with [ADR-0452](0452-the-members-app-is-one-to-do-list.md), after an owner asked to make a
to-do list easier "with mini app, and command". Extends [ADR-0399](0399-two-commands-for-a-groups-tasks.md) (two more
commands) and changes its last line: groups now have a command menu. Writes the `t` start value of
[ADR-0398](0398-a-status-message-can-open-the-board.md) again, which [ADR-0402](0402-one-switch-pins-a-groups-task-list.md)
had stopped writing. Accepted once the owner merges it.
</status>

<context>
- A team writes its to-do list as one message, one line per item, often numbered or bulleted. `/track` adds one task
  per message, so a list took one command per line.
- The members' app now opens on the project's list (ADR-0452), but the only way to it from a group was the pinned
  list's "Open board" button, which only groups with a pinned list have.
- Nobody saw which commands a group has: Telegram shows a bot's commands when someone types "/" only if the bot sets a
  command menu, and Nocheh cleared every menu.
</context>

<decision>
- Two more commands with fixed replies in a project's group or topic, from storage alone (`src/stores/task-commands.ts`),
  under ADR-0399's rules for who is answered, read-only members, other bots, forwards and albums:
  - `/todo` followed by lines: one new task per line, read as the members' app reads a pasted list (`todoLines`: marks
    such as "-", "[ ]", "P1." and "2)" left out, empty lines skipped, at most 50). As a reply to a message, the lines
    of that message. Each task is made by its writer, from their message, in the group or topic it was sent in, at
    most once per message and line. The reply is the owner's word `todo_added` and the new titles, one per line.
    With no line, `todo_usage`.
  - `/list`: the same reply as `/status`.
- The reply to `/list` and `/todo` carries one button, the owner's word `list_button` ("Open list"), a link that opens
  this bot's main Mini App with the start value `t` and the project, so the members' app opens on that project's list.
  It goes only while the bot has a main Mini App (as the pinned list's button), and is worked out again from the
  message each time the reply is sent. The Telegram service lets a reply carry such a link only when it is a card (a
  fixed reply), in a served group, and only to this bot's own app (`reply_button`, `status_button`).
- The Telegram service sets the command menu of every group (`all_group_chats`) to `/list` and `/todo`, with fixed
  English descriptions, and keeps every other scope empty: the default, private chats and each group's own scope. It
  reads the menus back and sets them again after a while, as it did to clear them.
- Auto update leaves `/list` and `/todo` messages alone, as it does `/status` and `/track`.
</decision>

<consequences>
- A list pasted after `/todo` becomes the project's tasks in one message. Who does each and in what order is then set
  in the members' app.
- The menu shows in every group the bot is in. In a group in no project, the commands answer `no_project`.
- The menu's descriptions are not owner-editable: they are fixed in the Telegram service.
- `/status` and `/track` still work, but the menu does not list them.
- Not yet tried in a real Telegram app.
- Checks: `test/store-task-commands.test.ts`, `services/telegram/test_service.py`, `services/telegram/test_capture.py`
  and the full tester's `menu_only_in_groups`.
</consequences>
