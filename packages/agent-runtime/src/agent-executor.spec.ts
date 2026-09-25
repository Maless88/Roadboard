import { Agent } from 'undici';

import { AgentExecutor, type AgentExecConfig } from './agent-executor';


const CLI_AGENT: AgentExecConfig = {
  runtime: 'cli',
  provider: 'claude-code',
  model: 'sonnet',
  source: 'chat',
};


function textResponse(text: string): Response {

  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {

      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });

  return new Response(body, { status: 200 });
}


async function collect(stream: AsyncIterable<string>): Promise<string> {

  let out = '';

  for await (const chunk of stream) {
    out += chunk;
  }

  return out;
}


describe('AgentExecutor.streamCli dispatcher', () => {

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });


  it('passes an undici Agent with headers/body timeouts = (TOOL_APPROVAL_TIMEOUT_SEC + 120) s', async () => {

    vi.stubEnv('TOOL_APPROVAL_TIMEOUT_SEC', '600');
    const fetchMock = vi.fn(async () => textResponse('hello world, a reply long enough'));
    vi.stubGlobal('fetch', fetchMock);

    const out = await collect(new AgentExecutor().stream(CLI_AGENT, [{ role: 'user', content: 'hi' }]));

    expect(out).toBe('hello world, a reply long enough');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as { dispatcher?: unknown };
    expect(init.dispatcher).toBeInstanceOf(Agent);
    const options = Object.getOwnPropertySymbols(init.dispatcher as object)
      .map((s) => (init.dispatcher as Record<symbol, unknown>)[s])
      .find((v): v is { headersTimeout: number; bodyTimeout: number } => !!v && typeof v === 'object' && 'bodyTimeout' in v);
    expect(options?.headersTimeout).toBe(720_000);
    expect(options?.bodyTimeout).toBe(720_000);
  });


  it('follows a non-default TOOL_APPROVAL_TIMEOUT_SEC and falls back to 600 on invalid values', async () => {

    const fetchMock = vi.fn(async () => textResponse('ok reply text that is long enough'));
    vi.stubGlobal('fetch', fetchMock);

    const timeoutOf = (dispatcher: unknown): number | undefined => Object.getOwnPropertySymbols(dispatcher as object)
      .map((s) => (dispatcher as Record<symbol, unknown>)[s])
      .find((v): v is { bodyTimeout: number } => !!v && typeof v === 'object' && 'bodyTimeout' in v)?.bodyTimeout;

    vi.stubEnv('TOOL_APPROVAL_TIMEOUT_SEC', '400');
    await collect(new AgentExecutor().stream(CLI_AGENT, [{ role: 'user', content: 'hi' }]));
    vi.stubEnv('TOOL_APPROVAL_TIMEOUT_SEC', 'nope');
    await collect(new AgentExecutor().stream(CLI_AGENT, [{ role: 'user', content: 'hi' }]));

    const calls = fetchMock.mock.calls as unknown[][];
    expect(timeoutOf((calls[0][1] as { dispatcher: unknown }).dispatcher)).toBe(520_000);
    expect(timeoutOf((calls[1][1] as { dispatcher: unknown }).dispatcher)).toBe(720_000);
  });
});
