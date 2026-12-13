'use client';

import { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';

import type { PlanNode } from '@/lib/termins-read';
import { cn } from '@/lib/utils';

/**
 * Picks a termin's part of the plan: the plan's tree, opened one level at a time
 * like Data Overall, with a native checkbox per row (a list that can reach 285 rows
 * carries no Radix). A ticked heading covers its rows, so they show as included
 * and cannot be ticked a second time. A row another termin already holds says so
 * in red, and stays pickable: the overlap is a reminder, never a refusal.
 */
export default function PlanPicker({
  nodes,
  scope,
  onChange,
  takenBy,
  money,
}: {
  nodes: PlanNode[];
  scope: string[];
  onChange: (next: string[]) => void;
  /** Row id to the termin numbers (1-based) that already hold it. */
  takenBy: Map<string, number[]>;
  money: (v: number) => string;
}) {
  const { kids, roots, parentOf } = useMemo(() => {
    const kids = new Map<string, PlanNode[]>();
    const roots: PlanNode[] = [];
    for (const n of nodes) {
      if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
      else roots.push(n);
    }
    const parent = new Map(nodes.map((n) => [n.id, n.parentId]));
    return { kids, roots, parentOf: (id: string) => parent.get(id) ?? null };
  }, [nodes]);

  // A plan with one top row opens on what is under it, as Data Overall does.
  const [open, setOpen] = useState<Set<string>>(() => new Set(roots.length === 1 ? [roots[0].id] : []));
  const picked = new Set(scope);
  const coveredByAncestor = (id: string) => {
    for (let p = parentOf(id); p; p = parentOf(p)) if (picked.has(p)) return true;
    return false;
  };

  function toggle(n: PlanNode) {
    if (picked.has(n.id)) {
      onChange(scope.filter((id) => id !== n.id));
      return;
    }
    // Ticking a heading takes over any of its rows that were ticked on their own.
    const under = (id: string): boolean => {
      for (let p = parentOf(id); p; p = parentOf(p)) if (p === n.id) return true;
      return false;
    };
    onChange([...scope.filter((id) => !under(id)), n.id]);
  }

  const rows: { node: PlanNode; depth: number }[] = [];
  const walk = (list: PlanNode[], depth: number) => {
    for (const n of list) {
      rows.push({ node: n, depth });
      if (open.has(n.id)) walk(kids.get(n.id) ?? [], depth + 1);
    }
  };
  walk(roots, 0);

  return (
    <ul className="max-h-[26rem] divide-y overflow-y-auto rounded-lg border bg-card">
      {rows.map(({ node: n, depth }) => {
        const hasKids = kids.has(n.id);
        const isOpen = open.has(n.id);
        const included = coveredByAncestor(n.id);
        const checked = picked.has(n.id) || included;
        const taken = takenBy.get(n.id);
        return (
          <li key={n.id} className="flex min-h-12 items-center gap-1 pr-3" style={{ paddingLeft: 4 + depth * 20 }}>
            {hasKids ? (
              <button
                type="button"
                aria-label={isOpen ? `Close ${n.name}` : `Open ${n.name}`}
                aria-expanded={isOpen}
                onClick={() =>
                  setOpen((s) => {
                    const next = new Set(s);
                    if (isOpen) next.delete(n.id);
                    else next.add(n.id);
                    return next;
                  })
                }
                className="flex size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
              >
                <ChevronRight className={cn('size-4 transition-transform duration-300 ease-ios', isOpen && 'rotate-90')} />
              </button>
            ) : (
              <span className="size-10 shrink-0" aria-hidden />
            )}
            <label className={cn('flex min-w-0 flex-1 items-center gap-3 py-2', included ? 'cursor-default' : 'cursor-pointer')}>
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-[var(--color-chart-1)]"
                checked={checked}
                disabled={included}
                onChange={() => toggle(n)}
              />
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate text-sm', hasKids ? 'font-semibold' : 'font-medium')}>
                  <span className="mr-1.5 tabular-nums text-muted-foreground">{n.code}</span>
                  {n.name}
                </span>
                {/* On a phone the money goes under the name, so the name keeps the width. */}
                <span className="block text-xs tabular-nums text-muted-foreground sm:hidden">
                  {n.value > 0 ? money(n.value) : 'No budget'}
                </span>
                {(included || taken) && (
                  <span className="block text-xs">
                    {included && <span className="text-muted-foreground">Included with its heading</span>}
                    {included && taken && ' · '}
                    {taken && <span className="text-bad">Also in milestone {taken.join(', ')}</span>}
                  </span>
                )}
              </span>
              <span className="hidden shrink-0 text-sm tabular-nums text-muted-foreground sm:block">
                {n.value > 0 ? money(n.value) : 'No budget'}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
