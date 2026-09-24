import { vi, describe, it, expect } from 'vitest';
import type { CoreApiClient, ToolApprovalState } from './clients/core-api.client.js';
import { handleToolCall, toolCallContextFromHeaders } from './main.js';
import { requestToolApproval } from './tool-approval.js';


const ARGS = { tool_name: 'Bash', input: { command: 'touch /tmp/x', description: 'x' }, tool_use_id: 'toolu_1' };


function state(status: ToolApprovalState['status'], reason: string | null = null): ToolApprovalState {

  return { id: 'ta1', status, reason, decidedAt: null, expiresAt: '2026-01-01T00:00:00.000Z' };
}


function makeClient(overrides: Partial<Record<keyof CoreApiClient, unknown>> = {}): CoreApiClient {

  return {
    createToolApproval: vi.fn().mockResolvedValue({ id: 'ta1' }),
    getToolApproval: vi.fn().mockResolvedValue(state('pending')),
    ...overrides,
  } as unknown as CoreApiClient;
}


function fakeClock() {

  let t = 0;
  return {
    now: () => t,
    sleep: vi.fn(async (ms: number) => { t += ms; }),
  };
}


function decision(result: { content: { text: string }[] }): Record<string, unknown> {

  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}


describe('approve_tool_permission', () => {

  it('approved → allow with the original input', async () => {
    const client = makeClient({
      getToolApproval: vi.fn()
        .mockResolvedValueOnce(state('pending'))
        .mockResolvedValueOnce(state('approved')),
    });
    const clock = fakeClock();

    const result = await requestToolApproval(client, ARGS, { agentSlug: 'dev', projectId: 'p1' }, { ...clock, timeoutSec: 60 });

    expect(decision(result)).toEqual({ behavior: 'allow', updatedInput: ARGS.input });
    expect(client.createToolApproval).toHaveBeenCalledWith({
      toolName: 'Bash', toolInput: ARGS.input, agentSlug: 'dev', projectId: 'p1', timeoutSec: 60,
    });
    expect(clock.sleep).toHaveBeenCalledWith(2000);
  });


  it('denied → deny with the reason', async () => {
    const client = makeClient({ getToolApproval: vi.fn().mockResolvedValue(state('denied', 'not now')) });

    const result = await requestToolApproval(client, ARGS, undefined, { ...fakeClock(), timeoutSec: 60 });

    expect(decision(result)).toEqual({ behavior: 'deny', message: 'Denied by the user: not now.' });
  });


  it('timeout → deny with "Do not retry"', async () => {
    const client = makeClient();
    const clock = fakeClock();

    const result = await requestToolApproval(client, ARGS, undefined, { ...clock, timeoutSec: 10 });

    expect(decision(result)).toEqual({
      behavior: 'deny',
      message: 'No human approved within 10 s. Do not retry this action.',
    });
    expect(client.getToolApproval).toHaveBeenCalledTimes(5);
  });


  it('expired on the server → deny with "Do not retry"', async () => {
    const client = makeClient({ getToolApproval: vi.fn().mockResolvedValue(state('expired')) });

    const result = await requestToolApproval(client, ARGS, undefined, { ...fakeClock(), timeoutSec: 30 });

    expect(decision(result).message).toContain('Do not retry');
  });


  it('429 → deny without polling', async () => {
    const client = makeClient({ createToolApproval: vi.fn().mockResolvedValue({ rateLimited: true }) });

    const result = await requestToolApproval(client, ARGS, undefined, { ...fakeClock(), timeoutSec: 30 });

    expect(decision(result)).toEqual({ behavior: 'deny', message: 'Too many pending approvals. Do not retry.' });
    expect(client.getToolApproval).not.toHaveBeenCalled();
  });


  it('client error → deny (fail closed)', async () => {
    const onCreate = makeClient({ createToolApproval: vi.fn().mockRejectedValue(new Error('boom')) });
    const onPoll = makeClient({ getToolApproval: vi.fn().mockRejectedValue(new Error('boom')) });

    for (const client of [onCreate, onPoll]) {
      const result = await requestToolApproval(client, ARGS, undefined, { ...fakeClock(), timeoutSec: 30 });
      expect(decision(result).behavior).toBe('deny');
    }
  });


  it('malformed arguments → deny without creating', async () => {
    const client = makeClient();

    const result = await requestToolApproval(client, { tool_name: 'Bash' }, undefined, { ...fakeClock(), timeoutSec: 30 });

    expect(decision(result).behavior).toBe('deny');
    expect(client.createToolApproval).not.toHaveBeenCalled();
  });


  it('is reachable with project.read only and routed through handleToolCall', async () => {
    const client = makeClient({ getToolApproval: vi.fn().mockResolvedValue(state('denied')) });

    const result = await handleToolCall(client, 'approve_tool_permission', ARGS, ['project.read']);

    expect(result.isError).toBeUndefined();
    expect(decision(result).behavior).toBe('deny');
  }, 10_000);


  it('reads untrusted labels from request headers', () => {
    const ctx = toolCallContextFromHeaders({ headers: { 'x-agent-slug': ' dev ', 'x-project-id': 'p1' } } as never);
    const empty = toolCallContextFromHeaders({ headers: {} } as never);

    expect(ctx).toEqual({ agentSlug: 'dev', projectId: 'p1' });
    expect(empty).toEqual({ agentSlug: '', projectId: null });
  });
});
