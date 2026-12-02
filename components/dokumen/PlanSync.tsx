'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, CornerDownRight, LogOut, PenLine, Plus, RefreshCw } from 'lucide-react';

import { applyPlanChanges } from '@/lib/doc-actions';
import type { PlanChanges } from '@/lib/register-shared';
import { cn } from '@/lib/utils';

type Row = { key: string; tag: 'New' | 'Moved' | 'Renamed' | 'Leaving'; name: React.ReactNode; detail: string };

const TAG: Record<Row['tag'], { icon: typeof Plus; className: string }> = {
  New: { icon: Plus, className: 'bg-ok-soft text-ok' },
  Moved: { icon: CornerDownRight, className: 'bg-primary-soft text-primary' },
  Renamed: { icon: PenLine, className: 'bg-check-soft text-check' },
  Leaving: { icon: LogOut, className: 'bg-warn-soft text-warn' },
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * The plan's engineering changed since the EDL last followed it (2 Dec 2026).
 * Nothing is applied until somebody here says Update: the disciplines are the
 * document team's, so they hear about the change before it lands. One row per
 * change, tagged by what it is, so a team can read it at a glance.
 */
export function PlanSync({ projectId, changes }: { projectId: string; changes: PlanChanges }) {
  const router = useRouter();
  const [later, setLater] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { added, renamed, moved, removed } = changes;

  const rows: Row[] = [
    ...added.map((a): Row => ({
      key: `a:${a.nodeId}`, tag: 'New', name: a.name,
      detail: a.children > 0 ? `Heading · ${plural(a.children, 'row')} under it` : 'Becomes a discipline',
    })),
    ...moved.map((m): Row => ({
      key: `m:${m.categoryId}`, tag: 'Moved', name: m.name,
      detail: m.under ? `Under ${m.under}` : 'To the top level',
    })),
    ...renamed.map((r): Row => ({
      key: `r:${r.categoryId}`, tag: 'Renamed',
      name: <>{r.from}<ArrowRight className="mx-1.5 inline h-3.5 w-3.5 align-[-2px] text-muted-foreground" />{r.to}</>,
      detail: 'Same discipline, new name',
    })),
    ...removed.map((r): Row => ({
      key: `x:${r.categoryId}`, tag: 'Leaving', name: r.name,
      detail: r.documents > 0
        ? `Keeps its ${plural(r.documents, 'document')}, no longer counted in Data Overall`
        : 'Empty, so it is removed',
    })),
  ];
  if (later || rows.length === 0) return null;

  const update = () => start(async () => {
    setError(null);
    const r = await applyPlanChanges({ projectId });
    if (!r.ok) setError(r.error);
    else router.refresh();
  });

  return (
    <section
      role="status"
      className="animate-enter mb-5 overflow-hidden rounded-2xl bg-card shadow-[0_0_0_1px_rgba(29,78,216,.18),0_6px_20px_-8px_rgba(29,78,216,.25)]"
    >
      <div className="flex flex-col gap-3 bg-gradient-to-r from-primary-soft/80 to-card px-4 py-4 sm:flex-row sm:items-center sm:px-5">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <RefreshCw className={cn('h-[18px] w-[18px]', pending && 'animate-spin')} />
          </span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-bold leading-tight tracking-tight text-foreground">The plan&apos;s engineering changed in Projects</h2>
            <p className="mt-0.5 text-[13px] text-foreground/65">{plural(rows.length, 'change')} to take into the EDL</p>
          </div>
        </div>
        <div className="flex gap-2 sm:shrink-0">
          <button type="button" onClick={() => setLater(true)} className="btn-cancel h-10 flex-1 rounded-xl px-4 text-sm sm:flex-none">Later</button>
          <button
            type="button"
            disabled={pending}
            onClick={update}
            className="h-10 flex-[2] rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors duration-200 ease-ios hover:bg-primary-hover disabled:opacity-60 sm:flex-none"
          >
            {pending ? 'Updating…' : 'Update the disciplines'}
          </button>
        </div>
      </div>

      <ul className="divide-y divide-border/70 border-t border-border/70">
        {rows.map((r) => {
          const { icon: Icon, className } = TAG[r.tag];
          return (
            <li key={r.key} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <span className={cn('inline-flex h-7 w-[6.25rem] shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] font-semibold', className)}>
                <Icon className="h-3.5 w-3.5" />{r.tag}
              </span>
              <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
                <span className="block truncate text-[14px] font-medium text-foreground sm:max-w-[55%]">{r.name}</span>
                <span className="block truncate text-[12.5px] text-muted-foreground">{r.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>

      {error && <p role="alert" className="border-t border-border/70 bg-bad-soft px-5 py-2.5 text-[13px] font-medium text-bad">{error}</p>}
    </section>
  );
}
