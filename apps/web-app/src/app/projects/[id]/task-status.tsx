'use client';

import { useTransition } from 'react';
import { updateTaskStatusAction } from '@/app/actions';
import { useDict } from '@/lib/i18n/locale-context';
import { useToast } from '@/lib/toast-context';
import { withToast } from '@/lib/with-toast';
import type { TaskReservation } from '@/lib/api';


const TASK_STATUSES = ['todo', 'in_progress', 'done', 'blocked'];


interface TaskStatusSelectProps {
  taskId: string;
  projectId: string;
  currentStatus: string;
  reservation: TaskReservation | null;
}


export function TaskStatusSelect({ taskId, projectId, currentStatus, reservation }: TaskStatusSelectProps) {

  const dict = useDict();
  const { showToast } = useToast();
  const [isPending, startTransition] = useTransition();

  function handleChange(e: React.ChangeEvent<HTMLSelectElement>) {

    const status = e.target.value;

    // On cancel the controlled select keeps the current status.
    if (reservation && !confirm(dict.task.confirmStatusReserved(reservation.agentLabel))) return;

    startTransition(async () => {
      await withToast(
        () => updateTaskStatusAction(taskId, status, reservation?.since ?? null, projectId),
        showToast,
        { errorMsg: dict.task.statusError, changedMsg: dict.task.unlockChanged },
      );
    });
  }

  return (
    <select
      value={currentStatus}
      onChange={handleChange}
      disabled={isPending}
      className="text-xs rounded-lg px-2 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50"
      style={{ background: 'var(--surface-overlay)', color: 'var(--text)', border: '1px solid var(--border)' }}
    >
      {TASK_STATUSES.map((s) => (
        <option key={s} value={s} style={{ background: 'var(--surface-overlay)', color: 'var(--text)' }}>
          {s.replace('_', ' ')}
        </option>
      ))}
    </select>
  );
}
