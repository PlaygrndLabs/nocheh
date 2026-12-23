# ADR-0466: The whole dashboard is built from shadcn/ui parts, and its menu has three groups

<status>
Proposed on 2026-12-22. An owner asked for the full rework of the dashboard that
[ADR-0454](0454-the-members-app-is-built-from-shadcn-ui-parts.md) did for the members' app only, and asked why
Projects was inside Memory. Extends 0454 to every page; changes the look of
[ADR-0180](0180-pixel-brain-logo-and-logo-colours.md) but not the logo, the menu order of
[ADR-0145](0145-rebuilt-owner-dashboard.md) and the layout of
[ADR-0391](0391-the-mini-apps-tasks-page-is-made-for-a-phone.md). Accepted once the owner merges it.
</status>

<context>
- After ADR-0454 the dashboard had two sets of parts and two sets of colour names: the members' app used shadcn/ui's,
  and the owner's pages and phone app their own hand-made ones, where `accent` was a brand colour and `muted` was
  quiet text.
- The menu was one list of thirteen pages. A project, which holds a role, skills, groups, tasks and connections, was a
  tab of Memory and opened in a side panel.
</context>

<decision>
**Parts**

- Every page, the owner's phone app and the members' app are made of the shadcn/ui parts in `dashboard/components/ui`,
  copied from its registry (new-york style). No npm dependency is added.
- What several pages need is composed from those parts once, in `dashboard/ui`, one file per kind: `page`, `section`,
  `list`, `form`, `setting`, `choice`, `stat`, `status`, `chip`, `quote`, `details`, `toolbar`, `pager`, `overlay`,
  `states`, `action` and `phone`. `dashboard/ui/core.tsx` and `dashboard/ui/link-button.tsx` are gone.
- `dashboard/tailwind.css` has one set of colours with shadcn/ui's names, light and dark, for all three: neutral
  surfaces and near-black actions, with green, blue, amber and red kept for what a status means
  (teal is one more colour the owner may give a column). The logo keeps its
  own colours.

**Menu**

- The menu has three groups: daily work without a heading (Home, Inbox, Tasks, Projects, Schedules), "Chats and
  memory" (Chats, Messages, Members, Memory) and "Setup and health" (Connections, Keys, Usage, System, Settings).
- Projects is a page: a table of projects with what each is for, its chats and its open tasks, and automatic
  organizing under it. A project opens as a full page with tabs: Groups, Role and skills, Connections, What Nocheh
  knows.
- An address of the old place (`#memory?view=projects`, with or without a project) opens the new one.

**Pages**

- Home reads from the top: one line that says how Nocheh is and how much waits, four number tiles, "Needs you" as one
  list whose rows each end in the button that handles them, and what was done this week.
- Every page has one bar at the top with its title, its actions, and Save and Discard where it has settings. A long
  page has tabs, and a tab may have sub-tabs. A table is about ten rows a page, and on a phone its rows stack; a
  table with many columns stacks on a tablet too.
- The owner's phone app has the members' app's shape: a heading that picks the list, one line that sums it up, number
  tiles that switch what shows, one card for each status, and "Add a task" floating over the list. A task's other
  actions are a menu at its top.
</decision>

<consequences>
- One rule holds for every file under `dashboard/`: shadcn/ui's class names only, and no part drawn by hand where the
  registry has one. `test/dashboard-member-app.test.mjs` checks it.
- The lavender accent and the navy dark theme are gone; both themes are neutral.
- A bookmark to a project under Memory still works. A project no longer opens over another page.
- Nothing a page reads or sends changed: no route, setting or stored value is new.
- Not yet tried on a live install or in a real Telegram app.
</consequences>
