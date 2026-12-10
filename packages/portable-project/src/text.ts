const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;


// Length in Unicode code points (`[...s].length`), without allocating.
export function codePointLength(s: string): number {
  let n = s.length;

  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);

    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);

      if (d >= 0xdc00 && d <= 0xdfff) {
        n--;
        i++;
      }
    }
  }

  return n;
}


export function hasLoneSurrogate(s: string): boolean {
  return LONE_SURROGATE.test(s);
}


export function hasNul(s: string): boolean {
  return s.includes('\u0000');
}


// First `n` code points of `s`.
export function takeCodePoints(s: string, n: number): string {
  let out = '';
  let count = 0;

  for (const ch of s) {
    if (count === n) {
      break;
    }

    out += ch;
    count++;
  }

  return out;
}
