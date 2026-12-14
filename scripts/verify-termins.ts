/**
 * Proof for billing termins (docs/superpowers/specs/2026-12-13-billing-termin-design.md).
 * Pure logic only: the access check and the store are exercised in the app.
 * Run: node --import ./scripts/ts-resolve.mjs scripts/verify-termins.ts
 */
import assert from 'node:assert/strict';
import { gapMessageOf, overlapsOf, parseTermins, readTermins, shapeProblemOf, topOf, type Termin } from '../lib/termins.ts';

const CONTRACT = 1_000_000_000;
const noBudget = () => 0;
const base = (over: Partial<Termin>): Termin => ({
  id: 'x',
  name: 'T',
  valueKind: 'percent',
  value: 0,
  scope: [],
  condition: { kind: 'manual' },
  ticked: null,
  billed: null,
  paid: null,
  issue: null,
  ...over,
});

// Project progress by week: 20, 35, 58, 62. Any node stays at 10.
const figure = (week: number, t: Termin) => {
  if (t.condition.kind === 'project') return [20, 35, 58, 62][week - 1] ?? null;
  return 10;
};

const terms: Termin[] = [
  base({ id: 'a', name: 'Down payment', value: 10, condition: { kind: 'manual' }, ticked: '2026-01-05' }),
  base({
    id: 'b',
    name: 'Progress 30%',
    value: 20,
    condition: { kind: 'project', threshold: 30 },
    billed: { amount: 200_000_000, date: '2026-03-01' },
  }),
  base({ id: 'c', name: 'Progress 60%', value: 20, condition: { kind: 'project', threshold: 60 } }),
  base({ id: 'd', name: 'Pile 90%', value: 50, scope: ['pile'], condition: { kind: 'scope', threshold: 90 } }),
];

// The current week is 3: week 4 (62%) is beyond it and must not count.
const { terms: read, totals } = readTermins(terms, CONTRACT, [1, 2, 3, 4], 3, figure, noBudget);

assert.equal(read[0].reached, true); // manual, ticked
assert.equal(read[1].reachedWeek, 2); // 35 >= 30 first at week 2
assert.equal(read[2].reached, false); // 20, 35, 58 at weeks 1-3: never 60 by week 3
assert.equal(read[3].reached, false); // node stuck at 10
assert.equal(read[1].nowValue, 58); // "now" is the current week's figure

// Totals: billable is what is reached; billed and unpaid follow the payments.
assert.equal(totals.billable, 0.1 * CONTRACT + 0.2 * CONTRACT);
assert.equal(totals.billed, 200_000_000);
assert.equal(totals.notBilledYet, 0.1 * CONTRACT); // only the manual one is reached and unbilled
assert.equal(totals.unpaid, 200_000_000);

// Sticky: a figure that dips after a termin was reached stays reached.
const dipped = readTermins(
  [base({ id: 'e', value: 20, condition: { kind: 'project', threshold: 30 } })],
  CONTRACT,
  [1, 2, 3],
  3,
  (w) => [40, 20, 10][w - 1],
  noBudget
).terms[0];
assert.equal(dipped.reached, true);
assert.equal(dipped.reachedWeek, 1);
assert.equal(dipped.nowValue, 10);

// Held: while the weights are open, progress conditions are never judged.
const held = readTermins(
  [base({ id: 'f', value: 20, condition: { kind: 'project', threshold: 30 } })],
  CONTRACT,
  [1, 2],
  2,
  () => null,
  noBudget
).terms[0];
assert.equal(held.reached, false);
assert.equal(held.held, true);

// The gap is a reminder line, never a refusal.
assert.equal(gapMessageOf(terms, CONTRACT, noBudget), null); // 10 + 20 + 20 + 50 = 100
assert.equal(gapMessageOf([base({ value: 70 })], CONTRACT, noBudget), 'Short by 30% of the contract');
assert.equal(gapMessageOf([base({ value: 120 })], CONTRACT, noBudget), 'Over by 20% of the contract');

// Shape: names and percentages are checked before anything is stored.
assert.equal(shapeProblemOf([base({ name: '  ' })]), 'Every Payment Milestone needs a name');
assert.equal(shapeProblemOf([base({ valueKind: 'percent', value: 150 })]), 'T: a percent cannot pass 100');
assert.equal(shapeProblemOf([base({ value: 70 })]), null); // short of 100 is still storable

// A broken stored value reads as no termins, not a crash.
assert.deepEqual(parseTermins('{not json'), []);
assert.deepEqual(parseTermins(null), []);

// A termin is a part of the plan: its money is its rows' budgets, a row under a
// ticked heading counted once.
const parent: Record<string, string | null> = { eng: null, 'eng.1': 'eng', 'eng.2': 'eng', proc: null };
const parentOf = (id: string) => parent[id];
const value: Record<string, number> = { eng: 300, 'eng.1': 100, 'eng.2': 200, proc: 700 };
const budget = (scope: string[]) => topOf(scope, parentOf).reduce((s, id) => s + (value[id] ?? 0), 0);
assert.deepEqual(topOf(['eng', 'eng.1', 'proc'], parentOf), ['eng', 'proc']);
const byBudget = readTermins(
  [base({ id: 'g', valueKind: 'budget', scope: ['eng', 'eng.2'], condition: { kind: 'scopeDone' } })],
  1000,
  [1, 2],
  2,
  (w) => [60, 100][w - 1],
  budget
).terms[0];
assert.equal(byBudget.amount, 300); // eng.2 sits under eng: not counted twice
assert.equal(byBudget.reachedWeek, 2); // finished = 100
assert.equal(gapMessageOf([base({ valueKind: 'budget', scope: ['eng'] })], 1000, budget), 'Short by 70% of the contract');

// Two termins sharing a row are named to each other.
const ov = overlapsOf([base({ scope: ['eng'] }), base({ scope: ['eng.1'] }), base({ scope: ['proc'] })], parentOf);
assert.deepEqual(ov.get(0), [1]);
assert.equal(ov.has(2), false);

// The first cut's single-row condition reads as a scope of that row.
const old = parseTermins(
  JSON.stringify([{ ...base({}), scope: undefined, condition: { kind: 'node', nodeId: 'eng', threshold: 40 } }])
)[0];
assert.deepEqual(old.scope, ['eng']);
assert.deepEqual(old.condition, { kind: 'scope', threshold: 40 });
assert.equal(old.issue, null);

// Scope conditions need a scope; an issue needs a note.
assert.equal(shapeProblemOf([base({ valueKind: 'budget' })]), 'T: choose the work it covers');
assert.equal(shapeProblemOf([base({ issue: { note: ' ', date: '2026-12-13' } })]), 'T: say what the issue is');

console.log('verify-termins: OK');

