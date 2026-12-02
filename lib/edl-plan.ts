import { and, eq, isNotNull } from 'drizzle-orm';

import { buildProjectDashboardData } from './dashboard-db';
import { getWeekRollup } from './data';
import { getEdlFollow, trendOf } from './register';
import type { RegisterNode, RegisterSummary } from './register-shared';
import { findNode } from './rollup';
import { db, schema } from './sqlite';

/**
 * An EDL that follows the plan reads its PLAN and its TOTAL from Data Overall
 * (2 Dec 2026, "ambil dari Projects").
 *
 * The register's own plan came from per-document plan dates, which the
 * client's EDL hardly carries: Petrogas showed 16.4% against Data Overall's
 * 100% for the same engineering, two plans for one piece of work. Following,
 * each discipline's plan is its linked activity's, from the Projects dates,
 * and the total is weighted by those activities' weights, exactly as Data
 * Overall rolls them up, so the two screens print one figure. A discipline's
 * ACTUAL stays the documents' (it is the same number Data Overall reads).
 * An EDL that does not follow keeps the document plan dates; nothing else
 * could give it a plan.
 */
export function withPlanFromProjects(
  projectId: string,
  summary: RegisterSummary,
  tree: RegisterNode[],
): { summary: RegisterSummary; tree: RegisterNode[] } {
  if (!getEdlFollow(projectId).follows) return { summary, tree };

  const links = db.select({ id: schema.wbsNodes.id, cat: schema.wbsNodes.linkedCategoryId })
    .from(schema.wbsNodes)
    .where(and(eq(schema.wbsNodes.projectId, projectId), eq(schema.wbsNodes.isLeaf, true), isNotNull(schema.wbsNodes.linkedCategoryId)))
    .all();
  const roots = new Set(tree.map((n) => n.id));
  const leafOf = new Map(links.filter((l) => roots.has(l.cat!)).map((l) => [l.cat!, l.id]));
  if (leafOf.size === 0) return { summary, tree };

  const data = buildProjectDashboardData(projectId);
  if (!data) return { summary, tree };

  /** Each linked activity's weight, plan % and actual % in one week, as Data Overall rolls it. */
  const weekOf = (week: number) => {
    const rollup = getWeekRollup(data.db, week);
    if (!rollup) return null;
    const rows = [...leafOf].flatMap(([cat, id]) => {
      const n = findNode(rollup.roots, id);
      return n && n.bobot > 0
        ? [{ cat, bobot: n.bobot, plan: (n.targetWF / n.bobot) * 100, actual: n.curProgressPct }]
        : [];
    });
    const weight = rows.reduce((a, r) => a + r.bobot, 0);
    if (weight === 0) return null;
    const mean = (k: 'plan' | 'actual') => rows.reduce((a, r) => a + r.bobot * r[k], 0) / weight;
    return { rows, plan: mean('plan'), actual: mean('actual') };
  };

  const series = summary.series.map((p) => {
    const w = weekOf(p.weekNo);
    return w ? { ...p, plan: w.plan, actual: w.actual } : { ...p, plan: null };
  });
  const now = weekOf(summary.asOfWeek);
  if (!now) return { summary, tree };

  const previous = series.find((p) => p.weekNo === summary.asOfWeek - 1)?.actual ?? 0;
  const planOf = new Map(now.rows.map((r) => [r.cat, r.plan]));

  return {
    summary: {
      ...summary,
      series,
      actual: now.actual,
      plan: now.plan,
      deviation: now.actual - now.plan,
      thisWeek: now.actual - previous,
      // The plan is the Projects dates now; document plan dates no longer count.
      planGaps: 0,
    },
    tree: tree.map((n) => {
      const plan = planOf.get(n.id);
      if (plan === undefined) return n;
      const deviation = n.actual - plan;
      return { ...n, plan, deviation, trend: trendOf(deviation) };
    }),
  };
}
