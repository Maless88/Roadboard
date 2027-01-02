import { isLifeOsUser } from '@/lib/access';
import type { SessionInfo } from '@/lib/api';
import { getLocale } from '@/lib/i18n';
import { LocaleProvider } from '@/lib/i18n/locale-context';
import { Sidebar } from './sidebar';
import { ReleaseBanner } from './release-banner';


interface ActiveProject {
  id: string;
  name: string;
  taskDone: number;
  taskTotal: number;
}

interface UserProject {
  id: string;
  name: string;
  status: string;
}


interface AppShellProps {
  children: React.ReactNode;
  session: Pick<SessionInfo, 'userId' | 'username' | 'displayName' | 'role'>;
  activeProject?: ActiveProject;
  userProjects?: UserProject[];
}


export async function AppShell({ children, session, activeProject, userProjects }: AppShellProps) {

  const locale = await getLocale();

  return (
    <LocaleProvider locale={locale}>
      <div className="flex min-h-screen">
        <Sidebar
          username={session.username}
          displayName={session.displayName}
          showLifeOs={isLifeOsUser(session)}
          activeProject={activeProject}
          userProjects={userProjects}
          locale={locale}
        />
        <div className="flex-1 min-w-0 pt-12 md:pt-0">
          {children}
        </div>
        <ReleaseBanner />
      </div>
    </LocaleProvider>
  );
}
