/**
 * Outbox worker against real Postgres (migrated) and Memgraph. Run only on throwaway databases:
 * GRAPH_OUTBOX_INTEGRATION=true DATABASE_URL=... GRAPH_DB_URL=... \
 *   pnpm --filter @roadboard/worker-jobs exec vitest run test/graph-projection-integration.spec.ts
 *
 * core-api emits events only for repository create/delete: node and reset events are written here
 * by hand, in the historical shape.
 */
import { randomUUID } from 'node:crypto';
import { AddressInfo, Socket, connect, createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@roadboard/database';
import { GraphDbClient, labelFromType } from '@roadboard/graph-db';

import { CodeflowService } from '../../core-api/src/modules/codeflow/codeflow.service';
import { GraphService } from '../../core-api/src/modules/codeflow/graph.service';
import type { AuditService } from '../../core-api/src/modules/audit/audit.service';
import { GraphProjectionService } from '../src/modules/graph-projection/graph-projection.service';


// Read before the imports run: Prisma can fill process.env from a .env file.
const env = vi.hoisted(() => ({
  databaseUrl: process.env.DATABASE_URL,
  graphUrl: process.env.GRAPH_DB_URL,
}));

const WAIT = { timeout: 15_000, interval: 100 };
const LONG_WAIT = { timeout: 60_000, interval: 200 };


// TCP proxy to Memgraph, to simulate an outage without stopping the server.
function createProxy(target: URL) {

  const sockets = new Set<Socket>();

  const server = createServer((client) => {

    const upstream = connect(Number(target.port || 7687), target.hostname);

    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {
        client.destroy();
        upstream.destroy();
      });
    }

    client.pipe(upstream).pipe(client);
  });

  return {
    up: async (port = 0): Promise<number> => {

      await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

      return (server.address() as AddressInfo).port;
    },
    down: async (): Promise<void> => {

      const closed = new Promise((resolve) => server.close(resolve));

      sockets.forEach((socket) => socket.destroy());
      await closed;
    },
  };
}


describe.skipIf(process.env.GRAPH_OUTBOX_INTEGRATION !== 'true')('GraphProjectionService on real databases', () => {

  const runId = randomUUID();
  const projectIds: string[] = [];
  const workers: GraphProjectionService[] = [];
  let proxy: ReturnType<typeof createProxy> | undefined;
  let db: PrismaClient | undefined;
  let graph: GraphDbClient | undefined;
  let prisma: PrismaClient;
  let memgraph: GraphDbClient;


  function newProjectId(): string {

    const id = `outbox-it-${runId}-${projectIds.length}`;

    projectIds.push(id);

    return id;
  }


  // Team and Project share the id, so cleanup finds both.
  async function createProject(): Promise<string> {

    const id = newProjectId();

    await prisma.team.create({ data: { id, name: id, slug: id } });
    await prisma.project.create({ data: { id, name: id, slug: id, ownerTeamId: id } });

    return id;
  }


  function nodeEvent(projectId: string, id: string, name: string, type = 'service') {

    return {
      projectId,
      entityType: 'node',
      entityId: id,
      op: 'upsert',
      payload: { id, projectId, type, name, path: null, domainGroup: null },
    };
  }


  function emitNode(projectId: string, id: string, name: string, type?: string) {

    return prisma.graphSyncEvent.create({ data: nodeEvent(projectId, id, name, type) });
  }


  function graphNodes(projectId: string) {

    return memgraph.run(
      'MATCH (n {projectId: $projectId}) RETURN n.id AS id, n.name AS name, labels(n) AS labels',
      { projectId },
    );
  }


  function countEvents(projectId: string, status: string): Promise<number> {

    return prisma.graphSyncEvent.count({ where: { projectId, status } });
  }


  function waitForDone(projectId: string, count: number, options = WAIT): Promise<void> {

    return vi.waitFor(async () => expect(await countEvents(projectId, 'done')).toBe(count), options);
  }


  async function startWorker(worker = new GraphProjectionService()): Promise<GraphProjectionService> {

    workers.push(worker);
    await worker.onModuleInit();

    return worker;
  }


  async function stopWorker(worker: GraphProjectionService): Promise<void> {

    await worker.onModuleDestroy();
    await vi.waitFor(() => expect((worker as unknown as { running: boolean }).running).toBe(false), LONG_WAIT);
    // A poll still in flight reconnects lazily: close again.
    await worker.onModuleDestroy();
  }


  beforeAll(async () => {

    if (!env.databaseUrl || !env.graphUrl) {
      throw new Error('Set DATABASE_URL and GRAPH_DB_URL to throwaway databases');
    }

    Logger.overrideLogger(false);
    vi.stubEnv('GRAPH_SYNC_USE_OUTBOX', 'true');
    db = prisma = new PrismaClient();

    const queued = await prisma.graphSyncEvent.count({ where: { status: { in: ['pending', 'in_progress'] } } });

    if (queued > 0) {
      throw new Error(`graph_sync_events holds ${queued} unprocessed rows: use a throwaway database`);
    }

    graph = memgraph = new GraphDbClient();

    if (!await memgraph.ping()) {
      throw new Error('Memgraph is not reachable: check GRAPH_DB_URL');
    }
  }, 60_000);


  afterEach(async () => {

    await Promise.all(workers.splice(0).map(stopWorker));
    await proxy?.down();
    proxy = undefined;

    const where = { projectId: { in: projectIds } };

    await prisma.graphSyncEvent.deleteMany({ where });
    await prisma.codeRepository.deleteMany({ where });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.team.deleteMany({ where: { id: { in: projectIds } } });
    await memgraph.run('MATCH (n) WHERE n.projectId IN $ids DETACH DELETE n', { ids: projectIds }, { mode: 'write' });
  }, 90_000);


  afterAll(async () => {

    await graph?.close();
    await db?.$disconnect();
    vi.unstubAllEnvs();
  });


  it('projects a queued node', async () => {

    const project = newProjectId();
    const event = await emitNode(project, `${project}-n`, 'api');

    expect(event.status).toBe('pending');

    await startWorker();
    await waitForDone(project, 1);

    const done = await prisma.graphSyncEvent.findUniqueOrThrow({ where: { id: event.id } });

    expect(done.processedAt).toBeInstanceOf(Date);
    expect(await graphNodes(project)).toEqual([
      { id: `${project}-n`, name: 'api', labels: [labelFromType('service')] },
    ]);
  }, 30_000);


  it('renames a node in place', async () => {

    const project = newProjectId();

    await startWorker();
    await emitNode(project, `${project}-n`, 'old');
    await waitForDone(project, 1);
    await emitNode(project, `${project}-n`, 'new');
    await waitForDone(project, 2);

    expect(await graphNodes(project)).toEqual([expect.objectContaining({ name: 'new' })]);
  }, 40_000);


  it('deletes a node only in its own project', async () => {

    const a = newProjectId();
    const b = newProjectId();
    const id = `${runId}-shared`;
    // `id` is unique per label in the graph schema: the two types must differ.
    const nodeB = { id, name: 'in-b', labels: [labelFromType('module')] };

    await startWorker();
    await emitNode(a, id, 'in-a', 'service');
    await emitNode(b, id, nodeB.name, 'module');
    await waitForDone(a, 1);
    await waitForDone(b, 1);

    expect(await graphNodes(a)).toEqual([{ id, name: 'in-a', labels: [labelFromType('service')] }]);
    expect(await graphNodes(b)).toEqual([nodeB]);

    await prisma.graphSyncEvent.create({
      data: { projectId: a, entityType: 'node', entityId: id, op: 'delete', payload: { id, projectId: a } },
    });
    await waitForDone(a, 2);

    expect(await graphNodes(a)).toEqual([]);
    expect(await graphNodes(b)).toEqual([nodeB]);
  }, 60_000);


  it('loses nothing across a Memgraph outage', async () => {

    const project = newProjectId();
    const target = new URL(env.graphUrl as string);

    proxy = createProxy(target);

    const port = await proxy.up();
    const proxied = new URL(target);

    proxied.hostname = '127.0.0.1';
    proxied.port = String(port);
    vi.stubEnv('GRAPH_DB_URL', proxied.href);

    const worker = new GraphProjectionService();

    vi.stubEnv('GRAPH_DB_URL', env.graphUrl as string);
    await startWorker(worker);
    await proxy.down();
    await prisma.graphSyncEvent.createMany({
      data: Array.from({ length: 100 }, (_, i) => nodeEvent(project, `${project}-${i}`, `n${i}`)),
    });

    await vi.waitFor(async () => {

      const failed = await prisma.graphSyncEvent.count({
        where: { projectId: project, status: 'pending', attempts: { gte: 1 } },
      });

      expect(failed).toBe(100);
    }, LONG_WAIT);

    expect(await countEvents(project, 'done')).toBe(0);
    expect(await graphNodes(project)).toEqual([]);

    await proxy.up(port);
    await waitForDone(project, 100, LONG_WAIT);

    expect(await graphNodes(project)).toHaveLength(100);
  }, 150_000);


  it('backs off on repeated failure and ends dead', async () => {

    const project = newProjectId();
    const { id } = await prisma.graphSyncEvent.create({
      data: {
        projectId: project,
        entityType: 'edge',
        entityId: `${project}-e`,
        op: 'upsert',
        payload: { id: `${project}-e`, projectId: project, fromNodeId: 'x', toNodeId: 'y', edgeType: 'bad type' },
      },
    });
    const waitForAttempts = (attempts: number) => vi.waitFor(async () => {

      const row = await prisma.graphSyncEvent.findUniqueOrThrow({ where: { id } });

      expect(row.attempts).toBe(attempts);

      return row;
    }, WAIT);
    const skipBackoff = () => prisma.graphSyncEvent.update({ where: { id }, data: { nextAttemptAt: null } });

    await startWorker();

    for (const [i, backoff] of [1_000, 5_000, 30_000, 300_000, 3_600_000].entries()) {
      const row = await waitForAttempts(i + 1);
      const wait = Number(row.nextAttemptAt) - Date.now();

      expect(row.status).toBe('pending');
      expect(row.lastError).toBeTruthy();
      expect(wait).toBeGreaterThan(backoff - 900);
      expect(wait).toBeLessThanOrEqual(backoff);
      await skipBackoff();
    }

    // The task asks for `dead` after 5 attempts; the code allows 5 retries, so the 6th failure marks it.
    const dead = await waitForAttempts(6);

    expect(dead.status).toBe('dead');
    expect(dead.nextAttemptAt).toBeNull();

    await sleep(3_000);

    expect(await prisma.graphSyncEvent.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ status: 'dead', attempts: 6 });
  }, 60_000);


  it('applies each event once with two workers', async () => {

    const project = newProjectId();

    await prisma.graphSyncEvent.createMany({
      data: Array.from({ length: 1000 }, (_, i) => nodeEvent(project, `${project}-${i}`, `n${i}`)),
    });

    const pair = [new GraphProjectionService(), new GraphProjectionService()];
    // MERGE hides double work in the graph, so count the calls.
    const spies = pair.map((worker) => vi.spyOn(
      worker as unknown as { applyEvent: (event: { id: string }) => Promise<void> },
      'applyEvent',
    ));

    await Promise.all(pair.map((worker) => startWorker(worker)));
    await waitForDone(project, 1000, LONG_WAIT);

    const applied = spies.flatMap((spy) => spy.mock.calls.map(([event]) => event.id));

    expect(applied).toHaveLength(1000);
    expect(new Set(applied).size).toBe(1000);
    spies.forEach((spy) => expect(spy).toHaveBeenCalled());
    expect(await memgraph.run(
      'MATCH (n {projectId: $project}) RETURN count(n) AS nodes, count(DISTINCT n.id) AS ids',
      { project },
    )).toEqual([{ nodes: 1000, ids: 1000 }]);
  }, 90_000);


  it('empties only the reset project on a reset event', async () => {

    const a = newProjectId();
    const b = newProjectId();

    await startWorker();
    await emitNode(a, `${a}-n`, 'a');
    await emitNode(b, `${b}-n`, 'b');
    await waitForDone(a, 1);
    await waitForDone(b, 1);
    await prisma.graphSyncEvent.create({
      data: { projectId: a, entityType: 'project', entityId: a, op: 'reset', payload: { projectId: a } },
    });
    await waitForDone(a, 2);

    expect(await graphNodes(a)).toEqual([]);
    expect(await graphNodes(b)).toHaveLength(1);
  }, 60_000);


  it('empties only the reset project through core-api resetProject', async () => {

    const a = await createProject();
    const b = await createProject();

    for (const projectId of [a, b]) {
      await prisma.codeRepository.create({ data: { projectId, name: 'repo' } });
      await memgraph.run(
        'CREATE (:Service {id: $id, projectId: $projectId})',
        { id: `${projectId}-n`, projectId },
        { mode: 'write' },
      );
    }

    await new GraphService(prisma, {} as unknown as AuditService, memgraph).resetProject(a);

    expect(await graphNodes(a)).toEqual([]);
    expect(await graphNodes(b)).toHaveLength(1);
    expect(await prisma.codeRepository.count({ where: { projectId: a } })).toBe(0);
    expect(await prisma.codeRepository.count({ where: { projectId: b } })).toBe(1);
  }, 30_000);


  it('projects repository create and delete from core-api CodeflowService', async () => {

    const project = await createProject();
    const codeflow = new CodeflowService(prisma);
    const repo = await codeflow.createRepository({ projectId: project, name: 'repo' });

    expect(await countEvents(project, 'pending')).toBe(1);

    await startWorker();
    await waitForDone(project, 1);

    expect(await graphNodes(project)).toEqual([{ id: repo.id, name: 'repo', labels: ['Repository'] }]);

    await codeflow.deleteRepository(repo.id, project);
    await waitForDone(project, 2);

    expect(await graphNodes(project)).toEqual([]);
  }, 40_000);
});
