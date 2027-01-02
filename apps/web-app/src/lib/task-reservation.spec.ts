import { afterEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { deleteTaskAction, updateTaskStatusAction } from '@/app/actions';
import { deleteTask, forceReleaseTask, isProjectAdmin, updateTaskStatus } from './api';
import { withToast } from './with-toast';


vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

vi.mock('@/lib/auth', () => ({ getToken: async () => 'session', setToken: vi.fn(), clearToken: vi.fn() }));


const respond = (status: number, body?: unknown) =>
  vi.fn().mockResolvedValue(new Response(body === undefined ? null : JSON.stringify(body), { status }));

const offline = () => vi.fn().mockRejectedValue(new TypeError('fetch failed'));


afterEach(() => {

  vi.unstubAllGlobals();
  vi.clearAllMocks();
});


describe('forceReleaseTask', () => {

  it('sends since unchanged to the force route', async () => {

    const fetchMock = respond(204);
    vi.stubGlobal('fetch', fetchMock);

    await forceReleaseTask('session', 'task-1', '2027-01-01T10:00:00.000Z');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/tasks/task-1/reservation/force');
    expect(init.method).toBe('DELETE');
    expect(init.body).toBe('{"since":"2027-01-01T10:00:00.000Z"}');
  });


  it.each([
    [204, 'freed'],
    [409, 'changed'],
    [403, 'failed'],
    [404, 'failed'],
    [500, 'failed'],
  ])('maps status %i to %s', async (status, expected) => {

    vi.stubGlobal('fetch', respond(status));

    expect(await forceReleaseTask('session', 'task-1', 'since')).toBe(expected);
  });


  it('maps a network error to failed', async () => {

    vi.stubGlobal('fetch', offline());

    expect(await forceReleaseTask('session', 'task-1', 'since')).toBe('failed');
  });
});


describe.each([
  {
    name: 'status change',
    method: 'PATCH',
    change: { status: 'done' },
    send: (since: string | null) => updateTaskStatus('session', 'task-1', 'done', since),
    act: () => updateTaskStatusAction('task-1', 'done', null, 'p1'),
  },
  {
    name: 'delete',
    method: 'DELETE',
    change: {},
    send: (since: string | null) => deleteTask('session', 'task-1', since),
    act: () => deleteTaskAction('task-1', null, 'p1'),
  },
])('$name with the reservation shown on the page', ({ method, change, send, act }) => {

  it.each(['2027-01-01T10:00:00.000Z', null])('sends %s unchanged as JSON', async (reservationSince) => {

    const fetchMock = respond(200, {});
    vi.stubGlobal('fetch', fetchMock);

    await send(reservationSince);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toMatch(/\/tasks\/task-1$/);
    expect(init.method).toBe(method);
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ ...change, reservationSince });
  });


  it.each([[200, false], [409, true]])('status %i refreshes the page, changed: %s', async (status, changed) => {

    vi.stubGlobal('fetch', respond(status, {}));

    expect(await act()).toEqual({ changed });
    expect(revalidatePath).toHaveBeenCalledWith('/projects/p1');
  });


  it.each([
    ['403', respond(403, {})],
    ['404', respond(404, {})],
    ['500', respond(500, {})],
    ['a network error', offline()],
  ])('%s is an error and does not refresh', async (_case, fetchMock) => {

    vi.stubGlobal('fetch', fetchMock);

    expect(await act()).toEqual({ error: expect.any(String) });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});


describe('withToast with a changed result', () => {

  it('shows only changedMsg, as info', async () => {

    const showToast = vi.fn();

    await withToast(async () => ({ changed: true }), showToast, { successMsg: 'Done', errorMsg: 'Error', changedMsg: 'Changed' });

    expect(showToast.mock.calls).toEqual([['Changed', 'info']]);
  });
});


describe('isProjectAdmin', () => {

  it('asks for the project.admin grant of the user', async () => {

    const fetchMock = respond(200, { allowed: true });
    vi.stubGlobal('fetch', fetchMock);

    expect(await isProjectAdmin('session', 'p1', 'u1')).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toContain(
      '/grants/check?projectId=p1&subjectType=user&subjectId=u1&grantType=project.admin',
    );
  });


  it.each([
    ['refused', respond(200, { allowed: false })],
    ['an error status', respond(500, { allowed: true })],
    ['a network error', offline()],
  ])('is false on %s', async (_name, fetchMock) => {

    vi.stubGlobal('fetch', fetchMock);

    expect(await isProjectAdmin('session', 'p1', 'u1')).toBe(false);
  });
});


describe('withToast with a rejected action', () => {

  const rejected = () => Promise.reject(new TypeError('Failed to fetch'));


  it('shows errorMsg and returns it', async () => {

    const showToast = vi.fn();

    expect(await withToast(rejected, showToast, { errorMsg: 'Try again' })).toEqual({ error: 'Try again' });
    expect(showToast).toHaveBeenCalledWith('Try again', 'error');
  });


  it('lets the rejection go on without errorMsg', async () => {

    const showToast = vi.fn();

    await expect(withToast(rejected, showToast)).rejects.toThrow('Failed to fetch');
    expect(showToast).not.toHaveBeenCalled();
  });
});


describe('task ids in the address', () => {

  const IDS = ['T', 'T#2', 'T?x=1', 'T/x', 'T%232'];


  describe.each([
    { name: 'updateTaskStatus', suffix: [], send: (id: string) => updateTaskStatus('session', id, 'done', null) },
    { name: 'deleteTask', suffix: [], send: (id: string) => deleteTask('session', id, null) },
    { name: 'forceReleaseTask', suffix: ['reservation', 'force'], send: (id: string) => forceReleaseTask('session', id, 'since') },
  ])('$name', ({ name, suffix, send }) => {

    it.each(IDS)('sends %s as one path segment', async (id) => {

      const fetchMock = respond(204);
      vi.stubGlobal('fetch', fetchMock);

      await send(id);

      const url = new URL(fetchMock.mock.calls[0]![0]);
      const [empty, root, segment, ...rest] = url.pathname.split('/');

      expect([url.hash, url.search, empty, root]).toEqual(['', '', '', 'tasks']);
      expect(decodeURIComponent(segment!)).toBe(id);
      expect(rest).toEqual(suffix);
    });


    it.each(['.', '..'])('refuses %s', async (id) => {

      const fetchMock = respond(204);
      vi.stubGlobal('fetch', fetchMock);

      if (name === 'forceReleaseTask') {
        expect(await send(id)).toBe('failed');
      } else {
        await expect(send(id)).rejects.toThrow();
      }

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });


  it('releases, changes and deletes only the named task', async () => {

    const initial = { status: 'todo', reserved: true };
    const tasks = new Map([['T', { ...initial }], ['T#2', { ...initial }]]);

    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {

      const match = /^\/tasks\/([^/]+)(\/reservation\/force)?$/.exec(new URL(url).pathname);
      const id = match ? decodeURIComponent(match[1]!) : '';
      const task = tasks.get(id);

      if (!task) {
        return new Response(null, { status: 404 });
      }

      if (match![2] && init.method === 'DELETE') {
        task.reserved = false;
      } else if (init.method === 'DELETE') {
        tasks.delete(id);
      } else if (init.method === 'PATCH') {
        task.status = (JSON.parse(init.body as string) as { status: string }).status;
      }

      return new Response(null, { status: 204 });
    }));

    await forceReleaseTask('session', 'T#2', 'since');

    expect(tasks.get('T#2')).toEqual({ ...initial, reserved: false });
    expect(tasks.get('T')).toEqual(initial);

    await updateTaskStatus('session', 'T#2', 'done', null);

    expect(tasks.get('T#2')).toEqual({ status: 'done', reserved: false });
    expect(tasks.get('T')).toEqual(initial);

    await deleteTask('session', 'T#2', null);

    expect(tasks.has('T#2')).toBe(false);
    expect(tasks.get('T')).toEqual(initial);
  });
});
