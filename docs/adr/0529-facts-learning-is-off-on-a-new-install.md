# ADR-0529: Facts learning is off on a new install

<status>
Proposed on 2026-12-26. The owner asked why Nocheh needs its own Facts when long-term memory remembers, and said yes to
making off the default while the code stays. Amends decision 1 of
[ADR-0422](0422-facts-learning-can-be-turned-off.md), which kept the switch on by default; its other decisions hold.
</status>

## Context

- Replies read long-term memory only. Facts learned automatically never enter a reply's context.
- A four-day trial with Facts learning off on a real install cost about 5 cents less per live message, with no failed
  work from it.
- A made-up chat test asked about people who are only mentioned and never write: with Facts learning off, the owner and
  members found them in groups and in private, Persian included, as with it on. Its one miss, a member's private search
  that failed once, passed on a repeat with nothing failing.

## Decision

1. A new install starts with "Learn Facts and People facts" off: the row setup writes has `enabled=false`, and a missing
   row reads as off.
2. An install that already has the row keeps its setting. Nothing is changed on it.
3. The code stays. The owner turns it on at Long-term memory › Learning and clean-up; on, new messages are learned as
   ADR-0422 says.
4. The full tester turns it on before its scenarios, which still check Facts, People facts and "Remember?" cards. A
   real-model run learns as a new install does; `--facts-on` turns it on to compare.

## Consequences

- A new install offers no "Remember this person?" card and saves no People facts or relationships from messages.
- People still lists the people Nocheh met in chats, named as the chat app names them, with the owner's names and private
  notes and the long-term facts memory keeps about each. Someone only mentioned, who never writes, is not offered for
  People, but long-term memory keeps what was said about them, and replies find it.
- Recall's link between related people grows only from People facts, so on a new install it adds no one: recall asks the
  speaker, the project and any known person the question names.
- Notes reviews read only the rules the owner wrote.
- Removing the layer stays a later decision, on the owner's word.
