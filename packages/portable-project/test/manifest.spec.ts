import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FIXTURES, fixtureNames } from './helpers';


describe('fixture manifest (SHA256SUMS)', () => {
  const raw = readFileSync(join(FIXTURES, 'SHA256SUMS'));
  const text = raw.toString('utf8');

  it('is LF-only and ends with a newline', () => {
    expect(raw.includes(0x0d)).toBe(false);
    expect(text.endsWith('\n')).toBe(true);
  });

  const lines = text.slice(0, -1).split('\n');
  const entries = lines.map((line) => {
    const m = /^([0-9a-f]{64}) {2}([^\s/]+)$/.exec(line);
    expect(m, line).not.toBeNull();
    return { hash: (m as RegExpExecArray)[1], name: (m as RegExpExecArray)[2] };
  });

  it('lists every file except itself, sorted by filename', () => {
    const names = entries.map((e) => e.name);
    const expected = fixtureNames()
      .filter((n) => n !== 'SHA256SUMS')
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    // Equality with the byte-sorted directory listing proves both completeness and order.
    expect(names).toEqual(expected);
    expect(names).not.toContain('SHA256SUMS');
  });

  it('matches the SHA-256 of every file', () => {
    for (const { hash, name } of entries) {
      const actual = createHash('sha256').update(readFileSync(join(FIXTURES, name))).digest('hex');
      expect(actual, name).toBe(hash);
    }
  });
});
