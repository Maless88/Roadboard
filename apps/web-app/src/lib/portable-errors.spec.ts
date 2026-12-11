import { describe, expect, it } from 'vitest';
import { formatPortableError } from './portable-errors';
import { enDict } from './i18n/en';
import { itDict } from './i18n/it';


const t = enDict.portability.errors;

const generic = (statusCode: number, error: string) => ({
  statusCode,
  error,
  message: 'SECRET upstream text',
  timestamp: '2026-12-10T00:00:00.000Z',
  path: '/projects/import',
});


describe('formatPortableError', () => {

  it('formats the portable shape from entity, ref, field and kind', () => {

    const text = formatPortableError(
      400,
      { error: { entity: 'task', ref: 'task-3', field: 'status', kind: 'BadValue' } },
      'import',
      t,
    );

    expect(text).toBe('Invalid file: a task "task-3", field "status", has an invalid value.');
  });


  it('explains a BadValue in a free-text field, in English and Italian', () => {

    const body = { error: { entity: 'task', ref: 'task-1', field: 'title', kind: 'BadValue' } };

    expect(formatPortableError(400, body, 'import', t)).toBe(
      'Invalid file: a task "task-1", field "title", has an invalid value: it is empty or contains a NUL character (U+0000).',
    );
    expect(formatPortableError(400, body, 'import', itDict.portability.errors)).toContain(
      'ha un valore non valido: è vuoto oppure contiene un carattere NUL (U+0000).',
    );
  });


  it.each(['phaseRef', 'status', 'completionNotes'])('keeps the plain sentence for BadValue in %s', (field) => {

    const text = formatPortableError(
      400,
      { error: { entity: 'task', ref: 'task-1', field, kind: 'BadValue' } },
      'import',
      t,
    );

    expect(text).toBe(`Invalid file: a task "task-1", field "${field}", has an invalid value.`);
  });


  it('formats Malformed with line and column', () => {

    const text = formatPortableError(
      400,
      { error: { entity: 'document', ref: null, field: null, kind: 'Malformed', line: 12, column: 7 } },
      'import',
      t,
    );

    expect(text).toBe('Invalid file: the JSON is malformed at line 12, column 7.');
  });


  it('formats a 422 portable error and the Italian dictionary too', () => {

    const body = { error: { entity: 'project', ref: null, field: 'status', kind: 'BadValue' } };

    expect(formatPortableError(422, body, 'export', t)).toContain('the project');
    expect(formatPortableError(422, body, 'export', itDict.portability.errors)).toContain('il progetto');
  });


  it('does not render unsafe ref or field text', () => {

    const text = formatPortableError(
      400,
      { error: { entity: 'task', ref: '<script>alert(1)</script>', field: 'a b', kind: 'BadValue' } },
      'import',
      t,
    );

    expect(text).toBe('Invalid file: a task has an invalid value.');
  });


  it('maps generic 403 by context', () => {

    expect(formatPortableError(403, generic(403, 'Forbidden'), 'import', t)).toBe(t.importForbidden);
    expect(formatPortableError(403, generic(403, 'Forbidden'), 'export', t)).toBe(t.exportForbidden);
  });


  it('maps generic 413 and 415 and never echoes the message', () => {

    const tooLarge = formatPortableError(413, generic(413, 'Payload Too Large'), 'import', t);
    const unsupported = formatPortableError(415, generic(415, 'Unsupported Media Type'), 'import', t);

    expect(tooLarge).toBe(t.tooLarge);
    expect(unsupported).toBe(t.unsupported);
    expect(tooLarge + unsupported).not.toContain('SECRET');
  });


  it('falls back to a generic sentence for a generic 400 and unparsable bodies', () => {

    expect(formatPortableError(400, generic(400, 'Bad Request'), 'import', t)).toBe(t.generic(400));
    expect(formatPortableError(500, 'oops', 'import', t)).toBe(t.generic(500));
    expect(formatPortableError(401, null, 'export', t)).toBe(t.unauthorized);
  });
});
