import { vi, describe, it, expect, afterEach } from 'vitest';
import type { Request } from 'express';
import { handleToolCall, getToolsForProfile, toolCallContextFromHeaders } from './main.js';
import { CoreApiClient } from './clients/core-api.client.js';


const FULL_TOOLS = new Set(getToolsForProfile('full').map((t) => t.name));

const LABEL = 'agent@server';

const RESERVED_MESSAGE = 'Task t1 is reserved by other@server (token other-token) until 2027-01-02T10:00:00.000Z.';

const RESERVATION = { agentLabel: 'other@server', tokenName: 'other-token', user: null, since: 'a', until: 'b' };

const WRITES: Array<[string, Record<string, unknown>, string]> = [
  ['claim_task', { taskId: 't1', agentLabel: LABEL }, 'claimTask'],
  ['release_task', { taskId: 't1', agentLabel: LABEL }, 'releaseTask'],
  ['update_task', { taskId: 't1', title: 'x' }, 'updateTask'],
  ['update_task_status', { taskId: 't1', status: 'done' }, 'updateTaskStatus'],
  ['delete_task', { taskId: 't1' }, 'deleteTask'],
];


function stubFetch(status: number, body?: unknown) {

  const fetchMock = vi.fn(async () => new Response(
    body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body),
    { status },
  ));
  vi.stubGlobal('fetch', fetchMock);

  return fetchMock;
}


function call(name: string, args: Record<string, unknown>, scopes = ['task.write'], context?: { agentSlug: string; projectId: null }) {

  return handleToolCall(new CoreApiClient('tok'), name, args, scopes, undefined, FULL_TOOLS, context);
}


function sent(fetchMock: ReturnType<typeof stubFetch>) {

  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];

  return { url, method: init.method, body: init.body, headers: init.headers as Record<string, string> };
}


afterEach(() => {
  vi.unstubAllGlobals();
});


describe('claim_task and release_task', () => {

  it('claim_task posts the label and returns the core-api answer', async () => {

    const answer = { taskId: 't1', alreadyOwned: false, reservation: RESERVATION };
    const fetchMock = stubFetch(200, answer);

    const result = await call('claim_task', { taskId: 't1', agentLabel: LABEL });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual(answer);
    expect(sent(fetchMock).url.endsWith('/tasks/t1/reservation')).toBe(true);
    expect(sent(fetchMock).method).toBe('POST');
    expect(sent(fetchMock).body).toBe('{"agentLabel":"agent@server"}');
  });

  it('release_task deletes with a JSON body and returns ok', async () => {

    const fetchMock = stubFetch(204);

    const result = await call('release_task', { taskId: 't1', agentLabel: LABEL });

    expect(JSON.parse(result.content[0].text)).toEqual({ ok: true, taskId: 't1' });
    expect(sent(fetchMock).url.endsWith('/tasks/t1/reservation')).toBe(true);
    expect(sent(fetchMock).method).toBe('DELETE');
    expect(sent(fetchMock).body).toBe('{"agentLabel":"agent@server"}');
    expect(sent(fetchMock).headers['Content-Type']).toBe('application/json');
  });

  it('delete_task declares no content type, having no body', async () => {

    const fetchMock = stubFetch(204);

    await call('delete_task', { taskId: 't1' });

    expect(sent(fetchMock).headers).toEqual({ Authorization: 'Bearer tok' });
  });

  it.each(['claim_task', 'release_task'])('%s needs task.write or project.admin', async (name) => {

    const fetchMock = stubFetch(204);
    const args = { taskId: 't1', agentLabel: LABEL };

    const denied = await call(name, args, ['project.read', 'project.write']);

    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toBe(`Insufficient scope: tool '${name}' requires 'task.write'`);
    expect(fetchMock).not.toHaveBeenCalled();

    await call(name, args, ['project.admin']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(['claim_task', 'release_task'])('%s refuses a missing, blank or non-string agentLabel', async (name) => {

    const fetchMock = stubFetch(204);

    for (const agentLabel of [undefined, '', '   ', 42]) {

      const result = await call(name, { taskId: 't1', agentLabel }, ['task.write'], { agentSlug: 'slug', projectId: null });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(`${name} requires agentLabel`);
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['claim_task', 'release_task'])('%s ignores the x-agent-slug header', async (name) => {

    const context = toolCallContextFromHeaders({ headers: { 'x-agent-slug': 'slug' } } as unknown as Request);
    const fetchMock = stubFetch(204);

    await call(name, { taskId: 't1', agentLabel: LABEL }, ['task.write'], { agentSlug: context.agentSlug, projectId: null });

    expect(sent(fetchMock).body).toBe('{"agentLabel":"agent@server"}');
    expect(JSON.stringify(sent(fetchMock))).not.toContain('slug');
  });
});


describe('reservation errors', () => {

  it.each(WRITES)('%s returns the TASK_RESERVED message', async (name, args) => {

    stubFetch(409, { error: 'TASK_RESERVED', message: RESERVED_MESSAGE, details: RESERVATION });

    const result = await call(name, args);

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(RESERVED_MESSAGE);
  });

  it.each(['TASK_NOT_RESERVED', 'TASK_CLOSED'])('returns the %s message', async (error) => {

    stubFetch(409, { error, message: 'why' });

    const result = await call('release_task', { taskId: 't1', agentLabel: LABEL });

    expect(result.content[0].text).toBe('why');
  });

  it.each(WRITES)('%s keeps the usual text for any other failure', async (name, args, operation) => {

    const failures: Array<[number, unknown]> = [
      [400, { error: 'TASK_RESERVED', message: 'no' }],
      [409, { error: 'Conflict', message: 'no' }],
      [409, { error: 'TASK_RESERVED' }],
      [409, 'not json'],
      [409, 'null'],
    ];

    for (const [status, body] of failures) {

      stubFetch(status, body);

      const result = await call(name, args);

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(`core-api ${operation} failed: ${status}`);
    }
  });
});


describe('reservation on reads', () => {

  const TASK = { id: 't1', title: 'Reserved', status: 'todo', reservation: RESERVATION };

  it.each([{}, { compact: true }, { fields: ['id', 'reservation'] }])('list_active_tasks %o shows it', async (options) => {

    stubFetch(200, [TASK]);

    const result = await call('list_active_tasks', { projectId: 'p1', ...options }, ['project.read']);

    expect(JSON.stringify(JSON.parse(result.content[0].text))).toContain(JSON.stringify(RESERVATION));
  });

  it.each([true, false])('prepare_project_summary with compact:%s shows it', async (compact) => {

    const client = {
      getProject: async () => ({ id: 'p1' }),
      listMemory: async () => [],
      countMemory: async () => 0,
      countTasks: async () => 1,
      listTasks: async () => ({ items: [TASK], nextCursor: null }),
    } as unknown as CoreApiClient;

    const result = await handleToolCall(client, 'prepare_project_summary', { projectId: 'p1', compact }, ['project.read'], undefined, FULL_TOOLS);

    expect(JSON.parse(result.content[0].text).open_tasks[0].reservation).toEqual(RESERVATION);
  });

  it('get_project_changelog leaves the key absent on dashboard rows', async () => {

    const client = {
      getProject: async () => ({ id: 'p1' }),
      getDashboard: async () => ({ urgentTasks: [{ id: 't1', title: 'Urgent', status: 'todo' }] }),
      listPhasesPage: async () => [],
      listDecisions: async () => [],
      listMemory: async () => [],
      countMemory: async () => 0,
      getAuditEvents: async () => ({ events: [], total: 0 }),
    } as unknown as CoreApiClient;

    const result = await handleToolCall(client, 'get_project_changelog', { projectId: 'p1' }, ['project.read'], undefined, FULL_TOOLS);
    const urgent = JSON.parse(result.content[0].text).urgent_tasks;

    expect(urgent).toHaveLength(1);
    expect(urgent[0]).not.toHaveProperty('reservation');
  });
});


describe('task ids in the address', () => {

  const IDS = ['T', 'T#2', 'T?x=1', 'T/x', 'T%232'];


  function expectSegment(url: string, id: string, suffix: string[]) {

    const parsed = new URL(url);
    const [empty, root, segment, ...rest] = parsed.pathname.split('/');

    expect([parsed.hash, parsed.search, empty, root]).toEqual(['', '', '', 'tasks']);
    expect(decodeURIComponent(segment!)).toBe(id);
    expect(rest).toEqual(suffix);
  }


  describe.each(WRITES)('%s', (name, args) => {

    const suffix = name === 'claim_task' || name === 'release_task' ? ['reservation'] : [];


    it.each(IDS)('sends %s as one path segment', async (id) => {

      const fetchMock = stubFetch(200, {});

      await call(name, { ...args, taskId: id });

      expectSegment(sent(fetchMock).url, id, suffix);
    });


    it.each(['.', '..'])('refuses %s', async (id) => {

      const fetchMock = stubFetch(200, {});

      const result = await call(name, { ...args, taskId: id });

      expect(result.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });


  it.each(IDS)('getTask sends %s as one path segment', async (id) => {

    const fetchMock = stubFetch(200, {});

    await new CoreApiClient('tok').getTask(id);

    expectSegment((fetchMock.mock.calls[0] as unknown as [string])[0], id, []);
  });


  it.each(['.', '..'])('getTask refuses %s', async (id) => {

    const fetchMock = stubFetch(200, {});

    await expect(new CoreApiClient('tok').getTask(id)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });


  it('changes and deletes only the named task', async () => {

    const initial = { status: 'todo', reserved: true };
    const tasks = new Map([['T', { ...initial }], ['T#2', { ...initial }]]);

    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {

      const match = /^\/tasks\/([^/]+)$/.exec(new URL(url).pathname);
      const id = match ? decodeURIComponent(match[1]!) : '';
      const task = tasks.get(id);

      if (!task) {
        return new Response(null, { status: 404 });
      }

      if (init.method === 'PATCH') {
        task.status = (JSON.parse(init.body as string) as { status: string }).status;
      }

      if (init.method === 'DELETE') {
        tasks.delete(id);
      }

      return new Response('{}', { status: 200 });
    }));

    await call('update_task_status', { taskId: 'T#2', status: 'done' });

    expect(tasks.get('T#2')).toEqual({ ...initial, status: 'done' });
    expect(tasks.get('T')).toEqual(initial);

    await call('delete_task', { taskId: 'T#2' });

    expect(tasks.has('T#2')).toBe(false);
    expect(tasks.get('T')).toEqual(initial);
  });
});
