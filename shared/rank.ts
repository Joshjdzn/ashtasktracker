// Manual order with fractional keys: to put something between two others, make a
// key that sorts between theirs. Only that one row changes. Keys are base-62
// strings compared byte by byte (COLLATE "C" in Postgres, plain < in JS).

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const idx = (c: string) => DIGITS.indexOf(c);

/** A key strictly between a and b (null = the start / the end of the list). */
export function rankBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error(`rankBetween: ${a} is not before ${b}`);
  const lo = a ?? '';
  let hi: string | null = b;
  let out = '';
  for (let i = 0; ; i++) {
    const ca = i < lo.length ? idx(lo[i]!) : 0;
    const cb = hi !== null && i < hi.length ? idx(hi[i]!) : DIGITS.length;
    if (ca === cb) { out += DIGITS[ca]; continue; }
    const mid = Math.floor((ca + cb) / 2);
    if (mid > ca) return out + DIGITS[mid];
    // adjacent digits: keep a's digit and find room after it (nothing above limits us now)
    out += DIGITS[ca];
    hi = null;
  }
}

/** n keys in order between a and b, spread by halving the gap, so keys stay short (bulk capture). */
export function ranksBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  const mid = rankBetween(a, b);
  if (n === 1) return [mid];
  const left = Math.floor((n - 1) / 2);
  return [...ranksBetween(a, mid, left), mid, ...ranksBetween(mid, b, n - 1 - left)];
}
