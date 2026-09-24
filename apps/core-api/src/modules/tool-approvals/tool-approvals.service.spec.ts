import { ConflictException, GoneException, HttpException, NotFoundException } from '@nestjs/common';
import {
  INPUT_SUMMARY_MAX_LENGTH,
  summarizeToolInput,
  ToolApprovalsService,
} from './tool-approvals.service';


interface Row {
  id: string;
  userId: string;
  agentSlug: string;
  projectId: string | null;
  toolName: string;
  toolInput: unknown;
  inputSummary: string;
  status: string;
  reason: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  decidedByUserId: string | null;
  expiresAt: Date;
}


type Where = Record<string, unknown>;


function matches(row: Row, where: Where): boolean {

  return Object.entries(where).every(([key, cond]) => {
    const value = row[key as keyof Row];

    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as { gt?: Date; lte?: Date };

      if (c.gt) {
        return (value as Date).getTime() > c.gt.getTime();
      }

      if (c.lte) {
        return (value as Date).getTime() <= c.lte.getTime();
      }
    }

    return value === cond;
  });
}


function pick(row: Row, select?: Record<string, boolean>): Partial<Row> {

  if (!select) {
    return { ...row };
  }

  return Object.fromEntries(Object.keys(select).map((k) => [k, row[k as keyof Row]]));
}


function buildService() {

  const rows: Row[] = [];
  let seq = 0;
  const prisma = {
    agentToolApproval: {
      count: vi.fn(async ({ where }: { where: Where }) => rows.filter((r) => matches(r, where)).length),
      create: vi.fn(async ({ data, select }: { data: Partial<Row>; select?: Record<string, boolean> }) => {
        const row: Row = {
          id: `ta${++seq}`,
          agentSlug: '',
          projectId: null,
          reason: null,
          decidedAt: null,
          decidedByUserId: null,
          createdAt: new Date(),
          ...data,
        } as Row;
        rows.push(row);
        return pick(row, select);
      }),
      findFirst: vi.fn(async ({ where, select }: { where: Where; select?: Record<string, boolean> }) => {
        const row = rows.find((r) => matches(r, where));
        return row ? pick(row, select) : null;
      }),
      findMany: vi.fn(async ({ where, select }: { where: Where; select?: Record<string, boolean> }) =>
        rows.filter((r) => matches(r, where)).map((r) => pick(r, select))),
      updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
    },
  };
  const notifications = { create: vi.fn(async () => ({ ok: true })) };
  const service = new ToolApprovalsService(prisma as never, notifications as never);

  return { service, prisma, notifications, rows };
}


const BASE = { toolName: 'Bash', toolInput: { command: 'touch /tmp/x' }, agentSlug: 'dev', timeoutSec: 600 };


describe('ToolApprovalsService', () => {

  it('create stores a pending row and notifies with a masked body', async () => {
    const { service, rows, notifications } = buildService();

    const state = await service.create('u1', {
      ...BASE,
      toolInput: { command: 'deploy --token=FAKE-TOKEN-123', env: { API_KEY: 'abc123' } },
    });

    expect(state.status).toBe('pending');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: 'u1', agentSlug: 'dev', toolName: 'Bash', status: 'pending' });
    expect(rows[0].expiresAt.getTime() - rows[0].createdAt.getTime()).toBeGreaterThanOrEqual(599_000);
    expect(notifications.create).toHaveBeenCalledTimes(1);

    const [userId, slug, title, body, level] = notifications.create.mock.calls[0] as unknown as string[];
    expect([userId, slug, level]).toEqual(['u1', 'dev', 'warn']);
    expect(title).toContain('Bash');
    expect(body).not.toContain('FAKE-TOKEN-123');
    expect(body).not.toContain('abc123');
    expect(body).toContain(rows[0].inputSummary);
  });


  it('rejects the 6th pending request with 429 without creating', async () => {
    const { service, rows } = buildService();

    for (let i = 0; i < 5; i++) {
      await service.create('u1', BASE);
    }

    const err = await service.create('u1', BASE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect(rows).toHaveLength(5);
  });


  it('expired pending rows do not count toward the cap', async () => {
    const { service, rows } = buildService();

    for (let i = 0; i < 5; i++) {
      await service.create('u1', BASE);
    }

    rows.forEach((r) => { r.expiresAt = new Date(Date.now() - 1000); });

    await expect(service.create('u1', BASE)).resolves.toMatchObject({ status: 'pending' });
  });


  it('approve records the decision', async () => {
    const { service, rows } = buildService();
    const { id } = await service.create('u1', BASE);

    const state = await service.decide('u1', id, { decision: 'approve' });

    expect(state.status).toBe('approved');
    expect(state.decidedAt).toBeInstanceOf(Date);
    expect(rows[0].decidedByUserId).toBe('u1');
  });


  it('deny records the decision and reason', async () => {
    const { service } = buildService();
    const { id } = await service.create('u1', BASE);

    const state = await service.decide('u1', id, { decision: 'deny', reason: 'not now' });

    expect(state).toMatchObject({ status: 'denied', reason: 'not now' });
  });


  it('second decision → 409', async () => {
    const { service } = buildService();
    const { id } = await service.create('u1', BASE);
    await service.decide('u1', id, { decision: 'approve' });

    await expect(service.decide('u1', id, { decision: 'deny' })).rejects.toBeInstanceOf(ConflictException);
  });


  it('decision after expiry → 410', async () => {
    const { service, rows } = buildService();
    const { id } = await service.create('u1', BASE);
    rows[0].expiresAt = new Date(Date.now() - 1000);

    await expect(service.decide('u1', id, { decision: 'approve' })).rejects.toBeInstanceOf(GoneException);
    expect(rows[0].status).toBe('expired');
  });


  it('GET reports and persists lazy expiry', async () => {
    const { service, rows } = buildService();
    const { id } = await service.create('u1', BASE);
    rows[0].expiresAt = new Date(Date.now() - 1000);

    const state = await service.getState('u1', id);

    expect(state.status).toBe('expired');
    expect(rows[0].status).toBe('expired');
  });


  it('non-owner gets 404 on GET, list and decision', async () => {
    const { service } = buildService();
    const { id } = await service.create('u1', BASE);

    await expect(service.getState('u2', id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.decide('u2', id, { decision: 'approve' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.list('u2', 'pending')).resolves.toEqual([]);
  });


  it('list and GET never expose toolInput', async () => {
    const { service } = buildService();
    const { id } = await service.create('u1', { ...BASE, toolInput: { command: 'echo SECRET-PAYLOAD' } });

    const list = await service.list('u1', 'pending');
    const state = await service.getState('u1', id);

    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(
      ['agentSlug', 'createdAt', 'expiresAt', 'id', 'inputSummary', 'status', 'toolName'],
    );
    expect(Object.keys(state).sort()).toEqual(['decidedAt', 'expiresAt', 'id', 'reason', 'status']);
    expect(JSON.stringify(list)).not.toContain('toolInput');
    expect(JSON.stringify(state)).not.toContain('SECRET-PAYLOAD');
  });
});


describe('summarizeToolInput', () => {

  it('masks values under sensitive keys recursively', () => {
    const out = summarizeToolInput({ env: { API_KEY: 'abc123' } });

    expect(out).not.toContain('abc123');
    expect(out).toContain('***');
  });


  it('masks sensitive keys of every kind', () => {
    const input = {
      token: 'v1', secret: 'v2', password: 'v3', passwd: 'v4', 'api-key': 'v5', apikey: 'v6',
      headers: { Authorization: 'Basic v7', Cookie: 'v8' }, credentials: ['v9'],
    };
    const out = summarizeToolInput(input);

    for (const v of ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9']) {
      expect(out).not.toContain(`"${v}`);
    }
  });


  it('masks a Bearer token inside an Authorization header in a command', () => {
    const out = summarizeToolInput({ command: "curl -H 'Authorization: Bearer xyz' https://example.test" });

    expect(out).not.toContain('xyz');
  });


  it.each([
    ['key=value token', 'run --token=abcdef'],
    ['key: value secret', 'secret: abcdef'],
    ['password', 'PASSWORD=abcdef'],
    ['passwd', 'passwd=abcdef'],
    ['api_key', 'api_key=abcdef'],
    ['authorization', 'authorization=abcdef'],
    ['Bearer', 'Bearer abcdef'],
    ['sk-', 'sk-abcdef0123456789'],
    ['ghp_', 'ghp_abcdef0123456789ABCDEF'],
    ['github_pat_', 'github_pat_abcdef_0123'],
    ['xoxb-', 'xoxb-abcdef-0123'],
    ['xoxp-', 'xoxp-abcdef-0123'],
  ])('masks value pattern: %s', (_label, secretish) => {
    const out = summarizeToolInput({ command: `echo ${secretish} done` });

    expect(out).not.toContain('abcdef');
    expect(out).toContain('done');
  });


  it('truncates to at most 300 chars', () => {
    const out = summarizeToolInput({ command: 'x'.repeat(5000) });

    expect(out.length).toBeLessThanOrEqual(INPUT_SUMMARY_MAX_LENGTH);
  });


  it('keeps harmless input readable', () => {
    expect(summarizeToolInput({ command: 'ls -la' })).toBe('{"command":"ls -la"}');
  });
});
