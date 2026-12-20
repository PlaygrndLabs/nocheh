# ADR-0441: A read's chat holds what its group may read

<status>
Proposed on 2026-12-20, before projects' lists are rebuilt from their groups' messages once the groups' history is
imported. Refines [ADR-0438](0438-a-read-sees-the-chat-before-its-message.md). Accepted once the owner merges it.
</status>

<context>
- A read's chat held only the messages memory may learn. An imported history is not learned unless the owner turns
  learning on for it, and the owner can keep one message out of memory, so a read never saw either, while the history
  scan ([ADR-0414](0414-a-history-scan-fills-the-backlog.md)) and the workflow note
  ([ADR-0413](0413-each-group-has-a-learned-workflow-note.md)) read every message the group may read.
- A list rebuilt after an import ([ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md)) would read
  a group's first week of live messages without the imported chat just before them.
</context>

<decision>
- A message is in a read's chat when the group may read it, as the history scan reads it: in the same chat or topic,
  not hidden, and not one memory never learns because it is Nocheh's own message or a bare command. Whether memory
  learns it plays no part.
- It still goes through the secret check, and a message not prepared yet is left out until a later read.
- Memory does not change: an imported history and a message kept out of memory are still not learned.
</decision>

<consequences>
- A rebuild's reads of a group's first live messages see the imported history before them; later reads see it only
  within their window.
- Checks: a store test that a message kept out of memory is still in a later read's chat.
</consequences>
