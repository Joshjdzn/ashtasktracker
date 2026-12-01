// Keys derived from other keys: the same inputs always give the same uuid, on
// the device and on the server. A project made from a template (or by a
// recurring routine) names each of its sections, tasks and checklist items with
// a key derived from the project's key and the template item's, so the device
// that previewed it and the server that made it agree on every row, and a
// retry (or a second job run) finds what the first one made.
//
// Not a security primitive: just a well-mixed 128-bit hash (cyrb128).

function cyrb128(s: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < s.length; i++) {
    const k = s.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4; h2 ^= h1; h3 ^= h1; h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** A uuid (version 4 layout) that depends only on its parts. */
export function derivedKey(...parts: string[]): string {
  const seed = parts.join('\u0000');
  const [a, b, c, d] = cyrb128(seed);
  const [e, f, g, h] = cyrb128(`${seed}\u0001`);
  const hex = [a, b, c, d, e, f, g, h].map((n) => n.toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
