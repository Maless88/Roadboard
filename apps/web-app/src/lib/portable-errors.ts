import type { Dictionary } from '@/lib/i18n/types';


export type PortableContext = 'import' | 'export';

type ErrorsDict = Dictionary['portability']['errors'];

// Refs and fields come from the server: render them only when they look like identifiers.
// Fields where BadValue can only mean empty-where-required or U+0000 (completionNotes excluded).
const FREE_TEXT_FIELDS = new Set([
  'name', 'slug', 'title', 'description', 'summary', 'rationale', 'outcome', 'body',
]);

const SAFE_TOKEN = /^[A-Za-z0-9_.\-[\]]{1,64}$/;


interface PortableBody {
  entity: string;
  ref: string | null;
  field: string | null;
  kind: string;
  line?: number;
  column?: number;
}


function asPortable(body: unknown): PortableBody | null {

  if (typeof body !== 'object' || body === null) return null;

  const error = (body as { error?: unknown }).error;

  if (typeof error !== 'object' || error === null) return null;

  const e = error as Record<string, unknown>;

  if (typeof e.entity !== 'string' || typeof e.kind !== 'string') return null;

  return {
    entity: e.entity,
    ref: typeof e.ref === 'string' ? e.ref : null,
    field: typeof e.field === 'string' ? e.field : null,
    kind: e.kind,
    line: typeof e.line === 'number' ? e.line : undefined,
    column: typeof e.column === 'number' ? e.column : undefined,
  };
}


function formatPortable(p: PortableBody, t: ErrorsDict): string {

  if (p.kind === 'Malformed') {
    return p.line !== undefined && p.column !== undefined
      ? t.portableMalformed(p.line, p.column)
      : t.portableMalformedNoPosition;
  }

  const entity = t.entities[p.entity] ?? t.entities.document;
  const reason = p.kind === 'BadValue' && p.field !== null && FREE_TEXT_FIELDS.has(p.field)
    ? t.badValueFreeText
    : t.kinds[p.kind] ?? t.kinds.BadValue;
  const ref = p.ref !== null && SAFE_TOKEN.test(p.ref) ? t.locationRef(p.ref) : '';
  const field = p.field !== null && SAFE_TOKEN.test(p.field) ? t.locationField(p.field) : '';

  return t.portable(entity, ref + field, reason);
}


// Turns a core-api failure into a sentence. Response text is never rendered verbatim.
export function formatPortableError(
  status: number,
  body: unknown,
  context: PortableContext,
  t: ErrorsDict,
): string {

  const portable = status === 400 || status === 422 ? asPortable(body) : null;

  if (portable) return formatPortable(portable, t);

  if (status === 401) return t.unauthorized;

  if (status === 403) return context === 'import' ? t.importForbidden : t.exportForbidden;

  if (status === 404) return t.notFound;

  if (status === 413) return t.tooLarge;

  if (status === 415) return t.unsupported;

  return t.generic(status);
}
