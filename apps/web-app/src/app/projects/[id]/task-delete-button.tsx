'use client';

import { useState, useTransition } from 'react';
import { deleteTaskAction } from '@/app/actions';
import { useDict } from '@/lib/i18n/locale-context';
import { useToast } from '@/lib/toast-context';
import { withToast } from '@/lib/with-toast';
import type { TaskReservation } from '@/lib/api';


interface Props {
  taskId: string;
  taskTitle: string;
  projectId: string;
  reservation: TaskReservation | null;
}


export function TaskDeleteButton({ taskId, taskTitle, projectId, reservation }: Props) {

  const dict = useDict();
  const { showToast } = useToast();
  const [confirming, setConfirming] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleClick() {

    if (!confirming) {
      setConfirming(true);
      return;
    }

    startTransition(async () => {
      await withToast(
        () => deleteTaskAction(taskId, reservation?.since ?? null, projectId),
        showToast,
        {
          successMsg: dict.common.toast.deleted,
          errorMsg: dict.task.deleteError,
          changedMsg: dict.task.unlockChanged,
        },
      );
      setConfirming(false);
    });
  }

  return (
    <div className="flex items-center gap-2 flex-wrap min-w-0">
      {confirming && (
        <span className="text-xs text-gray-400 min-w-0 wrap-anywhere">
          {dict.project.confirmDeleteTask(taskTitle)}
          {reservation && ` ${dict.task.reservedBy(reservation.agentLabel)}`}
        </span>
      )}
      <button
        type="button"
        onClick={confirming ? () => setConfirming(false) : handleClick}
        disabled={isPending}
        className={`text-xs px-3 py-1.5 rounded transition-colors disabled:opacity-50 ${
          confirming
            ? 'bg-transparent border border-gray-600 text-gray-400'
            : 'text-red-400 hover:bg-red-950 hover:text-red-300 border border-transparent hover:border-red-800'
        }`}
      >
        {isPending ? dict.project.deleting : confirming ? dict.project.cancelDelete : dict.project.deleteTask}
      </button>
      {confirming && !isPending && (
        <button
          type="button"
          onClick={handleClick}
          className="text-xs px-3 py-1.5 rounded bg-red-900 hover:bg-red-800 text-red-200 border border-red-700 transition-colors"
        >
          {dict.project.confirmButton}
        </button>
      )}
    </div>
  );
}
