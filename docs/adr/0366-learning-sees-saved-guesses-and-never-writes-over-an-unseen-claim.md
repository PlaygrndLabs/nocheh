# ADR-0366: Learning sees saved guesses and never writes over an unseen claim

<status>
Proposed on 2026-12-10, after a read-only check of a running install found guessed Facts saved again from other messages,
and one People claim written over by a message from a chat that could not read it. Accepted once the owner merges it.
Extends [ADR-0358](0358-a-repeated-message-adds-no-new-fact-or-claim.md) (a repeat adds no new Fact or claim).
</status>

## Context

- A learning question lists as rules only the owner's Facts, conventions and explicit Facts. A guessed Fact (`supported`
  or `uncertain`) is never shown again, so the next message about the same thing saves it again under other words. A
  guess's id comes from its scope, kind and subject, so another subject is another Fact. ADR-0358's check covers only
  explicit Facts and conventions.
- On the running install, three pairs came this way: two messages edited seconds apart, learned at the same time; one
  to-do tick that arrived as a service message and as an edit; and a forward learned once inside its batch and once
  alone.
- A People claim is keyed by its subject, predicate and object, with no object for most. The learning question lists
  only saved claims whose evidence this chat reads. A model claim under the same predicate therefore wrote over a claim
  it was never shown, resting on another chat, and merged two different things into one.

## Decision

```
learning question ──► entities.facts: the chat's newest saved guesses (at most 30), read when it is asked
one chat ──► one learning question at a time; the next waits until the one before has saved
new guess ──► same scope + kind + subject as a saved guess, case aside? ──► revises it
model claim ──► a saved claim under its subject + predicate + object that the question listed? ──► revises it
            └─► saved ones, none listed ──► kept as its own claim, keyed by its words, beside them
```

1. When a learning question is asked, it lists as `entities.facts` the chat's and its project's newest active guessed
   Facts that this chat reads (at most 30), with kind, subject and words. Facts resting on the message itself are listed
   too, so a message learned again revises them. They stay out of the context hash and are trimmed first when the
   question is too long.
2. The prompt says to leave out what a listed Fact already says, even under another subject or kind, and to write a
   change with that Fact's exact kind and subject, which revises it in place.
3. One chat learns one message at a time: a learning run waits while another of the same chat runs, so each question
   lists what the one before saved.
4. A new guess under a saved guess's subject, case aside, in the same scope and kind, revises that Fact.
5. A model claim revises a saved claim only when the question listed it. When claims under the same subject, predicate
   and object are saved but none was listed, the new one is saved beside them, keyed by its words.

## Consequences

- Guesses restated in other words rest on the model following the prompt; only same-subject guesses are caught by code.
- Learning in a busy chat runs one message after another, so it can take longer to catch up. Replies do not wait for it.
- A claim from a chat this one cannot read is never changed from here. One subject can hold several claims under one
  predicate, each from where it was learned.
- An owner prompt saved before this change keeps its old wording until the owner resets it.
- Duplicates saved before this change stay until the owner retires them.
