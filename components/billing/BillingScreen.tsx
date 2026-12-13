'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { formatMoney } from '@/lib/currency';
import { saveTerminsAction } from '@/lib/termins-actions';
import { gapMessageOf, type Condition, type Termin } from '@/lib/termins';
import type { BillingView } from '@/lib/termins-read';

interface Props {
  view: BillingView;
  projectId: string;
  canEdit: boolean;
}

const today = () => new Date().toISOString().slice(0, 10);
const inputClass = 'h-10 rounded-md border bg-background px-2 text-sm';

function blankTermin(n: number): Termin {
  return {
    id: `t${Date.now()}-${n}`,
    name: '',
    valueKind: 'percent',
    value: 0,
    condition: { kind: 'manual' },
    ticked: null,
    billed: null,
    paid: null,
  };
}

export default function BillingScreen({ view, projectId, canEdit }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState<Termin[]>(view.raw);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const labelOf = useMemo(() => new Map(view.nodes.map((n) => [n.id, n.label])), [view.nodes]);
  const money = (v: number) => formatMoney(v, view.currency);
  const gap = gapMessageOf(draft, view.contract);
  const { terms, totals } = view;

  // Every change goes to the server as the whole list, so the store is never half-written.
  function save(next: Termin[]) {
    setDraft(next);
    setError(null);
    startTransition(async () => {
      const res = await saveTerminsAction(projectId, next);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }

  function patch(i: number, p: Partial<Termin>) {
    setDraft((d) => d.map((t, k) => (k === i ? { ...t, ...p } : t)));
  }

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Billing</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {view.projectName} · Week {view.currentWeek} · Contract {money(totals.contract)}
        </p>
      </header>

      <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        {[
          { l: 'Billable', v: totals.billable },
          { l: 'Billed', v: totals.billed },
          { l: 'Paid', v: totals.paid },
          { l: 'Not billed yet', v: totals.notBilledYet },
          { l: 'Unpaid', v: totals.unpaid },
        ].map((s) => (
          <div key={s.l} className="rounded-lg border bg-card p-3">
            <dt className="text-[11px] text-muted-foreground">{s.l}</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">{money(s.v)}</dd>
          </div>
        ))}
      </dl>

      {view.held && (
        <p className="rounded-md border border-dashed border-amber-500/50 bg-amber-500/5 px-3 py-2.5 text-xs text-amber-700 dark:text-amber-400">
          Progress conditions are held until the weights close. Manual termins still work.
        </p>
      )}

      <section className="overflow-hidden rounded-lg border bg-card">
        <div className="border-b p-4 pb-3">
          <h2 className="text-sm font-semibold">Termins</h2>
          <p className="text-xs text-muted-foreground">
            {totals.totalPct}% of the contract is set up{gap ? ` · ${gap}` : ''}
          </p>
        </div>
        <ul className="divide-y">
          {terms.map((t, i) => (
            <li key={t.id} className="grid gap-2 p-4 sm:grid-cols-[1fr_auto]">
              <div>
                <div className="font-medium">
                  {t.name || 'Untitled termin'} <span className="text-muted-foreground">· {money(t.amount)}</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  Billable when:{' '}
                  {t.condition.kind === 'manual'
                    ? 'ticked by hand'
                    : `${t.condition.kind === 'project' ? 'project progress' : (labelOf.get(t.condition.nodeId ?? '') ?? 'row')} ≥ ${t.condition.threshold}%`}
                </div>
                <div className="mt-1 text-xs">
                  {t.reached
                    ? t.condition.kind === 'manual'
                      ? `Reached · ticked ${t.ticked}`
                      : `Reached${t.reachedWeek !== null ? ` W${t.reachedWeek}` : ''}`
                    : t.held
                      ? 'Held until the weights close'
                      : t.condition.kind === 'manual'
                        ? 'Not ticked yet'
                        : `Not yet · now ${t.nowValue ?? 0}%`}
                  {t.reached && !t.billed && ' · not billed yet'}
                  {t.billed && ` · billed ${money(t.billed.amount)} on ${t.billed.date}`}
                  {t.paid && ` · paid ${money(t.paid.amount)} on ${t.paid.date}`}
                </div>
              </div>

              {canEdit && (
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {t.condition.kind === 'manual' && !t.reached && (
                    <Button variant="outline" disabled={pending} onClick={() => save(draft.map((d, k) => (k === i ? { ...d, ticked: today() } : d)))}>
                      Tick reached
                    </Button>
                  )}
                  {t.reached && !t.billed && (
                    <Button
                      variant="outline"
                      disabled={pending}
                      onClick={() => save(draft.map((d, k) => (k === i ? { ...d, billed: { amount: t.amount, date: today() } } : d)))}
                    >
                      Mark billed
                    </Button>
                  )}
                  {t.billed && !t.paid && (
                    <Button
                      variant="outline"
                      disabled={pending}
                      onClick={() => save(draft.map((d, k) => (k === i && t.billed ? { ...d, paid: { amount: t.billed.amount, date: today() } } : d)))}
                    >
                      Mark paid
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
          {terms.length === 0 && <li className="p-4 text-sm text-muted-foreground">No termins set up yet.</li>}
        </ul>
      </section>

      {canEdit && (
        <section className="overflow-hidden rounded-lg border bg-card">
          <div className="border-b p-4 pb-3">
            <h2 className="text-sm font-semibold">Set up termins</h2>
            <p className="text-xs text-muted-foreground">
              Write each termin the way the contract words it, then pick what makes it billable.
            </p>
          </div>
          <div className="space-y-3 p-4">
            {draft.map((t, i) => (
              <div key={t.id} className="grid gap-2 rounded-md border p-3 sm:grid-cols-[1.2fr_auto_7rem_1fr_auto]">
                <input className={inputClass} placeholder="Name" value={t.name} onChange={(e) => patch(i, { name: e.target.value })} />
                <select className={inputClass} value={t.valueKind} onChange={(e) => patch(i, { valueKind: e.target.value as Termin['valueKind'] })}>
                  <option value="percent">% of contract</option>
                  <option value="amount">{view.currency}</option>
                </select>
                <input className={inputClass} type="number" min={0} value={t.value} onChange={(e) => patch(i, { value: Number(e.target.value) })} />
                <div className="flex gap-2">
                  <select
                    className={`${inputClass} min-w-0 flex-1`}
                    value={t.condition.kind}
                    onChange={(e) => {
                      const kind = e.target.value as Condition['kind'];
                      patch(i, {
                        condition: kind === 'manual' ? { kind } : { kind, threshold: 100, nodeId: view.nodes[0]?.id },
                      });
                    }}
                  >
                    <option value="manual">Manual: I tick it</option>
                    <option value="project">Project progress</option>
                    <option value="node">Work package or activity</option>
                  </select>
                  {t.condition.kind !== 'manual' && (
                    <input
                      className={`${inputClass} w-20`}
                      type="number"
                      min={0}
                      max={100}
                      value={t.condition.threshold ?? 0}
                      onChange={(e) => patch(i, { condition: { ...t.condition, threshold: Number(e.target.value) } })}
                    />
                  )}
                </div>
                {t.condition.kind === 'node' && (
                  <select
                    className={`${inputClass} sm:col-span-4`}
                    value={t.condition.nodeId ?? ''}
                    onChange={(e) => patch(i, { condition: { ...t.condition, nodeId: e.target.value } })}
                  >
                    {view.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.label}
                      </option>
                    ))}
                  </select>
                )}
                <Button variant="ghost" onClick={() => setDraft((d) => d.filter((_, k) => k !== i))}>
                  Remove
                </Button>
              </div>
            ))}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button variant="outline" onClick={() => setDraft((d) => [...d, blankTermin(d.length)])}>
                + Add termin
              </Button>
              <div className="flex items-center gap-3">
                {gap && <span className="text-xs text-red-600 dark:text-red-400">{gap}</span>}
                <Button disabled={pending} onClick={() => save(draft)}>
                  {pending ? 'Saving…' : 'Save termins'}
                </Button>
              </div>
            </div>
            {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
          </div>
        </section>
      )}
    </div>
  );
}
