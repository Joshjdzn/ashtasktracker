// Text matching that forgives typos, the same idea as Postgres pg_trgm, so a
// search on the device ("renew pasport") finds what the server would.

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

export function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const word of norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const w = `  ${word} `;
    for (let i = 0; i < w.length - 2; i++) out.add(w.slice(i, i + 3));
  }
  return out;
}

/** pg_trgm's similarity: shared trigrams over all trigrams (0…1). */
export function similarity(a: string, b: string): number {
  return trigramSimilarity(trigrams(a), trigrams(b));
}

/** similarity() of two texts' trigrams, worked out once (comparing many texts with each other). */
export function trigramSimilarity(ta: Set<string>, tb: Set<string>): number {
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}

/** pg_trgm's word_similarity: how well `needle` matches the best part of `hay`. */
export function wordSimilarity(needle: string, hay: string): number {
  const tn = trigrams(needle);
  if (!tn.size) return 0;
  let best = 0;
  const words = norm(hay).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const n = norm(needle).split(/[^\p{L}\p{N}]+/u).filter(Boolean).length || 1;
  for (let i = 0; i < words.length; i++) {
    const window = words.slice(i, i + n).join(' ');
    const tw = trigrams(window);
    let shared = 0;
    for (const t of tn) if (tw.has(t)) shared++;
    best = Math.max(best, shared / tn.size);
  }
  return best;
}

/** Does `hay` contain `needle`, exactly or nearly? */
export function textMatches(hay: string, needle: string): boolean {
  const h = norm(hay), n = norm(needle).trim();
  if (!n) return true;
  if (h.includes(n)) return true;
  return n.length >= 4 && wordSimilarity(n, h) >= 0.6;
}

/** A ranking score for search results: exact > prefix > contains > similar. */
export function searchScore(hay: string, needle: string): number {
  const h = norm(hay), n = norm(needle).trim();
  if (!n) return 0;
  if (h === n) return 1;
  if (h.startsWith(n)) return 0.9;
  if (new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(h)) return 0.8;
  if (h.includes(n)) return 0.7;
  const s = wordSimilarity(n, h);
  return s >= 0.5 ? 0.6 * s : 0;
}
