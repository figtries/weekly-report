'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarClock, Check, ChevronRight, Coins, ListTree, Pause, Pencil, Plus, Receipt, Tag, Trash2, TriangleAlert, X } from 'lucide-react';

import { Reveal } from '@/components/motion/Reveal';
import PageHeader from '@/components/layout/PageHeader';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import DateField from '@/components/ui/DateField';
import MoneyInput from '@/components/ui/MoneyInput';
import SoftSheet from '@/components/ui/SoftSheet';
import NativeSelect from '@/components/ui/NativeSelect';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { formatMoney } from '@/lib/currency';
import { MOTION, TYPE } from '@/lib/design';
import { saveTerminsAction } from '@/lib/termins-actions';
import {
  amountOf,
  overlapsOf,
  topOf,
  totalsOf,
  type Condition,
  type Termin,
  type TerminRead,
  type ValueKind,
} from '@/lib/termins';
import type { BillingView } from '@/lib/termins-read';
import { cn } from '@/lib/utils';

import PlanPicker from './PlanPicker';

interface Props {
  view: BillingView;
  projectId: string;
  canEdit: boolean;
}

const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const fmtPct = (v: number) => `${(Math.round(v * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;

/** Export Excel's outline face, for the per-row presses. */
const outlineBtn =
  'inline-flex h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-chart-1/40 bg-card px-4 text-sm font-semibold text-chart-1 shadow-sm transition-colors duration-300 ease-ios hover:bg-chart-1/10 disabled:opacity-50 sm:h-10';

/** Form controls at the app's touch size: shadcn's default is 32px on desktop. */
const field = 'h-11 text-base sm:h-10 md:text-sm';
const box =
  'h-11 w-full min-w-0 rounded-lg border bg-transparent px-3 text-base tabular-nums outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 sm:h-10 md:text-sm';
const inBox = 'h-11 min-w-0 flex-1 bg-transparent px-3 text-base tabular-nums outline-none sm:h-10 md:text-sm';

/**
 * The money's four states, one colour each, from the chart tokens already in the
 * app (done = emerald, actual = blue, at risk = amber, dormant = slate). The bar
 * and the rail beside it share them, so each figure is stated once.
 */
const FLOW = [
  {
    key: 'paid',
    label: 'Paid',
    fill: 'bg-chart-3',
    tile: 'border-chart-3/30 bg-chart-3/10',
    text: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    key: 'unpaid',
    label: 'Invoiced, unpaid',
    fill: 'bg-chart-1',
    tile: 'border-chart-1/30 bg-chart-1/10',
    text: 'text-chart-1',
  },
  {
    key: 'notBilledYet',
    label: 'Due, not invoiced',
    fill: 'bg-chart-4',
    tile: 'border-chart-4/40 bg-chart-4/15',
    text: 'text-amber-700 dark:text-amber-400',
  },
  {
    key: 'rest',
    label: 'Not due yet',
    fill: 'bg-chart-5/40',
    tile: 'border-border bg-muted/50',
    text: 'text-muted-foreground',
  },
] as const;

type Stage = 'paid' | 'billed' | 'billable' | 'held' | 'waiting';

/** Three steps, Due, Invoiced, Paid: `step` is how many are filled, the colour carries the state. */
const STAGE: Record<Stage, { label: string; text: string; seg: string; step: number; bar: string }> = {
  paid: { label: 'Paid', text: 'text-ok', seg: 'bg-ok', step: 3, bar: 'bg-chart-3' },
  billed: { label: 'Invoiced', text: 'text-chart-1', seg: 'bg-chart-1', step: 2, bar: 'bg-chart-3' },
  billable: { label: 'Due', text: 'text-amber-700 dark:text-amber-400', seg: 'bg-chart-4', step: 1, bar: 'bg-chart-3' },
  held: { label: 'Pending weights', text: 'text-muted-foreground', seg: 'bg-muted', step: 0, bar: 'bg-chart-5' },
  waiting: { label: 'Not due yet', text: 'text-muted-foreground', seg: 'bg-muted', step: 0, bar: 'bg-chart-1' },
};

function stageOf(t: TerminRead): Stage {
  if (t.paid) return 'paid';
  if (t.billed) return 'billed';
  if (t.reached) return 'billable';
  if (t.held) return 'held';
  return 'waiting';
}

function blankTermin(n: number): Termin {
  return {
    id: `t${Date.now()}-${n}`,
    name: '',
    scope: [],
    valueKind: 'budget',
    value: 0,
    condition: { kind: 'scope', threshold: 100 },
    ticked: null,
    billed: null,
    paid: null,
    issue: null,
  };
}

const coverText = { muted: 'text-muted-foreground', ok: 'text-ok', bad: 'text-bad' } as const;

/** How much of the contract the milestones cover, in words. */
function coverOf(pct: number, count: number): { text: string; tone: 'muted' | 'ok' | 'bad' } {
  if (count === 0) return { text: 'Nothing set up yet', tone: 'muted' };
  const gap = Math.round((100 - pct) * 100) / 100;
  if (Math.abs(gap) <= 0.01) return { text: 'Covers full contract', tone: 'ok' };
  return gap > 0
    ? { text: `${fmtPct(gap)} of contract not covered`, tone: 'bad' }
    : { text: `Over contract by ${fmtPct(-gap)}`, tone: 'bad' };
}

const VALUE_KINDS: { key: ValueKind; label: string; short: string }[] = [
  { key: 'budget', label: 'Budget', short: 'Budget' },
  { key: 'percent', label: '% of contract', short: '% of contract' },
  { key: 'amount', label: 'Fixed amount', short: 'Amount' },
];

const CONDITIONS: { key: Condition['kind']; label: string }[] = [
  { key: 'scope', label: 'Work reaches %' },
  { key: 'scopeDone', label: 'Work complete' },
  { key: 'project', label: 'Project reaches %' },
  { key: 'manual', label: 'Set manually' },
];

export default function BillingScreen({ view, projectId, canEdit }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState<Termin[]>(view.raw);
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // The milestone open in the edit sheet, and whether its Remove is being confirmed.
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [removing, setRemoving] = useState(false);

  const plan = useMemo(() => {
    const byId = new Map(view.nodes.map((n) => [n.id, n]));
    const kids = new Map<string, string[]>();
    for (const n of view.nodes) if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n.id]);
    const parentOf = (id: string) => byId.get(id)?.parentId ?? null;
    const budget = (scope: string[]) => topOf(scope, parentOf).reduce((s, id) => s + (byId.get(id)?.value ?? 0), 0);
    const under = (id: string): string[] => [id, ...(kids.get(id) ?? []).flatMap(under)];
    return { byId, parentOf, budget, under };
  }, [view.nodes]);

  const money = (v: number) => formatMoney(v, view.currency);
  const contract = view.contract;
  const overlaps = overlapsOf(draft, plan.parentOf);
  const { terms, totals } = view;

  const flowValue = {
    paid: totals.paid,
    unpaid: totals.unpaid,
    notBilledYet: totals.notBilledYet,
    rest: Math.max(0, totals.contract - totals.paid - totals.unpaid - totals.notBilledYet),
  };
  const share = (v: number) => (contract > 0 ? (v / contract) * 100 : 0);
  const pctOfDraft = (t: Termin) => (t.valueKind === 'percent' ? t.value : share(amountOf(t, contract, plan.budget)));
  const draftPct = draft.reduce((s, t) => s + pctOfDraft(t), 0);
  const storedCover = coverOf(totals.totalPct, terms.length);
  const draftCover = coverOf(totalsOf(draft, contract, plan.budget).totalPct, draft.length);

  // Every change goes to the server as the whole list, so the store is never half-written.
  function save(next: Termin[], after?: () => void) {
    setError(null);
    startTransition(async () => {
      const res = await saveTerminsAction(projectId, next);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      // One transition: the editor closes in the same commit as the refreshed list, never over stale rows.
      startTransition(() => {
        router.refresh();
        after?.();
      });
    });
  }

  function patch(i: number, p: Partial<Termin>) {
    setDraft((d) => d.map((t, k) => (k === i ? { ...t, ...p } : t)));
  }

  /** A status change writes the stored list, and the setup draft follows it. */
  function saveOne(id: string, p: Partial<Termin>, after?: () => void) {
    const apply = (list: Termin[]) => list.map((t) => (t.id === id ? { ...t, ...p } : t));
    save(apply(view.raw), () => {
      setDraft(apply);
      after?.();
    });
  }

  function startEditing() {
    setDraft(view.raw.length ? view.raw : [blankTermin(0)]);
    setError(null);
    setEditing(true);
    // The first one opens straight into its sheet: there is nothing to pick from yet.
    setOpenIdx(view.raw.length ? null : 0);
  }
  function stopEditing() {
    setDraft(view.raw);
    setPicking(null);
    setError(null);
    setEditing(false);
  }

  const scopeText = (t: Termin) => {
    const top = topOf(t.scope, plan.parentOf);
    if (top.length === 0) return null;
    const names = top.map((id) => plan.byId.get(id)?.name ?? 'A removed row');
    return names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  };

  const conditionText = (t: Termin) => {
    const c = t.condition;
    if (c.kind === 'manual') return 'Due when set manually';
    if (c.kind === 'project') return `Due when the project reaches ${c.threshold}%`;
    const part = scopeText(t) ?? 'the work';
    return c.kind === 'scopeDone' ? `Due when ${part} is complete` : `Due when ${part} reaches ${c.threshold}%`;
  };

  /* ---- The milestone editor (look A, picked 15 Dec 2026): the list stays a list, and one
       milestone at a time opens in a side sheet whose Save never leaves the screen. ---- */

  const formOf = (i: number) => {
    const t = draft[i];
    const amount = amountOf(t, contract, plan.budget);
    const rest = Math.round((100 - (draftPct - pctOfDraft(t))) * 100) / 100;
    const needsWork = t.condition.kind === 'scope' || t.condition.kind === 'scopeDone' || t.valueKind === 'budget';
    const takenBy = new Map<string, number[]>();
    draft.forEach((u, j) => {
      if (j === i) return;
      for (const id of u.scope.flatMap(plan.under)) takenBy.set(id, [...(takenBy.get(id) ?? []), j + 1]);
    });
    const shared = overlaps.get(i);
    const part = scopeText(t);
    const asksProgress = t.condition.kind === 'scope' || t.condition.kind === 'project';
    const pickKind = (valueKind: ValueKind) =>
      // Switching keeps the money: the typed figure starts from what it was worth.
      patch(i, {
        valueKind,
        value:
          valueKind === 'percent'
            ? Math.round(share(amount) * 100) / 100
            : valueKind === 'amount'
              ? Math.round(amount)
              : 0,
      });
    const equals =
      t.valueKind === 'percent' ? `= ${money(amount)}` : part || t.valueKind === 'amount' ? `= ${fmtPct(share(amount))}` : '';

    const figure = (
      <div className="flex h-11 min-w-0 grow items-center rounded-lg border bg-card sm:h-10">
        {t.valueKind === 'budget' && (
          <span className={cn('min-w-0 flex-1 truncate px-3 text-sm tabular-nums', part ? 'font-semibold' : 'text-muted-foreground')}>
            {part ? money(amount) : 'Pick work first'}
          </span>
        )}
        {t.valueKind === 'percent' && (
          <>
            <PercentBox value={t.value} onValue={(value) => patch(i, { value })} className={inBox} />
            <span className="text-sm text-muted-foreground">%</span>
          </>
        )}
        {t.valueKind === 'amount' && (
          <>
            <span className="pl-3 text-sm text-muted-foreground">{view.currency}</span>
            <MoneyInput
              defaultValue={t.value ? String(t.value) : ''}
              resetKey={`${t.id}-${t.valueKind}-${t.value === 0 ? 0 : 'x'}`}
              onValueChange={(raw) => patch(i, { value: raw === '' ? 0 : Number(raw) })}
              placeholder="0"
              className={inBox}
            />
          </>
        )}
        {equals && <span className="shrink-0 px-3 text-[13px] tabular-nums text-muted-foreground">{equals}</span>}
      </div>
    );

    const fill =
      t.valueKind !== 'budget' && rest > 0 && Math.abs(rest - pctOfDraft(t)) > 0.01 ? (
        <button
          type="button"
          onClick={() => patch(i, { value: t.valueKind === 'percent' ? rest : Math.round((contract * rest) / 100) })}
          className="mt-2 text-[13px] font-semibold text-chart-1 hover:underline"
        >
          Fill remaining {fmtPct(rest)}
        </button>
      ) : null;

    const value = (
      <>
        {/* A grey track with a white pill, the three of equal width (look A, 15 Dec 2026). */}
        <div className="mb-2 grid grid-cols-3 rounded-lg bg-muted p-1">
          {VALUE_KINDS.map((o) => (
            <button
              key={o.key}
              type="button"
              aria-pressed={t.valueKind === o.key}
              onClick={() => pickKind(o.key)}
              className={cn(
                'h-9 min-w-0 truncate rounded-md px-1 text-[13px] font-medium transition-colors duration-300 ease-ios',
                t.valueKind === o.key ? 'bg-card text-foreground shadow-sm ring-1 ring-foreground/5' : 'text-muted-foreground',
              )}
            >
              {o.short}
            </button>
          ))}
        </div>
        {figure}
      </>
    );

    return (
      <div className="@container space-y-4">
        {/* The milestone in one sentence: what the form will do, before any box. */}
        <div className="flex items-start gap-2.5 rounded-lg bg-chart-1/8 px-3.5 py-2.5 text-sm ring-1 ring-chart-1/15">
          <Receipt className="mt-0.5 size-4 shrink-0 text-chart-1" aria-hidden />
          <p>
            Bills <span className="font-semibold tabular-nums">{money(amount)}</span>{' '}
            <span className="tabular-nums text-muted-foreground">({fmtPct(share(amount))} of contract)</span>.{' '}
            {conditionText(t)}.
          </p>
        </div>

        <div className="grid gap-x-5 gap-y-4 @xl:grid-cols-2">
          <Field icon={Tag} label="Name" className="@xl:col-span-2">
            <Input
              className={field}
              placeholder="e.g. Down payment"
              value={t.name}
              onChange={(e) => patch(i, { name: e.target.value })}
            />
          </Field>

          <Field icon={ListTree} label="Covers" hint="A heading includes everything under it" className="@xl:col-span-2">
            <div className="flex items-center gap-2 rounded-lg border bg-muted/40 py-1.5 pr-1.5 pl-3">
              <div className="min-w-0 flex-1">
                <p className={cn('truncate text-sm', part ? 'font-medium' : 'text-muted-foreground')}>
                  {part ?? 'No work picked'}
                </p>
                {part && (
                  <p className="text-xs tabular-nums text-muted-foreground">Budget {money(plan.budget(t.scope))}</p>
                )}
              </div>
              <button type="button" onClick={() => setPicking(picking === t.id ? null : t.id)} className={outlineBtn}>
                <ListTree className="size-4" aria-hidden />
                {picking === t.id ? 'Done' : part ? 'Change' : 'Pick work'}
              </button>
            </div>
            {shared && (
              <p className="mt-2 text-sm text-bad">
                Also in milestone {shared.map((j) => j + 1).join(', ')}: would be billed twice.
              </p>
            )}
            {needsWork && !part && picking !== t.id && <p className="mt-2 text-sm text-bad">Pick the work it covers.</p>}
            {picking === t.id && (
              <div className="mt-3">
                <PlanPicker
                  nodes={view.nodes}
                  scope={t.scope}
                  onChange={(scope) => patch(i, { scope })}
                  takenBy={takenBy}
                  money={money}
                />
              </div>
            )}
          </Field>

          <Field icon={Coins} label="Value">
            {value}
            {fill}
          </Field>

          <Field icon={CalendarClock} label="Due when">
            <div className="flex gap-2">
              <NativeSelect
                aria-label="Due when"
                className={field}
                wrapperClassName="min-w-0 flex-1"
                value={t.condition.kind}
                onChange={(e) => {
                  const kind = e.target.value as Condition['kind'];
                  patch(i, {
                    condition:
                      kind === 'manual' || kind === 'scopeDone' ? { kind } : { kind, threshold: t.condition.threshold ?? 100 },
                  });
                }}
              >
                {CONDITIONS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
              </NativeSelect>
              {asksProgress && (
                <span className="flex h-11 w-24 shrink-0 items-center rounded-lg border bg-card sm:h-10">
                  <PercentBox
                    value={t.condition.threshold ?? 0}
                    onValue={(threshold) => patch(i, { condition: { ...t.condition, threshold } })}
                    className={inBox}
                  />
                  <span className="pr-3 text-sm text-muted-foreground">%</span>
                </span>
              )}
            </div>
          </Field>
        </div>
      </div>
    );
  };

  const nameOf = (i: number) => draft[i].name.trim() || `Milestone ${i + 1}`;
  const badge = (i: number) => (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-chart-1/10 text-sm font-semibold tabular-nums text-chart-1">
      {i + 1}
    </span>
  );
  /** Remove writes at once: the sheet it was pressed in is closing, so there is no Save after it. */
  function removeOne() {
    if (openIdx === null) return;
    const id = draft[openIdx].id;
    const next = view.raw.filter((t) => t.id !== id);
    save(next, () => {
      setDraft((d) => d.filter((t) => t.id !== id));
      setRemoving(false);
      setPicking(null);
      setOpenIdx(null);
    });
  }
  const saveBtn = (after: () => void, className?: string) => (
    <button
      type="button"
      disabled={pending}
      onClick={() => save(draft, after)}
      className={cn('btn-primary flex h-11 items-center justify-center gap-1.5 rounded-lg px-5 text-sm font-semibold sm:h-10', className)}
    >
      <Check className="size-4" aria-hidden />
      {pending ? 'Saving…' : 'Save'}
    </button>
  );
  const cancelBtn = (onClick: () => void, className?: string) => (
    <button type="button" onClick={onClick} className={cn('btn-cancel h-11 rounded-lg px-5 text-sm font-medium sm:h-10', className)}>
      Cancel
    </button>
  );
  /** One milestone, closed: what it bills and when, one press from its form. */
  const closedRow = (i: number) => {
    const t = draft[i];
    return (
      <li key={t.id} className="flex items-center gap-3 px-4 py-3 sm:px-6">
        {badge(i)}
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{nameOf(i)}</p>
          <p className="truncate text-[13px] text-muted-foreground">
            <span className="font-semibold tabular-nums text-foreground">{money(amountOf(t, contract, plan.budget))}</span> ·{' '}
            {conditionText(t)}
          </p>
        </div>
        <button type="button" onClick={() => openOne(i)} className={outlineBtn}>
          <Pencil className="size-4" aria-hidden />
          <span className="hidden sm:inline">Edit</span>
        </button>
      </li>
    );
  };
  /** Back to the stored milestone, or gone if it was never saved. */
  function cancelOne() {
    if (openIdx === null) return;
    const id = draft[openIdx]?.id;
    const stored = view.raw.find((t) => t.id === id);
    setDraft((d) => (stored ? d.map((t) => (t.id === id ? stored : t)) : d.filter((t) => t.id !== id)));
    setPicking(null);
    setOpenIdx(null);
  }
  function openOne(i: number) {
    setPicking(null);
    setError(null);
    setOpenIdx(i);
  }
  function addOne() {
    setDraft((d) => [...d, blankTermin(d.length)]);
    setOpenIdx(draft.length);
  }
  const header = (right?: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-6">
      <div className="min-w-0">
        <h2 className={TYPE.cardTitle}>Edit milestones</h2>
        <p className={cn('mt-0.5 text-[13px] font-medium', coverText[draftCover.tone])}>{draftCover.text}</p>
      </div>
      {right}
    </div>
  );
  const addRow = (
    <div className="border-t px-4 py-3 sm:px-6">
      <button type="button" onClick={addOne} className="btn-cancel flex h-11 items-center gap-1.5 rounded-lg px-4 text-sm font-medium sm:h-10">
        <Plus className="size-4" aria-hidden />
        Add milestone
      </button>
    </div>
  );
  const doneBtn = (
    <button type="button" onClick={stopEditing} className="btn-cancel h-11 shrink-0 rounded-lg px-5 text-sm font-medium sm:h-10">
      Done
    </button>
  );

  const editor = (
    <>
      <Card className="gap-0 py-0">
        {header(doneBtn)}
        <ul className="divide-y">{draft.map((_, i) => closedRow(i))}</ul>
        {addRow}
        {error && openIdx === null && <p className="border-t px-4 py-3 text-sm text-destructive sm:px-6">{error}</p>}
      </Card>
      <SoftSheet
        open={openIdx !== null && openIdx < draft.length}
        onClose={cancelOne}
        side
        label="Edit milestone"
        className="flex flex-col px-0 pb-0 sm:pt-0"
      >
        {openIdx !== null && openIdx < draft.length && (
          <>
            <div className="flex items-center gap-3 border-b px-5 pb-3 pt-1 sm:pt-5">
              {badge(openIdx)}
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-muted-foreground">Milestone {openIdx + 1}</p>
                <p className="truncate text-lg font-semibold">{nameOf(openIdx)}</p>
              </div>
              <button
                type="button"
                aria-label={`Remove ${nameOf(openIdx)}`}
                onClick={() => setRemoving(true)}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-bad/10 hover:text-bad sm:size-10"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </div>
            <div className="flex-1 p-5">{formOf(openIdx)}</div>
            {error && <p className="px-5 pb-3 text-sm text-destructive">{error}</p>}
            {/* Save rides the sheet's foot, never more than a glance away. */}
            <div className="sticky bottom-0 mt-auto grid grid-cols-2 gap-2 border-t bg-card p-5">
              {cancelBtn(cancelOne)}
              {saveBtn(() => {
                setPicking(null);
                setOpenIdx(null);
              })}
            </div>
          </>
        )}
      </SoftSheet>
      <ConfirmDialog
        open={removing}
        title={`Remove ${openIdx !== null && openIdx < draft.length ? nameOf(openIdx) : 'milestone'}?`}
        message="It leaves the list straight away, with anything recorded against it."
        confirmLabel="Remove"
        busyLabel="Removing…"
        busy={pending}
        onCancel={() => setRemoving(false)}
        onConfirm={removeOne}
      />
    </>
  );

  return (
    <div className="space-y-4 sm:space-y-6">
      <PageHeader title="Payment Milestones">
        <span className="font-semibold text-foreground">{view.projectName}</span>
      </PageHeader>

      {/* ---- Hero: where the contract's money stands. Layout is the approved one; only the
           figures take their state's colour, so the meaning reads before the number. ---- */}
      <Reveal>
        <Card className="py-0">
          <CardContent className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[1.15fr_1fr] lg:gap-8">
            <div className="min-w-0">
              {/* The week these figures stand at, on the figures themselves. Lucille's blue, as
                  the sidebar's project initial: green here would read as "Paid". */}
              <div className="flex items-center justify-between gap-3">
                <p className={TYPE.cardTitle}>Contract value</p>
                <span className="rounded-[10px] bg-chart-1/10 px-2.5 py-1 text-[13px] font-semibold text-primary tabular-nums">
                  Week {view.currentWeek}
                </span>
              </div>
              <p className="mt-1 text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">
                {money(totals.contract)}
              </p>

              <div className="mt-5 grid gap-3 min-[420px]:grid-cols-2">
                {[
                  { l: 'Due', v: totals.billable, text: 'text-amber-600 dark:text-amber-400' },
                  { l: 'Invoiced', v: totals.billed, text: 'text-chart-1' },
                ].map((s) => (
                  <div key={s.l} className="min-w-0 rounded-lg bg-muted/50 px-3.5 py-3">
                    <p className={TYPE.statLabel}>{s.l}</p>
                    <p className={cn(TYPE.figure, 'mt-1 truncate', s.v > 0 && s.text)}>{money(s.v)}</p>
                    <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                      {share(s.v).toFixed(2)}% of contract
                    </p>
                  </div>
                ))}
              </div>

              <div className="mt-5 flex h-3 w-full overflow-hidden rounded-full bg-muted">
                {FLOW.map((f) => {
                  const w = share(flowValue[f.key]);
                  return w > 0 ? (
                    <div key={f.key} className={cn('animate-bar-grow h-full', f.fill)} style={{ width: `${w}%` }} />
                  ) : null;
                })}
              </div>
            </div>

            <ul className="divide-y self-center border-t pt-1 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-8">
              {FLOW.map((f) => (
                <li key={f.key} className="flex items-center gap-3 py-3">
                  <span className={cn('size-2.5 shrink-0 rounded-full', f.fill)} aria-hidden />
                  <span className="min-w-0 flex-1 text-sm text-muted-foreground">{f.label}</span>
                  <span className={cn('text-sm font-semibold tabular-nums', flowValue[f.key] > 0 && f.text)}>
                    {money(flowValue[f.key])}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </Reveal>

      {view.held && (
        <Reveal delay={MOTION.stagger}>
          <div className="flex items-start gap-3 rounded-lg border border-chart-4/40 bg-chart-4/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>Progress-based milestones wait until weights reach 100%. Manual ones still work.</p>
          </div>
        </Reveal>
      )}

      <Reveal delay={MOTION.stagger * 2}>
        {!editing ? (
          /* ---- The milestones, as the app reads them ---- */
          <Card className="gap-0 py-0">
            <div className="flex items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-6">
              <div className="min-w-0">
                <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">Milestones</h2>
                {terms.length > 0 && (
                  <p className={cn('mt-0.5 text-[13px] font-medium', coverText[storedCover.tone])}>
                    {storedCover.text}
                  </p>
                )}
              </div>
              {canEdit && terms.length > 0 && (
                <button
                  type="button"
                  onClick={startEditing}
                  aria-label="Edit milestones"
                  className="btn-primary inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-4 text-sm font-semibold sm:h-10"
                >
                  <Pencil className="size-4" aria-hidden />
                  <span className="hidden sm:inline">Edit milestones</span>
                  <span className="sm:hidden">Edit</span>
                </button>
              )}
            </div>

            {terms.length === 0 ? (
              <div className="flex flex-col items-center px-6 py-12 text-center">
                <span className="flex size-12 items-center justify-center rounded-full bg-chart-1/10 text-chart-1">
                  <Receipt className="size-6" aria-hidden />
                </span>
                <p className="mt-3 text-[15px] font-semibold">No Payment Milestones yet</p>
                <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                  Set each one up: the work it covers, its value and when it falls due.
                </p>
                {canEdit && (
                  <button
                    type="button"
                    onClick={startEditing}
                    className="btn-primary mt-4 flex h-11 items-center gap-1.5 rounded-lg px-5 text-sm font-semibold"
                  >
                    <Plus className="size-4" aria-hidden />
                    Set up milestones
                  </button>
                )}
              </div>
            ) : (
              <ul className="divide-y">
                {terms.map((t, i) => (
                  <TerminRow
                    key={t.id}
                    t={t}
                    n={i + 1}
                    canEdit={canEdit}
                    pending={pending}
                    currentWeek={view.currentWeek}
                    money={money}
                    conditionText={conditionText(t)}
                    onSave={(p, after) => saveOne(t.id, p, after)}
                  />
                ))}
              </ul>
            )}
            {error && <p className="border-t px-4 py-3 text-sm text-destructive sm:px-6">{error}</p>}
          </Card>
        ) : (
          editor
        )}
      </Reveal>
    </div>
  );
}

type Mode = 'step' | 'issue';

/**
 * One milestone as the app reads it. Its status is three steps, Due, Invoiced, Paid,
 * filled as far as it got (look B, 14 Dec 2026); pressing it opens a panel with the
 * steps as a timeline and the next one's form already open. On hold is a red strip
 * across the top of the row, never a second pill.
 */
function TerminRow({
  t,
  n,
  canEdit,
  pending,
  currentWeek,
  money,
  conditionText,
  onSave,
}: {
  t: TerminRead;
  n: number;
  canEdit: boolean;
  pending: boolean;
  currentWeek: number;
  money: (v: number) => string;
  conditionText: string;
  onSave: (p: Partial<Termin>, after?: () => void) => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('step');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [payNote, setPayNote] = useState('');
  const [noteError, setNoteError] = useState(false);

  const stage = STAGE[stageOf(t)];
  const progress = t.condition.kind !== 'manual' && !t.held;
  const target = t.condition.kind === 'scopeDone' ? 100 : (t.condition.threshold ?? 100);
  const now = t.reached ? target : (t.nowValue ?? 0);
  const fill = target > 0 ? Math.min(100, (now / target) * 100) : 100;
  const due = t.reached || !!t.billed;
  const name = t.name || `Milestone ${n}`;

  function openSheet() {
    setMode('step');
    setDate(today());
    setAmount(String(Math.round(t.billed?.amount ?? t.amount)));
    setNote('');
    setPayNote('');
    setNoteError(false);
    setOpen(true);
  }
  const close = () => setOpen(false);

  function saveStep() {
    const value = Number(amount || 0);
    const pay = { amount: value, date, note: payNote.trim() || undefined };
    if (t.billed) onSave({ paid: pay }, close);
    else onSave({ billed: pay }, close);
  }
  function saveHold() {
    if (!note.trim()) {
      setNoteError(true);
      return;
    }
    onSave({ issue: { note: note.trim(), date: today() } }, close);
  }

  const dueSub = t.reached
    ? t.condition.kind === 'manual'
      ? t.ticked
        ? `Set due ${fmtDate(t.ticked)}`
        : undefined
      : `Since week ${t.reachedWeek ?? currentWeek}`
    : progress
      ? `Now ${(t.nowValue ?? 0).toFixed(2)}% of ${target}%`
      : 'Not due yet';

  const tracker = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className={cn('text-base font-semibold', t.issue ? 'text-bad' : stage.text)}>
          {t.issue ? 'On hold' : stage.label}
        </span>
        <span className="flex items-center gap-0.5 text-sm tabular-nums text-muted-foreground">
          {stage.step} of 3
          {canEdit && <ChevronRight className="size-4" aria-hidden />}
        </span>
      </span>
      <span className="mt-2.5 grid grid-cols-3 gap-1.5">
        {[1, 2, 3].map((i) => (
          <span
            key={i}
            className={cn('h-2 rounded-full', i <= stage.step ? (t.issue ? 'bg-bad' : stage.seg) : 'bg-muted')}
          />
        ))}
      </span>
    </>
  );

  return (
    <li className="px-4 py-5 sm:px-6 sm:py-6">
      {t.issue && <HoldStrip date={t.issue.date} note={t.issue.note} className="mb-3 sm:ml-[3.5rem]" />}
      <div className="flex gap-3 sm:gap-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-chart-1/10 text-base font-semibold tabular-nums text-chart-1">
          {n}
        </span>

        <div className="min-w-0 flex-1">
          {/* The amount sits on the card's right edge in every row, so the column reads down. */}
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p className="min-w-0 text-lg font-semibold sm:text-xl">{name}</p>
            <p className="text-xl font-semibold tabular-nums sm:text-2xl">{money(t.amount)}</p>
          </div>

          <div className="mt-2 grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-8">
            <div className="min-w-0">
              <p className="text-base text-muted-foreground">{conditionText}</p>

              {progress && (
                <div className="mt-2.5 flex items-center gap-3">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn('animate-bar-grow h-full rounded-full', stage.bar)}
                      style={{ width: `${fill}%` }}
                    />
                  </div>
                  <span className="shrink-0 text-sm font-medium tabular-nums text-muted-foreground">
                    {t.reached
                      ? `Due since week ${t.reachedWeek ?? currentWeek}`
                      : `Now ${(t.nowValue ?? 0).toFixed(2)}% of ${target}%`}
                  </span>
                </div>
              )}

              {(t.ticked || t.billed || t.paid) && (
                <p className="mt-2 text-sm tabular-nums text-muted-foreground sm:text-base">
                  {[
                    t.condition.kind === 'manual' && t.ticked && `Set due ${fmtDate(t.ticked)}`,
                    t.billed && `Invoiced ${money(t.billed.amount)} on ${fmtDate(t.billed.date)}`,
                    t.paid && `Paid ${money(t.paid.amount)} on ${fmtDate(t.paid.date)}`,
                    t.paid &&
                      t.billed &&
                      t.paid.amount < t.billed.amount &&
                      `${money(t.billed.amount - t.paid.amount)} short`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              {t.billed?.note && <RowNote label="Invoice note" text={t.billed.note} />}
              {t.paid?.note && <RowNote label="Payment note" text={t.paid.note} />}
              {t.billed && !t.reached && (
                <p className="mt-1 text-[13px] text-amber-700 dark:text-amber-400">Invoiced before due.</p>
              )}
            </div>

            {canEdit ? (
              <button
                type="button"
                onClick={openSheet}
                aria-label={`Status: ${t.issue ? 'On hold' : stage.label}, step ${stage.step} of 3. Update`}
                className={cn(
                  'block w-full rounded-xl border bg-card p-4 text-left shadow-sm transition-colors duration-300 ease-ios hover:bg-muted/40 sm:w-64',
                  t.issue && 'border-bad/40',
                )}
              >
                {tracker}
              </button>
            ) : (
              <div className={cn('w-full rounded-xl border bg-card p-4 sm:w-64', t.issue && 'border-bad/40')}>
                {tracker}
              </div>
            )}
          </div>
        </div>
      </div>

      {canEdit && (
        <SoftSheet open={open} onClose={close} side label={`Update ${name}`} className="flex flex-col px-0 pb-0 sm:pt-0">
          <div className="flex items-start gap-3 px-5 pb-3 pt-1 sm:pt-5">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-muted-foreground">Milestone {n}</p>
              <p className="mt-0.5 text-lg font-semibold">{name}</p>
              <p className="text-[15px] font-semibold tabular-nums text-muted-foreground">{money(t.amount)}</p>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-muted"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>

          {t.issue && <HoldStrip date={t.issue.date} note={t.issue.note} className="mx-5 mb-3" />}

          {mode === 'issue' ? (
            <div className="space-y-3 px-5 pb-5">
              <p className="text-[15px] font-semibold">Reason for hold</p>
              <div>
                <Textarea
                  autoFocus
                  rows={3}
                  value={note}
                  aria-invalid={noteError}
                  placeholder="e.g. Client wants a revised progress report"
                  onChange={(e) => {
                    setNote(e.target.value);
                    if (e.target.value.trim()) setNoteError(false);
                  }}
                  className="text-base md:text-sm"
                />
                {noteError && <p className="mt-1.5 text-sm text-bad">Write the reason first.</p>}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setMode('step')} className="btn-cancel h-11 rounded-lg text-sm">
                  Back
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={saveHold}
                  className="h-11 rounded-lg bg-bad text-sm font-semibold text-white disabled:opacity-50"
                >
                  {pending ? 'Saving…' : 'Put on hold'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <ol className="px-5 pb-2">
                <TimelineStep state={due ? 'done' : 'current'} title="Due" sub={dueSub}>
                  {!due && t.condition.kind === 'manual' && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => onSave({ ticked: today() }, close)}
                      className="btn-primary mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-lg text-sm font-semibold"
                    >
                      <Check className="size-4" aria-hidden />
                      Set due
                    </button>
                  )}
                  {!due && t.condition.kind !== 'manual' && (
                    <p className="mt-1 text-[13px] text-muted-foreground">Invoice early only if the contract allows.</p>
                  )}
                </TimelineStep>
                <TimelineStep
                  state={t.billed ? 'done' : due ? 'current' : 'next'}
                  title="Invoiced"
                  sub={t.billed ? `${money(t.billed.amount)} · ${fmtDate(t.billed.date)}` : undefined}
                  note={t.billed?.note}
                >
                  {!t.billed && (due || t.condition.kind !== 'manual') && (
                    <StepForm
                      label="Invoice amount"
                      dateLabel="Invoice date"
                      action="Mark invoiced"
                      primary={due}
                      amount={amount}
                      setAmount={setAmount}
                      date={date}
                      setDate={setDate}
                      note={payNote}
                      setNote={setPayNote}
                      pending={pending}
                      onSave={saveStep}
                    />
                  )}
                </TimelineStep>
                <TimelineStep
                  last
                  state={t.paid ? 'done' : t.billed ? 'current' : 'next'}
                  title="Paid"
                  sub={t.paid ? `${money(t.paid.amount)} · ${fmtDate(t.paid.date)}` : undefined}
                  note={t.paid?.note}
                >
                  {t.billed && !t.paid && (
                    <StepForm
                      label="Amount received"
                      dateLabel="Date received"
                      action="Mark paid"
                      primary
                      amount={amount}
                      setAmount={setAmount}
                      date={date}
                      setDate={setDate}
                      note={payNote}
                      setNote={setPayNote}
                      pending={pending}
                      onSave={saveStep}
                    />
                  )}
                </TimelineStep>
              </ol>

              <div className="mt-auto grid grid-cols-2 gap-2 border-t p-5">
                {t.paid ? (
                  <SheetPress disabled={pending} onClick={() => onSave({ paid: null }, close)}>
                    Undo payment
                  </SheetPress>
                ) : t.billed ? (
                  <SheetPress disabled={pending} onClick={() => onSave({ billed: null }, close)}>
                    Undo invoice
                  </SheetPress>
                ) : t.condition.kind === 'manual' && t.ticked ? (
                  <SheetPress disabled={pending} onClick={() => onSave({ ticked: null }, close)}>
                    Set not due
                  </SheetPress>
                ) : (
                  <span />
                )}
                {t.issue ? (
                  <SheetPress red disabled={pending} onClick={() => onSave({ issue: null }, close)}>
                    Release hold
                  </SheetPress>
                ) : (
                  <SheetPress red onClick={() => setMode('issue')}>
                    Put on hold
                  </SheetPress>
                )}
              </div>
            </>
          )}
        </SoftSheet>
      )}
    </li>
  );
}

function SheetPress({
  red,
  disabled,
  onClick,
  children,
}: {
  red?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'h-11 rounded-lg text-sm disabled:opacity-50',
        red ? 'border border-bad/40 font-semibold text-bad hover:bg-bad-soft' : 'btn-cancel',
      )}
    >
      {children}
    </button>
  );
}

/** A note written with an invoice or a payment, on the milestone card. */
function RowNote({ label, text }: { label: string; text: string }) {
  return (
    <p className="mt-1 text-[13px] break-words text-foreground/80">
      <span className="font-medium text-muted-foreground">{label}:</span> {text}
    </p>
  );
}

/** On hold: one solid red strip with the date and the reason, the loudest thing on the row. */
function HoldStrip({ date, note, className }: { date: string; note: string; className?: string }) {
  return (
    <div
      className={cn('flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-bad px-3 py-2 text-sm text-white', className)}
    >
      <Pause className="size-4 shrink-0 fill-current" aria-hidden />
      <span className="font-semibold">On hold since {fmtDate(date)}</span>
      <span className="text-white/90">{note}</span>
    </div>
  );
}

function TimelineStep({
  state,
  last,
  title,
  sub,
  note,
  children,
}: {
  state: 'done' | 'current' | 'next';
  last?: boolean;
  title: string;
  sub?: string;
  note?: string;
  children?: React.ReactNode;
}) {
  return (
    <li className="relative flex gap-3 pb-4">
      {!last && <span className="absolute top-8 bottom-0 left-[13px] w-0.5 bg-chart-1/30" aria-hidden />}
      <span
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-full',
          state === 'done' && 'bg-chart-1 text-white',
          state === 'current' && 'border-2 border-chart-1 bg-card',
          state === 'next' && 'border-2 border-border bg-card',
        )}
      >
        {state === 'done' && <Check className="size-4" aria-hidden />}
        {state === 'current' && <span className="size-2.5 rounded-full bg-chart-1" />}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className={cn('text-[15px] font-semibold', state === 'next' && 'text-muted-foreground')}>{title}</p>
        {sub && <p className="text-[13px] tabular-nums text-muted-foreground">{sub}</p>}
        {note && (
          <p className="mt-1.5 rounded-md bg-muted/60 px-2.5 py-1.5 text-[13px] break-words text-foreground/80">{note}</p>
        )}
        {children}
      </div>
    </li>
  );
}

/** The next step's amount and date, already open in the panel. */
function StepForm({
  label,
  dateLabel,
  action,
  primary,
  amount,
  setAmount,
  date,
  setDate,
  note,
  setNote,
  pending,
  onSave,
}: {
  label: string;
  dateLabel: string;
  action: string;
  primary: boolean;
  amount: string;
  setAmount: (v: string) => void;
  date: string;
  setDate: (v: string) => void;
  note: string;
  setNote: (v: string) => void;
  pending: boolean;
  onSave: () => void;
}) {
  return (
    <div className="mt-3 space-y-3">
      <Labelled label={label}>
        <div className="flex items-center rounded-lg border bg-card">
          <MoneyInput defaultValue={amount} resetKey={action} onValueChange={setAmount} className={inBox} />
        </div>
      </Labelled>
      <div className="min-w-0">
        <span className="mb-1.5 block text-[13px] font-medium text-muted-foreground">{dateLabel}</span>
        <DateField value={date} onChange={(v) => setDate(v || today())} className={box} />
      </div>
      <Labelled label="Note (optional)">
        <Textarea
          rows={2}
          maxLength={300}
          value={note}
          placeholder="e.g. INV-024, sent to the client's finance team"
          onChange={(e) => setNote(e.target.value)}
          className="text-base md:text-sm"
        />
      </Labelled>
      <button
        type="button"
        disabled={pending}
        onClick={onSave}
        className={cn(
          'flex h-11 w-full items-center justify-center gap-1.5 rounded-lg text-sm font-semibold',
          primary ? 'btn-primary' : 'btn-cancel',
        )}
      >
        <Check className="size-4" aria-hidden />
        {pending ? 'Saving…' : action}
      </button>
    </div>
  );
}

/** A percent box that can be emptied while typing; an empty box counts as 0. */
function PercentBox({
  value,
  onValue,
  className,
}: {
  value: number;
  onValue: (v: number) => void;
  className?: string;
}) {
  const [text, setText] = useState(value ? String(value) : '');
  // A figure set from outside (Fill what is left) replaces what is in the box.
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (Number(text.replace(',', '.') || 0) !== value) setText(value ? String(value) : '');
  }
  return (
    <input
      inputMode="decimal"
      placeholder="0"
      className={className}
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const next = e.target.value;
        if (!/^\d{0,3}([.,]\d{0,2})?$/.test(next)) return;
        setText(next);
        onValue(Number(next.replace(',', '.') || 0));
      }}
    />
  );
}

/** One question of a milestone: an icon and a label over the answer, the hint on the same line. */
function Field({
  icon: Icon,
  label,
  hint,
  className,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <div className="mb-1.5 flex items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-chart-1/10 text-chart-1">
          <Icon className="size-3.5" aria-hidden />
        </span>
        <span className="text-sm font-semibold">{label}</span>
        {hint && <span className="min-w-0 truncate text-[13px] text-muted-foreground">· {hint}</span>}
      </div>
      {children}
    </div>
  );
}

function Labelled({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <label className={cn('block min-w-0', className)}>
      <span className="mb-1.5 block text-[13px] font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
