# ADR-0330: One Hermes profile per group

<status>
Accepted on 2026-11-30. The owner: "separate Hermes profile per users and groups not per chat", then "yes do it" after
learning that a shared profile makes a group's topics answer one at a time. Amends
[ADR-0136](0136-per-topic-dispatch-lanes.md) and [ADR-0327](0327-each-chat-is-its-own-queue.md) (a group's topics share
the group's queue in Hermes) and the "native notes stay per topic" part of
[ADR-0135](0135-group-topics-share-memory.md); keeps [ADR-0288](0288-one-agent-session-per-chat-per-day.md).
</status>

## Context

- A turn's Hermes profile was named from its space, so each forum topic had its own profile, with its own sessions and
  Hermes notes, beside its group's. It still took the group's role and skills.
- A profile runs one turn at a time (`.turn.lock`, `.memory.lock`, and the security launcher's `profile_busy`); notes
  attribution (ADR-0257) compares a profile's notes before and after each turn, so two turns can never share a profile
  at once.

## Decision

1. **A profile is its chat's.** The owner's private chat, each member's private chat and each group have one profile. A
   group's General chat and all its topics use the group's. `Scopes.apply_revision` names it from the pass's chat
   (`scope.chat_id`) instead of its space, and `runtimeProfile` and `defaultLogicalProfile` from the pass's scope
   (`principal.scope ?? principal.space`); `services/hermes/test_scopes.py` and `test/topic-profiles.test.ts` pin the
   same name. A topic's runtime-profile entry names its group's profiles. Private answers, asks about a member and named
   profiles keep their own, as before.
2. **Each topic keeps its own session.** The daily session (ADR-0288) is keyed by chat and thread
   (`digest(chat + ':' + (topic or 'main'))`), so the General chat and each topic keep their own cursor and session in
   the group's profile, titled with the topic's name.
3. **One queue per group in Hermes.** `AgentTurns` takes the chat's lane, so a group's topics wait in that lane, in
   arrival order, and a waiting topic holds no reply slot. Turn order within one topic is unchanged. Other chats still
   run side by side, up to the reply limit.
4. **What a turn reads is unchanged.** The pass keeps the topic as its space: reads, recall, sharing, approvals,
   delivery and Honcho sessions stay per topic. The profile's `space.json` names the group, so carrying, notes and
   pruning across guard epochs treat the group's profile as one chat's.
5. **Topic memory "Each topic"** still keeps long-term memory and search per topic; Hermes's own notes and earlier
   sessions are now the group's.
6. The pre-generation formulas (`revision` and `guard_epoch` without a `generation`) are not used by the live layout
   (`original-only-v1`) and are unchanged.

## Consequences

- Hermes's notes and session search in a group cover its General chat and all its topics.
- Two topics of one group no longer answer at the same time: the second waits for the first, as messages in one chat do
  (ADR-0321).
- Development mode: a topic's earlier profile is not carried into its group's. It stays on disk unused.
