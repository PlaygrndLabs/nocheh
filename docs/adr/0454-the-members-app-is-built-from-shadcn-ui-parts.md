# ADR-0454: The members' app is built from shadcn/ui parts

<status>
Proposed on 2026-12-21, after an owner looked at the members' new list, said its material was not good, asked whether
it used shadcn/ui, and pointed at a page structure they liked: one line that says what needs you, number tiles, then
the list. Changes the look and the All, My turn and Done pills of
[ADR-0452](0452-the-members-app-is-one-to-do-list.md), and nothing of what the app reads or sends. Accepted once the
owner merges it.
</status>

<context>
- The dashboard had shadcn/ui's foundation (Radix, class-variance-authority, Lucide, `components.json`) but hand-made
  parts of its own (`dashboard/ui/core.tsx`, `dashboard/ui/phone.tsx`). The members' app of ADR-0452 drew its list,
  sheets, pills and chips by hand on top of them, with a look of its own.
- The owner's pages name colours their own way: `accent` is the brand colour and `muted` is quiet text. In shadcn/ui
  `accent` and `muted` are soft fills, and quiet text is `muted-foreground`. A shadcn/ui part copied as it is shows the
  wrong colours under the owner's pages' names.
- The members' page is served one stylesheet from a fixed list of files, under a policy that lets no script write
  HTML.
</context>

<decision>
- shadcn/ui parts live in `dashboard/components/ui`, copied from its registry (new-york style) as they are but for
  the import of the class helper: alert, avatar, badge, button, card, checkbox, collapsible, dropdown menu, field,
  input, item, label, native select, separator, sheet, skeleton, spinner, textarea, toggle and toggle group. No npm
  dependency is added: they use the `radix-ui`, `class-variance-authority`, `lucide-react` and `tailwind-merge`
  already pinned. The enter and exit animations they name are a few keyframes in `dashboard/tailwind.css`, not
  another package.
- The members' app (`dashboard/member.tsx`, `dashboard/member/*`) is built only from those parts and its own
  compositions of them (`dashboard/member/parts.tsx`, `menu.tsx`). It imports nothing from `dashboard/ui/core.tsx` or
  `dashboard/ui/phone.tsx`.
- One stylesheet serves both. `:root` gives shadcn/ui's colour names the owner's colours where the two agree.
  `:root.member`, the class the members' page sets, gives every shadcn/ui name its neutral value, light and dark, so
  there `accent` and `muted` are soft fills. Members' files use shadcn/ui's class names only.
- The list page reads from the top: the project's name, which is the picker, and a round menu button (a dropdown:
  Board, Groups, Trash, Settings); one line that says what waits on the member; tiles for Open, My turn and Done, each
  with its count and one detail (how many are late or due this week), and a tap on one shows that list; the list in a
  card with its count; "Done this week" and "Backlog" as cards that fold; "Add to-dos" floating at the bottom.
- On My turn, a line carries "Hand on": it passes the member's turn to another of the board's people, or to nobody
  yet, by the same tokens as the line's sheet.
- Sheets are shadcn/ui's Sheet from the bottom. Notices show at the top, where no sheet covers them.
- Light stays the default and the Look choice is as it was. Telegram's bars take the page's colour.
</decision>

<consequences>
- The owner's dashboard and mini app keep their hand-made parts and their look. Moving them to the same parts is
  later, separate work; until then the dashboard has two sets of parts.
- The four soft colours for people and stages of ADR-0452 are gone. Whose turn is a dark pill for "Your turn" and a
  grey one for anyone else; a stage is an outlined pill with a small dot.
- A part copied from a registry is the repository's own code from then on. An update is a new copy, read before it is
  taken.
- Not yet tried on a live install or in a real Telegram app.
- Checks: `test/dashboard-member-app.test.mjs` (the page takes none of the owner's parts and none of their colour
  names) and the members' app tests in `test/dashboard-pages.browser.mjs`.
</consequences>
