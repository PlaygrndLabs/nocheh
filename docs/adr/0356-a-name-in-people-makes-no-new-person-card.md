# ADR-0356: A name in People makes no new person card

<status>
Proposed on 2026-12-09, after a check of a fresh install found 4 of 7 waiting "Remember …?" person cards were for
people already known or already waiting. Accepted once the owner merges it. Extends
[ADR-0219](0219-repeat-names-wait-on-one-card.md) and
[ADR-0349](0349-nochehs-own-join-is-not-learned-and-an-username-names-its-person.md).
</status>

## Context

- A suggested person written as a name with the @username in brackets was not checked for that @username.
- Learning rejected a suggested person only by the names of the people in the turn: the owner, the authors of its
  evidence, people its message names by @username, and people whose confirmed other name it holds. Someone in People
  who wrote in the group, but not in the messages the turn read, was unknown to it. Two cards asked to remember people
  already in People: one by the exact name, one by the first name of a two-word name.
- A waiting card joined another only by the same name apart from case, an `@` and a trailing `(…)`, and learning
  sees only the waiting cards of its own chat. A teammate named in full in one group and by first name in another
  waited on two cards.
- "Remember" on such a card makes a second person with the same name.

## Decision

```
suggested person "Dana"
  ├─ same words as a People name or confirmed other name ──► no card (entity_already_known)
  ├─ part of exactly one person's name, or holds it ────────► card asks: Same person / Someone new / Dismiss
  └─ otherwise ─► waiting cards: same words ─► joins it; part of every name on exactly one card ─► joins it
```

1. `nameWords` (`src/stores/entities.ts`) compares names as words: case, a leading `@` and a trailing `(…)` are
   ignored as before (`nameKey`), Persian and Arabic spellings fold as archive search folds them
   (`foldText`, `src/stores/search-words.ts`), and anything that is not a letter, mark or digit (a dot, a dash, an emoji,
   a half-space) separates words.
2. `publishDiscoveries` compares a suggested person with every active person in People, by their People name and by
   each other name the owner confirmed for them. The same words make no card, with `entity_already_known`, wherever
   that person is known.
3. When a suggested person's words are all in one person's name, or hold all of one person's name, and in no other
   person's, the card is made with that person as its `candidate_entity_id`, unless learning already set a candidate or
   joined it to a waiting card. Two people who fit leave the card plain, so a shared first name is never a guess.
4. A new person name joins the oldest waiting card with the same words (as before, now with the folding above), else
   the one waiting card where every name on it is part of the new name or holds all of it. Requiring every name keeps a
   short name already on a card from pulling in a different person. Project cards still join only by the same words.
   Joining is reversible with "Not the same", and cards from every chat count, as before.
5. An @username anywhere in a suggested person's name, such as "Sam (@sam_k)", names that account as a bare @username
   does (ADR-0349's check compared only the whole name, so a name with the @username in brackets slipped through).
6. The card's detail names the possible person (`candidate_name`). Its drawer asks whether the name is that person:
   **Same person** answers with that person, adding the name to them; **Someone new** remembers a new person;
   **Dismiss** dismisses it. "Same as…" still lets the owner pick anyone else.

## Consequences

- A name already in People never asks again, so a second person with exactly the same name gets no card; the owner can
  still add or rename people in People.
- A name in another script, such as a Persian spelling of a Latin name, is not matched by code; learning can still join
  it to a waiting card of its chat, and once the owner links it to a person it makes no new card.
- Cards made before this change stay as they are; "Same as…" answers them without a duplicate.
