import { describe, expect, it } from 'vitest';

import {
  MAX_FILE_BYTES,
  PORTABLE_ERROR_MESSAGES,
  buildDocument,
  compareCodePoints,
  copyName,
  copySlug,
  formatTimestamp,
  isCanonicalTimestamp,
  parseDocument,
  serialiseDocument,
  type BuildInput,
  type BuildOptions,
  type PortableDocument,
} from '../src';
import { bytes, catchPortable, fixture, fixtureText, tuple } from './helpers';


const MINIMAL = fixtureText('export_minimal.roadboard.json');
const FULL = fixtureText('export_full.roadboard.json');


function base(): PortableDocument {
  return parseDocument(fixture('export_minimal.roadboard.json'));
}


function rejects(text: string | Uint8Array): ReturnType<typeof tuple> {
  const b = typeof text === 'string' ? bytes(text) : text;
  const e = catchPortable(() => parseDocument(b));
  expect(e.message).toBe(PORTABLE_ERROR_MESSAGES[e.kind]);
  return tuple(e);
}


const MALFORMED = { entity: 'document', ref: null, field: null, kind: 'Malformed' };


describe('strict parser', () => {
  it('rejects a duplicate key', () => {
    const text = MINIMAL.replace('  "format": "roadboard.project",\n', '  "format": "roadboard.project",\n  "format": "roadboard.project",\n');
    expect(text).not.toBe(MINIMAL);
    const e = catchPortable(() => parseDocument(bytes(text)));
    expect(tuple(e)).toEqual(MALFORMED);
    expect([e.line, e.column]).toEqual([3, 3]);
  });

  it('rejects a lone surrogate escape', () => {
    const doc = base();
    doc.tasks[0].title = 'x\ud800y';
    const text = serialiseDocument(doc);
    expect(text).toContain('"x\\ud800y"');
    expect(rejects(text)).toEqual(MALFORMED);
  });

  it('rejects U+0000 in a task title as task-1/title/BadValue', () => {
    const doc = base();
    doc.tasks[0].title = 'a\u0000b';
    const text = serialiseDocument(doc);
    expect(text).toContain('"a\\u0000b"');
    expect(rejects(text)).toEqual({ entity: 'task', ref: 'task-1', field: 'title', kind: 'BadValue' });
  });

  it('rejects the impossible date 2027-02-30T08:00:00Z', () => {
    expect(isCanonicalTimestamp('2027-02-30T08:00:00Z')).toBe(false);
    const doc = base();
    doc.phases[1].startDate = '2027-02-30T08:00:00Z';
    expect(rejects(serialiseDocument(doc))).toEqual({
      entity: 'phase',
      ref: 'phase-2',
      field: 'startDate',
      kind: 'BadTimestamp',
    });
  });

  it('rejects the fractional number 1.5', () => {
    expect(rejects(MINIMAL.replace('"orderIndex": -5', '"orderIndex": 1.5'))).toEqual(MALFORMED);
  });

  it.each(['9007199254740993', '2147483648', '-2147483649'])('rejects orderIndex %s from the lexeme', (n) => {
    const text = MINIMAL.replace('"orderIndex": -5', `"orderIndex": ${n}`);
    expect(text).not.toBe(MINIMAL);
    expect(rejects(text)).toEqual({ entity: 'phase', ref: 'phase-1', field: 'orderIndex', kind: 'BadValue' });
  });

  it('accepts the i32 bounds for orderIndex', () => {
    for (const n of ['2147483647', '-2147483648']) {
      const doc = parseDocument(bytes(MINIMAL.replace('"orderIndex": -5', `"orderIndex": ${n}`)));
      expect(doc.phases[0].orderIndex).toBe(Number(n));
    }
  });

  it('rejects schemaVersion 2 as document/schemaVersion/BadValue', () => {
    expect(rejects(MINIMAL.replace('"schemaVersion": 1', '"schemaVersion": 2'))).toEqual({
      entity: 'document',
      ref: null,
      field: 'schemaVersion',
      kind: 'BadValue',
    });
  });

  it('rejects a BOM', () => {
    const b = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes(MINIMAL)]);
    const e = catchPortable(() => parseDocument(b));
    expect(tuple(e)).toEqual(MALFORMED);
    expect([e.line, e.column]).toEqual([1, 1]);
  });

  it('accepts exactly 5 242 880 bytes and rejects one more', () => {
    const padded = MINIMAL + ' '.repeat(MAX_FILE_BYTES - bytes(MINIMAL).length);
    expect(bytes(padded).length).toBe(5_242_880);
    expect(() => parseDocument(bytes(padded))).not.toThrow();
    expect(rejects(padded + ' ')).toEqual({ entity: 'document', ref: null, field: 'file', kind: 'LimitExceeded' });
  });

  it('only sets line/column on Malformed errors', () => {
    const e = catchPortable(() => parseDocument(bytes(MINIMAL.replace('"schemaVersion": 1', '"schemaVersion": 2'))));
    expect(e.line).toBeUndefined();
    expect(e.column).toBeUndefined();
  });
});


describe('timestamps', () => {
  it('formats with second precision, truncating', () => {
    expect(formatTimestamp(new Date('2027-03-09T12:00:00.999Z'))).toBe('2027-03-09T12:00:00Z');
  });

  it('fails outside years 0001-9999', () => {
    expect(() => formatTimestamp(new Date('0000-12-31T23:00:00Z'))).toThrow();
    expect(() => formatTimestamp(new Date('+010000-01-01T00:00:00Z'))).toThrow();
    expect(() => formatTimestamp(new Date(NaN))).toThrow();
  });

  it('accepts only the output form', () => {
    expect(isCanonicalTimestamp('2027-01-15T00:00:00Z')).toBe(true);
    expect(isCanonicalTimestamp('2028-02-29T00:00:00Z')).toBe(true);
    for (const v of ['2027-02-29T00:00:00Z', '2027-01-15T24:00:00Z', '2027-01-15T00:00:00.000Z', '2027-01-15', '0000-01-01T00:00:00Z', ' 2027-01-15T00:00:00Z']) {
      expect(isCanonicalTimestamp(v), v).toBe(false);
    }
  });
});


describe('compareCodePoints', () => {
  it('orders a BMP char >= U+E000 before a non-BMP char', () => {
    const bmp = '';
    const astral = '\u{1F680}';
    expect(astral < bmp).toBe(true);
    expect(compareCodePoints(bmp, astral)).toBeLessThan(0);
    expect(compareCodePoints(astral, bmp)).toBeGreaterThan(0);
    expect([astral, bmp].sort(compareCodePoints)).toEqual([bmp, astral]);
  });

  it('is zero on equal strings and orders prefixes first', () => {
    expect(compareCodePoints('abc', 'abc')).toBe(0);
    expect(compareCodePoints('ab', 'abc')).toBeLessThan(0);
  });
});


const OPTS: BuildOptions = {
  includes: { decisions: true, memory: true, completionNotes: true },
  exportedAt: new Date('2026-12-09T10:00:00Z'),
  generator: 'roadboard',
};

const CREATED = new Date('2026-01-01T00:00:00Z');


function input(): BuildInput {
  return {
    project: { id: 'p', name: 'Demo', slug: 'demo', description: null, status: 'active' },
    phases: [
      {
        id: 'ph', projectId: 'p', decisionId: null, title: 'Phase', description: null, orderIndex: 0,
        status: 'planned', startDate: null, endDate: null, createdAt: CREATED,
      },
    ],
    tasks: [
      {
        id: 't', projectId: 'p', phaseId: 'ph', title: 'Task', description: null, status: 'todo',
        priority: 'low', dueDate: null, completionNotes: null, completedAt: null, createdAt: CREATED,
      },
    ],
    decisions: [
      {
        id: 'd', projectId: 'p', title: 'Decision', summary: 'Summary', rationale: null, outcome: null,
        status: 'open', impactLevel: 'low', resolvedAt: null, createdAt: CREATED,
      },
    ],
    memory: [],
  };
}


function buildRejects(i: BuildInput): ReturnType<typeof tuple> {
  const e = catchPortable(() => buildDocument(i, OPTS));
  expect(e.message).toBe(PORTABLE_ERROR_MESSAGES[e.kind]);
  return tuple(e);
}


describe('buildDocument', () => {
  it('builds a valid, parseable document', () => {
    const out = serialiseDocument(buildDocument(input(), OPTS));
    expect(serialiseDocument(parseDocument(bytes(out)))).toBe(out);
  });

  it('rejects an empty task title', () => {
    const i = input();
    i.tasks = [{ ...i.tasks[0], title: '' }];
    expect(buildRejects(i)).toEqual({ entity: 'task', ref: 'task-1', field: 'title', kind: 'BadValue' });
  });

  it('rejects a 201-code-point title and accepts 200 non-BMP code points', () => {
    const i = input();
    i.tasks = [{ ...i.tasks[0], title: '\u{1F680}'.repeat(200) }];
    expect(() => buildDocument(i, OPTS)).not.toThrow();
    i.tasks = [{ ...i.tasks[0], title: 'x'.repeat(201) }];
    expect(buildRejects(i)).toEqual({ entity: 'task', ref: 'task-1', field: 'title', kind: 'LimitExceeded' });
  });

  it('rejects a task whose phase belongs to another project', () => {
    const i = input();
    i.phases = [
      ...i.phases,
      { ...i.phases[0], id: 'ph-other', projectId: 'other' },
    ];
    i.tasks = [{ ...i.tasks[0], phaseId: 'ph-other' }];
    expect(buildRejects(i)).toEqual({ entity: 'task', ref: null, field: 'phaseRef', kind: 'BadValue' });
  });

  it('rejects U+0000 in a decision rationale', () => {
    const i = input();
    i.decisions = [{ ...i.decisions[0], rationale: 'a\u0000b' }];
    expect(buildRejects(i)).toEqual({ entity: 'decision', ref: 'decision-1', field: 'rationale', kind: 'BadValue' });
  });

  it('rejects a lone surrogate in a free-text field', () => {
    const i = input();
    i.project = { ...i.project, description: 'x\udc00' };
    expect(buildRejects(i)).toEqual({ entity: 'project', ref: null, field: 'description', kind: 'BadValue' });
  });

  it('rejects an out-of-vocabulary status', () => {
    const i = input();
    i.tasks = [{ ...i.tasks[0], status: 'archived' }];
    expect(buildRejects(i)).toEqual({ entity: 'task', ref: 'task-1', field: 'status', kind: 'BadValue' });
  });

  it('rejects an orderIndex outside i32', () => {
    const i = input();
    i.phases = [{ ...i.phases[0], orderIndex: 2147483648 }];
    expect(buildRejects(i)).toEqual({ entity: 'phase', ref: 'phase-1', field: 'orderIndex', kind: 'BadValue' });
  });

  it('rejects a timestamp year outside 0001-9999 and an invalid createdAt', () => {
    const i = input();
    i.tasks = [{ ...i.tasks[0], dueDate: new Date('+010000-01-01T00:00:00Z') }];
    expect(buildRejects(i)).toEqual({ entity: 'task', ref: 'task-1', field: 'dueDate', kind: 'BadTimestamp' });
    const j = input();
    j.tasks = [{ ...j.tasks[0], createdAt: new Date(NaN) }];
    expect(buildRejects(j)).toEqual({ entity: 'task', ref: null, field: 'createdAt', kind: 'BadTimestamp' });
  });

  it('rejects an array over its count limit', () => {
    const i = input();
    i.phases = Array.from({ length: 501 }, (_, n) => ({ ...i.phases[0], id: `ph${n}` }));
    expect(buildRejects(i)).toEqual({ entity: 'document', ref: null, field: 'phases', kind: 'LimitExceeded' });
  });

  it('rejects a serialised document over 5 MiB', () => {
    const i = input();
    i.tasks = Array.from({ length: 60 }, (_, n) => ({ ...i.tasks[0], id: `t${n}`, description: 'x'.repeat(100_000) }));
    expect(buildRejects(i)).toEqual({ entity: 'document', ref: null, field: 'file', kind: 'LimitExceeded' });
  });

  it('drops excluded categories and completion notes', () => {
    const i = input();
    i.tasks = [{ ...i.tasks[0], completionNotes: 'secret' }];
    i.phases = [{ ...i.phases[0], decisionId: 'd' }];
    const doc = buildDocument(i, { ...OPTS, includes: { decisions: false, memory: false, completionNotes: false } });
    expect(doc.decisions).toEqual([]);
    expect(doc.phases[0].decisionRef).toBeNull();
    expect(doc.tasks[0].completionNotes).toBeNull();
  });
});


describe('serialiseDocument escaping', () => {
  it('escapes only ", \\ and U+0000-U+001F, lowercase hex', () => {
    const doc = base();
    let controls = '';

    for (let c = 1; c <= 0x1f; c++) {
      controls += String.fromCharCode(c);
    }

    doc.project.description = `${controls}"\\\u007f  /<>&\u{1F680}`;
    const out = serialiseDocument(doc);
    const expected =
      '"\\u0001\\u0002\\u0003\\u0004\\u0005\\u0006\\u0007\\b\\t\\n\\u000b\\f\\r\\u000e\\u000f' +
      '\\u0010\\u0011\\u0012\\u0013\\u0014\\u0015\\u0016\\u0017\\u0018\\u0019\\u001a\\u001b\\u001c\\u001d\\u001e\\u001f' +
      '\\"\\\\\u007f  /<>&\u{1F680}"';
    expect(out).toContain(`"description": ${expected},`);
  });

  it('writes keys in contract order and ends with one LF', () => {
    const doc = parseDocument(fixture('export_full.roadboard.json'));
    const { name, slug, description, status } = doc.project;
    const shuffled: PortableDocument = { ...doc, project: { status, description, slug, name } };
    const out = serialiseDocument(shuffled);
    expect(out).toBe(FULL);
    expect(out.endsWith('}\n')).toBe(true);
    expect(out.includes('\r')).toBe(false);
  });
});


describe('copy names', () => {
  const takenFrom = (set: string[]) => async (c: string): Promise<boolean> => set.includes(c);

  it('returns the base when not taken', async () => {
    expect(await copyName('Demo', takenFrom([]))).toBe('Demo');
    expect(await copySlug('demo', takenFrom([]))).toBe('demo');
  });

  it('suffixes (copy 2) when taken twice', async () => {
    expect(await copyName('Demo', takenFrom(['Demo', 'Demo (copy)']))).toBe('Demo (copy 2)');
    expect(await copySlug('demo', takenFrom(['demo', 'demo-copy']))).toBe('demo-copy-2');
  });

  it('cuts a non-BMP base by code points to exactly 200', async () => {
    const baseName = '\u{1F680}'.repeat(200);
    const out = await copyName(baseName, takenFrom([baseName]));
    expect([...out].length).toBe(200);
    expect(out).toBe('\u{1F680}'.repeat(193) + ' (copy)');
    const slug = await copySlug(baseName, takenFrom([baseName]));
    expect(slug).toBe('\u{1F680}'.repeat(195) + '-copy');
  });

  it('is case-sensitive', async () => {
    expect(await copyName('Portable Demo', takenFrom(['portable demo']))).toBe('Portable Demo');
    expect(await copySlug('Portable-Demo', takenFrom(['portable-demo']))).toBe('Portable-Demo');
  });
});
