// Text matching that forgives typos, the same idea as Postgres pg_trgm, so a
// search on the device ("renew pasport") finds what the server would.

// plain ASCII (most text) needs no Unicode normalising: NFKD and the accent strip leave it as it is
const ASCII = /^[\x00-\x7f]*$/;
const norm = (s: string) => (ASCII.test(s) ? s.toLowerCase() : s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, ''));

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
  return scorer(needle)(hay);
}

// Searching on the device scores every task, checklist item and note on each keystroke (ten years: 15,000 texts), so
// the work that doesn't depend on the needle is kept: each text's normal form and words, and each word's trigrams.
// The answers are exactly searchScore's; only the repeated work is skipped.
const LIMIT = 50_000;
const textWords = new Map<string, { h: string; words: string[] }>();
const wordGrams = new Map<string, Set<string>>();
const remember = <K, V>(m: Map<K, V>, k: K, v: V) => { if (m.size >= LIMIT) m.clear(); m.set(k, v); return v; };
const SPLIT = /[^\p{L}\p{N}]+/u;
const wordsOf = (hay: string) => textWords.get(hay) ?? (() => { const h = norm(hay); return remember(textWords, hay, { h, words: norm(h).split(SPLIT).filter(Boolean) }); })();
const gramsOf = (word: string) => wordGrams.get(word) ?? remember(wordGrams, word, trigrams(word));

/** searchScore with the needle worked out once: for scoring many texts against the same words. */
export function scorer(needle: string): (hay: string) => number {
  const n = norm(needle).trim();
  if (!n) return () => 0;
  const starts = new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u');
  // wordSimilarity(n, h), with n's trigrams and word count worked out here
  const tn = trigrams(n);
  const count = norm(n).split(SPLIT).filter(Boolean).length || 1;
  return (hay) => {
    const { h, words } = wordsOf(hay);
    if (h === n) return 1;
    if (h.startsWith(n)) return 0.9;
    if (starts.test(h)) return 0.8;
    if (h.includes(n)) return 0.7;
    if (!tn.size) return 0;
    let best = 0;
    for (let i = 0; i < words.length; i++) {
      // a window of as many words as the needle has: its trigrams are its words' trigrams together
      let shared = 0;
      if (count === 1 || i + 1 >= words.length) {
        const tw = count === 1 ? gramsOf(words[i]!) : trigrams(words.slice(i, i + count).join(' '));
        for (const t of tn) if (tw.has(t)) shared++;
      } else {
        const parts = words.slice(i, i + count).map(gramsOf);
        for (const t of tn) if (parts.some((g) => g.has(t))) shared++;
      }
      best = Math.max(best, shared / tn.size);
    }
    return best >= 0.5 ? 0.6 * best : 0;
  };
}
