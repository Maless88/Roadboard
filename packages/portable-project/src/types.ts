// Portable project file, contract v1 (codeboard docs/contracts/portable-project-v1.md).
// Every interface lists its keys in contract order.


export const FORMAT = 'roadboard.project';

export const SCHEMA_VERSION = 1;

export const GENERATORS = ['codeboard', 'roadboard'] as const;

export const PROJECT_STATUSES = ['draft', 'active', 'paused', 'completed'] as const;

export const PHASE_STATUSES = ['planned', 'in_progress', 'completed', 'blocked'] as const;

export const TASK_STATUSES = ['todo', 'in_progress', 'done', 'blocked', 'cancelled'] as const;

export const TASK_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;

export const DECISION_STATUSES = ['open', 'accepted', 'rejected', 'superseded'] as const;

export const IMPACT_LEVELS = ['low', 'medium', 'high'] as const;

export const MEMORY_TYPES = [
  'done',
  'next',
  'decision',
  'handoff',
  'architecture',
  'issue',
  'learning',
  'operational_note',
  'open_question',
] as const;

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export const MAX_PHASES = 500;

export const MAX_TASKS = 10_000;

export const MAX_DECISIONS = 2_000;

export const MAX_MEMORY = 2_000;

export const MAX_NAME_CHARS = 200;

export const MAX_TEXT_CHARS = 100_000;

export type Generator = (typeof GENERATORS)[number];


export interface Includes {
  decisions: boolean;
  memory: boolean;
  completionNotes: boolean;
}


export interface PortableProject {
  name: string;
  slug: string;
  description: string | null;
  status: string;
}


export interface PortablePhase {
  ref: string;
  title: string;
  description: string | null;
  status: string;
  orderIndex: number;
  startDate: string | null;
  endDate: string | null;
  decisionRef: string | null;
}


export interface PortableTask {
  ref: string;
  phaseRef: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  dueDate: string | null;
  completedAt: string | null;
  completionNotes: string | null;
}


export interface PortableDecision {
  ref: string;
  title: string;
  summary: string;
  rationale: string | null;
  outcome: string | null;
  status: string;
  impactLevel: string;
  resolvedAt: string | null;
}


export interface PortableMemory {
  ref: string;
  type: string;
  title: string;
  body: string | null;
}


export interface PortableDocument {
  format: string;
  schemaVersion: number;
  exportedAt: string;
  generator: string;
  includes: Includes;
  project: PortableProject;
  phases: PortablePhase[];
  tasks: PortableTask[];
  decisions: PortableDecision[];
  memory: PortableMemory[];
}
