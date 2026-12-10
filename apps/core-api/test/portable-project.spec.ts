import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@roadboard/database';
import { parseDocument, type Generator } from '@roadboard/portable-project';

import type { AuthUser } from '../src/common/auth-user';
import { PortableHttpException } from '../src/common/portable-http.exception';
import { AuditService } from '../src/modules/audit/audit.service';
import { PortableProjectService } from '../src/modules/projects/portable/portable-project.service';


// DB-level specs for the portable project export/import (contract v1, revision 6).
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/portable-project.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const FIXTURES = join(__dirname, '..', '..', '..', 'packages', 'portable-project', 'test', 'fixtures', 'v1');

const USER_ID = 'portable-db-spec-user';
const TEAM_ID = 'portable-db-spec-team';
const P = 'SRCID-proj-src';
const O = 'SRCID-proj-other';
const KNOWN_SLUGS = ['portable-demo', 'portable-demo-copy', 'portable-demo-copy-2', 'other-project'];

const USER: AuthUser = {
  userId: USER_ID,
  username: USER_ID,
  displayName: 'Portable DB spec',
  sessionId: '',
  expiresAt: '',
  source: 'web',
};


function fixture(name: string): Buffer {

  return readFileSync(join(FIXTURES, name));
}


interface InvalidCase {
  file: string;
  scope: string;
  entity: string;
  ref: string | null;
  field: string | null;
  kind: string;
}


function invalidCases(): InvalidCase[] {

  const lines = readFileSync(join(FIXTURES, 'invalid_cases.tsv'), 'utf8').split('\n').filter((l) => l.length > 0);
  const dash = (v: string): string | null => (v === '-' ? null : v);

  return lines.slice(1).map((line) => {
    const [file, scope, entity, ref, field, kind] = line.split('\t');
    return { file, scope, entity, ref: dash(ref), field: dash(field), kind };
  });
}


async function rejection(p: Promise<unknown>): Promise<unknown> {

  try {
    await p;
  } catch (error) {
    return error;
  }

  throw new Error('expected a rejection');
}


const T = (v: string): Date => new Date(v);


describe.skipIf(!DB_URL)('portable project export/import (DB)', () => {

  let prisma: PrismaClient;
  let service: PortableProjectService;


  async function cleanProjects(): Promise<void> {

    const projects = await prisma.project.findMany({
      where: { OR: [{ ownerTeamId: TEAM_ID }, { id: { in: [P, O] } }, { slug: { in: KNOWN_SLUGS } }] },
      select: { id: true },
    });
    const ids = projects.map((p) => p.id);

    // Tasks first: tasks.phase_id is ON DELETE SET NULL on a NOT NULL column.
    await prisma.task.deleteMany({ where: { projectId: { in: ids } } });
    await prisma.phase.deleteMany({ where: { projectId: { in: ids } } });
    await prisma.project.deleteMany({ where: { id: { in: ids } } });
    await prisma.activityEvent.deleteMany({
      where: { OR: [{ actorUserId: USER_ID }, { actorId: USER_ID }, { projectId: { in: ids } }] },
    });
  }


  async function cleanAll(): Promise<void> {

    await cleanProjects();
    await prisma.teamMembership.deleteMany({ where: { OR: [{ userId: USER_ID }, { teamId: TEAM_ID }] } });
    await prisma.team.deleteMany({ where: { id: TEAM_ID } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
  }


  async function counts(): Promise<Record<string, number>> {

    const [projects, phases, tasks, decisions, memoryEntries, projectGrants, activityEvents] = await Promise.all([
      prisma.project.count(),
      prisma.phase.count(),
      prisma.task.count(),
      prisma.decision.count(),
      prisma.memoryEntry.count(),
      prisma.projectGrant.count(),
      prisma.activityEvent.count(),
    ]);

    return { projects, phases, tasks, decisions, memoryEntries, projectGrants, activityEvents };
  }


  // Hand transcription of source_seed.sql with explicit UTC Dates. SRCID-team and
  // CANARY-USER-2f8e (never exported) become this spec's team and user.
  async function seedSource(): Promise<void> {

    const by = { createdByUserId: USER_ID, updatedByUserId: USER_ID };
    const owner = { ownerTeamId: TEAM_ID, ownerUserId: USER_ID };

    await prisma.project.create({
      data: {
        id: P, slug: 'portable-demo', name: 'Portable Demo', description: 'Café ☕ 🚀 path/to <tag>\nsecond line',
        status: 'active', ...owner, createdAt: T('2011-11-11T11:11:11.111Z'),
      },
    });
    await prisma.project.create({
      data: {
        id: O, slug: 'other-project', name: 'Other Project', description: null, status: 'draft', ...owner,
        createdAt: T('2011-11-11T11:11:11.111Z'),
      },
    });
    await prisma.decision.createMany({
      data: [
        {
          id: 'SRCID-dec-1', projectId: P, title: 'Use SQLite', summary: 'Keep it local',
          rationale: 'CANARY-DECISION-1a7f because it is simple', outcome: 'Adopted', status: 'accepted',
          impactLevel: 'high', resolvedAt: T('2027-01-20T08:00:00+00:00'), ...by, createdAt: T('2011-11-11T11:11:40Z'),
        },
        {
          id: 'SRCID-dec-0', projectId: P, title: 'Defer sync', summary: 'Later', rationale: null, outcome: null,
          status: 'open', impactLevel: 'medium', resolvedAt: null, ...by, createdAt: T('2011-11-11T11:11:50Z'),
        },
        {
          id: 'SRCID-dec-other', projectId: O, title: 'CANARY-OTHER-DECISION-5a5a', summary: 'Other summary',
          rationale: null, outcome: null, status: 'open', impactLevel: 'low', resolvedAt: null, ...by,
          createdAt: T('2011-11-11T11:11:11.111Z'),
        },
      ],
    });
    await prisma.phase.createMany({
      data: [
        {
          id: 'SRCID-phase-a', projectId: P, decisionId: null, title: 'Zeta', description: null, status: 'planned',
          orderIndex: 1, startDate: null, endDate: null, ...by, createdAt: T('2011-11-11T11:11:11.111Z'),
        },
        {
          id: 'SRCID-phase-b', projectId: P, decisionId: null, title: 'Alpha', description: 'Second of the tied pair',
          status: 'in_progress', orderIndex: 1, startDate: T('2027-01-15T00:00:00Z'), endDate: null, ...by,
          createdAt: T('2011-11-11T11:11:11.111Z'),
        },
        {
          id: 'SRCID-phase-c', projectId: P, decisionId: 'SRCID-dec-1', title: 'Design', description: null,
          status: 'completed', orderIndex: 0, startDate: T('2027-01-10T08:00:00Z'),
          endDate: T('2027-01-31T23:59:59+00:00'), ...by, createdAt: T('2011-11-11T11:11:11.111Z'),
        },
        {
          id: 'SRCID-phase-d', projectId: P, decisionId: 'SRCID-dec-other', title: 'Ship', description: null,
          status: 'blocked', orderIndex: 2, startDate: null, endDate: T('2027-03-01T08:30:00Z'), ...by,
          createdAt: T('2011-11-11T11:11:11.111Z'),
        },
        {
          id: 'SRCID-phase-neg', projectId: P, decisionId: null, title: 'Backlog', description: null, status: 'planned',
          orderIndex: -5, startDate: null, endDate: null, ...by, createdAt: T('2011-11-11T11:11:11.111Z'),
        },
        {
          id: 'SRCID-phase-t1', projectId: P, decisionId: null, title: 'Twin', description: 'Twin created second',
          status: 'planned', orderIndex: 3, startDate: null, endDate: null, ...by, createdAt: T('2011-11-11T11:11:50Z'),
        },
        {
          id: 'SRCID-phase-t2', projectId: P, decisionId: null, title: 'Twin', description: 'Twin created first',
          status: 'planned', orderIndex: 3, startDate: null, endDate: null, ...by, createdAt: T('2011-11-11T11:11:10Z'),
        },
        {
          id: 'SRCID-phase-other', projectId: O, decisionId: null, title: 'Other phase', description: null,
          status: 'planned', orderIndex: 0, startDate: null, endDate: null, ...by,
          createdAt: T('2011-11-11T11:11:11.111Z'),
        },
      ],
    });
    await prisma.task.createMany({
      data: [
        {
          id: 'SRCID-task-c', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task C', description: null,
          status: 'done', priority: 'critical', assigneeId: 'CANARY-ASSIGNEE-9b1c',
          dueDate: T('2027-03-10T01:30:00+02:00'), completionNotes: 'Shipped. CANARY-NOTES-4e2d',
          completedAt: T('2027-03-09T12:00:00.5Z'), ...by, createdAt: T('2011-11-11T11:11:30Z'),
        },
        {
          id: 'SRCID-task-a', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task A', description: null,
          status: 'todo', priority: 'medium', dueDate: T('2027-01-15T00:00:00Z'), completionNotes: null,
          completedAt: null, ...by, createdAt: T('2011-11-11T11:11:50.111Z'),
        },
        {
          id: 'SRCID-task-b', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task B', description: 'Second by time',
          status: 'done', priority: 'high', dueDate: T('2027-01-15T23:59:59.999Z'), completionNotes: null,
          completedAt: T('2027-02-01T09:15:00Z'), ...by, createdAt: T('2011-11-11T11:11:10.5Z'),
        },
        {
          id: 'SRCID-task-e', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task E',
          description: 'Naïve café 🚀 a/b <b>&</b> "q" back\\slash\ttab\nline two', status: 'blocked',
          priority: 'medium', dueDate: null, completionNotes: null, completedAt: null, ...by,
          createdAt: T('2011-11-11T11:11:30.000Z'),
        },
        {
          id: 'SRCID-task-d', projectId: P, phaseId: 'SRCID-phase-c', title: 'Task D', description: null,
          status: 'cancelled', priority: 'low', dueDate: T('2027-04-01T10:00:00Z'), completionNotes: 'Dropped',
          completedAt: null, ...by, createdAt: T('2011-11-11T11:11:50.111Z'),
        },
        {
          id: 'SRCID-task-f', projectId: P, phaseId: 'SRCID-phase-neg', title: 'Triage backlog', description: null,
          status: 'todo', priority: 'low', dueDate: null, completionNotes: null, completedAt: null, ...by,
          createdAt: T('2011-11-11T11:11:59Z'),
        },
        {
          id: 'SRCID-task-g', projectId: P, phaseId: 'SRCID-phase-d', title: 'Ship it', description: null,
          status: 'todo', priority: 'high', dueDate: null, completionNotes: null, completedAt: null, ...by,
          createdAt: T('2011-11-11T11:11:01Z'),
        },
        {
          id: 'SRCID-task-other', projectId: O, phaseId: 'SRCID-phase-other', title: 'CANARY-OTHER-PROJECT-8d0a',
          description: null, status: 'todo', priority: 'low', dueDate: null, completionNotes: null,
          completedAt: null, ...by, createdAt: T('2011-11-11T11:11:11.111Z'),
        },
      ],
    });
    await prisma.memoryEntry.createMany({
      data: [
        {
          id: 'SRCID-mem-a', projectId: P, type: 'operational_note', title: 'Run order', body: null, ...by,
          createdAt: T('2011-11-11T11:11:45Z'),
        },
        {
          id: 'SRCID-mem-b', projectId: P, type: 'handoff', title: 'Handoff note',
          body: 'CANARY-MEMORY-6c3b keep the seed stable', ...by, createdAt: T('2011-11-11T11:11:15Z'),
        },
        {
          id: 'SRCID-mem-other', projectId: O, type: 'learning', title: 'CANARY-OTHER-MEMORY-7b7b', body: null, ...by,
          createdAt: T('2011-11-11T11:11:11.111Z'),
        },
      ],
    });
  }


  // Exports with the fixture's own generator / exportedAt / includes.
  async function exportLike(projectId: string, name: string): Promise<Buffer> {

    const meta = parseDocument(fixture(name));
    const file = await service.exportProject(projectId, meta.includes, {
      generator: meta.generator as Generator,
      exportedAt: new Date(meta.exportedAt),
    });

    return file.bytes;
  }


  // Every row created by an import, keyed by table.
  async function createdRows(projectId: string): Promise<Record<string, Array<Record<string, unknown>>>> {

    return {
      projects: await prisma.project.findMany({ where: { id: projectId } }),
      phases: await prisma.phase.findMany({ where: { projectId } }),
      tasks: await prisma.task.findMany({ where: { projectId } }),
      decisions: await prisma.decision.findMany({ where: { projectId } }),
      memory_entries: await prisma.memoryEntry.findMany({ where: { projectId } }),
      project_grants: await prisma.projectGrant.findMany({ where: { projectId } }),
      activity_events: await prisma.activityEvent.findMany({ where: { projectId } }),
    };
  }


  beforeAll(async () => {

    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    service = new PortableProjectService(prisma, new AuditService(prisma));
    await cleanAll();
    await prisma.user.create({
      data: {
        id: USER_ID, username: USER_ID, displayName: 'Portable DB spec', email: `${USER_ID}@example.invalid`,
        password: 'not-a-login',
      },
    });
    await prisma.team.create({ data: { id: TEAM_ID, name: TEAM_ID, slug: TEAM_ID } });
    await prisma.teamMembership.create({ data: { teamId: TEAM_ID, userId: USER_ID, role: 'admin', status: 'active' } });
  });


  afterEach(async () => {

    await cleanProjects();
  });


  afterAll(async () => {

    await cleanAll();
    await prisma.$disconnect();
  });


  it('export oracle: the seeded source exports exactly export_full and export_minimal', async () => {

    await seedSource();

    for (const name of ['export_full.roadboard.json', 'export_minimal.roadboard.json']) {
      const out = await exportLike(P, name);
      expect(out.toString('utf8')).toBe(fixture(name).toString('utf8'));
      expect(out.equals(fixture(name))).toBe(true);
    }
  });


  it('export preview: counts only', async () => {

    await seedSource();

    expect(await service.exportPreview(P)).toEqual({
      name: 'Portable Demo',
      slug: 'portable-demo',
      counts: { phases: 7, tasks: 7, decisions: 2, memory: 2, completionNotes: 2 },
    });
  });


  it('import → DB: refs, statuses, dates, ownership, canaries, grants', async () => {

    expect(await prisma.project.count({ where: { OR: [{ name: 'Portable Demo' }, { slug: 'portable-demo' }] } })).toBe(0);

    const bytes = fixture('export_full.roadboard.json');
    const doc = parseDocument(bytes);
    const created = await service.importProject(bytes, TEAM_ID, USER);

    expect(created.name).toBe('Portable Demo');
    expect(created.slug).toBe('portable-demo');

    const project = await prisma.project.findUniqueOrThrow({ where: { id: created.id } });
    expect(project.ownerTeamId).toBe(TEAM_ID);
    expect(project.ownerUserId).toBe(USER_ID);
    expect(project.status).toBe(doc.project.status);
    expect(project.description).toBe(doc.project.description);

    const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString().slice(0, 19) + 'Z');
    const decisions = await prisma.decision.findMany({ where: { projectId: created.id }, orderBy: { createdAt: 'asc' } });
    const phases = await prisma.phase.findMany({ where: { projectId: created.id }, orderBy: { createdAt: 'asc' } });
    const tasks = await prisma.task.findMany({ where: { projectId: created.id }, orderBy: { createdAt: 'asc' } });
    const memory = await prisma.memoryEntry.findMany({ where: { projectId: created.id }, orderBy: { createdAt: 'asc' } });

    expect(decisions).toHaveLength(doc.decisions.length);
    expect(phases).toHaveLength(doc.phases.length);
    expect(tasks).toHaveLength(doc.tasks.length);
    expect(memory).toHaveLength(doc.memory.length);

    const decisionIdByRef = new Map(doc.decisions.map((d, i) => [d.ref, decisions[i].id]));
    const phaseIdByRef = new Map(doc.phases.map((p, i) => [p.ref, phases[i].id]));

    doc.decisions.forEach((d, i) => {
      expect(decisions[i]).toMatchObject({
        title: d.title, summary: d.summary, rationale: d.rationale, outcome: d.outcome, status: d.status,
        impactLevel: d.impactLevel,
      });
      expect(iso(decisions[i].resolvedAt)).toBe(d.resolvedAt);
    });
    doc.phases.forEach((p, i) => {
      expect(phases[i]).toMatchObject({ title: p.title, description: p.description, status: p.status, orderIndex: p.orderIndex });
      expect(phases[i].decisionId).toBe(p.decisionRef === null ? null : decisionIdByRef.get(p.decisionRef));
      expect(iso(phases[i].startDate)).toBe(p.startDate);
      expect(iso(phases[i].endDate)).toBe(p.endDate);
    });
    expect(phases.some((p) => p.decisionId !== null)).toBe(true);
    doc.tasks.forEach((t, i) => {
      expect(tasks[i]).toMatchObject({
        title: t.title, description: t.description, status: t.status, priority: t.priority,
        completionNotes: t.completionNotes, assigneeId: null,
      });
      expect(tasks[i].phaseId).toBe(phaseIdByRef.get(t.phaseRef));
      expect(iso(tasks[i].dueDate)).toBe(t.dueDate);
      expect(iso(tasks[i].completedAt)).toBe(t.completedAt);
    });
    doc.memory.forEach((m, i) => {
      expect(memory[i]).toMatchObject({ type: m.type, title: m.title, body: m.body });
    });

    const rows = await createdRows(created.id);
    expect(rows.project_grants).toHaveLength(2);
    expect(rows.tasks.every((t) => t.assigneeId === null)).toBe(true);

    const forbidden = ['SRCID-', 'CANARY-USER', 'CANARY-ASSIGNEE', 'CANARY-OTHER'];
    const content: Record<string, string> = {
      'CANARY-NOTES-4e2d': 'tasks.completionNotes',
      'CANARY-DECISION-1a7f': 'decisions.rationale',
      'CANARY-MEMORY-6c3b': 'memory_entries.body',
    };
    const found: Record<string, string[]> = {};

    for (const [table, list] of Object.entries(rows)) {
      for (const row of list) {
        for (const [column, value] of Object.entries(row)) {
          const text = value instanceof Date ? value.toISOString() : JSON.stringify(value ?? null);

          for (const f of forbidden) {
            expect(text.includes(f), `${f} in ${table}.${column}`).toBe(false);
          }

          for (const c of Object.keys(content)) {
            if (text.includes(c)) {
              (found[c] ??= []).push(`${table}.${column}`);
            }
          }
        }
      }
    }

    for (const [c, where] of Object.entries(content)) {
      expect(found[c], c).toEqual([where]);
    }
  });


  it.each(['export_full.roadboard.json', 'export_minimal.roadboard.json'])('round trip: %s', async (name) => {

    expect(await prisma.project.count({ where: { OR: [{ name: 'Portable Demo' }, { slug: 'portable-demo' }] } })).toBe(0);

    const created = await service.importProject(fixture(name), TEAM_ID, USER);
    const out = await exportLike(created.id, name);

    expect(out.equals(fixture(name))).toBe(true);
  });


  it('twice → two copies; the original is unchanged', async () => {

    const bytes = fixture('export_full.roadboard.json');
    const original = await service.importProject(bytes, TEAM_ID, USER);
    expect(await prisma.project.count({ where: { name: 'Portable Demo' } })).toBe(1);
    const before = await prisma.project.findUniqueOrThrow({ where: { id: original.id } });

    const first = await service.importProject(bytes, TEAM_ID, USER);
    const second = await service.importProject(bytes, TEAM_ID, USER);

    expect([first.name, first.slug]).toEqual(['Portable Demo (copy)', 'portable-demo-copy']);
    expect([second.name, second.slug]).toEqual(['Portable Demo (copy 2)', 'portable-demo-copy-2']);
    expect(new Set([original.id, first.id, second.id]).size).toBe(3);
    expect(await prisma.project.findUniqueOrThrow({ where: { id: original.id } })).toEqual(before);
    expect(await prisma.task.count({ where: { projectId: original.id } })).toBe(7);
  });


  it('import preview proposes the copy name and slug without writing', async () => {

    const bytes = fixture('export_full.roadboard.json');
    await service.importProject(bytes, TEAM_ID, USER);
    const before = await counts();

    expect(await service.importPreview(bytes, TEAM_ID, USER)).toEqual({
      name: 'Portable Demo',
      slug: 'portable-demo',
      proposedName: 'Portable Demo (copy)',
      proposedSlug: 'portable-demo-copy',
      includes: { decisions: true, memory: true, completionNotes: true },
      counts: { phases: 7, tasks: 7, decisions: 2, memory: 2 },
    });
    expect(await counts()).toEqual(before);
  });


  describe('no partial write', () => {

    const shared = invalidCases().filter((c) => c.scope === 'shared');


    it('the TSV has the expected shared rows', () => {

      expect(shared).toHaveLength(31);
    });


    it.each(shared.map((c) => [c.file, c] as const))('%s → 400 with its tuple, no write', async (_file, c) => {

      const before = await counts();
      const error = await rejection(service.importProject(fixture(`invalid_${c.file}.roadboard.json`), TEAM_ID, USER));

      expect(error).toBeInstanceOf(PortableHttpException);
      const http = error as PortableHttpException;
      expect(http.getStatus()).toBe(400);
      const body = http.getResponse() as { error: Record<string, unknown> };
      expect({ entity: body.error.entity, ref: body.error.ref, field: body.error.field, kind: body.error.kind }).toEqual({
        entity: c.entity, ref: c.ref, field: c.field, kind: c.kind,
      });
      expect(await counts()).toEqual(before);
    });


    it('memory_over_local_cap imports (no local cap in RoadBoard): 201 memory rows', async () => {

      const created = await service.importProject(fixture('invalid_memory_over_local_cap.roadboard.json'), TEAM_ID, USER);

      expect(await prisma.memoryEntry.count({ where: { projectId: created.id } })).toBe(201);
    });


    it('order_index_float_literal → 400 Malformed, no write', async () => {

      const before = await counts();
      const error = await rejection(
        service.importProject(fixture('invalid_order_index_float_literal.roadboard.json'), TEAM_ID, USER),
      );

      expect(error).toBeInstanceOf(PortableHttpException);
      expect((error as PortableHttpException).getStatus()).toBe(400);
      expect((error as PortableHttpException).getResponse()).toMatchObject({
        error: { entity: 'document', ref: null, field: null, kind: 'Malformed' },
      });
      expect(await counts()).toEqual(before);
    });


    it('a failure inside the transaction (tx.task.createMany) leaves every count unchanged', async () => {

      const failingTask = {
        createMany: async (): Promise<never> => {
          throw new Error('forced task.createMany failure');
        },
      };
      const withFailingTask = <C extends object>(client: C): C =>
        new Proxy(client, {
          get: (target, prop) => (prop === 'task' ? failingTask : Reflect.get(target, prop)),
        });
      // The stub applies to the transaction client and to the root client alike.
      const stubbed = new Proxy(prisma, {
        get: (target, prop) => {
          if (prop === '$transaction') {
            return (fn: (tx: unknown) => Promise<unknown>, opts?: unknown) =>
              target.$transaction((tx) => fn(withFailingTask(tx)), opts as never);
          }

          return prop === 'task' ? failingTask : Reflect.get(target, prop);
        },
      });
      const failing = new PortableProjectService(stubbed, new AuditService(prisma));
      const before = await counts();

      await expect(failing.importProject(fixture('export_full.roadboard.json'), TEAM_ID, USER)).rejects.toThrow();
      expect(await counts()).toEqual(before);
    });
  });


  it('an audit failure after commit is logged and the import still succeeds', async () => {

    const audit = { recordForUser: async (): Promise<never> => {
      throw new Error('audit down');
    } } as unknown as AuditService;
    const svc = new PortableProjectService(prisma, audit);

    const created = await svc.importProject(fixture('export_minimal.roadboard.json'), TEAM_ID, USER);

    expect(await prisma.project.count({ where: { id: created.id } })).toBe(1);
  });


  it('import requires an active membership of the target team', async () => {

    await prisma.teamMembership.update({
      where: { teamId_userId: { teamId: TEAM_ID, userId: USER_ID } },
      data: { status: 'inactive' },
    });
    const before = await counts();

    try {
      await expect(service.importProject(fixture('export_full.roadboard.json'), TEAM_ID, USER)).rejects.toMatchObject({
        status: 403,
      });
      await expect(service.importPreview(fixture('export_full.roadboard.json'), TEAM_ID, USER)).rejects.toMatchObject({
        status: 403,
      });
      expect(await counts()).toEqual(before);
    } finally {
      await prisma.teamMembership.update({
        where: { teamId_userId: { teamId: TEAM_ID, userId: USER_ID } },
        data: { status: 'active' },
      });
    }
  });
});
