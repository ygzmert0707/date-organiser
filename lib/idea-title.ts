/** Normalize titles for exact duplicate checks, including case, accents and punctuation. */
export function normalizeIdeaTitle(title: string): string {
  const normalized = title
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLocaleLowerCase('en-US')
    // Keep meaningful programming-style suffixes distinct (for example C++ / C#).
    .replace(/([\p{L}\p{N}])[+#]+/gu, '$1 $&')
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  // Preserve symbol-only titles instead of turning supported manual inputs
  // such as "!!!" into an invalid empty key.
  return normalized || title.normalize('NFKC').trim().toLocaleLowerCase('en-US').replace(/\s+/gu, ' ');
}
