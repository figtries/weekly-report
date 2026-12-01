/**
 * Proves a plan typed for one week wins over the dates for that week only, and
 * that "Use dates" puts it back exactly (1 Dec 2026, `wbs_nodes.plan_weeks`).
 *
 * Run: node --import ./scripts/ts-resolve.mjs scripts/verify-plan-weeks.ts
 */
import os from 'node:os';
import path from 'node:path';

import { copyDbFixture } from './db-fixture.ts';

const work = path.join(os.tmpdir(), `verify-plan-weeks-${process.pid}.db`);
copyDbFixture('data/report.db', work);
process.env.REPORT_DB_PATH = work;

const { buildProjectDashboardData } = await import('../lib/dashboard-db.ts');
const { setPlanWeekSqlite } = await import('../lib/progress-sqlite.ts');
const { buildLeafWeekLog } = await import('../lib/week-log.ts');
const { parsePlanWeeks } = await import('../lib/plan-curve.ts');

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? '  ' + detail : ''}`);
  }
};
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

check('parse drops junk', JSON.stringify(parsePlanWeeks('{"3":40,"x":5,"4":"7","5":150}')) === '{"3":40,"5":100}');
check('parse empty is undefined', parsePlanWeeks('{}') === undefined && parsePlanWeeks('nope') === undefined);

const PID = 'pmtygg3od7c19';
const before = buildProjectDashboardData(PID);
if (!before) throw new Error('PHSS Samberah is not in data/report.db');
const leaf = before.db.wbsItems.find((i) => i.bobot > 0 && !before.db.wbsItems.some((c) => c.parentId === i.id))!;
const W = 3;
const wf = (d: typeof before, w: number) => d.db.weeks.find((x) => x.week === w)!.leafData[leaf.id].targetWF;

setPlanWeekSqlite(PID, leaf.id, W, 42.5);
const typed = buildProjectDashboardData(PID)!;
check('typed week uses the typed plan', near(wf(typed, W), (leaf.bobot * 42.5) / 100), `${wf(typed, W)}`);
check('other weeks keep the dates', near(wf(typed, W + 1), wf(before, W + 1)) && near(wf(typed, W - 1), wf(before, W - 1)));
const log = buildLeafWeekLog(typed.db, leaf.id, { signedWeeks: new Set(), editable: true })!;
const row = log.rows.find((r) => r.week === W)!;
check('log shows typed plan', row.planTyped && row.planPct === 42.5, JSON.stringify(row));
check('log marks other weeks as from dates', !log.rows.find((r) => r.week === W + 1)!.planTyped);

setPlanWeekSqlite(PID, leaf.id, W, null);
const back = buildProjectDashboardData(PID)!;
check('Use dates restores the plan', near(wf(back, W), wf(before, W)));

let refused = false;
try {
  setPlanWeekSqlite('not-this-project', leaf.id, W, 10);
} catch {
  refused = true;
}
check('another project cannot write this leaf', refused);

console.log(failed ? `${failed} check(s) failed` : 'verify-plan-weeks: all checks passed');
process.exit(failed ? 1 : 0);
