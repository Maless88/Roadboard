'use client';

import { useRef, useState, useTransition } from 'react';
import { createTaskLinkAction, deleteTaskLinkAction } from '@/app/actions';
import { useDict } from '@/lib/i18n/locale-context';
import type { TaskGithubLink } from '@/lib/api';
import type { LinkRepositoryOption } from '@/lib/task-links';


const FIELD_CLASS = 'glass-input text-xs rounded-lg px-2 py-1.5 text-gray-300 focus:outline-none focus:ring-1 focus:ring-indigo-500';


interface TaskLinksProps {
  projectId: string;
  taskId: string;
  /** null = could not be loaded */
  links: TaskGithubLink[] | null;
  /** null = could not be loaded */
  repositories: LinkRepositoryOption[] | null;
}


export function TaskLinks({ projectId, taskId, links, repositories }: TaskLinksProps) {

  const t = useDict().taskLinks;
  const titleRef = useRef<HTMLSpanElement>(null);
  const numberRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function run(linkId: string | null, action: () => Promise<{ error?: string }>) {

    setError('');
    setRemovingId(linkId);
    startTransition(async () => {

      const result = await action().catch(() => ({ error: t.errorNetwork }));

      if (result.error) {
        setError(result.error);
      } else if (linkId === null && numberRef.current) {
        numberRef.current.value = '';
      }

      // The focused remove button is disabled and may disappear.
      if (linkId !== null) titleRef.current?.focus();
    });
  }

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {

    e.preventDefault();

    const data = new FormData(e.currentTarget);

    run(null, () => createTaskLinkAction(projectId, taskId, {
      repositoryId: String(data.get('repositoryId')),
      kind: data.get('kind') as TaskGithubLink['kind'],
      number: Number(data.get('number')),
    }));
  }

  if (links === null) {
    return <p className="text-xs text-red-400">{t.loadFailed}</p>;
  }

  return (
    <div className="space-y-2">
      <span ref={titleRef} tabIndex={-1} className="text-xs text-gray-600 uppercase tracking-wider focus:outline-none">{t.title}</span>

      {links.map((link) => {

        const kind = link.kind === 'issue' ? t.kindIssue : t.kindPullRequest;
        const name = `${link.url ? `${link.owner}/${link.repo}` : link.repositoryName}#${link.number}`;
        const removeLabel = isPending && removingId === link.id ? t.removing : t.remove;

        return (
          <div key={link.id} className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-gray-500">{kind}</span>
            {link.url ? (
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="text-indigo-400 hover:text-indigo-300 transition-colors">
                {name}
              </a>
            ) : (
              <>
                <span className="text-gray-300">{name}</span>
                <span className="text-gray-500">{t.noGithubUrl}</span>
              </>
            )}
            <button
              type="button"
              aria-label={`${removeLabel}: ${kind} ${name}`}
              disabled={isPending}
              onClick={() => run(link.id, () => deleteTaskLinkAction(projectId, taskId, link.id))}
              className="text-red-400 hover:text-red-300 disabled:opacity-50 transition-colors"
            >
              {removeLabel}
            </button>
          </div>
        );
      })}

      {repositories === null ? (
        <p className="text-xs text-red-400">{t.repositoriesFailed}</p>
      ) : repositories.length === 0 ? (
        <p className="text-xs text-gray-500">{t.noRepositories}</p>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-1">
          <p className="text-xs text-gray-400">{t.linkIssuePr}</p>
          <div className="flex flex-wrap gap-2">
            <select name="repositoryId" aria-label={t.repository} required className={FIELD_CLASS}>
              {repositories.map((repo) => (
                <option key={repo.id} value={repo.id}>{repo.label}</option>
              ))}
            </select>
            <select name="kind" aria-label={t.kind} className={FIELD_CLASS}>
              <option value="issue">{t.kindIssue}</option>
              <option value="pull_request">{t.kindPullRequest}</option>
            </select>
            <input
              ref={numberRef}
              name="number"
              type="number"
              min="1"
              max="2147483647"
              step="1"
              required
              readOnly={isPending}
              aria-label={t.number}
              placeholder={t.number}
              className={`${FIELD_CLASS} w-28`}
            />
            <button
              type="submit"
              disabled={isPending}
              className="text-xs px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors"
            >
              {isPending && removingId === null ? t.adding : t.add}
            </button>
          </div>
        </form>
      )}

      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </div>
  );
}
