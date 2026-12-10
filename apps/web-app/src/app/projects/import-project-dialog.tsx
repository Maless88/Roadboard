'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { useDict } from '@/lib/i18n/locale-context';
import { formatPortableError } from '@/lib/portable-errors';
import type { Team } from '@/lib/api';


interface Preview {
  name: string;
  slug: string;
  proposedName: string;
  proposedSlug: string;
  includes: { decisions: boolean; memory: boolean; completionNotes: boolean };
  counts: { phases: number; tasks: number; decisions: number; memory: number };
}


interface Props {
  teams: Team[];
}


export function ImportProjectDialog({ teams }: Props) {

  const dict = useDict();
  const t = dict.portability;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [teamId, setTeamId] = useState(teams[0]?.id ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState('');

  function reset() {

    setFile(null);
    setPreview(null);
    setError('');
    setBusy(null);
    setTeamId(teams[0]?.id ?? '');
  }

  // The file goes to the proxy as raw bytes (octet-stream): never parsed in the browser.
  async function send(path: string, f: File, team: string): Promise<Response> {

    return fetch(`${path}?teamId=${encodeURIComponent(team)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: await f.arrayBuffer(),
    });
  }

  async function runPreview(f: File | null, team: string) {

    setPreview(null);
    setError('');

    if (!f || !team) return;

    setBusy('preview');

    try {
      const res = await send('/api/projects/import/preview', f, team);
      const body = await res.json().catch(() => null);

      if (!res.ok) {
        setError(formatPortableError(res.status, body, 'import', t.errors));
        return;
      }

      setPreview(body as Preview);
    } catch {
      setError(t.errors.network);
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {

    if (!file || !teamId) return;

    setBusy('import');
    setError('');

    try {
      const res = await send('/api/projects/import', file, teamId);
      const body = await res.json().catch(() => null);

      if (!res.ok) {
        setError(formatPortableError(res.status, body, 'import', t.errors));
        setBusy(null);
        return;
      }

      router.push(`/projects/${(body as { id: string }).id}`);
    } catch {
      setError(t.errors.network);
      setBusy(null);
    }
  }

  const categories: Array<[string, boolean]> = preview
    ? [
        [t.categoryDecisions, preview.includes.decisions],
        [t.categoryMemory, preview.includes.memory],
        [t.categoryCompletionNotes, preview.includes.completionNotes],
      ]
    : [];

  return (
    <>
      <button
        type="button"
        onClick={() => { reset(); setOpen(true); }}
        className="text-xs px-3 py-1.5 rounded border border-gray-700 text-gray-300 hover:bg-white/5 transition-colors"
      >
        {t.importButton}
      </button>

      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.importTitle}
            className="rounded-xl border border-white/10 bg-gray-950 p-5 w-full max-w-md space-y-3 shadow-2xl"
          >
            <h2 className="text-sm font-semibold text-white">{t.importTitle}</h2>

            {teams.length === 0 ? (
              <p className="text-xs text-gray-400">{t.noActiveTeams}</p>
            ) : (
              <>
                <label className="block text-xs text-gray-400">
                  {t.teamLabel}
                  <select
                    value={teamId}
                    onChange={(e) => { setTeamId(e.target.value); void runPreview(file, e.target.value); }}
                    className="glass-input w-full mt-1 text-xs rounded-lg px-2 py-1.5 text-gray-300 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                  >
                    {teams.map((team) => (
                      <option key={team.id} value={team.id}>{team.name}</option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs text-gray-400">
                  {t.fileLabel}
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;

                      setFile(f);
                      void runPreview(f, teamId);
                    }}
                    className="block w-full mt-1 text-xs text-gray-300"
                  />
                </label>
              </>
            )}

            {busy === 'preview' && <p className="text-xs text-gray-400">{t.previewing}</p>}

            {preview && (
              <div data-testid="import-preview" className="space-y-1 text-xs text-gray-300">
                <p className="font-semibold text-white">{t.previewHeading}</p>
                <p>{t.previewName}: {preview.name}</p>
                <p>{t.previewSlug}: {preview.slug}</p>
                {(preview.proposedName !== preview.name || preview.proposedSlug !== preview.slug) && (
                  <p className="text-amber-400">
                    {t.proposedName}: {preview.proposedName} ({preview.proposedSlug})
                  </p>
                )}
                <p>
                  {t.counts(preview.counts.phases, preview.counts.tasks, preview.counts.decisions, preview.counts.memory)}
                </p>
                <p className="pt-1 text-gray-400">{t.includesHeading}</p>
                <ul>
                  {categories.map(([label, included]) => (
                    <li key={label}>{label}: {included ? t.included : t.excluded}</li>
                  ))}
                </ul>
                <p className="text-gray-500">{t.importNote}</p>
              </div>
            )}

            {error && <p role="alert" className="text-xs text-red-400">{error}</p>}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={confirm}
                disabled={!preview || busy !== null}
                className="text-xs px-3 py-1.5 rounded bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors"
              >
                {busy === 'import' ? t.importing : t.confirmImport}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-xs px-3 py-1.5 rounded-lg text-gray-400 hover:text-white transition-colors"
              >
                {t.cancel}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
