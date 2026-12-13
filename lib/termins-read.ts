import { eq } from 'drizzle-orm';

import { buildProjectDashboardData } from './dashboard-db';
import { getWeekRollup, type WeekRollup } from './data';
import { currentWeekOf } from './current-week';
import { db, schema } from './sqlite';
import { parseTermins, readTermins, type Condition, type Termin, type TerminRead, type TerminTotals } from './termins';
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
  /** Every WBS row, for the "Billable when" pickers. */
  nodes: { id: string; label: string }[];
}

function findNode(roots: RollupNode[], id: string): RollupNode | null {
  for (const r of roots) {
    if (r.id === id) return r;
    const hit = findNode(r.children, id);
    if (hit) return hit;
  }
  return null;
}

/**
 * Null when the project does not exist or has no weekly data yet. The percentages
 * are the rollup's own: `grandTotal.curProgressPct` for the project, a node's
 * `curProgressPct` for a work package or activity. Same figures as Data Overall.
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

  const valueAt = (week: number, c: Condition): number | null => {
    if (!gate.ok) return null;
    const r = rollupAt(week);
    if (!r) return null;
    if (c.kind === 'project') return r.grandTotal.curProgressPct;
    if (c.kind === 'node' && c.nodeId) {
      const n = findNode(r.roots, c.nodeId);
      return n ? n.curProgressPct : null;
    }
    return null;
  };

  const contract = row.contract ?? 0;
  const raw = parseTermins(row.raw);
  const { terms, totals } = readTermins(raw, contract, built.weeks, currentWeek, valueAt);

  return {
    projectName: row.name,
    currency: row.currency,
    contract,
    currentWeek,
    held: !gate.ok,
    raw,
    terms,
    totals,
    nodes: pdb.wbsItems.map((i) => ({ id: i.id, label: `${i.wbsCode} ${i.deskripsi}` })),
  };
}

/** The WBS row ids a project has, for the server's check on a saved list. */
export function nodeIdsOf(projectId: string): Set<string> | null {
  const built = buildProjectDashboardData(projectId);
  return built ? new Set(built.db.wbsItems.map((i) => i.id)) : null;
}
