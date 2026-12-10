import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@roadboard/database';
import { parseDocument, type Includes } from '@roadboard/portable-project';

import type { AuthUser } from '../src/common/auth-user';
import { AuditService } from '../src/modules/audit/audit.service';
import { PortableProjectService } from '../src/modules/projects/portable/portable-project.service';


// RoadBoard side of the cross-install exchange, driven by scripts/portable-exchange.sh.
// Active only when PORTABLE_EXCHANGE_DIR is set; then PORTABLE_TEST_DATABASE_URL and
// PORTABLE_EXCHANGE_TAG are mandatory (a missing one fails the run, it never skips).
const EXCHANGE_DIR = process.env.PORTABLE_EXCHANGE_DIR;
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const TAG = process.env.PORTABLE_EXCHANGE_TAG;

const CANARY_CB = 'CANARY-CB-XCH';
const CANARY_RB = 'CANARY-RB-XCH';
const EXPORTED_AT = new Date('2026-12-09T10:00:00Z');
const SUFFIX = '.roadboard.json';
// TAB, U+0001, U+001F, U+007F, U+2028 and a non-BMP character; never U+0000.
const SPECIAL = 'tab\there \u0001one \u001fus \u007fdel  ls \u{1F3AF}target';

const USER_ID = `rb-xch-user-${TAG ?? 'x'}`;
const TEAM_ID = `rb-xch-team-${TAG ?? 'x'}`;
const PID = `rb-xch-proj-${TAG ?? 'x'}`;

const USER: AuthUser = {
  userId: USER_ID,
  username: USER_ID,
  displayName: 'Exchange spec',
  sessionId: '',
  expiresAt: '',
  source: 'web',
};

const T = (v: string): Date => new Date(v);


describe.skipIf(!EXCHANGE_DIR)('portable exchange (RoadBoard side)', () => {

  let prisma: PrismaClient;
  let service: PortableProjectService;


  async function cleanProjects(): Promise<void> {

    const projects = await prisma.project.findMany({
      where: {
        OR: [
          { ownerTeamId: TEAM_ID },
          { id: PID },
          { slug: { startsWith: `cb-origin-${TAG}` } },
          { slug: { startsWith: `rb-origin-${TAG}` } },
        ],
      },
      select: { id: true },
    });
    const ids = projects.map((p) => p.id);

    // Tasks first: tasks.phase_id is ON DELETE SET NULL on a NOT NULL column.
    await prisma.task.deleteMany({ where: { projectId: { in: ids } } });
    await prisma.phase.deleteMany({ where: { projectId: { in: ids } } });
    await prisma.project.deleteMany({ where: { id: { in: ids } } }); // grants, decisions, memory cascade
    await prisma.activityEvent.deleteMany({
      where: { OR: [{ actorUserId: USER_ID }, { actorId: USER_ID }, { projectId: { in: ids } }] },
    });
  }


  async function cleanAll(): Promise<void> {

    await cleanProjects();
    await prisma.projectGrant.deleteMany({
      where: { OR: [{ subjectId: { in: [USER_ID, TEAM_ID] } }, { grantedByUserId: USER_ID }] },
    });
    await prisma.teamMembership.deleteMany({ where: { OR: [{ userId: USER_ID }, { teamId: TEAM_ID }] } });
    await prisma.team.deleteMany({ where: { id: TEAM_ID } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
  }


  beforeAll(async () => {

    if (!DB_URL) {
      throw new Error('PORTABLE_TEST_DATABASE_URL must be set when PORTABLE_EXCHANGE_DIR is set');
    }

    if (!TAG || !/^[a-z0-9]+$/.test(TAG)) {
      throw new Error('PORTABLE_EXCHANGE_TAG must be set (lowercase letters and digits)');
    }

    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    service = new PortableProjectService(prisma, new AuditService(prisma));
    await cleanAll();
    await prisma.user.create({
      data: {
        id: USER_ID, username: USER_ID, displayName: 'Exchange spec', email: `${USER_ID}@example.invalid`,
        password: 'not-a-login',
      },
    });
    await prisma.team.create({ data: { id: TEAM_ID, name: TEAM_ID, slug: TEAM_ID } });
    await prisma.teamMembership.create({ data: { teamId: TEAM_ID, userId: USER_ID, role: 'admin', status: 'active' } });
  });


  afterAll(async () => {

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }
  });


  it('rb_write', async () => {

    const dir = EXCHANGE_DIR as string;
    const by = { createdByUserId: USER_ID, updatedByUserId: USER_ID };
    const longTitle = 'R'.repeat(190) + '\u{1F3AF}'.repeat(10);
    expect([...longTitle].length).toBe(200);

    await prisma.project.create({
      data: {
        id: PID, slug: `rb-origin-${TAG}`, name: `RB origin ${TAG}`,
        description: `RoadBoard origin ${SPECIAL}\nsecond line`, status: 'paused',
        ownerTeamId: TEAM_ID, ownerUserId: USER_ID, createdAt: T('2020-01-01T00:00:00Z'),
      },
    });
    await prisma.decision.createMany({
      data: [
        {
          id: `${PID}-d1`, projectId: PID, title: 'RB keep postgres', summary: `Summary ${SPECIAL}`,
          rationale: `${CANARY_RB} because it scales`, outcome: 'Kept', status: 'accepted', impactLevel: 'medium',
          resolvedAt: T('2027-05-06T07:08:09Z'), ...by, createdAt: T('2020-01-01T00:00:10Z'),
        },
        {
          id: `${PID}-d2`, projectId: PID, title: 'RB drop redis', summary: 'Too heavy', rationale: null,
          outcome: 'Dropped', status: 'rejected', impactLevel: 'high', resolvedAt: null, ...by,
          createdAt: T('2020-01-01T00:00:20Z'),
        },
      ],
    });
    await prisma.phase.createMany({
      data: [
        {
          id: `${PID}-p1`, projectId: PID, decisionId: null, title: 'RB Icebox', description: null,
          status: 'planned', orderIndex: -3, startDate: null, endDate: null, ...by,
          createdAt: T('2020-01-01T00:00:01Z'),
        },
        {
          id: `${PID}-p2`, projectId: PID, decisionId: `${PID}-d2`, title: 'RB Core',
          description: `Core ${SPECIAL}`, status: 'in_progress', orderIndex: 2,
          startDate: T('2027-02-01T00:00:00Z'), endDate: T('2027-03-15T12:30:45Z'), ...by,
          createdAt: T('2020-01-01T00:00:02Z'),
        },
        {
          id: `${PID}-p3`, projectId: PID, decisionId: null, title: longTitle, description: null,
          status: 'completed', orderIndex: 5, startDate: null, endDate: T('2027-08-01T00:00:00Z'), ...by,
          createdAt: T('2020-01-01T00:00:03Z'),
        },
        {
          id: `${PID}-p4`, projectId: PID, decisionId: `${PID}-d1`, title: 'RB Stuck', description: null,
          status: 'blocked', orderIndex: 8, startDate: null, endDate: null, ...by,
          createdAt: T('2020-01-01T00:00:04Z'),
        },
      ],
    });
    await prisma.task.createMany({
      data: [
        {
          id: `${PID}-t1`, projectId: PID, phaseId: `${PID}-p1`, title: 'RB sort inbox', description: null,
          status: 'todo', priority: 'medium', dueDate: null, completionNotes: null, completedAt: null, ...by,
          createdAt: T('2020-01-01T00:01:01Z'),
        },
        {
          id: `${PID}-t2`, projectId: PID, phaseId: `${PID}-p2`, title: 'RB build api',
          description: `Task ${SPECIAL}`, status: 'in_progress', priority: 'critical',
          dueDate: T('2027-03-01T22:00:00Z'), completionNotes: null, completedAt: null, ...by,
          createdAt: T('2020-01-01T00:01:02Z'),
        },
        {
          id: `${PID}-t3`, projectId: PID, phaseId: `${PID}-p2`, title: 'RB ship api', description: null,
          status: 'done', priority: 'high', dueDate: null, completionNotes: 'Released',
          completedAt: T('2027-03-02T10:11:12.9Z'), ...by, createdAt: T('2020-01-01T00:01:03Z'),
        },
        {
          id: `${PID}-t4`, projectId: PID, phaseId: `${PID}-p3`, title: 'RB wait for audit',
          description: 'Pending', status: 'blocked', priority: 'low', dueDate: null, completionNotes: null,
          completedAt: null, ...by, createdAt: T('2020-01-01T00:01:04Z'),
        },
        {
          id: `${PID}-t5`, projectId: PID, phaseId: `${PID}-p3`, title: 'RB scrapped plan', description: null,
          status: 'cancelled', priority: 'medium', dueDate: null, completionNotes: 'Out of budget',
          completedAt: null, ...by, createdAt: T('2020-01-01T00:01:05Z'),
        },
        {
          id: `${PID}-t6`, projectId: PID, phaseId: `${PID}-p4`, title: 'RB unblock', description: null,
          status: 'todo', priority: 'critical', dueDate: T('2027-09-09T09:09:09Z'), completionNotes: null,
          completedAt: null, ...by, createdAt: T('2020-01-01T00:01:06Z'),
        },
      ],
    });
    await prisma.memoryEntry.createMany({
      data: [
        {
          id: `${PID}-m1`, projectId: PID, type: 'architecture', title: 'RB layout',
          body: `Body ${SPECIAL}`, ...by, createdAt: T('2020-01-01T00:02:01Z'),
        },
        {
          id: `${PID}-m2`, projectId: PID, type: 'open_question', title: 'RB question', body: null, ...by,
          createdAt: T('2020-01-01T00:02:02Z'),
        },
      ],
    });

    const file = await service.exportProject(
      PID,
      { decisions: true, memory: true, completionNotes: true },
      { exportedAt: EXPORTED_AT },
    );
    const text = Buffer.from(file.bytes).toString('utf8');
    expect(text).toContain(CANARY_RB);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `rb-origin${SUFFIX}`), file.bytes);
  });


  it('rb_read', async () => {

    const dir = EXCHANGE_DIR as string;
    const names = readFileSync(join(dir, 'to-roadboard.txt'), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    expect(names.length).toBeGreaterThan(0);

    for (const name of names) {

      const base = basename(name);
      expect(base.endsWith(SUFFIX)).toBe(true);
      const stem = base.slice(0, -SUFFIX.length);
      const canary = base.startsWith('rb-origin') ? CANARY_RB : base.startsWith('cb-origin') ? CANARY_CB : '';
      expect(canary, `origin of ${name}`).not.toBe('');

      const bytes = readFileSync(join(dir, name));
      const doc = parseDocument(bytes);
      const imported = await service.importProject(bytes, TEAM_ID, USER);

      const project = await prisma.project.findUniqueOrThrow({ where: { id: imported.id } });
      expect(project.ownerTeamId).toBe(TEAM_ID);
      expect(project.name, `${name}: copy suffix`).toBe(doc.project.name);
      expect(project.slug, `${name}: copy suffix`).toBe(doc.project.slug);

      const phases = await prisma.phase.findMany({ where: { projectId: imported.id } });
      const tasks = await prisma.task.findMany({ where: { projectId: imported.id } });
      const decisions = await prisma.decision.findMany({ where: { projectId: imported.id } });
      const memory = await prisma.memoryEntry.findMany({ where: { projectId: imported.id } });
      expect(phases).toHaveLength(doc.phases.length);
      expect(tasks).toHaveLength(doc.tasks.length);
      expect(decisions).toHaveLength(doc.decisions.length);
      expect(memory).toHaveLength(doc.memory.length);

      // task -> phase links and statuses match the file (titles are unique within each file).
      for (const t of doc.tasks) {
        const row = tasks.find((r) => r.title === t.title);
        expect(row, `${name}: task ${t.title}`).toBeDefined();
        expect(row?.status).toBe(t.status);
        expect(row?.assigneeId).toBeNull();
        const phaseTitle = doc.phases.find((p) => p.ref === t.phaseRef)?.title;
        expect(phases.find((p) => p.id === row?.phaseId)?.title, `${name}: phase of ${t.title}`).toBe(phaseTitle);
      }

      // phase -> decision links match the file.
      let linked = 0;
      for (const p of doc.phases) {
        const row = phases.find((r) => r.title === p.title && r.orderIndex === p.orderIndex);
        expect(row, `${name}: phase ${p.title}`).toBeDefined();
        const want = p.decisionRef === null ? null : (doc.decisions.find((d) => d.ref === p.decisionRef)?.title ?? null);
        const got = row?.decisionId == null ? null : (decisions.find((d) => d.id === row.decisionId)?.title ?? null);
        expect(got, `${name}: decision of ${p.title}`).toBe(want);
        linked += want === null ? 0 : 1;
      }
      expect(linked, `${name}: phase->decision links to check`).toBeGreaterThan(0);

      // The origin canary is stored in decisions.rationale and nowhere else.
      const hits: string[] = [];
      for (const [model, rows] of Object.entries({ project: [project], phase: phases, task: tasks, decision: decisions, memory })) {
        for (const row of rows as Array<Record<string, unknown>>) {
          for (const [field, value] of Object.entries(row)) {
            if (typeof value === 'string' && value.includes(canary)) {
              hits.push(`${model}.${field}`);
            }
          }
        }
      }
      expect(hits, `${name}: canary ${canary} placement`).toEqual(['decision.rationale']);

      const includes: Includes = doc.includes;
      const out = await service.exportProject(imported.id, includes, { exportedAt: new Date(doc.exportedAt) });
      writeFileSync(join(dir, `${stem}.rb-reexport${SUFFIX}`), out.bytes);

      // Leave nothing behind: the next file (or the next step) must not meet a `(copy)` clash.
      await cleanProjects();
    }
  });
});
