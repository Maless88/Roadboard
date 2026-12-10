export type PortableEntity = 'document' | 'project' | 'phase' | 'task' | 'decision' | 'memory';

export type PortableErrorKind = 'Malformed' | 'BadValue' | 'BadTimestamp' | 'LimitExceeded';

// Fixed messages: never built from keys, values, refs or source IDs.
export const PORTABLE_ERROR_MESSAGES: Readonly<Record<PortableErrorKind, string>> = {
  Malformed: 'portable file rejected: Malformed',
  BadValue: 'portable file rejected: BadValue',
  BadTimestamp: 'portable file rejected: BadTimestamp',
  LimitExceeded: 'portable file rejected: LimitExceeded',
};


export class PortableError extends Error {
  readonly entity: PortableEntity;
  readonly ref: string | null;
  readonly field: string | null;
  readonly kind: PortableErrorKind;
  readonly line?: number;
  readonly column?: number;


  constructor(
    entity: PortableEntity,
    ref: string | null,
    field: string | null,
    kind: PortableErrorKind,
    position?: { line: number; column: number },
  ) {
    super(PORTABLE_ERROR_MESSAGES[kind]);
    this.name = 'PortableError';
    this.entity = entity;
    this.ref = ref;
    this.field = field;
    this.kind = kind;

    if (kind === 'Malformed') {
      this.line = position?.line ?? 1;
      this.column = position?.column ?? 1;
    }
  }


  static malformed(line: number, column: number): PortableError {
    return new PortableError('document', null, null, 'Malformed', { line, column });
  }
}
