import { test, expect, request as pwRequest } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';


// Env: E2E_PORTABLE_PASSWORD (required), E2E_AUTH_URL (default: isolated stack),
// E2E_ADMIN_USERNAME + E2E_ADMIN_PASSWORD (optional: lets afterAll delete the test users).
const AUTH = process.env.E2E_AUTH_URL ?? 'http://127.0.0.1:13002';
const PASSWORD = process.env.E2E_PORTABLE_PASSWORD ?? '';

const suffix = Date.now().toString(36);
const teamName = `E2E Invites ${suffix}`;
const teamSlug = `e2e-invites-${suffix}`;
const guestEmail = `e2e-invites-guest-${suffix}@example.test`;
const pendingEmail = `e2e-invites-pending-${suffix}@example.test`;

interface TestUser {
  username: string;
  email: string;
  id: string;
  token: string;
  personalTeamId: string;
}

interface MembershipRow { teamId: string }

interface InviteRow { email: string; token: string; status: string }

let api: APIRequestContext;
let teamId = '';
let admin: TestUser;
let member: TestUser;
const createdUsers: TestUser[] = [];


async function call<T>(method: string, url: string, token: string, data?: unknown): Promise<T> {

  const res = await api.fetch(`${AUTH}${url}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    data,
  });

  expect(res.status(), `${method} ${url.split('/').slice(0, 2).join('/')}`).toBeLessThan(300);

  const text = await res.text();

  return (text ? JSON.parse(text) : {}) as T;
}


async function register(username: string, displayName: string): Promise<TestUser> {

  const email = `${username}@example.test`;
  const reg = await call<{ token: string; userId: string }>('POST', '/auth/register', '', {
    username,
    displayName,
    email,
    password: PASSWORD,
    seedDemoProject: false,
  });
  const user: TestUser = { username, email, id: reg.userId, token: reg.token, personalTeamId: '' };

  createdUsers.push(user);

  const memberships = await call<MembershipRow[]>('GET', `/memberships?userId=${user.id}`, user.token);

  user.personalTeamId = memberships[0].teamId;

  return user;
}


async function login(page: Page, user: TestUser): Promise<void> {

  await page.goto('/login');
  await page.getByLabel('Username').fill(user.username);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL('/dashboard');
}


async function submitInvite(page: Page, email: string): Promise<void> {

  await page.getByPlaceholder('email@example.com').fill(email);
  await page.getByRole('button', { name: 'Crea invito' }).click();
}


// The innermost block that holds both the address and the status label is the invite row.
function inviteRow(page: Page, email: string, status: string): Locator {

  return page.locator('div')
    .filter({ has: page.getByText(email, { exact: true }) })
    .filter({ has: page.getByText(status, { exact: true }) })
    .last();
}


test.describe('Team invites', () => {

  test.beforeAll(async () => {

    expect(PASSWORD, 'E2E_PORTABLE_PASSWORD must be set').not.toBe('');
    api = await pwRequest.newContext();

    admin = await register(`e2e-invites-1-${suffix}`, `E2E Invites 1 ${suffix}`);
    member = await register(`e2e-invites-2-${suffix}`, `E2E Invites 2 ${suffix}`);

    const team = await call<{ id: string }>('POST', '/teams', admin.token, { name: teamName, slug: teamSlug });

    teamId = team.id;
  });


  test.afterAll(async () => {

    const cleanup = async (fn: () => Promise<unknown>) => { await fn().catch(() => undefined); };

    if (teamId) {
      await cleanup(() => call('DELETE', `/teams/${teamId}`, admin.token));
    }

    for (const user of createdUsers) {
      await cleanup(() => call('DELETE', `/teams/${user.personalTeamId}`, user.token));
    }

    const adminUser = process.env.E2E_ADMIN_USERNAME;
    const adminPass = process.env.E2E_ADMIN_PASSWORD;

    if (adminUser && adminPass) {
      await cleanup(async () => {
        const session = await call<{ token: string }>('POST', '/auth/login', '', { username: adminUser, password: adminPass });

        for (const user of createdUsers) {
          await cleanup(() => call('DELETE', `/users/${user.id}`, session.token));
        }
      });
    }

    await api?.dispose();
  });


  test('create, revoke and accept from the pages', async ({ page, browser }) => {

    await login(page, admin);
    await page.goto(`/teams/${teamSlug}`);

    for (const email of [guestEmail, member.email]) {
      await submitInvite(page, email);
      await expect(inviteRow(page, email, 'In attesa')).toBeVisible();
      await expect(page.getByPlaceholder('email@example.com')).toHaveValue('');
    }

    page.once('dialog', (dialog) => dialog.accept());
    await inviteRow(page, guestEmail, 'In attesa').getByRole('button', { name: 'Revoca', exact: true }).click();
    await expect(inviteRow(page, guestEmail, 'Revocato')).toBeVisible();

    const invites = await call<InviteRow[]>('GET', `/teams/${teamId}/invites`, admin.token);
    const invite = invites.find((i) => i.email === member.email) as InviteRow;

    expect(invites.find((i) => i.email === guestEmail)?.status).toBe('revoked');
    expect(invite.status).toBe('pending');
    await expect(inviteRow(page, member.email, 'In attesa').getByRole('button', { name: 'Copia link' })).toBeVisible();

    const pending = await call<InviteRow>('POST', `/teams/${teamId}/invites`, admin.token, { email: pendingEmail });

    const memberContext = await browser.newContext();

    try {
      const memberPage = await memberContext.newPage();

      await login(memberPage, member);
      await memberPage.goto(`/invite/${invite.token}`);
      await memberPage.getByRole('button', { name: 'Accetta invito' }).click();

      await expect(memberPage.getByRole('heading', { name: 'Benvenuto nel team!' })).toBeVisible();
      await expect(memberPage.getByRole('button', { name: 'Vai alla dashboard' })).toBeVisible();

      await memberPage.goto(`/teams/${teamSlug}`);
      await expect(memberPage.getByRole('heading', { name: teamName })).toBeVisible();
      await expect(memberPage.getByText('Solo gli admin del team possono creare inviti.')).toBeVisible();
      await expect(memberPage.getByRole('button', { name: 'Crea invito' })).toHaveCount(0);
      await expect(inviteRow(memberPage, pendingEmail, 'In attesa')).toBeVisible();
      await expect(memberPage.getByRole('button', { name: 'Copia link' })).toHaveCount(0);
      expect(pending.token).toBeTruthy();
      // A boolean check, so that a failure does not print the page or the token.
      expect((await memberPage.content()).includes(pending.token), 'invite token in the page').toBe(false);
    } finally {
      await memberContext.close();
    }

    await page.reload();
    await submitInvite(page, member.email);
    await expect(page.getByText(`${member.email} is already a member of this team`)).toBeVisible();
  });
});
