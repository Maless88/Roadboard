import { vi, describe, it, expect, beforeEach } from 'vitest';
import { handleToolCall } from './main.js';
import type { CoreApiClient } from './clients/core-api.client.js';


const ALL_SCOPES = ['project.read'];

const PROJECT = {
  id: 'proj-1',
  name: 'Roadboard',
  slug: 'roadboard',
  description: 'Multi-project execution platform',
  status: 'active',
  homeUrl: 'https://example.test/roadboard',
  ownerTeamId: 'team-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const TASK = {
  id: 'task-1',
  title: 'Compact prepare_task_context',
  status: 'in_progress',
  phaseId: 'phase-1',
  priority: 'high',
};

const SIBLING_TASK = {
  id: 'task-2',
  title: 'Sibling task',
  status: 'todo',
  priority: 'medium',
  phaseId: 'phase-1',
  assigneeId: null,
  dueDate: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const LONG_BODY = 'x'.repeat(600);

// Memory entry present in BOTH the "recent" page and the type-filtered "related" set —
// exercises the dedup-by-id union path.
const OVERLAPPING_MEMORY = {
  id: 'mem-overlap',
  type: 'architecture',
  title: 'Overlapping memory entry',
  body: LONG_BODY,
  createdAt: '2026-01-05T00:00:00.000Z',
  updatedAt: '2026-01-05T00:00:00.000Z',
};

const OTHER_RELATED_MEMORY = {
  id: 'mem-related-only',
  type: 'decision',
  title: 'Related-only memory entry',
  body: 'Short body',
  createdAt: '2026-01-04T00:00:00.000Z',
  updatedAt: '2026-01-04T00:00:00.000Z',
};

const RECENT_ONLY_MEMORY = {
  id: 'mem-recent-only',
  type: 'next',
  title: 'Recent-only memory entry (not a relevant type)',
  body: 'Recent body',
  createdAt: '2026-01-03T00:00:00.000Z',
  updatedAt: '2026-01-03T00:00:00.000Z',
};

// listMemory returns the last 10 entries; recent_memory = first 5, related_memory = filtered by type.
// Order here matters: OVERLAPPING_MEMORY and OTHER_RELATED_MEMORY must land in the first 5 (recent)
// AND match a relevant type (related), while RECENT_ONLY_MEMORY is recent-only (irrelevant type).
const MEMORY_PAGE = {
  items: [OVERLAPPING_MEMORY, OTHER_RELATED_MEMORY, RECENT_ONLY_MEMORY],
  nextCursor: null,
};

const DECISION_LINKED = {
  id: 'dec-1',
  title: 'Use compact payloads',
  status: 'accepted',
};

const ARCHITECTURE_LINK_NODE = {
  id: 'link-1',
  nodeId: 'node-1',
  entityType: 'task',
  entityId: 'task-1',
  linkType: 'touches',
  note: 'Touches the task-context handler',
  createdAt: '2026-01-02T00:00:00.000Z',
};

const ARCHITECTURE_LINK_DECISION = {
  id: 'link-2',
  nodeId: 'node-2',
  entityType: 'decision',
  entityId: 'dec-1',
  linkType: 'informs',
  note: 'Decision informs this node',
  createdAt: '2026-01-02T00:00:00.000Z',
};

const ARCHITECTURE_NODE = { id: 'node-1', label: 'mcp-service', kind: 'service' };


function makeClient(overrides: Partial<CoreApiClient> = {}): CoreApiClient {

  return {
    getProject: vi.fn().mockResolvedValue(PROJECT),
    getTask: vi.fn().mockResolvedValue(TASK),
    listTasks: vi.fn().mockResolvedValue({ items: [SIBLING_TASK], nextCursor: null }),
    listMemory: vi.fn().mockResolvedValue(MEMORY_PAGE),
    listDecisions: vi.fn().mockResolvedValue({ items: [DECISION_LINKED], nextCursor: null }),
    listEntityArchitectureLinks: vi.fn().mockResolvedValue({
      links: [ARCHITECTURE_LINK_NODE, ARCHITECTURE_LINK_DECISION],
      nodes: [ARCHITECTURE_NODE],
    }),
    ...overrides,
  } as unknown as CoreApiClient;
}


describe('prepare_task_context — compact payload', () => {

  let client: CoreApiClient;

  beforeEach(() => {
    client = makeClient();
  });

  it('defaults to compact:true and returns the compact shape', async () => {

    const result = await handleToolCall(
      client,
      'prepare_task_context',
      { projectId: 'proj-1', taskId: 'task-1' },
      ALL_SCOPES,
    );

    expect(result.isError).toBeUndefined();

    const payload = JSON.parse(result.content[0].text) as Record<string, unknown>;

    expect(payload.recent_memory).toBeUndefined();
    expect(payload.related_memory).toBeUndefined();
    expect(payload.project).toEqual({
      id: PROJECT.id,
      name: PROJECT.name,
      slug: PROJECT.slug,
      description: PROJECT.description,
      status: PROJECT.status,
      homeUrl: PROJECT.homeUrl,
    });
    expect(payload.related_tasks).toEqual([
      { id: SIBLING_TASK.id, title: SIBLING_TASK.title, status: SIBLING_TASK.status },
    ]);

    const links = payload.architecture_links as Array<Record<string, unknown>>;

    expect(links).toEqual([
      { nodeId: 'node-1', linkType: 'touches', note: ARCHITECTURE_LINK_NODE.note },
      { nodeId: 'node-2', linkType: 'informs', note: ARCHITECTURE_LINK_DECISION.note },
    ]);

    // Unchanged fields.
    expect(payload.task).toEqual(TASK);
    expect(payload.architecture_nodes).toEqual([ARCHITECTURE_NODE]);
    expect(payload.linked_decisions).toEqual([DECISION_LINKED]);
    expect(payload.task_phase_id).toBe('phase-1');
    expect(payload.truncation).toEqual({ related_tasks: false, memory: false, decisions: false });
  });

  it('deduplicates the memory union by id (related-first) and truncates long bodies', async () => {

    const result = await handleToolCall(
      client,
      'prepare_task_context',
      { projectId: 'proj-1', taskId: 'task-1' },
      ALL_SCOPES,
    );

    const payload = JSON.parse(result.content[0].text) as Record<string, unknown>;
    const memory = payload.memory as Array<Record<string, unknown>>;

    const ids = memory.map((m) => m.id);

    expect(ids).toEqual([...new Set(ids)]);
    expect(ids).toContain(OVERLAPPING_MEMORY.id);
    expect(ids.filter((id) => id === OVERLAPPING_MEMORY.id)).toHaveLength(1);

    const overlap = memory.find((m) => m.id === OVERLAPPING_MEMORY.id) as Record<string, unknown>;

    expect(overlap.body).toHaveLength(501);
    expect((overlap.body as string).endsWith('…')).toBe(true);
    expect(Object.keys(overlap).sort()).toEqual(['body', 'id', 'title', 'type']);
  });

  it('computes linked_decisions from the full (uncompacted) links before compaction', async () => {

    const result = await handleToolCall(
      client,
      'prepare_task_context',
      { projectId: 'proj-1', taskId: 'task-1' },
      ALL_SCOPES,
    );

    const payload = JSON.parse(result.content[0].text) as Record<string, unknown>;

    expect(payload.linked_decisions).toEqual([DECISION_LINKED]);
  });

  it('returns the byte-identical legacy shape when compact:false', async () => {

    const result = await handleToolCall(
      client,
      'prepare_task_context',
      { projectId: 'proj-1', taskId: 'task-1', compact: false },
      ALL_SCOPES,
    );

    const payload = JSON.parse(result.content[0].text) as Record<string, unknown>;

    expect(payload.memory).toBeUndefined();
    expect(payload.project).toEqual(PROJECT);
    expect(payload.recent_memory).toEqual([OVERLAPPING_MEMORY, OTHER_RELATED_MEMORY, RECENT_ONLY_MEMORY].slice(0, 5));
    expect(payload.related_memory).toEqual([OVERLAPPING_MEMORY, OTHER_RELATED_MEMORY]);
    expect(payload.architecture_links).toEqual([ARCHITECTURE_LINK_NODE, ARCHITECTURE_LINK_DECISION]);
    expect(payload.related_tasks).toEqual([
      {
        id: SIBLING_TASK.id,
        title: SIBLING_TASK.title,
        status: SIBLING_TASK.status,
        priority: SIBLING_TASK.priority,
        phaseId: SIBLING_TASK.phaseId,
        assigneeId: SIBLING_TASK.assigneeId,
        dueDate: SIBLING_TASK.dueDate,
        createdAt: SIBLING_TASK.createdAt,
        updatedAt: SIBLING_TASK.updatedAt,
      },
    ]);
  });

  it.each([true, false])('shows reservation on the task and related tasks with compact:%s', async (compact) => {

    const reservation = { agentLabel: 'agent@server', tokenName: 'my-token', user: null, since: 'a', until: 'b' };
    const reserved = makeClient({
      getTask: vi.fn().mockResolvedValue({ ...TASK, reservation }),
      listTasks: vi.fn().mockResolvedValue({ items: [{ ...SIBLING_TASK, reservation: null }], nextCursor: null }),
    });

    const result = await handleToolCall(
      reserved,
      'prepare_task_context',
      { projectId: 'proj-1', taskId: 'task-1', compact },
      ALL_SCOPES,
    );
    const payload = JSON.parse(result.content[0].text) as {
      task: Record<string, unknown>;
      related_tasks: Array<Record<string, unknown>>;
    };

    expect(payload.task.reservation).toEqual(reservation);
    expect(payload.related_tasks[0].reservation).toBeNull();
  });

  it('measures payload size: compact is smaller than legacy on the same fixture', async () => {

    const compactResult = await handleToolCall(
      client,
      'prepare_task_context',
      { projectId: 'proj-1', taskId: 'task-1' },
      ALL_SCOPES,
    );
    const legacyResult = await handleToolCall(
      client,
      'prepare_task_context',
      { projectId: 'proj-1', taskId: 'task-1', compact: false },
      ALL_SCOPES,
    );

    const compactBytes = Buffer.byteLength(compactResult.content[0].text, 'utf8');
    const legacyBytes = Buffer.byteLength(legacyResult.content[0].text, 'utf8');

    // eslint-disable-next-line no-console
    console.log(`prepare_task_context payload bytes — compact: ${compactBytes}, legacy: ${legacyBytes}`);

    expect(compactBytes).toBeLessThan(legacyBytes);
  });
});
