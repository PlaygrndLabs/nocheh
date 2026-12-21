# ADR-0452: The members' app is one to-do list, with its own order and whose turn

<status>
Proposed on 2026-12-21, after an owner said members still write their to-do lists by hand in the group because the
members' app was crowded and hard to use, and chose a simpler design. Changes the members' page of
[ADR-0265](0265-member-mini-app.md) (its tabs, and that a member never sets `assignees`) and the Tasks tab look of
[ADR-0391](0391-the-mini-apps-tasks-page-is-made-for-a-phone.md) for members. Extends the list order of
[ADR-0412](0412-a-groups-newest-to-do-list-orders-its-tasks.md) and the people a task may wait on of
[ADR-0395](0395-tasks-follow-what-the-groups-say.md). Accepted once the owner merges it.
</status>

<context>
- A team that keeps its work as a numbered list (P1, P2, ...) still wrote that list in the group by hand. The members'
  app had five tabs, a picker, filters, three switches and rows grouped by status, and a new task took a form. Two
  things the list says could not be done there at all: its order, and whose turn each line is (a member never set
  `assignees` or a position).
- The tracker already orders a group's tasks by its newest to-do list (ADR-0412) and knows the people a task may wait
  on: those People knows as the Telegram account of someone in the project's groups (ADR-0395).
- A member must never learn a person's id, and never hand a task to someone they cannot see (ADR-0265).
</context>

<decision>
- The members' app opens on one list, the open tasks of one board, numbered P1, P2, ... in the board's order. It has
  no tab bar: a menu button holds Board, Groups, Trash and Settings, and each of those pages has a way back to the
  list. Each line shows its number, title, whose turn it is, its stage and its due day; a tick finishes it. Pills
  choose All, My turn (only when the member is one of the board's people) and Done. Below the list, "Done this week"
  and "Backlog" fold. A group chip filters by group.
- "Add to-dos" takes one to-do per line. A pasted list loses its marks (bullets, check boxes, "P1", "1."), at most 50
  lines (`src/todo-lines.ts`, which a later command can share). All of them may go to one person's turn, and go at the
  end of the list or on top.
- A line opens a short sheet: whose turn, stage, place in the list with up and down, notes, the last changes, and
  "All details" for the full task page, which keeps every field it had.
- With Tasks read and write a member puts the list in order by dragging a line's handle, by arrow keys on it, or from
  its sheet (`POST /tasks/order {operation_id, project, tasks}`, up to 500 task ids of the project, each once, else
  400 `invalid_task_order`). The order is the board's: it changes no task, its revision or its history, and every
  member of the board sees it. `task_list_orders` keeps it with the newest to-do list each of the project's groups had
  then. The `listed` order (ADR-0412) puts the app's order first while no group posts a newer to-do list of the
  project; the tasks left out of it, and every task once a newer list is posted, follow priority and the newest list as
  before. The members' app lists open tasks in that order.
- With Tasks read and write a member hands a task's turn, when adding or changing it, to the board's people: a page of
  the app carries `turns`, each person with a token (an HMAC of their id under the version key, never the id), their
  name as the project's chats see it, and `me` for the member themselves, at most 100. A task's assignees carry the
  same token. `assignees` takes tokens only; any other value is 403 `task_person_not_allowed`, and the assignees a
  member does not see stay on the task. A member still never undoes a change of assignees from a task's history.
- The member's private chat reads tasks as before, with no tokens and no `turns`.
- The page has a look of its own on the shared colours: a warm white page and near black text in the light look, near
  black in the dark one, with four soft colours for people and stages. Light stays the default.
</decision>

<consequences>
- The members' app no longer offers Mine, tag filters, subtasks from the add box, or shared columns when adding; they
  are kept on a task's full page.
- An order a member set ends by itself when a group posts a newer to-do list, so the list people write and the app's
  order never fight; between lists, the last one to order the board wins.
- Anyone with write access can reorder the board for everyone, and an order is not in a task's history, so it cannot be
  undone there.
- Not yet tried on a live install or in a real Telegram app.
- Checks: `test/store-member-app.test.ts` (order, turns and refusals), `test/todo-lines.test.ts`,
  `test/member-app-contract.test.ts` and the members' app tests in `test/dashboard-pages.browser.mjs`.
</consequences>
