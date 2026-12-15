// Item search. Every word typed must appear somewhere in the text, in any
// order. Names that come out of rental PDFs carry odd spacing (double spaces,
// non-breaking spaces) and curly inch marks, so a plain "contains" missed
// `2"  Cloth Tape` for the query "cloth tape".

export function normalizeSearchText(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u201C\u201D\u2033\u02BA]/g, '"')
    .replace(/[\u2018\u2019\u2032\u02B9]/g, "'")
    .replace(/[\s\u00A0\u2000-\u200B\u202F\u3000\uFEFF]+/g, ' ')
    .trim();
}

export function matchesSearch(query: string, ...fields: (string | null | undefined)[]): boolean {
  const q = normalizeSearchText(query);
  if (!q) return true;
  const text = normalizeSearchText(fields.filter(Boolean).join(' '));
  return q.split(' ').every((word) => text.includes(word));
}
