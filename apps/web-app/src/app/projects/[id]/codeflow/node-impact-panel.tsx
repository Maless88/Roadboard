'use client';

import { useEffect, useState } from 'react';
import type { ArchitectureImpact } from '@/lib/api';
import type { Dictionary } from '@/lib/i18n/types';
import { useDict } from '@/lib/i18n/locale-context';


interface ImpactViewProps {
  loading: boolean;
  error: boolean;
  data: ArchitectureImpact | null;
  labels: Dictionary['codeflow']['drawer'];
  onSelectNode: (nodeId: string) => void;
}


export function ImpactPanel({ projectId, nodeId, onSelectNode }: {
  projectId: string;
  nodeId: string;
  onSelectNode: (nodeId: string) => void;
}) {

  const dict = useDict();
  const [data, setData] = useState<ArchitectureImpact | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {

    let cancelled = false;
    setData(null);
    setError(false);

    fetch(`/api/codeflow/nodes/${encodeURIComponent(nodeId)}/impact?${new URLSearchParams({ projectId })}`)
      .then((r) => r.ok ? r.json() as Promise<ArchitectureImpact> : Promise.reject(new Error(`${r.status}`)))
      .then((impact) => { if (!cancelled) setData(impact); })
      .catch(() => { if (!cancelled) setError(true); });

    return () => { cancelled = true; };
  }, [nodeId, projectId]);

  return (
    <ImpactView
      loading={!data && !error}
      error={error}
      data={data}
      labels={dict.codeflow.drawer}
      onSelectNode={onSelectNode}
    />
  );
}


export function ImpactView({ loading, error, data, labels, onSelectNode }: ImpactViewProps) {

  if (error) {
    return <p role="alert" className="text-xs text-red-400">{labels.impactError}</p>;
  }

  if (loading || !data) {
    return <p className="text-xs text-gray-500">{labels.loading}</p>;
  }

  const groups = [
    { label: labels.impactDirect, nodes: data.direct },
    { label: labels.impactIndirect, nodes: data.indirect },
    { label: labels.impactRemote, nodes: data.remote },
  ];

  return (
    <div className="space-y-4 text-xs">
      <p className="text-gray-400">{labels.impactIntro}</p>
      {groups.every((g) => g.nodes.length === 0) && <p className="text-gray-600">{labels.noImpact}</p>}
      {groups.map((g) => (
        <section key={g.label}>
          <h3 className="text-gray-500 mb-2">{g.label} ({g.nodes.length})</h3>
          <div className="space-y-2">
            {g.nodes.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onSelectNode(n.id)}
                className="block w-full text-left rounded-md px-3 py-2 hover:brightness-125 transition"
                style={{ background: 'var(--surface)', border: '1px solid var(--border-soft)' }}
              >
                <span className="flex justify-between gap-3">
                  <span className="text-gray-200 min-w-0 break-all">{n.name}</span>
                  <span className="text-gray-500 shrink-0">{n.type}</span>
                </span>
                {n.path && <span className="block font-mono text-gray-500 break-all mt-1">{n.path}</span>}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
