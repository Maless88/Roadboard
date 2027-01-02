'use client';

import { useTransition } from 'react';
import { forceReleaseTaskAction } from '@/app/actions';
import { useDict } from '@/lib/i18n/locale-context';
import { useToast } from '@/lib/toast-context';
import type { TaskReservation } from '@/lib/api';


interface Props {
  taskId: string;
  projectId: string;
  reservation: TaskReservation;
}


export function TaskUnlockButton({ taskId, projectId, reservation }: Props) {

  const dict = useDict();
  const { showToast } = useToast();
  const [isPending, startTransition] = useTransition();

  function handleClick() {

    if (!confirm(dict.task.confirmUnlock(reservation.agentLabel))) return;

    startTransition(async () => {
      const result = await forceReleaseTaskAction(taskId, reservation.since, projectId)
        .catch(() => 'failed' as const);

      if (result === 'freed') {
        showToast(dict.task.unlocked, 'success');
      } else if (result === 'changed') {
        showToast(dict.task.unlockChanged, 'info');
      } else {
        showToast(dict.task.unlockError, 'error');
      }
    });
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      className="text-xs px-3 py-1.5 rounded transition-colors disabled:opacity-50 text-indigo-400 hover:bg-indigo-500/10 border border-transparent"
    >
      {isPending ? dict.task.unlocking : dict.task.unlock}
    </button>
  );
}
