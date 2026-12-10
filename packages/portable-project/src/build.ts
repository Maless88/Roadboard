import { PortableError, type PortableEntity } from './errors';
import { compareCodePoints } from './order';
import { serialiseDocument } from './serialise';
import { codePointLength, hasLoneSurrogate, hasNul } from './text';
import { formatTimestamp } from './timestamps';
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
  SCHEMA_VERSION,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type Generator,
  type Includes,
  type PortableDecision,
  type PortableDocument,
  type PortableMemory,
  type PortablePhase,
  type PortableProject,
  type PortableTask,
} from './types';

// Source rows, with the Prisma model field names (packages/database/prisma/schema.prisma).

export interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  status: string;
}


export interface PhaseRow {
  id: string;
  projectId: string;
  decisionId: string | null;
  title: string;
  description: string | null;
  orderIndex: number;
  status: string;
  startDate: Date | null;
  endDate: Date | null;
  createdAt: Date;
}


export interface TaskRow {
  id: string;
  projectId: string;
  phaseId: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  dueDate: Date | null;
  completionNotes: string | null;
  completedAt: Date | null;
  createdAt: Date;
}


export interface DecisionRow {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  rationale: string | null;
  outcome: string | null;
  status: string;
  impactLevel: string;
  resolvedAt: Date | null;
  createdAt: Date;
}


export interface MemoryEntryRow {
  id: string;
  projectId: string;
  type: string;
  title: string;
  body: string | null;
  createdAt: Date;
}


export interface BuildInput {
  project: ProjectRow;
  phases: readonly PhaseRow[];
  tasks: readonly TaskRow[];
  decisions: readonly DecisionRow[];
  memory: readonly MemoryEntryRow[];
}


export interface BuildOptions {
  includes: Includes;
  exportedAt: Date;
  generator: Generator;
}


// Identifies the element being exported (kind and ref only, never a source ID or value).
class Item {
  constructor(
    readonly entity: PortableEntity,
    readonly ref: string | null,
  ) {}


  bad(field: string): PortableError {
    return new PortableError(this.entity, this.ref, field, 'BadValue');
  }


  text(field: string, s: string, max: number): string {
    if (hasNul(s) || hasLoneSurrogate(s)) {
      throw this.bad(field);
    }

    if (codePointLength(s) > max) {
      throw new PortableError(this.entity, this.ref, field, 'LimitExceeded');
    }

    return s;
  }


  req(field: string, s: string, max: number): string {
    if (s.length === 0) {
      throw this.bad(field);
    }

    return this.text(field, s, max);
  }


  opt(field: string, s: string | null): string | null {
    return s === null ? null : this.text(field, s, MAX_TEXT_CHARS);
  }


  vocab(field: string, s: string, values: readonly string[]): string {
    if (!values.includes(s)) {
      throw this.bad(field);
    }

    return s;
  }


  ts(field: string, d: Date | null): string | null {
    if (d === null) {
      return null;
    }

    try {
      return formatTimestamp(d);
    } catch {
      throw new PortableError(this.entity, this.ref, field, 'BadTimestamp');
    }
  }


  // Source `createdAt`, used for ordering only (never exported).
  created(d: Date): number {
    this.ts('createdAt', d);
    return d.getTime();
  }
}


function count(field: string, n: number, max: number): void {
  if (n > max) {
    throw new PortableError('document', null, field, 'LimitExceeded');
  }
}


function byCreatedThenId(a: { created: number; id: string }, b: { created: number; id: string }): number {
  return a.created - b.created || compareCodePoints(a.id, b.id);
}


// Builds the contract v1 document of one project from its source rows. Rows of other
// projects are ignored. Throws `PortableError` on any exporter-side rule violation.
export function buildDocument(input: BuildInput, opts: BuildOptions): PortableDocument {
  const doc = new Item('document', null);
  const exportedAt = doc.ts('exportedAt', opts.exportedAt) as string;

  if (!(GENERATORS as readonly string[]).includes(opts.generator)) {
    throw doc.bad('generator');
  }

  const includes: Includes = {
    decisions: opts.includes.decisions,
    memory: opts.includes.memory,
    completionNotes: opts.includes.completionNotes,
  };
  const projectId = input.project.id;

  const pi = new Item('project', null);
  const project: PortableProject = {
    name: pi.req('name', input.project.name, MAX_NAME_CHARS),
    slug: pi.req('slug', input.project.slug, MAX_NAME_CHARS),
    description: pi.opt('description', input.project.description),
    status: pi.vocab('status', input.project.status, PROJECT_STATUSES),
  };

  // Decisions first: phases reference them.
  const decisions: PortableDecision[] = [];
  const decisionRefs = new Map<string, string>();

  if (includes.decisions) {
    const rows = input.decisions.filter((r) => r.projectId === projectId);
    count('decisions', rows.length, MAX_DECISIONS);
    const it = new Item('decision', null);
    const sorted = rows
      .map((row) => ({ row, id: row.id, created: it.created(row.createdAt) }))
      .sort(byCreatedThenId);

    sorted.forEach(({ row }, n) => {
      const ref = `decision-${n + 1}`;
      const e = new Item('decision', ref);
      decisions.push({
        ref,
        title: e.req('title', row.title, MAX_NAME_CHARS),
        summary: e.req('summary', row.summary, MAX_TEXT_CHARS),
        rationale: e.opt('rationale', row.rationale),
        outcome: e.opt('outcome', row.outcome),
        status: e.vocab('status', row.status, DECISION_STATUSES),
        impactLevel: e.vocab('impactLevel', row.impactLevel, IMPACT_LEVELS),
        resolvedAt: e.ts('resolvedAt', row.resolvedAt),
      });
      decisionRefs.set(row.id, ref);
    });
  }

  const phaseRows = input.phases.filter((r) => r.projectId === projectId);
  count('phases', phaseRows.length, MAX_PHASES);
  const phaseItem = new Item('phase', null);
  const sortedPhases = phaseRows
    .map((row) => ({ row, id: row.id, created: phaseItem.created(row.createdAt) }))
    .sort(
      (a, b) =>
        a.row.orderIndex - b.row.orderIndex ||
        compareCodePoints(a.row.title, b.row.title) ||
        byCreatedThenId(a, b),
    );

  const phases: PortablePhase[] = [];
  const phasePositions = new Map<string, { pos: number; ref: string }>();
  sortedPhases.forEach(({ row }, n) => {
    const ref = `phase-${n + 1}`;
    const e = new Item('phase', ref);

    if (!Number.isInteger(row.orderIndex) || row.orderIndex < -2147483648 || row.orderIndex > 2147483647) {
      throw e.bad('orderIndex');
    }

    phases.push({
      ref,
      title: e.req('title', row.title, MAX_NAME_CHARS),
      description: e.opt('description', row.description),
      status: e.vocab('status', row.status, PHASE_STATUSES),
      orderIndex: row.orderIndex,
      startDate: e.ts('startDate', row.startDate),
      endDate: e.ts('endDate', row.endDate),
      // Null when decisions are excluded or the decision is not exported (missing, or of
      // another project): never an error.
      decisionRef: row.decisionId === null ? null : (decisionRefs.get(row.decisionId) ?? null),
    });
    phasePositions.set(row.id, { pos: n, ref });
  });

  const taskRows = input.tasks.filter((r) => r.projectId === projectId);
  count('tasks', taskRows.length, MAX_TASKS);
  const taskItem = new Item('task', null);
  const sortedTasks = taskRows
    .map((row) => {
      const phase = phasePositions.get(row.phaseId);

      if (phase === undefined) {
        throw taskItem.bad('phaseRef');
      }

      return { row, phase, id: row.id, created: taskItem.created(row.createdAt) };
    })
    .sort((a, b) => a.phase.pos - b.phase.pos || byCreatedThenId(a, b));

  const tasks: PortableTask[] = sortedTasks.map(({ row, phase }, n) => {
    const ref = `task-${n + 1}`;
    const e = new Item('task', ref);
    return {
      ref,
      phaseRef: phase.ref,
      title: e.req('title', row.title, MAX_NAME_CHARS),
      description: e.opt('description', row.description),
      status: e.vocab('status', row.status, TASK_STATUSES),
      priority: e.vocab('priority', row.priority, TASK_PRIORITIES),
      dueDate: e.ts('dueDate', row.dueDate),
      completedAt: e.ts('completedAt', row.completedAt),
      completionNotes: includes.completionNotes ? e.opt('completionNotes', row.completionNotes) : null,
    };
  });

  const memory: PortableMemory[] = [];

  if (includes.memory) {
    const rows = input.memory.filter((r) => r.projectId === projectId);
    count('memory', rows.length, MAX_MEMORY);
    const it = new Item('memory', null);
    const sorted = rows
      .map((row) => ({ row, id: row.id, created: it.created(row.createdAt) }))
      .sort(byCreatedThenId);

    sorted.forEach(({ row }, n) => {
      const ref = `memory-${n + 1}`;
      const e = new Item('memory', ref);
      memory.push({
        ref,
        type: e.vocab('type', row.type, MEMORY_TYPES),
        title: e.req('title', row.title, MAX_NAME_CHARS),
        body: e.opt('body', row.body),
      });
    });
  }

  const result: PortableDocument = {
    format: FORMAT,
    schemaVersion: SCHEMA_VERSION,
    exportedAt,
    generator: opts.generator,
    includes,
    project,
    phases,
    tasks,
    decisions,
    memory,
  };

  if (new TextEncoder().encode(serialiseDocument(result)).length > MAX_FILE_BYTES) {
    throw new PortableError('document', null, 'file', 'LimitExceeded');
  }

  return result;
}
