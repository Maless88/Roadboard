import { describe, expect, it } from 'vitest';
import { enDict } from './en';
import { itDict } from './it';


function shape(value: unknown, prefix = ''): string[] {

  if (typeof value === 'function') return [`${prefix}()`];

  if (typeof value !== 'object' || value === null) return [prefix];

  return Object.entries(value as Record<string, unknown>)
    .flatMap(([key, v]) => shape(v, prefix ? `${prefix}.${key}` : key))
    .sort();
}


describe('portability i18n', () => {

  it('has the same keys in en and it', () => {

    const en = shape(enDict.portability);
    const it_ = shape(itDict.portability);

    expect(en.length).toBeGreaterThan(30);
    expect(en).toEqual(it_);
  });
});
