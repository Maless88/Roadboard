import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// Credentials for the live-stack integration run come from the environment —
// never hardcode real passwords in specs.
const TEST_USERNAME = process.env.RB_TEST_USERNAME ?? 'admin';
const TEST_PASSWORD = process.env.RB_TEST_PASSWORD ?? '';



const AUTH_URL = 'http://localhost:3002';
const CORE_URL = 'http://localhost:3001';


interface LoginResponse {
  token: string;
  userId: string;
}


interface TeamOrProject {
  id: string;
  slug: string;
  name: string;
}


interface Repository {
  id: string;
  name: string;
}


interface ArchitectureNode {
  id: string;
  projectId: string;
  type: string;
  name: string;
  path: string | null;
  isManual: boolean;
}


interface ArchitectureEdge {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  edgeType: string;
  isManual: boolean;
}


interface ArchitectureLink {
  id: string;
  nodeId: string;
  entityType: string;
  entityId: string;
  linkType: string;
}


interface GraphResponse {
  snapshotId: string | null;
  nodes: Array<{
    id: string;
    type: string;
    name: string;
    path: string | null;
    openTaskCount: number;
    decisionCount: number;
    annotationCount: number;
  }>;
  edges: Array<{
    id: string;
    fromNodeId: string;
    toNodeId: string;
    edgeType: string;
  }>;
}


interface NodeDetail extends ArchitectureNode {
  annotations: unknown[];
  links: ArchitectureLink[];
}


interface ImpactResponse {
  triggerNode: { id: string; name: string };
  direct: Array<{ id: string; name: string }>;
  indirect: Array<{ id: string; name: string }>;
  remote: Array<{ id: string; name: string }>;
}


function authHeaders(token: string): Record<string, string> {

  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}


async function login(username: string, password: string): Promise<LoginResponse> {

  const res = await fetch(`${AUTH_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });

  if (!res.ok) throw new Error(`login failed: ${res.status}`);

  return res.json() as Promise<LoginResponse>;
}


describe('CodeFlow Graph Integration', () => {

  let token: string;
  let teamId: string;
  let projectId: string;
  let repositoryId: string;
  let appNodeId: string;
  let packageNodeId: string;
  let edgeId: string;
  let linkId: string;

  beforeAll(async () => {
    const loginRes = await login(TEST_USERNAME, TEST_PASSWORD);
    token = loginRes.token;

    const teamsRes = await fetch(`${AUTH_URL}/teams`, { headers: authHeaders(token) });
    const teams = await teamsRes.json() as TeamOrProject[];
    const team = teams[0];

    if (!team) throw new Error('no team available for test fixture');

    teamId = team.id;

    const projectRes = await fetch(`${CORE_URL}/projects`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        name: `CF Integration Test ${Date.now()}`,
        slug: `cf-int-${Date.now()}`,
        description: 'Temporary project for CodeFlow integration tests',
        ownerTeamId: team.id,
      }),
    });

    if (!projectRes.ok) throw new Error(`create project failed: ${projectRes.status}`);

    const project = await projectRes.json() as TeamOrProject;
    projectId = project.id;
  });


  afterAll(async () => {

    if (projectId && token) {
      await fetch(`${CORE_URL}/projects/${projectId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => undefined);
    }
  });


  it('returns an empty graph before any repository/node is created', async () => {
    const res = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/graph`, {
      headers: authHeaders(token),
    });

    expect(res.status).toBe(200);

    const graph = await res.json() as GraphResponse;
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
    expect(graph.snapshotId).toBeNull();
  });


  it('creates a CodeRepository for the project', async () => {
    const res = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/repositories`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        projectId,
        name: 'test-repo',
        provider: 'manual',
      }),
    });

    expect(res.status).toBe(201);

    const repo = await res.json() as Repository;
    expect(repo.id).toBeDefined();
    expect(repo.name).toBe('test-repo');
    repositoryId = repo.id;
  });


  it('creates an app node and a package node', async () => {
    const appRes = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/graph/nodes`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        repositoryId,
        type: 'app',
        name: 'test-app',
        path: 'apps/test-app',
        isManual: true,
      }),
    });

    expect(appRes.status).toBe(201);
    const appNode = await appRes.json() as ArchitectureNode;
    expect(appNode.type).toBe('app');
    expect(appNode.isManual).toBe(true);
    appNodeId = appNode.id;

    const pkgRes = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/graph/nodes`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        repositoryId,
        type: 'package',
        name: 'test-pkg',
        path: 'packages/test-pkg',
        isManual: true,
      }),
    });

    expect(pkgRes.status).toBe(201);
    const pkgNode = await pkgRes.json() as ArchitectureNode;
    packageNodeId = pkgNode.id;
  });


  it('creates a depends_on edge: app -> package', async () => {
    const res = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/graph/edges`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        fromNodeId: appNodeId,
        toNodeId: packageNodeId,
        edgeType: 'depends_on',
        isManual: true,
      }),
    });

    expect(res.status).toBe(201);
    const edge = await res.json() as ArchitectureEdge;
    expect(edge.fromNodeId).toBe(appNodeId);
    expect(edge.toNodeId).toBe(packageNodeId);
    expect(edge.edgeType).toBe('depends_on');
    edgeId = edge.id;
  });


  it('GET /codeflow/graph returns the two nodes and one edge', async () => {
    const res = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/graph`, {
      headers: authHeaders(token),
    });

    expect(res.status).toBe(200);
    const graph = await res.json() as GraphResponse;
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toHaveLength(1);

    const nodeIds = graph.nodes.map((n) => n.id).sort();
    expect(nodeIds).toEqual([appNodeId, packageNodeId].sort());

    const edge = graph.edges[0];
    expect(edge.fromNodeId).toBe(appNodeId);
    expect(edge.toNodeId).toBe(packageNodeId);
  });


  it('GET a single node returns annotations and links arrays', async () => {
    const res = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${appNodeId}`,
      { headers: authHeaders(token) },
    );

    expect(res.status).toBe(200);
    const node = await res.json() as NodeDetail;
    expect(node.id).toBe(appNodeId);
    expect(Array.isArray(node.annotations)).toBe(true);
    expect(Array.isArray(node.links)).toBe(true);
  });


  it('creates and lists a link from node to a dummy decision CUID', async () => {
    const fakeDecisionId = 'c'.padEnd(25, 'a');

    const createRes = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${appNodeId}/links`,
      {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          entityType: 'decision',
          entityId: fakeDecisionId,
          linkType: 'implements',
          note: 'test link',
        }),
      },
    );

    expect(createRes.status).toBe(201);
    const link = await createRes.json() as ArchitectureLink;
    expect(link.entityType).toBe('decision');
    expect(link.linkType).toBe('implements');
    linkId = link.id;

    const listRes = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${appNodeId}/links`,
      { headers: authHeaders(token) },
    );

    expect(listRes.status).toBe(200);
    const links = await listRes.json() as ArchitectureLink[];
    expect(links.length).toBeGreaterThanOrEqual(1);
    expect(links.some((l) => l.id === linkId)).toBe(true);
  });


  it('GET impact(packageNode) classifies the app as a direct dependant', async () => {
    const res = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${packageNodeId}/impact`,
      { headers: authHeaders(token) },
    );

    expect(res.status).toBe(200);
    const impact = await res.json() as ImpactResponse;
    expect(impact.triggerNode.id).toBe(packageNodeId);
    expect(impact.direct.map((n) => n.id)).toEqual([appNodeId]);
    expect(impact.indirect).toEqual([]);
    expect(impact.remote).toEqual([]);
  });


  it('rejects node creation with invalid type enum', async () => {
    const res = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/graph/nodes`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        repositoryId,
        type: 'not-a-valid-type',
        name: 'nope',
        isManual: true,
      }),
    });

    expect(res.status).toBe(400);
  });


  it('PATCH updates a node', async () => {
    const res = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${appNodeId}`,
      {
        method: 'PATCH',
        headers: authHeaders(token),
        body: JSON.stringify({ name: 'test-app-renamed' }),
      },
    );

    expect(res.status).toBe(200);
    const node = await res.json() as ArchitectureNode;
    expect(node.id).toBe(appNodeId);
    expect(node.name).toBe('test-app-renamed');
  });


  it('POST creates an annotation on a node', async () => {
    const res = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${appNodeId}/annotations`,
      {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ content: 'test annotation' }),
      },
    );

    expect(res.status).toBe(201);
    const annotation = await res.json() as { nodeId: string; content: string };
    expect(annotation.nodeId).toBe(appNodeId);
    expect(annotation.content).toBe('test annotation');
  });


  it('GET, PATCH and /scans answer for a repository of the project', async () => {
    const url = `${CORE_URL}/projects/${projectId}/codeflow/repositories/${repositoryId}`;

    const getRes = await fetch(url, { headers: authHeaders(token) });
    expect(getRes.status).toBe(200);
    expect((await getRes.json() as Repository).id).toBe(repositoryId);

    const patchRes = await fetch(url, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ name: 'test-repo-renamed' }),
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json() as Repository).name).toBe('test-repo-renamed');

    const scansRes = await fetch(`${url}/scans`, { headers: authHeaders(token) });
    expect(scansRes.status).toBe(200);
    expect(await scansRes.json()).toEqual([]);
  });


  describe('elements of the first project through the URL of a second project', () => {

    let secondProjectId: string;
    let secondNodeId: string;

    beforeAll(async () => {
      const projectRes = await fetch(`${CORE_URL}/projects`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          name: `CF Integration Test Second ${Date.now()}`,
          slug: `cf-int-second-${Date.now()}`,
          ownerTeamId: teamId,
        }),
      });

      if (!projectRes.ok) throw new Error(`create second project failed: ${projectRes.status}`);

      secondProjectId = (await projectRes.json() as TeamOrProject).id;

      const nodeRes = await fetch(`${CORE_URL}/projects/${secondProjectId}/codeflow/graph/nodes`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ repositoryId, type: 'app', name: 'second-app', isManual: true }),
      });

      if (!nodeRes.ok) throw new Error(`create second node failed: ${nodeRes.status}`);

      secondNodeId = (await nodeRes.json() as ArchitectureNode).id;
    });


    afterAll(async () => {

      if (secondProjectId) {
        await fetch(`${CORE_URL}/projects/${secondProjectId}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => undefined);
      }
    });


    async function readFirstProject(): Promise<unknown[]> {

      const paths = [
        'graph',
        `graph/nodes/${appNodeId}`,
        `graph/nodes/${packageNodeId}`,
        `graph/nodes/${appNodeId}/links`,
        `repositories/${repositoryId}`,
      ];

      return Promise.all(paths.map(async (path) => {
        const res = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/${path}`, {
          headers: authHeaders(token),
        });

        expect(res.status).toBe(200);

        return res.json();
      }));
    }


    it('returns 404 on every route and leaves the elements unchanged', async () => {
      const before = await readFirstProject();

      const requests: Array<[method: string, path: string, body?: unknown]> = [
        ['GET', `graph/nodes/${appNodeId}`],
        ['PATCH', `graph/nodes/${appNodeId}`, { name: 'changed' }],
        ['DELETE', `graph/nodes/${appNodeId}`],
        ['GET', `graph/nodes/${appNodeId}/impact`],
        ['GET', `graph/nodes/${appNodeId}/links`],
        ['POST', `graph/nodes/${appNodeId}/links`, { entityType: 'task', entityId: 't1', linkType: 'implements' }],
        ['POST', `graph/nodes/${appNodeId}/annotations`, { content: 'changed' }],
        ['POST', 'graph/edges', { fromNodeId: appNodeId, toNodeId: packageNodeId, edgeType: 'imports' }],
        ['POST', 'graph/edges', { fromNodeId: secondNodeId, toNodeId: appNodeId, edgeType: 'imports' }],
        ['DELETE', `graph/edges/${edgeId}`],
        ['DELETE', `graph/links/${linkId}`],
        ['GET', `repositories/${repositoryId}`],
        ['PATCH', `repositories/${repositoryId}`, { name: 'changed' }],
        ['GET', `repositories/${repositoryId}/scans`],
        ['DELETE', `repositories/${repositoryId}`],
      ];

      for (const [method, path, body] of requests) {
        const res = await fetch(`${CORE_URL}/projects/${secondProjectId}/codeflow/${path}`, {
          method,
          headers: body ? authHeaders(token) : { Authorization: `Bearer ${token}` },
          body: body ? JSON.stringify(body) : undefined,
        });

        expect(res.status, `${method} ${path}`).toBe(404);

        const { message } = await res.json() as { message: string };
        expect(message, `${method} ${path}`).toMatch(/^(Architecture(Node|Edge|Link)|CodeRepository) .*not found/);
      }

      expect(await readFirstProject()).toEqual(before);
    });
  });


  it('deletes the link via DELETE /links/:id', async () => {
    const res = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/links/${linkId}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
    );

    expect([200, 204]).toContain(res.status);

    const listRes = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${appNodeId}/links`,
      { headers: authHeaders(token) },
    );

    const links = await listRes.json() as ArchitectureLink[];
    expect(links.some((l) => l.id === linkId)).toBe(false);
  });


  it('deletes the manual edge via DELETE /edges/:id', async () => {
    const res = await fetch(
      `${CORE_URL}/projects/${projectId}/codeflow/graph/edges/${edgeId}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } },
    );

    expect([200, 204]).toContain(res.status);

    const graphRes = await fetch(`${CORE_URL}/projects/${projectId}/codeflow/graph`, {
      headers: authHeaders(token),
    });
    const graph = await graphRes.json() as GraphResponse;
    expect(graph.edges).toEqual([]);
  });


  it('deletes a manual node via DELETE /nodes/:id', async () => {
    const url = `${CORE_URL}/projects/${projectId}/codeflow/graph/nodes/${appNodeId}`;

    const res = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);

    const getRes = await fetch(url, { headers: authHeaders(token) });
    expect(getRes.status).toBe(404);
  });


  it('deletes the repository via DELETE /repositories/:id', async () => {
    const url = `${CORE_URL}/projects/${projectId}/codeflow/repositories/${repositoryId}`;

    const res = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);

    const getRes = await fetch(url, { headers: authHeaders(token) });
    expect(getRes.status).toBe(404);
  });
});
