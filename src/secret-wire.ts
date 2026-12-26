/**
 * What the Keys page's Saved secrets tab reads and sends (ADR-0526). It never holds a secret's value.
 */

/** The tools a secret's list may name besides sites: commands the owner approves and each connected service. A machine
 *  is `machine:` and its id. */
export const SECRET_TOOLS = ['commands', 'notion', 'github', 'gmail', 'sheets'] as const;
export type SecretTool = (typeof SECRET_TOOLS)[number];
/** The most sites and tools one secret's list holds. */
export const SECRET_PLACES_MOST = 20;

/** GET /v1/secrets, a page at a time: the chats a secret was saved from by their Nocheh ids, null for one Nocheh no
 *  longer knows, and the sites and tools it may be used on; an empty list lets it into any action the owner approves. */
export type SavedSecret = {
  placeholder: string;
  kind: 'pass' | 'key' | 'phrase';
  label: string | null;
  saved_at: string;
  chats: (string | null)[];
  allowed: string[];
};
export type SecretPage = {secrets: SavedSecret[]; next: string | null};
/** POST /v1/secrets/<name>, the placeholder without its brackets: the whole new list. Answers the secret as saved. */
export type SecretPlacesRequest = {allowed: string[]};
