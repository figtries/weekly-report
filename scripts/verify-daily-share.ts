/**
 * Proof for the daily Share text (docs/superpowers/specs/2026-12-13-daily-share-design.md).
 * Run: node --import ./scripts/ts-resolve.mjs scripts/verify-daily-share.ts
 */
import assert from 'node:assert/strict';
import { buildDailyShare } from '../lib/daily-share.ts';
import type { DailyReport } from '../lib/types.ts';

const base = {
  date: '2026-12-09',
  hariKe: 245,
  weather: {
    hujanDeras: false, hujanDerasJam: '',
    hujanSedang: true, hujanSedangJam: '1.5',
    berawanMendung: false, berawanMendungJam: '',
    cerahTerang: true, cerahTerangJam: '8.5',
    waktuMulai: '07:00', waktuSelesai: '17:00',
  },
  manHours: [{ id: 'm1', company: 'PT Kontraktor', pobQty: 30, previousHours: 0, todayHours: 240 }],
  nonEffective: [] as DailyReport['nonEffective'],
  ptw: [] as DailyReport['ptw'],
  hseInput: [{ id: 'h1', activity: 'Near miss', previous: 0, today: 1 }],
  activitiesToday: '',
  activitiesTomorrow: '',
  planPct: 0,
  actualPct: 0,
  photos: [],
  todayItems: [
    { id: 'a', text: 'Fabrikasi pipa Lube Oil', done: true },
    { id: 'b', text: 'Continue terminasi di JB70', done: false },
  ],
  tomorrowItems: [{ id: 'c', text: 'Install pipa', done: false }],
  aoc: [] as DailyReport['aoc'],
} as unknown as DailyReport;

const facts = {
  projectName: 'RELOKASI 2 UNIT GTG',
  location: 'Pertamina EP CPP Gundih',
  day: 245,
  overall: { week: 36, range: '31 Aug to 6 Sep', planPct: 70.12, actualPct: 66.01 },
};

const text = buildDailyShare(base, facts);

// Header, weather, and the checklist split.
assert.match(text, /^Daily Report · \w+, 9 Dec 2026 \(Day 245\)/);
assert.match(text, /Working time: 07:00 – 17:00/);
assert.match(text, /Weather\nModerate rain 1\.5 h · Clear 8\.5 h/);
assert.match(text, /Work done today\n1\. Fabrikasi pipa Lube Oil/);
assert.match(text, /Not finished today\n1\. Continue terminasi di JB70/);
assert.match(text, /Plan for tomorrow\n1\. Install pipa/);

// Empty sections are left out, not printed as blanks.
assert.doesNotMatch(text, /Delays/);
assert.doesNotMatch(text, /Open permit/);

// Overall: the figures are quoted, two decimals, and it appears only when given.
assert.match(text, /Overall progress · Week 36 \(31 Aug to 6 Sep\)\nPlan 70\.12% · Actual 66\.01%$/);
const noOverall = buildDailyShare(base, { ...facts, overall: null });
assert.doesNotMatch(noOverall, /Overall progress/);

// Nothing ticked says so.
const none = buildDailyShare(
  { ...base, todayItems: [{ id: 'a', text: 'x', done: false }] } as unknown as DailyReport,
  facts
);
assert.match(none, /Work done today\nNothing ticked yet/);

// A permit still OPEN is listed; a closed one is not.
const withPtw = buildDailyShare(
  {
    ...base,
    ptw: [
      { id: 'p1', description: 'Hot work', type: 'Hot Work', pwtNo: 'PTW-112', pa: '', issued: '', validity: '', status: 'OPEN' },
      { id: 'p2', description: 'Lifting', type: 'Lift', pwtNo: 'PTW-9', pa: '', issued: '', validity: '', status: 'CLOSED' },
    ],
  } as unknown as DailyReport,
  facts
);
assert.match(withPtw, /- Open permit: PTW-112 · Hot Work · Hot work/);
assert.doesNotMatch(withPtw, /PTW-9/);

console.log('verify-daily-share: OK');
