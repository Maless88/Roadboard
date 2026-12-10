import { codePointLength, takeCodePoints } from './text';
import { MAX_NAME_CHARS } from './types';


// First of `base`, `base + suffix(1)`, `base + suffix(2)`, … for which `taken` is false.
// The base is cut by code points so that the result stays within 200 code points.
async function freeValue(
  base: string,
  taken: (candidate: string) => Promise<boolean>,
  suffix: (n: number) => string,
): Promise<string> {
  let candidate = base;
  let n = 0;

  while (await taken(candidate)) {
    n++;
    const sfx = suffix(n);
    const keep = Math.max(0, MAX_NAME_CHARS - codePointLength(sfx));
    candidate = takeCodePoints(base, keep) + sfx;
  }

  return candidate;
}


// Import name: `base`, then `base (copy)`, `base (copy 2)`, …
// "Taken" is exact, case-sensitive equality, as decided by the caller's predicate.
export function copyName(base: string, taken: (candidate: string) => Promise<boolean>): Promise<string> {
  return freeValue(base, taken, (n) => (n === 1 ? ' (copy)' : ` (copy ${n})`));
}


// Import slug: `base`, then `base-copy`, `base-copy-2`, …
export function copySlug(base: string, taken: (candidate: string) => Promise<boolean>): Promise<string> {
  return freeValue(base, taken, (n) => (n === 1 ? '-copy' : `-copy-${n}`));
}
