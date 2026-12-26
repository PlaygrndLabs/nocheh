# ADR-0520: A #credential message saves its secret

<status>
Proposed on 2026-12-26, as the fourth step of keeping secrets from outside models
([ADR-0519](0519-a-placeholder-gets-its-value-only-where-the-owner-approved.md)). Extends
[ADR-0404](0404-a-message-marked-otr-is-never-kept.md): a #credential message is still never kept. Accepted once the owner merges it.
</status>

<context>
- A message with #credential is off the record: nothing of it is stored, read or answered. So a secret sent that way
  could never be used, even in an action the owner approves.
- The owner wants to send new secrets with #credential, and to use them later, for example to call another service.
  A bot cannot delete a message from Telegram for everyone, so the message stays there.
</context>

<decision>
- **nocheh-telegram reads the words in memory as it drops the message**, only for a new message (not an edit, and not
  a reply of nothing but the tag, which still asks to remove what it answers). The message is dropped as before: nothing
  of it is written.
- **The value** is what the finder's fixed rules find in the words. Otherwise it is what follows `name:` or `name =`,
  and otherwise the one word beside the tag. At most 5 values. The other words name it, up to 60 characters. When none
  of these tells the secret, nothing is saved, and the reply says how to send it again.
- **The app saves it** (`POST /internal/secrets/save`) only from the owner's private chat or a served group, and only
  for the owner or an active member there. It keeps the value sealed in the vault and adds the chat to the secret's
  `chats`. Anyone else gets no reply.
- **The reply** names each value by its placeholder: "🔑 Saved as `<pass_k3f9qa>`: shop login". It is sent in the chat
  and topic, as a notice that is never learned, and it answers no message, since Telegram's answer to a reply would carry
  the words it answers. That reply is how the agent knows the secret from then on. Its words are owner texts in
  Settings, like the cards'.
- **A secret saved from chats goes back only into actions of those chats or of the owner's private chat**
  (`secret_other_chat`). A secret the check found in any text has no chats and keeps ADR-0519's rules.
</decision>

<consequences>
- The owner and members can hand Nocheh a secret and have it used in approved actions, while no model reads it.
- Everyone in the chat sees the message in Telegram, as before. Deleting it there is up to whoever sent it.
- A value written in a way none of the three rules tells is not saved, and the sender is told so.
- Saving the same value from a second chat lets both chats use it.
- Rejected: deleting the message from Telegram, which a bot can do only in some chats and within 48 hours; and keeping
  the message hidden in the archive, which the owner's rule for #credential forbids.
- Checks: `services/telegram/test_credentials.py` and `test/store-action-secrets.test.ts`.
</consequences>
