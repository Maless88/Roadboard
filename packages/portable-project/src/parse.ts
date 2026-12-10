import { PortableError, type PortableEntity } from './errors';
import { isCanonicalTimestamp } from './timestamps';
import { codePointLength, hasNul } from './text';
import {
  DECISION_STATUSES,
  FORMAT,
  GENERATORS,
  IMPACT_LEVELS,
  MAX_DECISIONS,
  MAX_FILE_BYTES,
  MAX_MEMORY,
  MAX_NAME_CHARS,
  MAX_PHASES,
  MAX_TASKS,
  MAX_TEXT_CHARS,
  MEMORY_TYPES,
  PHASE_STATUSES,
  PROJECT_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type PortableDecision,
  type PortableDocument,
  type PortableMemory,
  type PortablePhase,
  type PortableProject,
  type PortableTask,
} from './types';

// ---------------------------------------------------------------------------
// Schema (keys in contract order)
// ---------------------------------------------------------------------------

type FieldType =
  | { t: 'string' }
  | { t: 'nstring' }
  | { t: 'bool' }
  | { t: 'int' }
  | { t: 'object'; spec: Spec }
  | { t: 'array'; spec: Spec };

type Spec = ReadonlyArray<readonly [string, FieldType]>;

const STR: FieldType = { t: 'string' };
const NSTR: FieldType = { t: 'nstring' };
const BOOL: FieldType = { t: 'bool' };
const INT: FieldType = { t: 'int' };

const INCLUDES_SPEC: Spec = [
  ['decisions', BOOL],
  ['memory', BOOL],
  ['completionNotes', BOOL],
];

const PROJECT_SPEC: Spec = [
  ['name', STR],
  ['slug', STR],
  ['description', NSTR],
  ['status', STR],
];

const PHASE_SPEC: Spec = [
  ['ref', STR],
  ['title', STR],
  ['description', NSTR],
  ['status', STR],
  ['orderIndex', INT],
  ['startDate', NSTR],
  ['endDate', NSTR],
  ['decisionRef', NSTR],
];

const TASK_SPEC: Spec = [
  ['ref', STR],
  ['phaseRef', STR],
  ['title', STR],
  ['description', NSTR],
  ['status', STR],
  ['priority', STR],
  ['dueDate', NSTR],
  ['completedAt', NSTR],
  ['completionNotes', NSTR],
];

const DECISION_SPEC: Spec = [
  ['ref', STR],
  ['title', STR],
  ['summary', STR],
  ['rationale', NSTR],
  ['outcome', NSTR],
  ['status', STR],
  ['impactLevel', STR],
  ['resolvedAt', NSTR],
];

const MEMORY_SPEC: Spec = [
  ['ref', STR],
  ['type', STR],
  ['title', STR],
  ['body', NSTR],
];

const DOCUMENT_SPEC: Spec = [
  ['format', STR],
  ['schemaVersion', INT],
  ['exportedAt', STR],
  ['generator', STR],
  ['includes', { t: 'object', spec: INCLUDES_SPEC }],
  ['project', { t: 'object', spec: PROJECT_SPEC }],
  ['phases', { t: 'array', spec: PHASE_SPEC }],
  ['tasks', { t: 'array', spec: TASK_SPEC }],
  ['decisions', { t: 'array', spec: DECISION_SPEC }],
  ['memory', { t: 'array', spec: MEMORY_SPEC }],
];

// An integer kept as its source lexeme, so that range checks never go through a lossy
// `Number` conversion.
class IntLexeme {
  constructor(readonly text: string) {}
}

type RawValue = string | null | boolean | IntLexeme | RawObject | RawObject[];

interface RawObject {
  [key: string]: RawValue;
}

// Shapes produced by the schema-directed parser (integers still as lexemes).
type Raw<T, IntKeys extends keyof T = never> = {
  [K in keyof T]: K extends IntKeys ? IntLexeme : T[K];
};

type RawPhase = Raw<PortablePhase, 'orderIndex'>;

interface RawDocument extends Omit<Raw<PortableDocument, 'schemaVersion'>, 'phases'> {
  phases: RawPhase[];
}

// ---------------------------------------------------------------------------
// Strict, schema-directed JSON parser
// ---------------------------------------------------------------------------

class StrictParser {
  private pos = 0;


  constructor(private readonly src: string) {}


  parseDocument(): RawObject {
    this.ws();
    const doc = this.parseObject(DOCUMENT_SPEC);
    this.ws();

    if (this.pos < this.src.length) {
      this.fail();
    }

    return doc;
  }


  private fail(at: number = this.pos): never {
    let line = 1;
    let lineStart = 0;

    for (let i = 0; i < at && i < this.src.length; i++) {
      if (this.src.charCodeAt(i) === 0x0a) {
        line++;
        lineStart = i + 1;
      }
    }

    const column = codePointLength(this.src.slice(lineStart, Math.min(at, this.src.length))) + 1;
    throw PortableError.malformed(line, column);
  }


  private ws(): void {
    const s = this.src;

    while (this.pos < s.length) {
      const c = s.charCodeAt(this.pos);

      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        this.pos++;
      } else {
        return;
      }
    }
  }


  private expect(ch: string): void {
    if (this.src[this.pos] !== ch) {
      this.fail();
    }

    this.pos++;
  }


  private literal(word: string): void {
    if (this.src.startsWith(word, this.pos)) {
      this.pos += word.length;
    } else {
      this.fail();
    }
  }


  private parseValue(type: FieldType): RawValue {
    this.ws();
    const c = this.src[this.pos];

    switch (type.t) {
      case 'string':
        return this.parseString();
      case 'nstring':

        if (c === 'n') {
          this.literal('null');
          return null;
        }

        return this.parseString();
      case 'bool':

        if (c === 't') {
          this.literal('true');
          return true;
        }

        this.literal('false');
        return false;
      case 'int':
        return this.parseInt();
      case 'object':
        return this.parseObject(type.spec);
      case 'array':
        return this.parseArray(type.spec);
    }
  }


  private parseObject(spec: Spec): RawObject {
    const start = this.pos;
    this.expect('{');
    const values = new Map<string, RawValue>();
    this.ws();

    if (this.src[this.pos] === '}') {
      this.pos++;
    } else {
      for (;;) {
        this.ws();
        const keyAt = this.pos;
        const key = this.parseString();
        const entry = spec.find(([k]) => k === key);

        if (entry === undefined || values.has(key)) {
          this.fail(keyAt);
        }

        this.ws();
        this.expect(':');
        values.set(key, this.parseValue(entry[1]));
        this.ws();

        if (this.src[this.pos] === ',') {
          this.pos++;
          continue;
        }

        this.expect('}');
        break;
      }
    }

    if (values.size !== spec.length) {
      this.fail(start);
    }

    const out: RawObject = {};

    for (const [k] of spec) {
      out[k] = values.get(k) as RawValue;
    }

    return out;
  }


  private parseArray(spec: Spec): RawObject[] {
    this.expect('[');
    const out: RawObject[] = [];
    this.ws();

    if (this.src[this.pos] === ']') {
      this.pos++;
      return out;
    }

    for (;;) {
      this.ws();
      out.push(this.parseObject(spec));
      this.ws();

      if (this.src[this.pos] === ',') {
        this.pos++;
        continue;
      }

      this.expect(']');
      return out;
    }
  }


  // Integers only: a fraction or an exponent is malformed, even when integer-valued.
  private parseInt(): IntLexeme {
    const s = this.src;
    const start = this.pos;

    if (s[this.pos] === '-') {
      this.pos++;
    }

    if (s[this.pos] === '0') {
      this.pos++;
    } else if (isDigit(s.charCodeAt(this.pos)) && s[this.pos] !== '0') {

      while (isDigit(s.charCodeAt(this.pos))) {
        this.pos++;
      }
    } else {
      this.fail();
    }

    const next = s[this.pos];

    if (next === '.' || next === 'e' || next === 'E' || isDigit(s.charCodeAt(this.pos))) {
      this.fail();
    }

    return new IntLexeme(s.slice(start, this.pos));
  }


  private parseString(): string {
    const s = this.src;
    this.expect('"');
    let out = '';
    let chunk = this.pos;

    for (;;) {
      if (this.pos >= s.length) {
        this.fail();
      }

      const c = s.charCodeAt(this.pos);

      if (c === 0x22) {
        out += s.slice(chunk, this.pos);
        this.pos++;
        return out;
      }

      if (c < 0x20) {
        this.fail();
      }

      if (c !== 0x5c) {
        this.pos++;
        continue;
      }

      out += s.slice(chunk, this.pos);
      const escAt = this.pos;
      this.pos++;
      const e = s[this.pos];
      this.pos++;

      switch (e) {
        case '"':
          out += '"';
          break;
        case '\\':
          out += '\\';
          break;
        case '/':
          out += '/';
          break;
        case 'b':
          out += '\b';
          break;
        case 'f':
          out += '\f';
          break;
        case 'n':
          out += '\n';
          break;
        case 'r':
          out += '\r';
          break;
        case 't':
          out += '\t';
          break;
        case 'u': {
          const u = this.hex4(escAt);

          if (u >= 0xdc00 && u <= 0xdfff) {
            this.fail(escAt);
          }

          if (u >= 0xd800 && u <= 0xdbff) {
            if (s[this.pos] !== '\\' || s[this.pos + 1] !== 'u') {
              this.fail(escAt);
            }

            this.pos += 2;
            const low = this.hex4(escAt);

            if (low < 0xdc00 || low > 0xdfff) {
              this.fail(escAt);
            }

            out += String.fromCharCode(u, low);
          } else {
            out += String.fromCharCode(u);
          }

          break;
        }
        default:
          this.fail(escAt);
      }

      chunk = this.pos;
    }
  }


  private hex4(escAt: number): number {
    const h = this.src.slice(this.pos, this.pos + 4);

    if (!/^[0-9a-fA-F]{4}$/.test(h)) {
      this.fail(escAt);
    }

    this.pos += 4;
    return parseInt(h, 16);
  }
}


function isDigit(c: number): boolean {
  return c >= 0x30 && c <= 0x39;
}

// ---------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------

function decode(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    throw PortableError.malformed(1, 1);
  }

  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw invalidUtf8(bytes);
  }
}


// Locates the first invalid byte: the longest prefix that still decodes in streaming mode
// (an incomplete trailing sequence is not an error there).
function invalidUtf8(bytes: Uint8Array): PortableError {
  let lo = 0;
  let hi = bytes.length;

  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);

    try {
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, mid), {
        stream: true,
      });
      lo = mid;
    } catch {
      hi = mid - 1;
    }
  }

  const prefix = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(bytes.subarray(0, lo), {
    stream: true,
  });
  const lastNl = prefix.lastIndexOf('\n');
  let line = 1;

  for (let i = 0; i < prefix.length; i++) {
    if (prefix.charCodeAt(i) === 0x0a) {
      line++;
    }
  }

  return PortableError.malformed(line, codePointLength(prefix.slice(lastNl + 1)) + 1);
}

// ---------------------------------------------------------------------------
// Rule validation
// ---------------------------------------------------------------------------

const INT32_MIN = -2147483648n;
const INT32_MAX = 2147483647n;


class Element {
  constructor(
    readonly entity: PortableEntity,
    readonly ref: string | null,
  ) {}


  bad(field: string): PortableError {
    return new PortableError(this.entity, this.ref, field, 'BadValue');
  }


  // Free text: U+0000 is rejected, then the code point limit applies.
  len(field: string, s: string, max: number): void {
    if (hasNul(s)) {
      throw this.bad(field);
    }

    if (codePointLength(s) > max) {
      throw new PortableError(this.entity, this.ref, field, 'LimitExceeded');
    }
  }


  req(field: string, s: string, max: number): void {
    if (s.length === 0) {
      throw this.bad(field);
    }

    this.len(field, s, max);
  }


  opt(field: string, s: string | null): void {
    if (s !== null) {
      this.len(field, s, MAX_TEXT_CHARS);
    }
  }


  vocab(field: string, s: string, values: readonly string[]): void {
    if (!values.includes(s)) {
      throw this.bad(field);
    }
  }


  ts(field: string, s: string | null): void {
    if (s !== null && !isCanonicalTimestamp(s)) {
      throw new PortableError(this.entity, this.ref, field, 'BadTimestamp');
    }
  }


  canonical(found: string): void {
    if (found !== this.ref) {
      throw this.bad('ref');
    }
  }
}


function refs(kind: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => `${kind}-${i + 1}`);
}


function validate(doc: RawDocument): PortableDocument {
  const d = new Element('document', null);

  if (doc.format !== FORMAT) {
    throw d.bad('format');
  }

  if (doc.schemaVersion.text !== '1') {
    throw d.bad('schemaVersion');
  }

  if (!isCanonicalTimestamp(doc.exportedAt)) {
    throw new PortableError('document', null, 'exportedAt', 'BadTimestamp');
  }

  if (!(GENERATORS as readonly string[]).includes(doc.generator)) {
    throw d.bad('generator');
  }

  const counts: Array<[string, number, number]> = [
    ['phases', doc.phases.length, MAX_PHASES],
    ['tasks', doc.tasks.length, MAX_TASKS],
    ['decisions', doc.decisions.length, MAX_DECISIONS],
    ['memory', doc.memory.length, MAX_MEMORY],
  ];

  for (const [field, n, max] of counts) {
    if (n > max) {
      throw new PortableError('document', null, field, 'LimitExceeded');
    }
  }

  const inc = doc.includes;

  if (!inc.decisions && doc.decisions.length > 0) {
    throw d.bad('decisions');
  }

  if (!inc.memory && doc.memory.length > 0) {
    throw d.bad('memory');
  }

  const project: PortableProject = doc.project;
  const p = new Element('project', null);
  p.req('name', project.name, MAX_NAME_CHARS);
  p.req('slug', project.slug, MAX_NAME_CHARS);
  p.opt('description', project.description);
  p.vocab('status', project.status, PROJECT_STATUSES);

  const decisionRefs = refs('decision', doc.decisions.length);
  doc.decisions.forEach((x: PortableDecision, i) => {
    const e = new Element('decision', decisionRefs[i]);
    e.canonical(x.ref);
    e.req('title', x.title, MAX_NAME_CHARS);
    e.req('summary', x.summary, MAX_TEXT_CHARS);
    e.opt('rationale', x.rationale);
    e.opt('outcome', x.outcome);
    e.vocab('status', x.status, DECISION_STATUSES);
    e.vocab('impactLevel', x.impactLevel, IMPACT_LEVELS);
    e.ts('resolvedAt', x.resolvedAt);
  });
  const decisionSet = new Set(decisionRefs);

  const phaseRefs = refs('phase', doc.phases.length);
  const phases: PortablePhase[] = doc.phases.map((x, i) => {
    const e = new Element('phase', phaseRefs[i]);
    e.canonical(x.ref);
    e.req('title', x.title, MAX_NAME_CHARS);
    e.opt('description', x.description);
    e.vocab('status', x.status, PHASE_STATUSES);
    const order = BigInt(x.orderIndex.text);

    if (order < INT32_MIN || order > INT32_MAX) {
      throw e.bad('orderIndex');
    }

    e.ts('startDate', x.startDate);
    e.ts('endDate', x.endDate);

    // With decisions excluded only the "must be null" rule applies.
    if (x.decisionRef !== null && (!inc.decisions || !decisionSet.has(x.decisionRef))) {
      throw e.bad('decisionRef');
    }

    return { ...x, orderIndex: Number(order) };
  });
  const phaseSet = new Set(phaseRefs);

  const taskRefs = refs('task', doc.tasks.length);
  doc.tasks.forEach((x: PortableTask, i) => {
    const e = new Element('task', taskRefs[i]);
    e.canonical(x.ref);

    if (!phaseSet.has(x.phaseRef)) {
      throw e.bad('phaseRef');
    }

    e.req('title', x.title, MAX_NAME_CHARS);
    e.opt('description', x.description);
    e.vocab('status', x.status, TASK_STATUSES);
    e.vocab('priority', x.priority, TASK_PRIORITIES);
    e.ts('dueDate', x.dueDate);
    e.ts('completedAt', x.completedAt);

    if (!inc.completionNotes && x.completionNotes !== null) {
      throw e.bad('completionNotes');
    }

    e.opt('completionNotes', x.completionNotes);
  });

  const memoryRefs = refs('memory', doc.memory.length);
  doc.memory.forEach((x: PortableMemory, i) => {
    const e = new Element('memory', memoryRefs[i]);
    e.canonical(x.ref);
    e.vocab('type', x.type, MEMORY_TYPES);
    e.req('title', x.title, MAX_NAME_CHARS);
    e.opt('body', x.body);
  });

  return {
    format: doc.format,
    schemaVersion: 1,
    exportedAt: doc.exportedAt,
    generator: doc.generator,
    includes: doc.includes,
    project: doc.project,
    phases,
    tasks: doc.tasks,
    decisions: doc.decisions,
    memory: doc.memory,
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

// Parses and validates a contract v1 file. Throws `PortableError`; errors never carry a
// key or a value from the file. No local memory cap is applied.
export function parseDocument(bytes: Uint8Array): PortableDocument {
  if (bytes.length > MAX_FILE_BYTES) {
    throw new PortableError('document', null, 'file', 'LimitExceeded');
  }

  const text = decode(bytes);
  const raw = new StrictParser(text).parseDocument() as unknown as RawDocument;
  return validate(raw);
}
