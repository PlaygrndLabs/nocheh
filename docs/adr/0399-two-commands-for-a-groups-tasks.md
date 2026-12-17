# ADR-0399: A project's group has two commands for its tasks

<status>
Proposed on 2026-12-17, as a step of a status tracker for a workspace's groups. Extends
[ADR-0276](0276-a-projects-tasks-are-one-list.md) (a project's tasks are one list),
[ADR-0393](0393-a-task-tracks-its-topic.md) (a task tracks its topic),
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (tasks follow what the groups say) and
[ADR-0396](0396-a-group-keeps-one-pinned-status-message.md) (a group's status message). An exception to the rule that
the agent decides how work is done: these two replies are fixed. Accepted once the owner merges it.
</status>

<context>
- People in a group want to see where work stands, and to start tracking something, without waiting for an agent's
  turn and without opening an app.
- Tasks already follow what a group says (auto update), and the board changes them with a tap. The owner chose to
  keep commands to these two until more are asked for.
- A fixed reply to a command already exists for the owner's private chat: the turn is settled with that text and no
  agent runs.
- Telegram names the topic's first service message as what every message in a topic replies to.
</context>

<decision>
- In a group or topic that Nocheh is on in, two commands get a fixed reply, from storage alone
  (`src/stores/task-commands.ts`):
  - `/status`: the group's open tasks by stage, the same text as the group's status message.
  - `/track <title>`: a new task with that title, labelled with the group or topic it was sent in.
  - `/track` as a reply to a message: a new task titled with that message's first line.
  - `/track` alone in a topic: the topic is tracked, by its name. Sent again, it answers with the task that tracks
    it.
- Only the owner and a member who may use Nocheh in that group are answered, as for any group turn. The command
  needs no mention and counts against no daily cap. A member whose tasks are read only reads `/status` and adds
  nothing.
- A command that names another bot (`/status@another_bot`), a forwarded command and a command in an album are
  ordinary messages. A command that names a bot waits until this bot knows its own name.
- The new task is an ordinary one: made by its writer, from their message, with history and undo. One message adds
  at most one task.
- The replies hold no word of Nocheh's own where they can: the status text, and `📌 title · stage` for a tracked
  task. Three replies need words and are editable texts (`tasks.group_texts`): a group in no project, read-only
  tasks, and a `/track` with nothing to add.
- Auto update leaves a command's message alone, so a `/track` is not also read as a new task.
- Nocheh still sets no command menu in Telegram.
</decision>

<consequences>
- A command's reply is a message from the bot in the group. It is sent only to someone who asked for it by typing
  the command.
- The reply runs no agent and no model, so it comes at once and costs nothing but its secret check.
- Other task changes stay with plain messages, reactions and the board: there is no command to assign, move or
  close a task.
- Checks: `test/store-task-commands.test.ts`.
</consequences>
