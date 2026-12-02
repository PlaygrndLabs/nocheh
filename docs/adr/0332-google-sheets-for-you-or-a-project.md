# ADR-0332: Google Sheets for you or a project

<status>
Accepted on 2026-11-30. The owner asked for a project to read and update a Google Sheet that its
groups' work fills. Follows the Gmail keys of [ADR-0272](0272-gmail-read-only.md), the project
connections of [ADR-0268](0268-notion-per-project-or-person.md) and the chat rules of
[ADR-0214](0214-allow-a-site-or-command-in-one-chat.md).
</status>

## Context

A project often keeps its numbers in one sheet. Its groups talk about the work; someone then
copies the result into the sheet by hand. Nocheh already reads a project's Notion and GitHub in
that project's groups. A sheet also changes, so a change needs the owner's word, and the owner
wants to trust some people with some sheets without a card every time.

## Decision

1. **Two kinds of connection.** The owner's own, and one per project. Each has its own Google
   sign-in, made with the owner's Personal mode keys from ADR-0272:
   - The owner's own adds the `spreadsheets` permission to the owner's Gmail sign-in.
   - A project's signs in on its own (`openid email spreadsheets`). It is kept in
     `admin/connections/google-sheets-project-<id>.json` and can be disconnected alone.

   Every sign-in returns through `<origin>/?connect=gmail`. The pending sign-in records which
   one it was. Personal mode keys sign in only the owner's own Google account, so members'
   own accounts come later.
2. **Which sheets.** Each connection opens only the sheets on its list (**Picked sheets**, the
   default) or **All sheets**: any sheet its Google account can open, when its link is given.
   There is no Drive search. Adding a sheet reads its title with that connection's sign-in, so a
   sheet its account can't open is never listed. The lists live in `sheet_connections` and
   `sheet_links`. An export does not carry them, as the sign-ins don't travel either.
3. **Where.** The owner's own is used only in the owner's private chat. A project's is used in
   that active project's groups and topics, in the owner's private chat, and, to read only, in a
   member's private chat while a group they read is in that project. It is never used in a
   background job. A schedule's running run uses it as its chat does. Elsewhere the store
   answers 403 `sheets_not_here`, and 403 `sheet_not_on_list` for a sheet the connection does
   not open. Both are checked again right before a call runs (`sheetsRunRefusal`).
4. **Four calls**, each a controlled `mcp` operation `{connection:'sheets', project?, tool, input}`,
   checked in `src/sheets-arguments.ts` and again in `tools/operations/connections/sheets.py`:
   - `read_sheet {sheet}`: its tabs and their sizes.
   - `read_range {sheet, range}`: values as shown, up to 10,000 cells.
   - `update_cells {sheet, tab, cells:[{cell, from, to}]}`: up to 50 cells.
   - `add_rows {sheet, tab, rows}`: up to 20 rows of up to 40 values, under the tab's table.

   A sheet is given by its id or its link and saved by its id. Its name on the list is put in by
   storage for the card, never taken from the asker.
5. **Reads run; changes ask.** A read where the connection may be used runs with no card
   (authority `sheets_read:<connection>`). A change gets a card that shows each cell's value now
   and its new one, or each new row on one line, split by `|`, unless a value could blur the split.
   Its buttons are **Allow once**, **Allow this person here, 12 hours**, **Always allow this person
   here** (30 days) and **Reject**. A rule covers only
   the person who asked, in that chat or topic, on that sheet: its key is
   `nocheh_sheets:<connection>:<sheet>:<owner or account>`. Members are trusted once the owner
   connects a project, so no separate member switch exists.
6. **Outside content asks.** A change gets no rule key when a forward or a file is in the asking
   message, or the turn read a web page, Notion, another tool, or anything Nocheh can't name.
   Its card then offers only Approve and Reject and says why. Reading a sheet (read token
   `sheets`), the group's own talk, archived messages or tasks does not count: they are the
   chat's own people's words. A command still counts a sheet read as outside, as before.
7. **Safe writes.** A change writes values only: no formulas, no deletes. A value that a sheet
   would read as a formula gets a leading apostrophe. Right before it writes, the executor reads
   each cell again. It refuses the whole change if a cell no longer shows the card's value
   (`sheet_changed`) or holds a formula (`sheet_cell_has_formula`).

## Consequences

- The owner turns on the Google Sheets API in the same Google project as the Gmail keys.
- Since every sign-in is the owner's own Google account, a project's sheets are those the owner
  can open. Members' own Google accounts wait for connectors step 5, after go-live.
- A card can show at most 50 cells or 20 rows; a bigger change is split by the agent.
- Checks: `services/hermes/test_sheets_connection.py`, `test/store-sheets.test.ts`, the member
  part of `test/store-member-connectors.test.ts`, and the card text, Because and MCP unit tests.
