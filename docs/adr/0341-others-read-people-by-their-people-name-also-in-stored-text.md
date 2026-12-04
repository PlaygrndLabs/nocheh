# ADR-0341: Others read people by their People name, also in stored text

<status>
Accepted on 2026-12-04. Found by the real-model live chat run: after the owner was renamed in People, a member in a
group read "Darius Vale posted it in this group at 14:32 UTC, as “Synthetic 123.”" (made-up names). Builds on
[ADR-0274](0274-people-names-everywhere-and-private-notes.md) and amends its "records written before the rename keep
their form" for the owner's lines the agent reads again; keeps [ADR-0222](0222-a-group-turn-knows-when-the-owner-speaks.md)'s
`[the owner]` tag and [ADR-0328](0328-others-hear-the-owner-by-the-name-people-shows.md).
</status>

## Context

ADR-0274 makes the People name a person's name everywhere. The agent still read a chat app's name in a group:

1. **New speaker lines.** A group's speaker line, its recent unaddressed lines, a private answer's speaker line and a
   forward's origin named the owner, and anyone else whose People name came from no rename, by the app's name.
2. **Stored lines.** A Hermes session keeps its messages as they were sent. A rename moves the guard epoch, and the new
   profile carries the conversation verbatim, so the owner's old speaker line ("[Group message from Synthetic 123, sent
   … 14:32 UTC] [the owner]") reached the model again. This caused the live run's failure. A member's reply to the owner
   carries the same name in its reply line ("[Replying to, by=owner: “Synthetic 123” · …]").
3. **Memory records.** A group's record of an owner message carried no sender name, so Honcho learned the app's name
   from the payload.
4. **Search.** Once the agent knows someone by their People name, it searches by it, but the archive knows a sender by
   the app's name.

The owner's private chat keeps both names on purpose (ADR-0274).

Three reviews tried rewriting every shown name in what the model reads, first everywhere, then only in the users' and
the agent's messages. Each broke something: values the agent must send back exactly (a sheet cell, a task's tags, a
file, a note it edits), Persian given names that are everyday words ("امید", "بهار"), and display names that people
choose themselves, which let a member pick a word to be rewritten. A chat app's name is not a safe key for rewriting
text. Nocheh's own `[the owner]` tag and a reply line's `by=owner` are: no one else can write them (Hermes's
`unframed`).

## Decision

1. **New lines name people by People.** In every chat but the owner's private chat, speaker and forward lines name the
   owner by `ownerPublicName` and anyone else by their People name (`ownerPeopleNames`; a forward's origin by
   `identityPeopleNames`), and the app's name only when there is none. `peopleNamed` in
   `src/stores/telegram-dispatch.ts` reads them; the names pass the secret check as the lines do.
2. **A stored line the owner wrote reads the owner's People name.** For a group, a topic, a member's chat or a private
   answer, `storageGuardService` writes the name in each `[Group message from … ] [the owner]` line of the users' and
   the agent's messages as the owner's People name, as `speakerLine` writes it, and drops the handle after it, since a
   display name can end in what looks like one. It writes the quoted name of each `[Replying to, by=owner: “…”` and
   `[In reply to, by=owner: “…”` line the same way, as a source tag writes it. This happens before the secret check reads
   the request (`ownerLines` in `src/stores/shown-names.ts`). Nothing else is rewritten and nothing stored changes: the
   system prompt, tools, tool calls and results, thinking, and the block of Hermes's notes and recalled memory stay as
   they are, and a request that is no model call, such as a tool call to a server, is sent as written. The name is read
   again after 10 s or once the guard epoch moves.
3. **A People name finds what the app shows.** Archive search for an agent turn also runs the query with each People
   name in it (a whole word, any case) written as the name the app shows for that person (`peopleQueries`), the query
   as asked first, until it has enough hits. A shown name with no letter or digit is skipped: a search reads no word in
   it, so the person would drop out of the query. It rewrites no text, and the reader's access still decides each hit.
4. **A group's memory record of an owner message is sent by "the owner".** It carries `sender_name: "the owner"`, as
   [ADR-0318](0318-others-hear-the-owner-by-their-people-name.md) point 5 keeps for memory evidence. A record in the
   owner's private chat's own memory space sends none, as before.

## Consequences

- A member no longer reads the owner's app name in the owner's own lines, old or new, once the owner has a People name.
- Not covered, each keeps the name it was written with:
  - members' lines stored before their People name was set;
  - forward lines in members' messages stored before the rename, such as a forward "from a person shown as" the app's
    name, which carry no `by=owner`;
  - words people typed and the agent's own earlier replies, such as "Synthetic 123 said 12,000";
  - tool results, such as message text in search hits and the `from` of archive pages, and outside data;
  - Hermes's notes and recalled memory; memory records already learned keep their form until the owner replaces
    long-term memory, and no re-learning is asked;
  - the members' app and other pages outside the agent, which keep ADR-0274's rules.
- One read of the owner's People name per guard epoch and per 10 s in the broker, and of the chat accounts in the store
  service for search. A search whose query holds a People name may run once more for each such name, at most four more.
- Checks: `test/shown-names.test.ts`, `test/store-people-name-swaps.test.ts`, `test/store-telegram-dispatch.test.ts`,
  `test/store-people-notes.test.ts`. The agent side is checked by the routine real-model live chat run
  (`b6_owner_named_by_people_name`).
