# ADR-0525: A list has one order, changed by dragging a task

<status>
Proposed on 2026-12-26. The owner looked at the phone's new Board and wrote "need reorder with drag", asked "what move
do?" of the button on each line, and found that "move is not clear". Extends the order of
[ADR-0452](0452-the-members-app-is-one-to-do-list.md) from the members' app to the owner's pages, and changes what it
does with the tasks an order leaves out. Replaces the Move button of
[ADR-0523](0523-things-inside-each-other-show-as-a-tree.md) and the board's order by `position` of the dashboard.
Accepted once the owner merges it.
</status>

<context>
- A project's tasks had two orders. Members put their list in one (`task_list_orders`, ADR-0452), which their app and the
  group's pinned list follow. The owner's Board had another, a number on each task (`position`), that no other page
  showed; Tasks › Open and the phone's List went by due day.
- On the phone nothing could be put in order, and a line reached another stage only through a button named Move, which
  did not say what it does.
- A project's tasks are to have one priority order that people and Nocheh both change. That needs one place where the
  order is kept, with who set it last and when.
</context>

<decision>
**One order for each list**

- `task_list_orders` is the order of a project's list for everyone: the members' app, the group's pinned list, and now
  the owner's Open, Backlog and Board on the computer and List and Board on the phone, which ask for `sort=listed`. A
  group's newer to-do list still ends it, and the tasks it does not name still follow by priority and that list.
- The owner's personal list has an order of its own, `personal_task_order`. No group posts a to-do list of it.
- With every list asked for at once, the first task of each list comes first, then the second of each: a place says
  nothing across lists, and a page of 200 must not hold one long list alone.
- The agent's `manual` sort of a list is this order.
- An order keeps who made it (`ordered_by`: the owner, a member by name, or Nocheh) and when (`ordered_at`), so a later
  writer can tell what is newer.
- `POST /tasks/:id` takes `place: {before: id}` or `{after: id}`, the task's new neighbour, alone or with other changes
  such as a stage, in one transaction. Both must be open, at the top of the same list, else 400 `invalid_task_order`.
  The whole open list is then kept as it stands with that one task moved, the backlog included, so no other task
  jumps. While one change orders a list the next one waits, so two at once both hold. An order changes no task: no
  revision, no history. `position` is no longer taken from the owner; it still orders subtasks and breaks ties.
- A member's order (`POST /tasks/order`) names the tasks their list shows. The open tasks it leaves out now stay where
  they stood, in place of going to the end.
- The next task of a repeating one takes the place of the one that was finished.

**Dragging**

- One part, `dashboard/ui/drag.tsx`, drags a line by its handle: a copy of the line follows the finger or the mouse, the
  other lines make room where it would go, the page scrolls near its top and bottom, and Escape gives up. The arrow keys
  on a handle move its line one place. The members' app, the owner's phone app and Tasks › Open use it; the computer's
  Board keeps dragging whole cards.
- A task is shown in its new place at once (`dashboard/pages/tasks/order.ts`), while moves are saved one after another,
  as in the members' app. It stays there until the list was read that was asked for after the last move was saved: an
  older answer lacks that move, so it is not drawn. Where the server refuses a move, as when the task beside it was
  finished meanwhile, a word says so, only that move is taken back, and the list is read again.
- The members' app asks for a list only after the orders before it were saved (`dashboard/member/api.ts`), and asks again
  where a to-do was moved meanwhile, so finishing a to-do right after a move never brings the old order back.
- The phone's Board has a card for every stage, also an empty one, to drop a task into. Dropping one on another stage
  changes its stage, and its place when that stage has tasks of its list. Dropping it on Done finishes it. A task of a
  project with its own stages cannot be dropped on a stage of the same kind that its project does not have: it would only
  lose the one it is in. Over that card it goes back to its place, never into the card beside it.
- A tap on a handle on the phone opens a sheet with the stages, "To the top" and "To the bottom": the same without
  dragging. Move as a button is gone.
- With every list shown, tasks stand list by list, each list named over its tasks, and a task stays among those of its
  list: two lists have no order between them.
- Both phone apps tell Telegram that a swipe down is the page's own (`web_app_setup_swipe_behavior`), so dragging a task
  down does not close the app.
</decision>

<consequences>
- Open and List no longer go by due day. What is due stands under Due on the computer and Today and Upcoming on the
  phone, and a list nobody put in order goes by priority first, then by due day.
- The last one to order a list wins, the owner or a member. An order cannot be undone from a task's history.
- The order somebody made on the owner's Board before this, in `position`, is not carried over.
- An order holds the whole open list, however long. A list of 4,500 tasks is read in this order in under 0.1 s, as the
  order and the to-do lists are worked out once, not for each task.
- The portable export carries the orders, without the name of the member who made one.
- Not yet tried in a real Telegram app.
- Checks: `test/store-member-app.test.ts` (one order for every page, places, refusals, the backlog, repeats, long lists,
  several changes at once), `test/dashboard-tasks-model.test.mjs` (stages of a board) and, in
  `test/dashboard-pages.browser.mjs`, dragging on the phone's Board and List, on Tasks › Open and the Board, on a slow
  connection and in the members' app.
</consequences>
