# ADR-0328: Others hear the owner by the name People shows

<status>
Accepted on 2026-11-29 by the owner, after a live test: the owner's People entry showed their
Telegram name, and a member still read "The owner said…". Amends 0318 point 1. Keeps 0152.
</status>

## Context

- 0318 named the owner to others only by a name the owner chose on the People page. A name
  Nocheh took from Telegram did not count until the owner saved it.
- The owner expected the name their People page shows to be used, as members' Telegram names
  already are (`peopleNames`).

## Decision

1. `ownerPublicName` returns the owner's chosen People name, else the name the owner's People
   entry shows (`ownerEntityId`, which follows Telegram until the owner renames it).
2. An entry still named by its automatic fallback holds the account's id, so it names nobody:
   others hear "the owner", as before.
3. People shows "From Telegram. Others hear this name." for the owner's unsaved entry.
4. Everything else in 0318 is unchanged: `owner_name` reaches only non-owner turns, the owner's
   own chat says "you", source labels and notes keep "the owner".

## Consequences

- A new install names the owner to others by their Telegram name from the owner's first message.
- Saving a name still makes it the chosen one, which stops it following Telegram.
