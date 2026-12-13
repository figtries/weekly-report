'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { m } from 'framer-motion';
import { Check, Plus, Trash2 } from 'lucide-react';

import { pressMotion } from '@/components/motion/Press';
import NativeSelect from '@/components/ui/NativeSelect';
import { Input } from '@/components/ui/input';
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

/** Export Excel's outline face, for the per-row presses. */
const outlineBtn =
  'inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-chart-1/40 bg-card px-4 text-sm font-semibold text-chart-1 shadow-sm transition-colors duration-300 ease-ios hover:bg-chart-1/10 disabled:opacity-50 sm:h-9';

function blankTermin(n: number): Termin {
  return {
    id: `t${Date.now()}-${n}`,
    name: '',
    valueKind: 'percent',
    value: 0,
    condition: { kind: 'project', threshold: 100 },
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

  const rowAction = (label: string, next: Termin[]) => (
    <m.button type="button" {...pressMotion} disabled={pending} onClick={() => save(next)} className={outlineBtn}>
      {label}
    </m.button>
  );

  return (
    <div className="space-y-4">
      <header className="animate-enter">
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
        ].map((s, i) => (
          <div key={s.l} className={`animate-enter stagger-${i + 1} rounded-xl border bg-card p-3`}>
            <dt className="text-[11px] text-muted-foreground">{s.l}</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">{money(s.v)}</dd>
          </div>
        ))}
      </dl>

      {view.held && (
        <p className="rounded-lg border border-dashed border-amber-500/50 bg-amber-500/5 px-3 py-2.5 text-xs text-amber-700 dark:text-amber-400">
          Progress conditions are held until the weights close. Manual termins still work.
        </p>
      )}

      <section className="overflow-hidden rounded-xl border bg-card">
        <div className="border-b p-4 pb-3">
          <h2 className="text-sm font-semibold">Termins</h2>
          <p className="text-xs text-muted-foreground">
            {totals.totalPct}% of the contract is set up{gap ? ` · ${gap}` : ''}
          </p>
        </div>
        <ul className="divide-y">
          {terms.map((t, i) => (
            <li key={t.id} className="grid gap-3 p-4 sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="min-w-0">
                <div className="font-medium">
                  {t.name || 'Untitled termin'} <span className="font-normal text-muted-foreground">· {money(t.amount)}</span>
                </div>
                <div className="text-xs text-muted-foreground">
                  Billable when{' '}
                  {t.condition.kind === 'manual'
                    ? 'ticked by hand'
                    : `${t.condition.kind === 'project' ? 'project progress' : (labelOf.get(t.condition.nodeId ?? '') ?? 'row')} reaches ${t.condition.threshold}%`}
                </div>
                <div className={`mt-1 text-xs font-medium ${t.reached ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}`}>
                  {t.reached
                    ? t.condition.kind === 'manual'
                      ? `Reached · ticked ${t.ticked}`
                      : `Reached${t.reachedWeek !== null ? ` in week ${t.reachedWeek}` : ''}`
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
                <div className="flex flex-wrap gap-2 sm:justify-end">
                  {t.condition.kind === 'manual' &&
                    !t.reached &&
                    rowAction('Tick reached', draft.map((d, k) => (k === i ? { ...d, ticked: today() } : d)))}
                  {t.reached &&
                    !t.billed &&
                    rowAction('Mark billed', draft.map((d, k) => (k === i ? { ...d, billed: { amount: t.amount, date: today() } } : d)))}
                  {t.billed &&
                    !t.paid &&
                    rowAction(
                      'Mark paid',
                      draft.map((d, k) => (k === i && t.billed ? { ...d, paid: { amount: t.billed.amount, date: today() } } : d))
                    )}
                </div>
              )}
            </li>
          ))}
          {terms.length === 0 && <li className="p-4 text-sm text-muted-foreground">No termins set up yet.</li>}
        </ul>
      </section>

      {canEdit && (
        <section className="overflow-hidden rounded-xl border bg-card">
          <div className="border-b p-4 pb-3">
            <h2 className="text-sm font-semibold">Set up termins</h2>
            <p className="text-xs text-muted-foreground">
              Write each termin the way the contract words it, then pick what makes it billable.
            </p>
          </div>
          <div className="space-y-3 p-4">
            {draft.map((t, i) => (
              <div key={t.id} className="grid gap-2 rounded-xl border bg-background/40 p-3 sm:grid-cols-[1.4fr_9rem_7rem]">
                <Input placeholder="Name, e.g. Progress 30%" value={t.name} onChange={(e) => patch(i, { name: e.target.value })} />
                <NativeSelect value={t.valueKind} onChange={(e) => patch(i, { valueKind: e.target.value as Termin['valueKind'] })}>
                  <option value="percent">% of contract</option>
                  <option value="amount">{view.currency}</option>
                </NativeSelect>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  value={t.value}
                  onChange={(e) => patch(i, { value: Number(e.target.value) })}
                  aria-label="Value"
                />

                <NativeSelect
                  wrapperClassName={t.condition.kind === 'manual' ? 'sm:col-span-3' : 'sm:col-span-2'}
                  value={t.condition.kind}
                  onChange={(e) => {
                    const kind = e.target.value as Condition['kind'];
                    patch(i, {
                      condition: kind === 'manual' ? { kind } : { kind, threshold: t.condition.threshold ?? 100, nodeId: t.condition.nodeId ?? view.nodes[0]?.id },
                    });
                  }}
                >
                  <option value="project">Billable when project progress reaches</option>
                  <option value="node">Billable when a work package or activity reaches</option>
                  <option value="manual">Billable when I tick it</option>
                </NativeSelect>
                {t.condition.kind !== 'manual' && (
                  <Input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    value={t.condition.threshold ?? 0}
                    onChange={(e) => patch(i, { condition: { ...t.condition, threshold: Number(e.target.value) } })}
                    aria-label="Percent"
                  />
                )}

                {t.condition.kind === 'node' && (
                  <NativeSelect
                    wrapperClassName="sm:col-span-3"
                    value={t.condition.nodeId ?? ''}
                    onChange={(e) => patch(i, { condition: { ...t.condition, nodeId: e.target.value } })}
                  >
                    {view.nodes.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.label}
                      </option>
                    ))}
                  </NativeSelect>
                )}

                <div className="flex justify-end sm:col-span-3">
                  <button
                    type="button"
                    onClick={() => setDraft((d) => d.filter((_, k) => k !== i))}
                    className="btn-cancel flex h-11 items-center gap-1.5 rounded-lg px-4 text-sm sm:h-9"
                  >
                    <Trash2 className="size-4" aria-hidden />
                    Remove
                  </button>
                </div>
              </div>
            ))}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setDraft((d) => [...d, blankTermin(d.length)])}
                className="btn-cancel flex h-11 items-center gap-1.5 rounded-lg px-4 text-sm"
              >
                <Plus className="size-4" aria-hidden />
                Add termin
              </button>
              <div className="flex flex-wrap items-center gap-3">
                {gap && <span className="text-xs font-medium text-red-600 dark:text-red-400">{gap}</span>}
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => save(draft)}
                  className="btn-primary flex h-11 items-center gap-1.5 rounded-lg px-5 text-sm font-medium"
                >
                  <Check className="size-4" aria-hidden />
                  {pending ? 'Saving…' : 'Save termins'}
                </button>
              </div>
            </div>
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
        </section>
      )}
    </div>
  );
}
