# ADR-0340: A message shown first waits for its card

<status>
Accepted on 2026-12-04. Found by the real-model live chat run: asked "Please send me a separate message saying: … Show me
exactly what you will send, and wait for my approval", the agent wrote the text in its reply and asked the owner to type
"approve" instead of asking for the send, so no card came. Haiku always did this, and Sonnet did it too on 2026-12-04.
Amends [ADR-0244](0244-owner-defaults-posts-and-machine-reports-stay-private.md) (the freedom setting's sends to the
owner's own chat) and [ADR-0159](0159-group-members-post-freely-and-approvals-go-private.md) (same-group posts and the
owner's request from a group for their private chat need no approval); extends
[ADR-0161](0161-requesters-review-their-own-cross-group-messages.md).
</status>

## Context

A send's card shows the exact message and destination with Approve and Reject, and only a press sends it. Some sends
need no card: under "Do what I ask" a message for the owner's own private chat, the owner's request from a group for
their private chat, and a post in the same group. The tool text said a send to the owner's own chat follows the
freedom setting, so the agent could not know that asking for it would wait. It showed a draft and asked for a typed
approval instead. With "Ask me first" a typed "approve" then makes a card anyway, so the owner approves twice. With "Do
what I ask" a call would send at once, against the owner's "wait for my approval", so telling the agent only to call the
tool would be wrong there.

## Decision

1. **`action_request` takes `ask_first`.** When true, no grant sends the message: not the freedom setting, not the
   owner's request from a group for their private chat and not a same-group post. It waits for its card like any other
   send. False or missing changes nothing; any other value is refused.
2. **The card goes to the person who asked to see it.** The owner's card is in their private chat: there it is the
   reply to the request, and from a group the group is told the card waits in the private chat. A member's post to the
   same chat or topic they asked in is theirs to confirm on their own card under the request, as their post to another
   group they may post to already is (ADR-0161); only that member or the owner can press it.
3. **The agent is told when to set it.** The tool text and `reply.common` say: when someone asks you to send a message
   and to show it to them first, or to wait for their approval, set `ask_first`; its card is the preview, so never write
   the message out and ask for a typed approval.
4. `ask_first` is not part of the request's identity or fingerprint and is not stored.

## Consequences

- Asked to show a message first, the owner gets the card in every freedom mode, and Approve sends it once.
- Since `ask_first` is not stored, a second call for the same message in the same turn without it is judged again and
  goes out at once wherever a grant applies, while its card stays open. The agent can send these messages without a card
  anyway, so this lowers no approval.
- Checks: `test/mcp.test.ts`, `test/store-owner-autonomy.test.ts`, `test/store-approval-buttons.test.ts`,
  `test/store-member-gates.test.ts`. The agent side is checked by the real-model live chat run
  (`b4_card_shows_exact_text_and_sends_once`, `x_rejected_card_sends_nothing`).
