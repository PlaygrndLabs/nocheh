# ADR-0397: One page lists the parts an install uses, and the owner chooses the pages of the menu

<status>
Proposed on 2026-12-17, as a step of a status tracker for a workspace's groups: an install that uses Nocheh for less
shows less, by a setting and not by a change of code. Extends
[ADR-0271](0271-connections-page.md) (the pages of the dashboard) and
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (a task switch this page also shows). Accepted once the owner
merges it.
</status>

<context>
- An install that only tracks a workspace's tasks uses few of Nocheh's parts. Its owner found the dashboard heavy and
  asked for a list of what to keep, changed by a setting rather than hidden in code.
- Most parts already have their own on and off: tasks that follow the groups, the stage in a topic's name, long-term
  memory, the secret check, each chat app, machine control and how far Nocheh acts without asking. They sit on
  several pages.
- Several of them need more than a switch: a phone number, keys, a confirmation of what stops. Their own page holds
  that.
- A page that leaves the menu must not stop what it shows. A schedule still runs and a member still has access,
  whether or not the page is in the menu.
</context>

<decision>
- Settings gets a Features tab with two cards.
- "Parts of Nocheh" lists each part with its state and a link to the page that switches it. The two task switches
  that need nothing else are switched in place. They are the same saved values as in Settings › Tasks and save with
  the page's Save.
- "Pages in the menu" has one switch per page that may leave the menu: Schedules, Members, Keys, Messages, Memory,
  Usage and Connections. Home, Inbox, Tasks, Chats, System and Settings always show, because they hold what needs the
  owner. "Tracker pages only" hides Schedules, Keys, Usage and Connections; "Show every page" brings all back. Both
  fill in the switches and wait for Save.
- The choice is one install setting, `NOCHEH_MENU_HIDDEN`: the hidden pages' names, separated by commas, empty for a
  new install. It works as soon as it is saved, with no restart (`LIVE`). `MENU_PAGES` in
  `tools/operations/installation/configuration.py` and `menuPages` in `dashboard/lib/page-tabs.ts` name the same
  pages, and a test holds them together.
- A hidden page leaves the menu only. Its address, links to it and the search still open it, and it shows in the menu
  while it is open. Nothing it shows is turned off.
- This page adds no new off switch. A part without one today, such as the assistant's own notes or background jobs
  as a whole, gets one in its own decision.
</decision>

<consequences>
- A new install shows every page, as before.
- The owner sees in one place what an install uses and reaches each switch in one step.
- Hiding a page never loses data and never stops work, so it needs no confirmation and is undone with one switch.
- The owner's mini app and the members' app keep their own tabs; this setting is about the dashboard's menu.
- Checks: `services/hermes/test_configuration.py`, `test/dashboard-pages.browser.mjs`.
</consequences>
