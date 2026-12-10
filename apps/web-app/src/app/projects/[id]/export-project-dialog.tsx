'use client';

import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useDict } from '@/lib/i18n/locale-context';
import { formatPortableError } from '@/lib/portable-errors';


interface Preview {
  name: string;
  slug: string;
  counts: { phases: number; tasks: number; decisions: number; memory: number; completionNotes: number };
}


interface Props {
  projectId: string;
}


async function readBody(res: Response): Promise<unknown> {

  return res.json().catch(() => null);
}


function fileNameFrom(header: string | null, fallback: string): string {

  const match = header?.match(/filename="([^"\\/]+)"/);

  return match ? match[1] : fallback;
}


export function ExportProjectDialog({ projectId }: Props) {

  const dict = useDict();
  const t = dict.portability;
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [decisions, setDecisions] = useState(false);
  const [memory, setMemory] = useState(false);
  const [completionNotes, setCompletionNotes] = useState(false);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);

  async function openDialog() {

    setOpen(true);
    setPreview(null);
    setError('');
    setDecisions(false);
    setMemory(false);
    setCompletionNotes(false);

    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/export/preview`);
      const body = await readBody(res);

      if (!res.ok) {
        setError(formatPortableError(res.status, body, 'export', t.errors));
        return;
      }

      setPreview(body as Preview);
    } catch {
      setError(t.errors.network);
    }
  }

  async function download() {

    setDownloading(true);
    setError('');

    try {
      const qs = new URLSearchParams({
        decisions: String(decisions),
        memory: String(memory),
        completionNotes: String(completionNotes),
      });
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/export?${qs.toString()}`);

      if (!res.ok) {
        setError(formatPortableError(res.status, await readBody(res), 'export', t.errors));
        return;
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');

      link.href = url;
      link.download = fileNameFrom(res.headers.get('content-disposition'), 'project.roadboard.json');
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError(t.errors.network);
    } finally {
      setDownloading(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={openDialog}
        className="text-xs px-3 py-1.5 rounded border border-gray-700 text-gray-300 hover:bg-white/5 transition-colors"
      >
        {t.exportButton}
      </button>

      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.exportTitle}
            className="rounded-xl border border-white/10 bg-gray-950 p-5 w-full max-w-md space-y-3 shadow-2xl"
          >
            <h2 className="text-sm font-semibold text-white">{t.exportTitle}</h2>

            {!preview && !error && <p className="text-xs text-gray-400">{t.exportLoading}</p>}

            {preview && (
              <>
                <p className="text-sm text-white">{preview.name}</p>
                <p className="text-xs text-gray-400">{t.exportIntro}</p>
                <p className="text-xs text-gray-500">
                  {t.exportCounts(preview.counts.phases, preview.counts.tasks)}
                </p>

                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input type="checkbox" checked={decisions} onChange={(e) => setDecisions(e.target.checked)} />
                  {t.includeDecisions(preview.counts.decisions)}
                </label>
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input type="checkbox" checked={memory} onChange={(e) => setMemory(e.target.checked)} />
                  {t.includeMemory(preview.counts.memory)}
                </label>
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input
                    type="checkbox"
                    checked={completionNotes}
                    onChange={(e) => setCompletionNotes(e.target.checked)}
                  />
                  {t.includeCompletionNotes(preview.counts.completionNotes)}
                </label>

                <p className="text-xs text-amber-400">{t.irrevocable}</p>
              </>
            )}

            {error && <p role="alert" className="text-xs text-red-400">{error}</p>}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={download}
                disabled={!preview || downloading}
                className="text-xs px-3 py-1.5 rounded bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 transition-colors"
              >
                {downloading ? t.downloading : t.download}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-xs px-3 py-1.5 rounded-lg text-gray-400 hover:text-white transition-colors"
              >
                {t.close}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
