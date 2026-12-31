import { redirect } from 'next/navigation';
import { getToken } from '@/lib/auth';
import { validateSession, listTokens, listUsers, listProjects, listMyMemberships, listMemberships, getChatbotConfig, getGithubCredential } from '@/lib/api';
import { getDict } from '@/lib/i18n';
import { AppShell } from '@/components/app-shell';
import { SettingsTabs } from './settings-tabs';


export default async function SettingsPage() {

  const token = await getToken();

  if (!token) redirect('/login');

  const [session, dict] = await Promise.all([
    validateSession(token),
    getDict(),
  ]);

  if (!session) redirect('/login');

  const [tokens, users, projects, myMemberships, chatbotConfig, githubCredential] = await Promise.all([
    listTokens(token, session.userId),
    listUsers(token),
    listProjects(token),
    listMyMemberships(token, session.userId).catch(() => []),
    getChatbotConfig(token).catch(() => null),
    getGithubCredential(token).catch(() => null),
  ]);

  const teams = await Promise.all(
    myMemberships.map(async (m) => ({
      team: m.team,
      role: m.role,
      memberships: await listMemberships(token, m.teamId).catch(() => []),
    })),
  );

  const isAdmin = session.role === 'admin';
  const isTeamLeader = session.role === 'team_leader';

  return (
    <AppShell username={session.username} displayName={session.displayName} userProjects={[...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((p) => ({ id: p.id, name: p.name, status: p.status }))}>
      <main className="mx-auto max-w-4xl px-4 py-8">
        <div className="mb-6">
          <h1 className="text-lg font-semibold text-white">{dict.settings.title}</h1>
          <p className="text-sm text-gray-400 mt-0.5">
            {session.displayName} · {session.username}
          </p>
        </div>
        <SettingsTabs
          session={session}
          tokens={tokens}
          users={users}
          projects={projects}
          teams={teams}
          isAdmin={isAdmin}
          isTeamLeader={isTeamLeader}
          chatbotConfig={chatbotConfig}
          githubCredential={githubCredential}
        />
      </main>
    </AppShell>
  );
}
