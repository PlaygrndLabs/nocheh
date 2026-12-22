/* The owner's off-the-record hashtags (ADR-0455): one comma-separated setting, NOCHEH_OFF_RECORD_TAGS, without the #.
 * What counts as a hashtag here is the same as in services/off_record.py, which decides. */
const hashtag = /^(?=.*\p{L})[\p{L}\p{N}_](?:[\p{L}\p{N}_\u200c]*[\p{L}\p{N}_])?$/u;
const most = 20;
const longest = 32;

/** One tag whatever its case, or whether its Persian letters came from an Arabic keyboard. */
const folded = (tag: string) => tag.normalize('NFKC').replace(/[يى]/g, 'ی').replaceAll('ك', 'ک').toLowerCase();

/** The tags of the setting, each once, as services/off_record.py reads them: one may be written with its # by hand. */
export function offRecordTags(value: string) {
  const tags = new Map<string, string>();
  for (const part of value.normalize('NFKC').split(',')) {
    const tag = part.trim().replace(/^#/, '');
    if (tag && !tags.has(folded(tag))) tags.set(folded(tag), tag);
  }
  return [...tags.values()];
}

/** The list with what the owner typed added, such as "#secret", or why it can't be. */
export function addOffRecordTags(tags: string[], typed: string): {tags: string[]} | {problem: string} {
  const next = [...tags];
  for (const part of typed.normalize('NFKC').split(/[\s,،#]+/u)) {
    if (!part) continue;
    if (!hashtag.test(part))
      return {problem: `“${part}” can’t be a hashtag. Use letters, digits and _, with at least one letter.`};
    if ([...part].length > longest) return {problem: `A hashtag can have up to ${longest} characters.`};
    if (!next.some(tag => folded(tag) === folded(part))) next.push(part);
  }
  return next.length > most ? {problem: `The list can hold up to ${most} hashtags.`} : {tags: next};
}
