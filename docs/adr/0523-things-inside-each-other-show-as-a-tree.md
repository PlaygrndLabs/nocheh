# ADR-0523: Things inside each other show as a tree, and a name opens the thing itself

<status>
Proposed on 2026-12-26. The owner used the rebuilt dashboard and found it unfinished: "projects and groups inside it
should be show like tree but currently are in same level or on click GP name it open a page with groups tab!" Extends
[ADR-0466](0466-the-whole-dashboard-is-built-from-shadcn-ui-parts.md), which gave every page one look but kept its old
order. Amends the read-only "Members here" of [ADR-0260](0260-members-in-groups.md), the place of the ticks of
[ADR-0287](0287-projects-tick-the-groups-that-share-memory.md), the tabs of
[ADR-0271](0271-connections-page.md) and [ADR-0397](0397-the-owner-chooses-the-pages-of-the-menu.md), the owner's
phone Tasks and Board of [ADR-0391](0391-the-mini-apps-tasks-page-is-made-for-a-phone.md),
[ADR-0393](0393-a-task-tracks-its-topic.md) and [ADR-0402](0402-one-switch-pins-a-groups-task-list.md), and where
[ADR-0299](0299-hide-unused-facts.md), [ADR-0422](0422-facts-learning-can-be-turned-off.md) and
[ADR-0423](0423-the-owner-hides-or-corrects-a-long-term-fact.md) put their lists and switches. Accepted once the owner
merges it.
</status>

<context>
- Projects was one flat table. An archived project with the name of a live group stood beside the project that group is
  in, and the live groups were only a number in a cell. Clicking what looked like a group opened an empty project.
- The same kind of thing was found on every page when all of them were checked again: a topic without its group, an
  archived thing between those in use, a name that led nowhere or to a page about something else, one setting shown in
  two places, tabs inside tabs, and a second Save further down a page that has one at its top.
</context>

<decision>
**Rules for every page**

- What sits inside something else is shown inside it. One part, `dashboard/ui/tree.tsx`, draws it: a table whose rows
  step in, fold, and say in a word what they hold. What the owner folds is remembered on the device, for each tree apart.
  A tree of chats reads every page of the chat list, not its first 100, so no topic is missing from its group.
- A name is a link to that very thing: a project to its page, a group or topic to its page in Chats, a member to theirs.
- An open thing has a path of links over its name, from the outside in ("All chats › project › group ›"), drawn by
  `dashboard/ui/item-header.tsx`. The browser's tab and history name it too.
- What is no longer in use (archived projects, groups Nocheh left, finished work) is folded under one line at the end,
  never between the things in use.
- A page opens with one line that sums it up, then its list. An empty part is left out, or is one line with the way
  to fill it.
- A common action is in the row. A setting has one home; every other place that shows it links there. What a page saves
  goes through the one Save at its top, or at once with a switch. A step to another page asks first while something is
  not saved: a link, the search and, where the browser allows it, its Back.
- A count has one meaning: a list's open count is of its own tasks, without their subtasks, wherever it stands.

**Projects and chats**

- Projects is a tree: project, its groups, their topics; then the groups in no project; then the archived projects. A
  group is moved, added and taken out from its row, and asks first with the words it had before.
- A project's page has Overview, Instructions and Connections. On Overview each group has a "Shares memory" switch in
  its row, in place of the tick list in the project's dialog; what it saves is the same. Turning one on asks first and
  names the groups it then shares with. An archived project shows what is in it and Restore, and nothing to set.
- Chats is a tree too: your chat, each group with its topics and its project, then other people's private chats and the
  groups Nocheh is not in, each folded. A group's page has Overview, Tasks, Role and tools, and Memory; a topic and a
  private chat have little to set, so each is one page.
- "Members here" on a group's page has each member's switch for that group, the same one as on the member's own page.
  It saves at once in either place.

**Tasks**

- Open is a tree of list, group, topic, task and subtask. A task that tracks a topic is that topic's own line. Due and
  Finished stay tables, where each task says its project, group and topic, each a link.
- Eleven tabs became six: Open (current, backlog), Due (today, upcoming), Board, Topics, Updates and Finished (done,
  dropped, archive, trash). The chosen list, group and tag stay when the tab changes. The cards layout is gone.
- Topics lists every group of each project with its topics, and one press tracks one; no project and topic to pick
  first. The switch that pins a group's list is on the group's own line. Updates opens on what Nocheh changed, each with
  Undo, and keeps what it was not sure of under "Left out".
- An opened task says where it is on top, folds what is used less under "More fields", and never drops unsaved edits
  without a question.
- Archive lists a finished subtask that was archived on its own, as the trash does for one thrown away on its own.

**Messages and members**

- The chat filter groups the chats by what they are, with a group's topics under it. A chat's name leads to its page,
  and the page's Messages button opens that chat, or that topic, alone.
- A member is one page with no sub-tabs. Pause and Resume are in the list's row and at the page's top, and both Pause
  and Remove ask first. The two limits every member shares stand together, saved by the page's one Save.

**The owner's phone app**

- Tasks and Board are one tab, Tasks, with a List / Board switch over the same open tasks. The owner saw both and asked
  "what is diff between tasks and board!": Tasks showed tasks by stage and Board showed them by place, with a stage on
  each line. Now List is by place, as Tasks › Open is on the dashboard, and Board is by stage, as Tasks › Board is there.
- List has a card for each list, with a project's groups inside it; one project has a card for each group. Its number
  tiles (Open, Today, Upcoming, Done) stand over it. Board has a card for each stage that holds a task; every list
  together uses the owner's own stages, and a line names its own stage where that differs. A line moves with one button.
  Both leave a project's quiet tasks to the backlog, under More, and fold those of archived projects at the end.
- One picker chooses the place for both: the lists, each project with its groups one step in, archived projects folded.
- A task that tracks a topic is one of the lines and says so, so a project that tracks topics no longer hides its other
  open tasks there. A topic is tracked from the sheet that adds a task, in a tree of projects, groups and topics.
- A group's "Open board" button opens the project's Board for the owner. The members' app is unchanged: its Board still
  shows the tracked topics.

**The menu**

- Under Projects stand the active projects with their groups inside, the first five and then "All projects". Any other
  page's tabs show under it when asked for and start hidden, since the page itself shows them.

**Connections, Memory, System and Settings**

- Connections is one tree: "You", then each active project, each with its services as rows. A service opens in a panel
  over the list, and a project's page shows the same rows for that project, in place of four cards. The GitHub app keeps
  its own tab.
- Memory › Facts opens on the facts replies use, no longer on Nocheh's own older list: In use (with Hide and Correct),
  Hidden (with Bring back, and the switch of Nocheh's own clean-up), and Saved by Nocheh itself while it holds something.
  Long-term memory is one page: its state, its limits, the switches for learning and for Honcho's own clean-up, and the
  re-run and replace actions folded. The two clean-ups stay apart, as the owner chose.
- System › Health groups the services by what they are part of. Backups lists the saved backups with Restore in the row.
- Settings › Features is part of General, and Speed is part of Advanced.
</decision>

<consequences>
- No new route, setting or stored value, and no change in what a member may do or read. The owner's list and search of
  messages take a topic beside a chat, and name the topic a message is in; a list of tasks says whether its project is
  archived.
- Old addresses of the dashboard still work: a tab that is gone opens the one that holds its content.
- A change to who may talk in a group can now be made in two places. Both show the same switch, so they cannot differ.
- Checked in the preview at five widths, light and dark; not yet on a live install or in a real Telegram app.
</consequences>
