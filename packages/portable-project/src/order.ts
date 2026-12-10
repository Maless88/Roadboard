// Compares two strings by Unicode code point (equivalently UTF-8 byte order),
// unlike `<` and the default sort, which compare UTF-16 code units.
export function compareCodePoints(a: string, b: string): number {
  const n = Math.min(a.length, b.length);

  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);

    if (x !== y) {
      return codePointAt(a, i) - codePointAt(b, i);
    }
  }

  return a.length - b.length;
}


// First difference at index i: if it is inside a surrogate pair the leading halves are
// equal, so comparing the full code points starting at the pair's start is equivalent.
function codePointAt(s: string, i: number): number {
  const c = s.charCodeAt(i);

  if (c >= 0xdc00 && c <= 0xdfff && i > 0) {
    const h = s.charCodeAt(i - 1);

    if (h >= 0xd800 && h <= 0xdbff) {
      return s.codePointAt(i - 1) ?? c;
    }
  }

  return s.codePointAt(i) ?? c;
}
