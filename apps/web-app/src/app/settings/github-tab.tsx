'use client';

import { useActionState, useEffect, useRef, useState, useTransition } from 'react';
import type { GithubCredentialView } from '@/lib/api';
import { useDict } from '@/lib/i18n/locale-context';
import {
  saveGithubCredentialAction,
  deleteGithubCredentialAction,
  type GithubCredentialActionState,
} from './actions';


function Card({ title, children }: { title?: string; children: React.ReactNode }) {

  return (
    <div className="rounded-xl p-5" style={{ background: 'var(--surface)', border: '1px solid var(--border-soft)' }}>
      {title && <h3 className="text-sm font-semibold text-white mb-4">{title}</h3>}
      {children}
    </div>
  );
}


function Alert({ type, msg }: { type: 'error' | 'success'; msg: string }) {

  const base = 'rounded-lg px-4 py-3 text-sm';
  const cls = type === 'error' ? `${base} text-red-400` : `${base} text-green-400`;
  const style = type === 'error'
    ? { background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)' }
    : { background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.2)' };

  return <div role={type === 'error' ? 'alert' : 'status'} className={cls} style={style}>{msg}</div>;
}


/** UTC, so the server render and the browser render agree. */
function formatValidatedAt(value: string): string {

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? value : `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}


export function GithubTab({ credential }: { credential: GithubCredentialView | null }) {

  const dict = useDict();
  const t = dict.settingsGithub;
  const [state, action, pending] = useActionState<GithubCredentialActionState, FormData>(saveGithubCredentialAction, {});
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [isRemoving, startRemove] = useTransition();
  // The last save result is hidden once another action starts, until a new one arrives.
  const [showSaveState, setShowSaveState] = useState(true);
  const busy = pending || isRemoving;
  const formRef = useRef<HTMLFormElement>(null);


  // The token never stays in the page: clear the field after every submit.
  useEffect(() => {

    formRef.current?.reset();
    setShowSaveState(true);
  }, [state]);


  function handleRemove() {

    if (!confirm(t.confirmRemove)) return;

    setRemoveError(null);
    setShowSaveState(false);
    startRemove(async () => {

      const res = await deleteGithubCredentialAction();

      if (res.error) setRemoveError(res.error);
    });
  }


  function handleSubmit() {

    setRemoveError(null);
    setShowSaveState(false);
  }


  return (
    <div className="space-y-5">
      <Card title={t.title}>
        <p className="text-xs text-gray-400 mb-4">{t.description}</p>

        <div className="mb-4 text-sm" data-testid="github-credential-state">
          {credential === null && <span className="text-red-400">{t.loadFailed}</span>}
          {credential !== null && !credential.configured && <span className="text-gray-400">{t.notConnected}</span>}
          {credential !== null && credential.configured && (
            <span className="text-green-400">{t.connectedAs(credential.githubLogin, formatValidatedAt(credential.validatedAt))}</span>
          )}
        </div>

        <form ref={formRef} action={action} onSubmit={handleSubmit} className="space-y-4 max-w-xl">
          {showSaveState && state.error && <Alert type="error" msg={state.error} />}
          {showSaveState && state.ok && <Alert type="success" msg={t.saved} />}
          {removeError && <Alert type="error" msg={removeError} />}

          <p id="github-token-permissions" className="text-sm text-yellow-400">{t.permissionsNotice}</p>

          <div>
            <label htmlFor="github-token" className="block text-sm font-medium text-gray-300 mb-1">{t.tokenLabel}</label>
            <input
              id="github-token"
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              placeholder={t.tokenPlaceholder}
              aria-describedby="github-token-permissions"
              className="w-full rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
              style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
            />
            <p className="mt-1 text-xs text-gray-500">{t.hint}</p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors"
            >
              {pending ? t.saving : t.save}
            </button>

            {credential?.configured && (
              <button
                type="button"
                onClick={handleRemove}
                disabled={busy}
                className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50 transition-colors"
              >
                {isRemoving ? t.removing : t.remove}
              </button>
            )}
          </div>
        </form>
      </Card>
    </div>
  );
}
