import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { buildDocument, parseDocument, serialiseDocument, type BuildInput, type Generator } from '../src';
import { fixture } from './helpers';


// Hand transcription of source_seed.sql: same IDs, every timestamp as the UTC Date it
// denotes. Rows of the other project are included on purpose.
const P = 'SRCID-proj-src';
const O = 'SRCID-proj-other';
const T = (v: string): Date => new Date(v);

const SEED: BuildInput = {
  project: {
    id: P,
    name: 'Portable Demo',
    slug: 'portable-demo',
    description: 'Café ☕ 🚀 path/to <tag>\nsecond line',
    status: 'active',
  },
  decisions: [
    {
      id: 'SRCID-dec-1', projectId: P, title: 'Use SQLite', summary: 'Keep it local',
      rationale: 'CANARY-DECISION-1a7f because it is simple', outcome: 'Adopted', status: 'accepted',
      impactLevel: 'high', resolvedAt: T('2027-01-20T08:00:00+00:00'), createdAt: T('2011-11-11T11:11:40Z'),
    },
    {
      id: 'SRCID-dec-0', projectId: P, title: 'Defer sync', summary: 'Later', rationale: null, outcome: null,
      status: 'open', impactLevel: 'medium', resolvedAt: null, createdAt: T('2011-11-11T11:11:50Z'),
    },
    {
      id: 'SRCID-dec-other', projectId: O, title: 'CANARY-OTHER-DECISION-5a5a', summary: 'Other summary',
      rationale: null, outcome: null, status: 'open', impactLevel: 'low', resolvedAt: null,
      createdAt: T('2011-11-11T11:11:11.111Z'),
    },
  ],
  phases: [
    {
      id: 'SRCID-phase-a', projectId: P, decisionId: null, title: 'Zeta', description: null, status: 'planned',
      orderIndex: 1, startDate: null, endDate: null, createdAt: T('2011-11-11T11:11:11.111Z'),
    },
    {
      id: 'SRCID-phase-b', projectId: P, decisionId: null, title: 'Alpha', description: 'Second of the tied pair',
      status: 'in_progress', orderIndex: 1, startDate: T('2027-01-15T00:00:00Z'), endDate: null,
      createdAt: T('2011-11-11T11:11:11.111Z'),
    },
    {
      id: 'SRCID-phase-c', projectId: P, decisionId: 'SRCID-dec-1', title: 'Design', description: null,
      status: 'completed', orderIndex: 0, startDate: T('2027-01-10T08:00:00Z'),
      endDate: T('2027-01-31T23:59:59+00:00'), createdAt: T('2011-11-11T11:11:11.111Z'),
    },
    {
      id: 'SRCID-phase-d', projectId: P, decisionId: 'SRCID-dec-other', title: 'Ship', description: null,
      status: 'blocked', orderIndex: 2, startDate: null, endDate: T('2027-03-01T08:30:00Z'),
      createdAt: T('2011-11-11T11:11:11.111Z'),
    },
    {
      id: 'SRCID-phase-neg', projectId: P, decisionId: null, title: 'Backlog', description: null, status: 'planned',
      orderIndex: -5, startDate: null, endDate: null, createdAt: T('2011-11-11T11:11:11.111Z'),
    },
    {
      id: 'SRCID-phase-t1', projectId: P, decisionId: null, title: 'Twin', description: 'Twin created second',
      status: 'planned', orderIndex: 3, startDate: null, endDate: null, createdAt: T('2011-11-11T11:11:50Z'),
    },
    {
      id: 'SRCID-phase-t2', projectId: P, decisionId: null, title: 'Twin', description: 'Twin created first',
      status: 'planned', orderIndex: 3, startDate: null, endDate: null, createdAt: T('2011-11-11T11:11:10Z'),
    },
    {
      id: 'SRCID-phase-other', projectId: O, decisionId: null, title: 'Other phase', description: null,
      status: 'planned', orderIndex: 0, startDate: null, endDate: null, createdAt: T('2011-11-11T11:11:11.111Z'),
    },
  ],
  tasks: [
    {
      id: 'SRCID-task-c', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task C', description: null,
      status: 'done', priority: 'critical', dueDate: T('2027-03-10T01:30:00+02:00'),
      completionNotes: 'Shipped. CANARY-NOTES-4e2d', completedAt: T('2027-03-09T12:00:00.5Z'),
      createdAt: T('2011-11-11T11:11:30Z'),
    },
    {
      id: 'SRCID-task-a', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task A', description: null,
      status: 'todo', priority: 'medium', dueDate: T('2027-01-15T00:00:00Z'), completionNotes: null,
      completedAt: null, createdAt: T('2011-11-11T11:11:50.111Z'),
    },
    {
      id: 'SRCID-task-b', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task B', description: 'Second by time',
      status: 'done', priority: 'high', dueDate: T('2027-01-15T23:59:59.999Z'), completionNotes: null,
      completedAt: T('2027-02-01T09:15:00Z'), createdAt: T('2011-11-11T11:11:10.5Z'),
    },
    {
      id: 'SRCID-task-e', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task E',
      description: 'Naïve café 🚀 a/b <b>&</b> "q" back\\slash\ttab\nline two', status: 'blocked',
      priority: 'medium', dueDate: null, completionNotes: null, completedAt: null,
      createdAt: T('2011-11-11T11:11:30.000Z'),
    },
    {
      id: 'SRCID-task-d', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task D', description: null,
      status: 'cancelled', priority: 'low', dueDate: T('2027-04-01T10:00:00Z'), completionNotes: 'Dropped',
      completedAt: null, createdAt: T('2011-11-11T11:11:50.111Z'),
    },
    {
      id: 'SRCID-task-f', projectId: P, phaseId: 'SRCID-phase-neg', title: 'Triage backlog', description: null,
      status: 'todo', priority: 'low', dueDate: null, completionNotes: null, completedAt: null,
      createdAt: T('2011-11-11T11:11:59Z'),
    },
    {
      id: 'SRCID-task-g', projectId: P, phaseId: 'SRCID-phase-d', title: 'Ship it', description: null,
      status: 'todo', priority: 'high', dueDate: null, completionNotes: null, completedAt: null,
      createdAt: T('2011-11-11T11:11:01Z'),
    },
    {
      id: 'SRCID-task-other', projectId: O, phaseId: 'SRCID-phase-other', title: 'CANARY-OTHER-PROJECT-8d0a',
      description: null, status: 'todo', priority: 'low', dueDate: null, completionNotes: null, completedAt: null,
      createdAt: T('2011-11-11T11:11:11.111Z'),
    },
  ],
  memory: [
    {
      id: 'SRCID-mem-a', projectId: P, type: 'operational_note', title: 'Run order', body: null,
      createdAt: T('2011-11-11T11:11:45Z'),
    },
    {
      id: 'SRCID-mem-b', projectId: P, type: 'handoff', title: 'Handoff note',
      body: 'CANARY-MEMORY-6c3b keep the seed stable', createdAt: T('2011-11-11T11:11:15Z'),
    },
    {
      id: 'SRCID-mem-other', projectId: O, type: 'learning', title: 'CANARY-OTHER-MEMORY-7b7b', body: null,
      createdAt: T('2011-11-11T11:11:11.111Z'),
    },
  ],
};


describe('export oracle (source_seed.sql)', () => {
  it.each(['export_full.roadboard.json', 'export_minimal.roadboard.json'])('reproduces %s', (name) => {
    const expected = fixture(name);
    const meta = parseDocument(expected);
    const out = serialiseDocument(
      buildDocument(SEED, {
        includes: meta.includes,
        exportedAt: new Date(meta.exportedAt),
        generator: meta.generator as Generator,
      }),
    );

    expect(out).toBe(Buffer.from(expected).toString('utf8'));
    expect(Buffer.from(out, 'utf8').equals(Buffer.from(expected))).toBe(true);

    for (const canary of ['SRCID-', 'CANARY-USER', 'CANARY-ASSIGNEE', 'CANARY-OTHER']) {
      expect(out.includes(canary), canary).toBe(false);
    }
  });
});
