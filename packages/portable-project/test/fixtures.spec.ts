import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { PORTABLE_ERROR_MESSAGES, parseDocument, serialiseDocument } from '../src';
import { catchPortable, fixture, fixtureNames, fixtureText, tuple } from './helpers';


interface Row {
  file: string;
  scope: string;
  entity: string;
  ref: string;
  field: string;
  kind: string;
}


const tsv = fixtureText('invalid_cases.tsv');
const [header, ...body] = tsv.slice(0, -1).split('\n');
const rows: Row[] = body.map((line) => {
  const [file, scope, entity, ref, field, kind] = line.split('\t');
  return { file, scope, entity, ref, field, kind };
});
const dash = (v: string): string | null => (v === '-' ? null : v);


describe('invalid fixtures oracle (invalid_cases.tsv)', () => {
  it('has the expected header and one row per invalid fixture file', () => {
    expect(header).toBe('file\tscope\tentity\tref\tfield\tkind');
    const files = fixtureNames()
      .filter((n) => n.startsWith('invalid_') && n.endsWith('.roadboard.json'))
      .sort();
    expect(files.length).toBe(rows.length);
    expect(files).toEqual(rows.map((r) => `invalid_${r.file}.roadboard.json`).sort());
    expect(rows.length).toBe(33);
    expect(rows.filter((r) => r.scope === 'shared').length).toBe(31);
  });

  let checked = 0;

  it.each(rows)('$file ($scope)', (row) => {
    const b = fixture(`invalid_${row.file}.roadboard.json`);

    if (row.scope === 'shared') {
      const e = catchPortable(() => parseDocument(b));
      expect(tuple(e)).toEqual({
        entity: row.entity,
        ref: dash(row.ref),
        field: dash(row.field),
        kind: row.kind,
      });
      expect(e.message).toBe(PORTABLE_ERROR_MESSAGES[e.kind]);
    } else if (row.file === 'memory_over_local_cap') {
      // Codeboard-only local cap: RoadBoard has none.
      expect(parseDocument(b).memory.length).toBe(201);
    } else if (row.file === 'order_index_float_literal') {
      // Implementation-defined in the contract: RoadBoard rejects it, like Codeboard.
      const e = catchPortable(() => parseDocument(b));
      expect(tuple(e)).toEqual({ entity: 'document', ref: null, field: null, kind: 'Malformed' });
      expect(e.message).toBe(PORTABLE_ERROR_MESSAGES.Malformed);
    } else {
      throw new Error('unhandled codeboard-only row');
    }

    checked++;
  });

  it('checked every row', () => {
    expect(checked).toBe(rows.length);
  });
});


describe('valid fixtures', () => {
  it.each([
    'export_full.roadboard.json',
    'export_minimal.roadboard.json',
    'valid_title_200_nonbmp.roadboard.json',
    'valid_trailing_whitespace.roadboard.json',
  ])('%s parses', (name) => {
    expect(() => parseDocument(fixture(name))).not.toThrow();
  });

  it.each(['export_full.roadboard.json', 'export_minimal.roadboard.json'])(
    '%s round-trips byte-identically',
    (name) => {
      const b = fixture(name);
      const out = Buffer.from(serialiseDocument(parseDocument(b)), 'utf8');
      expect(out.equals(Buffer.from(b))).toBe(true);
    },
  );
});
