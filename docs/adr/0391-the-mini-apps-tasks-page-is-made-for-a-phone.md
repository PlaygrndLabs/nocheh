# ADR-0391: The mini app's Tasks page is made for a phone

<status>
Proposed on 2026-12-16, after the owner called the mini app's look and use terrible and asked for one that is easy
and clear, light by default. Amends [ADR-0162](0162-telegram-mini-app.md) (the mini app's pages). The light default
and the Look choice came first in the same work and are in SPECS.md. Accepted once the owner merges it.
</status>

<context>
- The mini app reused the dashboard's Tasks page. On a phone that gave eight tabs, two rows of chips that both began
  with "All", a search box, a table or cards switch, a five-field add form above the list and four-line cards.
- Home repeated what the tabs already said. Health had a tab of its own although most days it has nothing to show.
- The owner saw a mock of the new pages first and preferred it.
</context>

<decision>
- The mini app has four tabs: Tasks, Inbox, Schedules and More. It opens on Tasks. Home is removed.
- More holds Health (with a red dot on the tab while Health lists anything), "Archive and trash", the Look choice
  and signing out of this phone.
- Tasks is a page of its own, `dashboard/mini/tasks.tsx`, on the same owner routes as the dashboard's page; nothing
  changes on the server.
  - One picker chooses the list. One switch shows Open, Today, Upcoming or Done. Tags are behind a filter button.
  - A task is a row of two lines with a tick. Open tasks are grouped by status, in the order of Settings › Tasks.
  - One box at the bottom adds a task from only a title; list, due day, priority and tag are optional. It remembers
    the last list on this phone (`nocheh.mini-add-list`).
  - A task opens as a full page (`dashboard/mini/task.tsx`): status chips, due day and priority changed in place,
    then notes, subtasks, comments and history. "All fields" opens the dashboard's task form for everything else.
  - Dropped, archived and trashed tasks show only under More › Archive and trash.
- The phone building blocks (bottom sheet, row, group, value line, choice chips) are in `dashboard/ui/phone.tsx`.
  They call no API, so the members' app and the coming Board page can use them.
- The dashboard's Tasks page is unchanged. It shares its queries, row actions, comments and history with the phone
  page instead of the phone page copying them.
- Inbox and Schedules are the dashboard's pages as before.
</decision>

<consequences>
- The first screen is the task list itself, and adding a task takes one tap and a title.
- Table view, columns and bulk changes are dashboard-only. The phone reaches every field through "All fields".
- The phone page asks for up to 200 tasks of a view at once and has no "show more"; a longer list is narrowed with
  the list picker, a tag or search.
- A Board tab has a reserved place between Tasks and Inbox.
- The members' app still has its own task pages; giving it the same look is separate work.
</consequences>
