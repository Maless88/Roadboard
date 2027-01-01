'use client';

import { createContext, useContext, useState } from 'react';
import { useRouter } from 'next/navigation';
import { isCurrentUserAction, refreshTaskLinksAction } from '@/app/actions';
import { useDict } from '@/lib/i18n/locale-context';
import type { TaskLinkRefresh } from '@/lib/api';


type LastRefresh = { taskId: string } & ({ data: TaskLinkRefresh } | { error: string });


interface TaskLinkRefreshContextValue {
  last: LastRefresh | null;
  running: boolean;
  refresh: (taskId: string) => Promise<void>;
}


const TaskLinkRefreshContext = createContext<TaskLinkRefreshContextValue | null>(null);


interface TaskLinkRefreshProviderProps {
  /** The user the page was rendered for. */
  viewerId: string;
  projectId: string;
  children: React.ReactNode;
}


/** Holds the answer of the last "Refresh status" press, in memory only. */
export function TaskLinkRefreshProvider({ viewerId, projectId, children }: TaskLinkRefreshProviderProps) {

  const router = useRouter();
  const t = useDict().taskLinks;
  const [last, setLast] = useState<LastRefresh | null>(null);
  const [running, setRunning] = useState(false);

  async function refresh(taskId: string) {

    setLast(null);
    setRunning(true);

    const answer = (await refreshTaskLinksAction(viewerId, projectId, taskId).catch(() => null)) ?? { error: t.errorNetwork };
    // A page refresh waits behind a running action, so the account is compared again before showing the answer.
    const show = !('accountChanged' in answer) && (await isCurrentUserAction(viewerId).catch(() => false));

    setRunning(false);

    if (show) {
      setLast({ taskId, ...answer });
    } else {
      router.refresh();
    }
  }

  return (
    <TaskLinkRefreshContext.Provider value={{ last, running, refresh }}>
      {children}
    </TaskLinkRefreshContext.Provider>
  );
}


export function useTaskLinkRefresh(): TaskLinkRefreshContextValue {

  const ctx = useContext(TaskLinkRefreshContext);

  if (!ctx) throw new Error('useTaskLinkRefresh must be used within TaskLinkRefreshProvider');

  return ctx;
}
