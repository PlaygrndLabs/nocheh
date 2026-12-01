# ADR-0337: Pick sheets from a list

<status>
Accepted on 2026-12-01. The owner asked to pick a connection's sheets from a list instead of pasting each link.
Replaces point 2's "There is no Drive search" of [ADR-0332](0332-google-sheets-for-you-or-a-project.md) for the
dashboard only; the rest of ADR-0332 holds.
</status>

## Context

The Sheets permission (`spreadsheets`) opens any sheet the account can open, but Google's Sheets API cannot list
them. Listing needs Google Drive. Two ways were weighed:

- **Drive file names** (`drive.metadata.readonly`): the sign-in also sees the names and dates of the account's
  Drive files, never their content. Nocheh asks Drive for sheets alone. Setup: turn on the Drive API and sign in again.
- **Google's own picker window** (`drive.file`): Nocheh sees nothing new, but needs an API key, the Picker API, the
  dashboard's address on the keys, Google's script on the dashboard and a Google token handed to the browser.

## Decision

1. **Drive file names.** Every Sheets sign-in, the owner's own and each project's, also asks for
   `drive.metadata.readonly`. It is the one permission that may be unticked on Google's page: the sign-in is kept,
   its status says `list: false`, and sheets are added by link as before (`sheets_list_not_allowed`).
2. **Find.** `GET /connections/sheets/find?project=&words=` (management `sheets.find`) asks Drive with that
   connection's own sign-in for up to 25 Google Sheets, not in the trash, last changed first, whose names hold
   `words` (up to 100 characters on one line), and only their id, name and last change. Drive's codes come back plain:
   `drive_api_off`, `sheets_reconnect_needed`, `sheets_list_not_allowed`, `sheets_unavailable`.
3. **One list to tick, dashboard only.** The card shows one list: the sheets on the connection's list first, ticked,
   then up to 10 of the account's other sheets, unticked, both narrowed by a search by name (the owner asked for a
   list to tick). Ticking a sheet checks it with that sign-in, as a pasted link is, and lists it by its own title;
   unticking takes it off. Paste-a-link stays below it. The agent gets no list or search tool: in a chat a sheet is
   still named by its id or link, and "All sheets" still means any sheet whose link is given.

## Consequences

- The owner turns on the Google Drive API in the same Google project as the keys and presses Connect again on each
  Sheets connection; until then the card says how.
- A sign-in could read every Drive file's name and dates. Nocheh's code asks only for sheets, only from the
  dashboard, and the token never leaves the management and executor services.
- Checks: `services/hermes/test_sheets_connection.py` and the Google Sheets browser test.
