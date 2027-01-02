import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from './app-shell';


vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));


const LINKS = ['/home', '/chatboard', '/agent-office', '/scheduling', '/notifications', '/guida'];


async function links(userId: string, username: string, role: string): Promise<string[]> {

  vi.stubEnv('LIFEOS_ALLOWED_USER_IDS', 'listed-id');
  const html = renderToStaticMarkup(await AppShell({ children: null, session: { userId, username, displayName: username, role } }));

  expect(html).toContain('href="/dashboard"');

  return LINKS.filter((href) => html.includes(`href="${href}"`));
}


describe('AppShell', () => {

  afterEach(() => {
    vi.unstubAllEnvs();
  });


  it.each([
    ['an administrator', 'u1', 'someone', 'admin'],
    ['a listed ordinary user', 'listed-id', 'someone', 'developer'],
  ])('shows the restricted links to %s', async (_case, userId, username, role) => {
    expect(await links(userId, username, role)).toEqual(LINKS);
  });


  it.each(['Admin', 'admin', 'someone'])('hides the restricted links from the unlisted ordinary user %s', async (username) => {
    expect(await links('u1', username, 'developer')).toEqual([]);
  });
});
