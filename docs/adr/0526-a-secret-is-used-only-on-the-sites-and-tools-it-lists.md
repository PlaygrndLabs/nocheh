# ADR-0526: A secret is used only on the sites and tools it lists

<status>
Proposed on 2026-12-26 ([ADR-0519](0519-a-placeholder-gets-its-value-only-where-the-owner-approved.md),
[ADR-0520](0520-a-credential-message-saves-its-secret.md)). Accepted once the owner merges it.
</status>

<context>
- A saved secret goes into any action the owner approves, and a #credential secret into its own chat's. The owner was
  told each secret would list where it may be used, so a shop password never reaches another site or a command by
  mistake, even on an approved card.
- The owner had no place to see what the vault holds.
</context>

<decision>
- **Keys › Saved secrets** lists each secret by its placeholder, the name its #credential message gave it, its kind and
  when it was saved, and the chats it was sent from, by name. It never shows a value. A filter shows those sent with
  #credential or those the check found in messages; search matches a name or placeholder.
- **Each secret has a list of places**, edited in its panel and saved with the page's Save bar. An entry is a site's
  host (an address keeps only its host; `example.com` covers `login.example.com`), `commands`, a connected service
  (`notion`, `github`, `gmail`, `sheets`) or one machine (`machine:` and its id). Up to 20.
- **An empty list keeps today's rule**: any action the owner approves. With a list, an action gets the value only when
  its own place is on it: a page read or outside tool by its host, a connected service by its name, an approved command
  as `commands`, a machine command by its machine. Anywhere else it stops before it runs with
  `secret_not_allowed_here`, as an unknown secret does, and its card says why.
- The list is in `secret_vault.allowed` and the #credential name in `secret_vault.label`. The owner API is
  `GET /v1/secrets` (a hundred at a time, newest first) and `POST /v1/secrets/<placeholder without brackets>` with the
  whole new list.
</decision>

<consequences>
- A command can still reach any site it likes, so `commands` means every approved command, not a site.
- Removing a secret is not offered: the check would save one it finds again.
- Checks: `test/vault.test.ts`, `test/store-action-secrets.test.ts`, the Saved secrets test in
  `test/dashboard-pages.browser.mjs`.
</consequences>
