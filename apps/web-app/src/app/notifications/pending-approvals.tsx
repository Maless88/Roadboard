'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDict } from '@/lib/i18n/locale-context';


interface PendingApproval {
  id: string;
  agentSlug: string;
  toolName: string;
  inputSummary: string;
  createdAt: string;
  expiresAt: string;
}


const REFRESH_MS = 10_000;


function fmtDuration(ms: number): string {

  const s = Math.max(0, Math.round(ms / 1000));

  if (s < 60) return `${s}s`;

  return `${Math.floor(s / 60)}m ${s % 60}s`;
}


/**
 * Pending agent tool approvals (HITL). Accepted limit: /notifications is gated by
 * isLifeOsUser and the API route returns nothing unless AGENTS_ENABLED=true, so only
 * those users can approve; other users' agents wait until the approval timeout.
 */
export function PendingApprovals() {

  const t = useDict().toolApprovals;
  const [items, setItems] = useState<PendingApproval[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [denying, setDenying] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {

    try {
      const r = await fetch('/api/tool-approvals', { cache: 'no-store' });

      if (r.ok) {
        const d: unknown = await r.json();
        setItems(Array.isArray(d) ? (d as PendingApproval[]) : []);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    load();
    const refresh = setInterval(load, REFRESH_MS);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(refresh); clearInterval(tick); };
  }, [load]);

  const decide = useCallback(async (id: string, decision: 'approve' | 'deny', why?: string) => {

    setBusy(id);
    setError(null);

    try {
      const body = decision === 'deny' && why?.trim() ? { decision, reason: why.trim() } : { decision };
      const r = await fetch(`/api/tool-approvals/${encodeURIComponent(id)}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!r.ok) setError(t.error(r.status));
    } catch {
      setError(t.error(0));
    } finally {
      setBusy(null);
      setDenying(null);
      setReason('');
      load();
    }
  }, [load, t]);

  if (items.length === 0) return null;

  return (
    <section className="mb-6" data-testid="pending-approvals">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-amber-300">{t.title} ({items.length})</h2>
      {error && <div className="mb-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</div>}
      <div className="overflow-hidden rounded-xl border border-amber-400/30">
        {items.map((a) => {
          const left = new Date(a.expiresAt).getTime() - now;
          return (
            <div key={a.id} className="border-b border-white/5 bg-amber-500/5 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-white">
                  <span className="text-gray-400">{t.agent}:</span> {a.agentSlug || '—'}
                  <span className="ml-3 text-gray-400">{t.tool}:</span> <span className="font-mono">{a.toolName}</span>
                </span>
                <span className="text-[11px] text-gray-500">
                  {t.age(fmtDuration(now - new Date(a.createdAt).getTime()))} · {left > 0 ? t.timeLeft(fmtDuration(left)) : t.expired}
                </span>
              </div>
              <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-black/30 px-3 py-2 font-mono text-xs text-gray-300">{a.inputSummary}</pre>
              {denying === a.id ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={t.denyReason}
                    maxLength={500}
                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm text-white placeholder-gray-500 outline-none focus:border-red-400/50"
                  />
                  <button type="button" disabled={busy === a.id} onClick={() => decide(a.id, 'deny', reason)} className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-50">{t.confirmDeny}</button>
                  <button type="button" onClick={() => { setDenying(null); setReason(''); }} className="rounded-lg border border-white/10 px-3 py-1.5 text-sm text-gray-300 hover:bg-white/5">{t.cancel}</button>
                </div>
              ) : (
                <div className="mt-2 flex gap-2">
                  <button type="button" disabled={busy === a.id || left <= 0} onClick={() => decide(a.id, 'approve')} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50">{t.approve}</button>
                  <button type="button" disabled={busy === a.id || left <= 0} onClick={() => setDenying(a.id)} className="rounded-lg border border-red-500/40 px-3 py-1.5 text-sm text-red-300 hover:bg-red-500/10 disabled:opacity-50">{t.deny}</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
