import { todayItemsOf, tomorrowItemsOf } from './daily-items';
import type { DailyReport, WeatherInfo } from './types';

/**
 * The daily report as plain text, for the Share button (spec
 * docs/superpowers/specs/2026-12-13-daily-share-design.md). Pure: no clock, no
 * store. Everything comes from the report on screen, except the project's name
 * and location and the week's Plan / Actual, which the caller reads from the
 * weekly rollup. Nothing here computes progress.
 */

export interface ShareFacts {
  projectName: string;
  location: string;
  /** Day of the project, or null with no plan. */
  day: number | null;
  /** The report's week figures; null while the weights do not close. */
  overall: { week: number; range: string; planPct: number; actualPct: number } | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const WEATHER = [
  { on: 'hujanDeras', hours: 'hujanDerasJam', label: 'Heavy rain' },
  { on: 'hujanSedang', hours: 'hujanSedangJam', label: 'Moderate rain' },
  { on: 'berawanMendung', hours: 'berawanMendungJam', label: 'Cloudy' },
  { on: 'cerahTerang', hours: 'cerahTerangJam', label: 'Clear' },
] as const;

function longDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

const isOpen = (status: string) => status.trim().toUpperCase() === 'OPEN';
const numbered = (texts: string[]) => texts.map((t, i) => `${i + 1}. ${t}`).join('\n');
const block = (heading: string, lines: string[]) => [heading, ...lines].join('\n');

export function buildDailyShare(r: DailyReport, f: ShareFacts): string {
  const blocks: string[] = [];
  const w: WeatherInfo = r.weather;

  const head = [
    `Daily Report · ${longDate(r.date)}${f.day !== null ? ` (Day ${f.day})` : ''}`,
    f.projectName,
  ];
  if (f.location) head.push(`Location: ${f.location}`);
  const times = [w.waktuMulai, w.waktuSelesai].filter(Boolean).join(' – ');
  if (times) head.push(`Working time: ${times}`);
  blocks.push(head.join('\n'));

  const weather = WEATHER.filter((x) => w[x.on]).map((x) => {
    const h = w[x.hours];
    return h ? `${x.label} ${h} h` : x.label;
  });
  if (weather.length) blocks.push(block('Weather', [weather.join(' · ')]));

  const crew = r.manHours.filter((m) => m.pobQty > 0 || m.todayHours > 0);
  if (crew.length) {
    const people = crew.reduce((s, m) => s + m.pobQty, 0);
    const hours = crew.reduce((s, m) => s + m.todayHours, 0);
    blocks.push(
      block('Manpower', [
        `${people} people · ${hours} man-hours`,
        ...crew.map((m) => `- ${m.company || 'Company'}: ${m.pobQty} people · ${m.todayHours} h`),
      ])
    );
  }

  const items = todayItemsOf(r).filter((i) => i.text.trim());
  const done = items.filter((i) => i.done).map((i) => i.text.trim());
  const notDone = items.filter((i) => !i.done).map((i) => i.text.trim());
  blocks.push(block('Work done today', [done.length ? numbered(done) : 'Nothing ticked yet']));
  if (notDone.length) blocks.push(block('Not finished today', [numbered(notDone)]));

  const delays = r.nonEffective
    .filter((n) => n.today > 0)
    .map((n) => `- ${n.cause} · ${n.today} h${n.remark.trim() ? ` · ${n.remark.trim()}` : ''}`);
  if (delays.length) blocks.push(block('Delays', delays));

  const safety = [
    ...r.hseInput.filter((h) => h.today > 0).map((h) => `- ${h.activity}: ${h.today}`),
    ...r.ptw
      .filter((p) => isOpen(p.status))
      .map((p) => `- Open permit: ${p.pwtNo || 'no number'} · ${p.type} · ${p.description}`),
    ...(r.aoc ?? []).filter((a) => isOpen(a.status)).map((a) => `- ${a.type}: ${a.description}`),
  ];
  if (safety.length) blocks.push(block('Safety', safety));

  const tomorrow = tomorrowItemsOf(r).filter((i) => i.text.trim()).map((i) => i.text.trim());
  if (tomorrow.length) blocks.push(block('Plan for tomorrow', [numbered(tomorrow)]));

  if (f.overall) {
    const o = f.overall;
    blocks.push(
      block(`Overall progress · Week ${o.week} (${o.range})`, [
        `Plan ${o.planPct.toFixed(2)}% · Actual ${o.actualPct.toFixed(2)}%`,
      ])
    );
  }

  return blocks.join('\n\n');
}
