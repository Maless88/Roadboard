import { test, expect, request as pwRequest } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';


// Env: E2E_PORTABLE_PASSWORD (required), E2E_CORE_URL / E2E_AUTH_URL (defaults: isolated stack),
// E2E_ADMIN_USERNAME + E2E_ADMIN_PASSWORD (optional: lets afterAll delete the test users).
const CORE = process.env.E2E_CORE_URL ?? 'http://127.0.0.1:13001';
const AUTH = process.env.E2E_AUTH_URL ?? 'http://127.0.0.1:13002';
const PASSWORD = process.env.E2E_PORTABLE_PASSWORD ?? '';
const EVIDENCE_DIR = path.resolve(__dirname, '../../../tasks/evidence/feat-project-portability-web');
const DUPLICATE_KEY_FILE = path.resolve(
  __dirname,
  '../../../packages/portable-project/test/fixtures/v1/invalid_duplicate_key.roadboard.json',
);

const suffix = Date.now().toString(36);
const username = `e2e-portable-${suffix}`;
const secondUsername = `e2e-portable-2-${suffix}`;
const inactiveTeamName = `E2E Inactive ${suffix}`;
const sourceName = `E2E Portable ${suffix}`;

interface Json { [key: string]: any }

let api: APIRequestContext;
let token = '';
let userId = '';
let personalTeamName = '';
let personalTeamId = '';
let inactiveTeamId = '';
let secondToken = '';
let secondUserId = '';
let secondPersonalTeamId = '';
let sourceProjectId = '';
const phaseTitles = [`Phase A ${suffix}`, `Phase B ${suffix}`];
const taskTitles = [`Task 1 ${suffix}`, `Task 2 ${suffix}`, `Task 3 ${suffix}`];


async function call(method: string, base: string, url: string, data?: unknown, auth = token): Promise<Json> {

  const res = await api.fetch(`${base}${url}`, {
    method,
    headers: auth ? { Authorization: `Bearer ${auth}` } : {},
    data,
  });

  expect(res.status(), `${method} ${url}`).toBeLessThan(300);

  const text = await res.text();

  return text ? JSON.parse(text) : {};
}


async function listProjects(): Promise<Json[]> {

  return (await call('GET', CORE, '/projects')) as unknown as Json[];
}


async function login(page: import('@playwright/test').Page) {

  await page.goto('/login');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('/dashboard');
}


test.describe('Project portability', () => {

  test.beforeAll(async () => {

    expect(PASSWORD, 'E2E_PORTABLE_PASSWORD must be set').not.toBe('');
    api = await pwRequest.newContext();

    const reg = await call('POST', AUTH, '/auth/register', {
      username,
      displayName: `E2E Portable ${suffix}`,
      email: `${username}@example.test`,
      password: PASSWORD,
      seedDemoProject: false,
    }, '');

    token = reg.token;
    userId = reg.userId;

    const mine = (await call('GET', AUTH, `/memberships?userId=${userId}`)) as unknown as Json[];

    personalTeamId = mine[0].teamId;
    personalTeamName = mine[0].team.name;

    // A second team where the user is an INACTIVE member: it must never be offered on import.
    const inactiveTeam = await call('POST', AUTH, '/teams', { name: inactiveTeamName, slug: `e2e-inactive-${suffix}` });

    inactiveTeamId = inactiveTeam.id;

    const memberships = (await call('GET', AUTH, `/memberships?teamId=${inactiveTeamId}`)) as unknown as Json[];
    const own = memberships.find((m) => m.userId === userId) as Json;

    // A team keeps one active admin, so a second user takes that role first.
    const second = await call('POST', AUTH, '/auth/register', {
      username: secondUsername,
      displayName: `E2E Portable 2 ${suffix}`,
      email: `${secondUsername}@example.test`,
      password: PASSWORD,
      seedDemoProject: false,
    }, '');

    secondToken = second.token;
    secondUserId = second.userId;

    const theirs = (await call('GET', AUTH, `/memberships?userId=${secondUserId}`, undefined, secondToken)) as unknown as Json[];

    secondPersonalTeamId = theirs[0].teamId;

    await call('POST', AUTH, '/memberships', { teamId: inactiveTeamId, userId: secondUserId, role: 'admin' });
    await call('PATCH', AUTH, `/memberships/${own.id}`, { status: 'inactive' });

    const project = await call('POST', CORE, '/projects', {
      name: sourceName,
      slug: `e2e-portable-${suffix}`,
      ownerTeamId: personalTeamId,
    });

    sourceProjectId = project.id;

    const phaseIds: string[] = [];

    for (const title of phaseTitles) {
      phaseIds.push((await call('POST', CORE, '/phases', { projectId: sourceProjectId, title })).id);
    }

    for (const [i, title] of taskTitles.entries()) {
      const task = await call('POST', CORE, '/tasks', { projectId: sourceProjectId, phaseId: phaseIds[i % 2], title });

      if (i === 0) {
        await call('PATCH', CORE, `/tasks/${task.id}`, { completionNotes: `NOTES-SECRET-${suffix}` });
      }
    }

    await call('POST', CORE, '/decisions', {
      projectId: sourceProjectId,
      title: 'Decision',
      summary: 'Summary',
      rationale: `RATIONALE-SECRET-${suffix}`,
    });
    await call('POST', CORE, '/memory', {
      projectId: sourceProjectId,
      type: 'learning',
      title: 'Memory',
      body: `MEMORY-SECRET-${suffix}`,
    });
  });


  test.afterAll(async () => {

    const cleanup = async (fn: () => Promise<unknown>) => { await fn().catch(() => undefined); };

    for (const p of await listProjects().catch(() => [] as Json[])) {
      if (String(p.slug).startsWith('e2e-portable-') && String(p.name).includes(suffix)) {
        await cleanup(() => call('DELETE', CORE, `/projects/${p.id}`));
      }
    }

    // Only an active admin of a team can delete it.
    await cleanup(() => call('DELETE', AUTH, `/teams/${inactiveTeamId}`, undefined, secondToken));
    await cleanup(() => call('DELETE', AUTH, `/teams/${secondPersonalTeamId}`, undefined, secondToken));
    await cleanup(() => call('DELETE', AUTH, `/teams/${personalTeamId}`));

    const adminUser = process.env.E2E_ADMIN_USERNAME;
    const adminPass = process.env.E2E_ADMIN_PASSWORD;

    if (adminUser && adminPass) {
      await cleanup(async () => {
        const admin = await call('POST', AUTH, '/auth/login', { username: adminUser, password: adminPass }, '');

        for (const id of [userId, secondUserId]) {
          await cleanup(() => call('DELETE', AUTH, `/users/${id}`, undefined, admin.token));
        }
      });
    }

    await api?.dispose();
  });


  test('export with every box off, then import into the test team', async ({ page }) => {

    await login(page);
    await page.goto(`/projects/${sourceProjectId}`);

    await page.getByRole('button', { name: 'Esporta progetto' }).click();

    const dialog = page.getByRole('dialog', { name: 'Esporta progetto' });
    const boxes = dialog.getByRole('checkbox');

    await expect(boxes).toHaveCount(3);
    await expect(dialog.getByText('Includi le decisioni (1)')).toBeVisible();
    await expect(dialog.getByText('Includi le voci di memoria (1)')).toBeVisible();
    await expect(dialog.getByText('Includi le note di completamento dei task (1 task)')).toBeVisible();
    await expect(dialog.getByText('non può essere revocato')).toBeVisible();

    for (let i = 0; i < 3; i++) {
      await expect(boxes.nth(i)).not.toBeChecked();
    }

    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'export-dialog.png') });

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: 'Scarica' }).click(),
    ]);
    const exportPath = path.join(EVIDENCE_DIR, 'exported-all-off.roadboard.json');

    await download.saveAs(exportPath);

    const raw = fs.readFileSync(exportPath, 'utf8');
    const doc = JSON.parse(raw);

    expect(download.suggestedFilename()).toMatch(/\.roadboard\.json$/);
    expect(doc.includes).toEqual({ decisions: false, memory: false, completionNotes: false });
    expect(doc.decisions).toEqual([]);
    expect(doc.memory).toEqual([]);
    expect(doc.tasks).toHaveLength(taskTitles.length);
    expect(doc.tasks.every((t: Json) => t.completionNotes === null)).toBe(true);
    expect(raw).not.toContain('SECRET');

    // Import that file into the test team.
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Importa progetto' }).click();

    const importDialog = page.getByRole('dialog', { name: 'Importa progetto' });
    const options = await importDialog.locator('select option').allTextContents();

    expect(options).toEqual([personalTeamName]);
    expect(options).not.toContain(inactiveTeamName);

    await importDialog.locator('input[type="file"]').setInputFiles(exportPath);

    const preview = importDialog.getByTestId('import-preview');

    await expect(preview).toBeVisible();
    await expect(preview).toContainText(sourceName);
    await expect(preview).toContainText(`${sourceName} (copy)`);
    await expect(preview).toContainText('2 fasi, 3 task, 0 decisioni, 0 voci di memoria');
    await expect(preview).toContainText('Decisioni: non incluse');

    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'import-preview.png') });

    await importDialog.getByRole('button', { name: 'Importa', exact: true }).click();
    await page.waitForURL(/\/projects\/(?!import)[^/?]+$/);

    const importedId = page.url().split('/projects/')[1].split(/[?#]/)[0];

    expect(importedId).not.toBe(sourceProjectId);
    await expect(page.getByRole('heading', { name: `${sourceName} (copy)` })).toBeVisible();

    const phases = (await call('GET', CORE, `/phases?projectId=${importedId}`)) as unknown as Json[];
    const tasks = (await call('GET', CORE, `/tasks?projectId=${importedId}`)) as unknown as Json[];

    expect(phases.map((p) => p.title).sort()).toEqual([...phaseTitles].sort());
    expect(tasks.map((t) => t.title).sort()).toEqual([...taskTitles].sort());
  });


  test('malformed file shows the error and creates nothing', async ({ page }) => {

    const before = (await listProjects()).length;

    await login(page);
    await page.getByRole('button', { name: 'Importa progetto' }).click();

    const importDialog = page.getByRole('dialog', { name: 'Importa progetto' });

    await importDialog.locator('input[type="file"]').setInputFiles(DUPLICATE_KEY_FILE);

    // The sentence is built from kind/line/column, so a JSON.parse in a proxy (which would
    // accept the duplicate key) would make this fail.
    await expect(importDialog.getByRole('alert')).toContainText(/il JSON è malformato alla riga \d+, colonna \d+/);
    await expect(importDialog.getByRole('button', { name: 'Importa', exact: true })).toBeDisabled();

    expect((await listProjects()).length).toBe(before);
  });
});
