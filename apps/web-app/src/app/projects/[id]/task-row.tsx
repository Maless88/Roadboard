'use client';

import { useState } from 'react';
import { useDict } from '@/lib/i18n/locale-context';
import { TaskStatusSelect } from './task-status';
import { TaskDeleteButton } from './task-delete-button';
import { TaskUnlockButton } from './task-unlock-button';
import { AttributionLine } from './attribution-line';
import { Markdown } from '@/components/markdown';
import type { Task } from '@/lib/api';


const TASK_STATUS_COLOR: Record<string, string> = {
  todo: 'bg-gray-500/10 text-gray-400',
  in_progress: 'bg-indigo-500/10 text-indigo-400',
  done: 'bg-green-500/10 text-green-400',
  blocked: 'bg-red-500/10 text-red-400',
};

const TASK_PRIORITY_COLOR: Record<string, string> = {
  critical: 'text-red-400',
  high: 'text-orange-400',
  medium: 'text-yellow-400',
  low: 'text-gray-400',
};


interface TaskRowProps {
  task: Task;
  projectId: string;
  canUnlock: boolean;
  isLast?: boolean;
}


export function TaskRow({ task, projectId, canUnlock, isLast }: TaskRowProps) {

  const [open, setOpen] = useState(false);
  const dict = useDict();
  const { reservation } = task;

  const formatDateTime = (iso: string) =>
    new Date(iso).toLocaleString(dict.task.dateLocale, { dateStyle: 'short', timeStyle: 'short' });

  return (
    <>
      <div
        className="flex items-center justify-between px-4 py-3 cursor-pointer hover:bg-white/[0.02] transition-colors"
        style={{
          borderBottom: open || !isLast ? '1px solid rgba(255,255,255,0.05)' : undefined,
          background: open ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.02)',
        }}
        onClick={() => setOpen((v) => !v)}
      >
        {/* No onClick: the click of this button reaches the row, which toggles once. */}
        <button
          type="button"
          aria-expanded={open}
          className={`flex items-center gap-3 min-w-0 text-left cursor-pointer ${reservation ? 'flex-wrap gap-y-1 sm:flex-nowrap' : ''}`}
        >
          <svg
            className={`shrink-0 w-3 h-3 text-gray-600 transition-transform ${open ? 'rotate-90' : ''}`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
          <span className={`shrink-0 text-xs px-2 py-0.5 rounded-full font-medium ${TASK_STATUS_COLOR[task.status] ?? 'bg-gray-700 text-gray-300'}`}>
            {task.status.replace('_', ' ')}
          </span>
          {reservation && (
            <span
              className="flex items-center gap-1 min-w-0 max-w-40 text-xs px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-400"
              title={reservation.agentLabel}
            >
              <svg className="shrink-0 w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M7 11V7a5 5 0 0110 0v4M5 11h14v10H5z" />
              </svg>
              <span className="truncate">{reservation.agentLabel}</span>
            </span>
          )}
          <span className="text-sm text-white truncate">{task.title}</span>
        </button>
        <div className="flex items-center gap-3 shrink-0 ml-4" onClick={(e) => e.stopPropagation()}>
          {task.priority && (
            <span className={`text-xs font-medium ${TASK_PRIORITY_COLOR[task.priority] ?? 'text-gray-400'}`}>
              {task.priority}
            </span>
          )}
          <TaskStatusSelect
            taskId={task.id}
            projectId={projectId}
            currentStatus={task.status}
            reservation={reservation}
          />
        </div>
      </div>

      {open && (
        <div
          className="px-4 py-3 space-y-2"
          style={{ borderBottom: !isLast ? '1px solid rgba(255,255,255,0.05)' : undefined, background: 'rgba(255,255,255,0.01)' }}
        >
          {task.description && (
            <Markdown className="text-xs text-gray-400">{task.description}</Markdown>
          )}
          {reservation && (
            <dl className="flex flex-wrap gap-4">
              {[
                [dict.task.agent, reservation.agentLabel],
                [dict.task.token, reservation.tokenName],
                [dict.task.user, reservation.user?.displayName],
                [dict.task.reservedSince, formatDateTime(reservation.since)],
                [dict.task.reservedUntil, formatDateTime(reservation.until)],
              ].map(([label, value]) => value && (
                <div key={label} className="min-w-0">
                  <dt className="text-xs text-gray-500 uppercase tracking-wider">{label}</dt>
                  <dd className="text-xs text-gray-300 mt-0.5 wrap-anywhere">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <div className="flex flex-wrap gap-4">
            {task.dueDate && (
              <div>
                <span className="text-xs text-gray-600 uppercase tracking-wider">{dict.task.dueDate}</span>
                <p className="text-xs text-gray-300 mt-0.5">
                  {new Date(task.dueDate).toLocaleDateString('it-IT')}
                </p>
              </div>
            )}
            {task.completedAt && (
              <div>
                <span className="text-xs text-gray-600 uppercase tracking-wider">{dict.task.completedDate}</span>
                <p className="text-xs text-green-400 mt-0.5">
                  {new Date(task.completedAt).toLocaleDateString('it-IT')}
                </p>
              </div>
            )}
          </div>
          {task.completionNotes && (
            <div>
              <span className="text-xs text-gray-600 uppercase tracking-wider">{dict.task.notes}</span>
              <p className="text-xs text-gray-400 mt-0.5 italic">{task.completionNotes}</p>
            </div>
          )}
          <AttributionLine
            createdBy={task.createdBy}
            updatedBy={task.updatedBy}
            updatedAt={task.updatedAt}
            dict={dict}
            className="pt-1"
          />
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2" onClick={(e) => e.stopPropagation()}>
            {reservation && canUnlock && (
              <TaskUnlockButton taskId={task.id} projectId={projectId} reservation={reservation} />
            )}
            <TaskDeleteButton
              taskId={task.id}
              taskTitle={task.title}
              projectId={projectId}
              reservation={reservation}
            />
          </div>
        </div>
      )}
    </>
  );
}
