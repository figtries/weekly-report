/**
 * Billing termins (spec docs/superpowers/specs/2026-12-13-billing-termin-design.md).
 *
 * Pure: no store, no clock. The project sets its termins up; the app only watches
 * them. A termin is a PART OF THE PLAN (`scope`, WBS row ids): its money defaults
 * to those rows' budgets and its condition reads their combined progress. Both
 * figures come from the caller (`budget`, `valueAt`), so nothing here is a figure
 * this file computes on its own.
 */

/**
 * 'scope': the scoped rows together reach `threshold` %.
 * 'scopeDone': every row in the scope is finished.
 * 'project': project progress reaches `threshold` %.
 * 'manual': a person ticks it.
 */
export type ConditionKind = 'project' | 'scope' | 'scopeDone' | 'manual';

export interface Condition {
  kind: ConditionKind;
  /** For 'project' and 'scope': the progress % that makes the termin billable. */
  threshold?: number;
}

export interface Payment {
  amount: number;
  date: string;
  /** What a person wrote with it (an invoice number, who it went to). Optional. */
  note?: string;
}

export interface Issue {
  note: string;
  date: string;
}

/** 'budget' = the scoped rows' budgets added up; the other two are typed. */
export type ValueKind = 'budget' | 'percent' | 'amount';

export interface Termin {
  id: string;
  name: string;
  /** WBS row ids: headings or activities. A ticked heading covers its rows. */
  scope: string[];
  valueKind: ValueKind;
  /** A percent of the contract or an amount; ignored for 'budget'. */
  value: number;
  condition: Condition;
  /** Manual condition only: the date a person ticked it, else null. */
  ticked: string | null;
  billed: Payment | null;
  paid: Payment | null;
  /** Something holds the billing up. One active note, set by a person. */
  issue: Issue | null;
}

/** Money for a scope, from the project's budgets. */
export type BudgetOf = (scope: string[]) => number;

export interface TerminRead extends Termin {
  /** The termin's money. */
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

/** The scope without rows that sit under another scoped row, so nothing counts twice. */
export function topOf(scope: string[], parentOf: (id: string) => string | null | undefined): string[] {
  const set = new Set(scope);
  return [...set].filter((id) => {
    for (let p = parentOf(id); p; p = parentOf(p)) if (set.has(p)) return false;
    return true;
  });
}

export function amountOf(t: Pick<Termin, 'valueKind' | 'value' | 'scope'>, contract: number, budget: BudgetOf): number {
  if (t.valueKind === 'budget') return budget(t.scope ?? []);
  return t.valueKind === 'percent' ? (contract * t.value) / 100 : t.value;
}

/** Stored as JSON on projects.termins. A broken or absent value reads as no termins. */
export function parseTermins(raw: string | null | undefined): Termin[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(upgrade) : [];
  } catch {
    return [];
  }
}

type Stored = Omit<Termin, 'condition'> & { condition?: { kind: string; threshold?: number; nodeId?: string } };

/** The first cut stored a single `nodeId` under a 'node' condition and no scope. */
function upgrade(t: Stored): Termin {
  const { nodeId, kind = 'manual', threshold } = t.condition ?? {};
  const scope = Array.isArray(t.scope) ? t.scope : nodeId ? [nodeId] : [];
  const condition: Condition =
    kind === 'node' ? { kind: 'scope', threshold } : kind === 'manual' ? { kind } : { kind: kind as ConditionKind, threshold };
  return { ...t, scope, issue: t.issue ?? null, condition };
}

export function totalsOf(list: Termin[], contract: number, budget: BudgetOf): TerminTotals {
  const pctOf = (t: Termin) => (contract > 0 ? (amountOf(t, contract, budget) / contract) * 100 : 0);
  const totalPct = round2(list.reduce((s, t) => s + (t.valueKind === 'percent' ? t.value : pctOf(t)), 0));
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
 * The read model the screen draws. `valueAt(week, termin)` returns the progress
 * percent its condition reads for that week, or null when it cannot be judged
 * (weights open).
 */
export function readTermins(
  list: Termin[],
  contract: number,
  weeks: number[],
  currentWeek: number,
  valueAt: (week: number, t: Termin) => number | null,
  budget: BudgetOf
): { terms: TerminRead[]; totals: TerminTotals } {
  const sorted = [...weeks].sort((a, b) => a - b).filter((w) => w <= currentWeek);
  const terms: TerminRead[] = list.map((t) => {
    const amount = amountOf(t, contract, budget);
    const threshold = t.condition.kind === 'scopeDone' ? 100 : (t.condition.threshold ?? 0);
    let reachedWeek: number | null = null;
    let held = false;

    if (t.condition.kind === 'manual') {
      if (t.ticked) reachedWeek = currentWeek;
    } else {
      for (const w of sorted) {
        const v = valueAt(w, t);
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

    const nowValue = t.condition.kind === 'manual' ? null : valueAt(currentWeek, t);
    return {
      ...t,
      amount,
      reached: reachedWeek !== null,
      reachedWeek,
      nowValue,
      held: held && reachedWeek === null,
    };
  });

  const totals = totalsOf(list, contract, budget);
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
    if (!t.name.trim()) return 'Every payment milestone needs a name';
    const scoped = t.condition.kind === 'scope' || t.condition.kind === 'scopeDone' || t.valueKind === 'budget';
    if (scoped && t.scope.length === 0) return `${t.name}: choose the work it covers`;
    if (t.valueKind !== 'budget') {
      if (!Number.isFinite(t.value) || t.value < 0) return `${t.name}: value must be 0 or more`;
      if (t.valueKind === 'percent' && t.value > 100) return `${t.name}: a percent cannot pass 100`;
    }
    if (t.condition.kind === 'project' || t.condition.kind === 'scope') {
      const th = t.condition.threshold ?? NaN;
      if (!Number.isFinite(th) || th < 0 || th > 100) return `${t.name}: the progress must be 0 to 100%`;
    }
    if (t.issue && !t.issue.note.trim()) return `${t.name}: say what the issue is`;
  }
  return null;
}

/** The gap line under the setup: null when the termins make exactly 100%. */
export function gapMessageOf(list: Termin[], contract: number, budget: BudgetOf): string | null {
  if (list.length === 0) return null;
  const { gapPct } = totalsOf(list, contract, budget);
  if (Math.abs(gapPct) <= 0.01) return null;
  return gapPct > 0 ? `Short by ${gapPct}% of the contract` : `Over by ${-gapPct}% of the contract`;
}

/** For each termin index, the other termins sharing a row with it. A reminder, never a refusal. */
export function overlapsOf(list: Termin[], parentOf: (id: string) => string | null | undefined): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const covers = (a: string, b: string) => {
    for (let p: string | null | undefined = b; p; p = parentOf(p)) if (p === a) return true;
    return false;
  };
  list.forEach((t, i) =>
    list.forEach((u, j) => {
      if (i !== j && t.scope.some((a) => u.scope.some((b) => covers(a, b) || covers(b, a)))) {
        out.set(i, [...(out.get(i) ?? []), j]);
      }
    })
  );
  return out;
}
