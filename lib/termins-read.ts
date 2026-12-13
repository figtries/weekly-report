import { eq } from 'drizzle-orm';

import { buildProjectDashboardData } from './dashboard-db';
import { getWeekRollup, type WeekRollup } from './data';
import { currentWeekOf } from './current-week';
import { db, schema } from './sqlite';
import { parseTermins, readTermins, topOf, type Termin, type TerminRead, type TerminTotals } from './termins';
import { deriveWeights } from './weights';
import { loadWeightNodes } from './weights-read';
import { weightGate } from './weight-gate';
import type { RollupNode } from './rollup';

/** Everything the Billing screen shows for one project. Server-only: it carries money. */
export interface BillingView {
  projectName: string;
  currency: string;
  contract: number;
  currentWeek: number;
  /** The weights do not close yet: progress conditions are held, not judged. */
  held: boolean;
  raw: Termin[];
  terms: TerminRead[];
  totals: TerminTotals;
  /** Every WBS row in plan order, with its budget, for the plan picker and the value. */
  nodes: PlanNode[];
}

export interface PlanNode {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  /** Money: the row's budget, or its rows added up (`WeightResult.valueOf`). */
  value: number;
  isLeaf: boolean;
}

function findNode(roots: RollupNode[], id: string): RollupNode | null {
  for (const r of roots) {
    if (r.id === id) return r;
    const hit = findNode(r.children, id);
    if (hit) return hit;
  }
  return null;
}

function leavesOf(n: RollupNode): RollupNode[] {
  return n.children.length ? n.children.flatMap(leavesOf) : [n];
}

/**
 * Null when the project does not exist or has no weekly data yet. The percentages
 * are the rollup's own: `grandTotal.curProgressPct` for the project, and for a
 * part of the plan the rollup's formula over its top rows (weight points done over
 * weight), so one row reads exactly its Data Overall figure.
 */
export function billingViewOf(projectId: string): BillingView | null {
  const built = buildProjectDashboardData(projectId);
  const row = db
    .select({
      name: schema.projects.name,
      contract: schema.projects.contractValue,
      currency: schema.projects.currency,
      raw: schema.projects.termins,
    })
    .from(schema.projects)
    .where(eq(schema.projects.id, projectId))
    .all()[0];
  if (!built || !row) return null;

  const pdb = built.db;
  const currentWeek = currentWeekOf(pdb);
  const gate = weightGate(pdb.wbsItems);
  const rollups = new Map<number, WeekRollup | null>();
  const rollupAt = (w: number) => {
    if (!rollups.has(w)) rollups.set(w, getWeekRollup(pdb, w));
    return rollups.get(w) ?? null;
  };

  const parent = new Map(pdb.wbsItems.map((i) => [i.id, i.parentId]));
  const parentOf = (id: string) => parent.get(id);

  const valueAt = (week: number, t: Termin): number | null => {
    if (!gate.ok) return null;
    const r = rollupAt(week);
    if (!r) return null;
    if (t.condition.kind === 'project') return r.grandTotal.curProgressPct;
    const top = topOf(t.scope, parentOf)
      .map((id) => findNode(r.roots, id))
      .filter((n): n is RollupNode => !!n);
    if (top.length === 0) return null;
    if (t.condition.kind === 'scopeDone') {
      const done = top.flatMap(leavesOf).every((l) => l.curProgressPct >= 100);
      if (done) return 100;
    }
    const weight = top.reduce((s, n) => s + n.bobot, 0);
    const pct =
      weight > 0
        ? (top.reduce((s, n) => s + n.curWF, 0) / weight) * 100
        : top.reduce((s, n) => s + n.curProgressPct, 0) / top.length;
    // "Every row finished" is never reached by a rounded combined figure.
    return t.condition.kind === 'scopeDone' ? Math.min(pct, 99.99) : pct;
  };

  const contract = row.contract ?? 0;
  const money = deriveWeights(loadWeightNodes(projectId), contract || undefined).valueOf;
  const budget = (scope: string[]) => topOf(scope, parentOf).reduce((s, id) => s + (money.get(id) ?? 0), 0);
  const raw = parseTermins(row.raw);
  const { terms, totals } = readTermins(raw, contract, built.weeks, currentWeek, valueAt, budget);
  const parents = new Set(pdb.wbsItems.map((i) => i.parentId).filter(Boolean));

  return {
    projectName: row.name,
    currency: row.currency,
    contract,
    currentWeek,
    held: !gate.ok,
    raw,
    terms,
    totals,
    nodes: [...pdb.wbsItems]
      .sort((a, b) => a.order - b.order)
      .map((i) => ({
        id: i.id,
        parentId: i.parentId,
        code: i.wbsCode,
        name: i.deskripsi,
        value: money.get(i.id) ?? 0,
        isLeaf: !parents.has(i.id),
      })),
  };
}

/** The WBS row ids a project has, for the server's check on a saved list. */
export function nodeIdsOf(projectId: string): Set<string> | null {
  const built = buildProjectDashboardData(projectId);
  return built ? new Set(built.db.wbsItems.map((i) => i.id)) : null;
}
