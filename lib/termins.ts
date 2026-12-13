/**
 * Billing termins (spec docs/superpowers/specs/2026-12-13-billing-termin-design.md).
 *
 * Pure: no store, no clock. The project sets its termins up; the app only watches
 * them. Progress comes from the caller (`valueAt`, read off the weekly rollup), so
 * "Reached" is never a figure this file computes itself.
 */

export type ConditionKind = 'project' | 'node' | 'manual';

export interface Condition {
  kind: ConditionKind;
  /** For 'node': a WBS node (a work package or an activity). */
  nodeId?: string;
  /** For 'project' and 'node': the progress % that makes the termin billable. */
  threshold?: number;
}

export interface Payment {
  amount: number;
  date: string;
}

export interface Termin {
  id: string;
  name: string;
  valueKind: 'percent' | 'amount';
  /** A percent of the contract, or an amount in the contract's currency. */
  value: number;
  condition: Condition;
  /** Manual terminal only: the date a person ticked it, else null. */
  ticked: string | null;
  billed: Payment | null;
  paid: Payment | null;
}

export interface TerminRead extends Termin {
  /** The termin's money, from the contract value. */
  amount: number;
  /** A week at or before the current one met the condition (or it was ticked). */
  reached: boolean;
  reachedWeek: number | null;
  /** The figure now, for a progress condition; null while held or manual. */
  nowValue: number | null;
  /** True while the weights do not close: progress conditions cannot be judged. */
  held: boolean;
}

export interface TerminTotals {
  contract: number;
  billable: number;
  billed: number;
  paid: number;
  notBilledYet: number;
  unpaid: number;
  /** Percent of contract the termins add up to. Must be 100. */
  totalPct: number;
  gapPct: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function amountOf(t: Pick<Termin, 'valueKind' | 'value'>, contract: number): number {
  return t.valueKind === 'percent' ? (contract * t.value) / 100 : t.value;
}

/** Stored as JSON on projects.termins. A broken or absent value reads as no termins. */
export function parseTermins(raw: string | null | undefined): Termin[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as Termin[]) : [];
  } catch {
    return [];
  }
}

export function totalsOf(list: Termin[], contract: number): TerminTotals {
  const pctOf = (t: Termin) =>
    t.valueKind === 'percent' ? t.value : contract > 0 ? (t.value / contract) * 100 : 0;
  const totalPct = round2(list.reduce((s, t) => s + pctOf(t), 0));
  return {
    contract,
    billable: 0,
    billed: list.reduce((s, t) => s + (t.billed?.amount ?? 0), 0),
    paid: list.reduce((s, t) => s + (t.paid?.amount ?? 0), 0),
    notBilledYet: 0,
    unpaid: 0,
    totalPct,
    gapPct: round2(100 - totalPct),
  };
}

/**
 * The read model the screen draws. `valueAt(week, condition)` returns the progress
 * percent for that week, or null when it cannot be judged (weights open).
 */
export function readTermins(
  list: Termin[],
  contract: number,
  weeks: number[],
  currentWeek: number,
  valueAt: (week: number, c: Condition) => number | null
): { terms: TerminRead[]; totals: TerminTotals } {
  const sorted = [...weeks].sort((a, b) => a - b).filter((w) => w <= currentWeek);
  const terms: TerminRead[] = list.map((t) => {
    const amount = amountOf(t, contract);
    const threshold = t.condition.threshold ?? 0;
    let reachedWeek: number | null = null;
    let held = false;

    if (t.condition.kind === 'manual') {
      if (t.ticked) reachedWeek = currentWeek;
    } else {
      for (const w of sorted) {
        const v = valueAt(w, t.condition);
        if (v === null) {
          held = true;
          break;
        }
        if (v >= threshold) {
          reachedWeek = w;
          break;
        }
      }
    }

    const nowValue = t.condition.kind === 'manual' ? null : valueAt(currentWeek, t.condition);
    return {
      ...t,
      amount,
      reached: reachedWeek !== null,
      reachedWeek,
      nowValue,
      held: held && reachedWeek === null,
    };
  });

  const totals = totalsOf(list, contract);
  totals.billable = terms.filter((t) => t.reached).reduce((s, t) => s + t.amount, 0);
  totals.notBilledYet = terms.filter((t) => t.reached && !t.billed).reduce((s, t) => s + t.amount, 0);
  totals.unpaid = terms.reduce((s, t) => s + ((t.billed?.amount ?? 0) - (t.paid?.amount ?? 0)), 0);
  return { terms, totals };
}

/**
 * Whether a list is well formed enough to store. Null = fine. A list that does not
 * add up to 100% is still stored: that is a reminder on screen, never a refusal.
 */
export function shapeProblemOf(list: Termin[]): string | null {
  for (const t of list) {
    if (!t.name.trim()) return 'Every termin needs a name';
    if (!Number.isFinite(t.value) || t.value < 0) return `${t.name}: value must be 0 or more`;
    if (t.valueKind === 'percent' && t.value > 100) return `${t.name}: a percent cannot pass 100`;
    if (t.condition.kind !== 'manual') {
      const th = t.condition.threshold ?? NaN;
      if (!Number.isFinite(th) || th < 0 || th > 100) return `${t.name}: the threshold must be 0 to 100`;
      if (t.condition.kind === 'node' && !t.condition.nodeId) return `${t.name}: pick the work package or activity`;
    }
  }
  return null;
}

/** The gap line under the setup: null when the termins make exactly 100%. */
export function gapMessageOf(list: Termin[], contract: number): string | null {
  if (list.length === 0) return null;
  const { totalPct, gapPct } = totalsOf(list, contract);
  if (Math.abs(gapPct) <= 0.01) return null;
  return gapPct > 0 ? `Short by ${gapPct}% of the contract` : `Over by ${-gapPct}% of the contract`;
}
