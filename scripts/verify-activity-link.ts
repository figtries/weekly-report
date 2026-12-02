/**
 * An engineering activity that follows a Document Control group reads that
 * group's register percent in EVERY week, nothing else moves, and unlinking
 * gives back exactly what was typed (2 Dec 2026, spec
 * docs/superpowers/specs/2026-12-02-data-overall-links-document-control-design.md).
 *
 * Run: node --import ./scripts/ts-resolve.mjs scripts/verify-activity-link.ts
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyDbFixture } from './db-fixture.ts';

const work = join(tmpdir(), `activity-link-${Date.now()}.db`);
copyDbFixture('data/report.db', work);
process.env.REPORT_DB_PATH = work;

const { sqlite } = await import('../lib/sqlite.ts');
const { buildProjectDashboardData } = await import('../lib/dashboard-db.ts');
const { registerActualByWeek, getActivityLinks, planChangesOf, planEngineeringTree, EDL_MODE } = await import('../lib/register.ts');
const { db: orm, schema } = await import('../lib/sqlite.ts');
const { eq } = await import('drizzle-orm');
const { saveWeekUpdatesSqlite } = await import('../lib/progress-sqlite.ts');

let failed = 0;
const check = (label: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}  ${detail}`);
  if (!ok) failed += 1;
};

// A project with both an engineering leaf and an EDL group holding documents.
const pick = sqlite.prepare(`
  select w.project_id projectId, w.id leafId, c.id categoryId, c.name categoryName
  from wbs_nodes w
  join doc_categories c on c.project_id = w.project_id and c.register = 'edl'
  where w.is_leaf = 1 and w.work_kind = 'engineering'
    and exists (select 1 from documents d where d.category_id = c.id)
  order by (select count(*) from documents d where d.category_id = c.id) desc
  limit 1`).get() as { projectId: string; leafId: string; categoryId: string; categoryName: string } | undefined;
if (!pick) throw new Error('No project with an engineering leaf and an EDL group with documents');
const { projectId, leafId, categoryId } = pick;

const figures = () =>
  buildProjectDashboardData(projectId)!.db.weeks.map((w) => ({
    week: w.week,
    data: JSON.stringify(w.leafData),
    pct: w.leafData[leafId].cumProgressPct,
  }));
const setLink = (id: string | null) =>
  sqlite.prepare('update wbs_nodes set linked_category_id = ? where id = ?').run(id, leafId);

const before = figures();

setLink(categoryId);
const expected = registerActualByWeek(projectId, [categoryId]).get(categoryId)!;
const after = figures();
check('every week reads the register',
  after.every((w) => Math.abs(w.pct - (expected.get(w.week) ?? 0)) < 1e-9),
  `${after.length} weeks, last ${after.at(-1)?.pct.toFixed(2)}%`);
check('no other leaf moved', after.every((w, i) => {
  const a = JSON.parse(w.data);
  const b = JSON.parse(before[i].data);
  delete a[leafId];
  delete b[leafId];
  return JSON.stringify(a) === JSON.stringify(b);
}));

const links = getActivityLinks(projectId);
check('both screens see the same link',
  links.links[leafId]?.categoryId === categoryId
    && links.groups.find((g) => g.id === categoryId)?.leafId === leafId
    && links.activities.find((a) => a.id === leafId)?.categoryId === categoryId);

const db = buildProjectDashboardData(projectId)!.db;
check('answered in every week, so Fill in never queues it',
  db.weeks.every((w) => db.changeLog!.some((c) => c.leafId === leafId && c.week === w.week)));
check('read as a typed percent while linked',
  db.wbsItems.find((i) => i.id === leafId)?.progressMethod === 'lumpsum');

// Latest change wins: Data Overall types over one week, then a document moves.
const week = after.find((w) => w.pct > 1)?.week ?? after.at(-1)!.week;
const docsThen = expected.get(week)!;
const typed = Math.min(100, docsThen + 7.5);
const weekId = (sqlite.prepare('select id from weeks where project_id = ? and week_no = ?').get(projectId, week) as { id: string }).id;
const keptRows = sqlite.prepare('select * from leaf_progress where node_id = ? and week_id = ?').all(leafId, weekId) as Record<string, unknown>[];
saveWeekUpdatesSqlite(projectId, week, { [leafId]: { cumProgressPct: typed, source: 'manual' } });
const typedWeek = figures().find((w) => w.week === week)!.pct;
check('a figure typed in Data Overall wins for its week', Math.abs(typedWeek - typed) < 1e-9, `week ${week}: ${typedWeek.toFixed(2)}%`);
check('the other weeks still read the register',
  figures().every((w) => w.week === week || Math.abs(w.pct - (expected.get(w.week) ?? 0)) < 1e-9));
const note = getActivityLinks(projectId).links[leafId]?.note;
check('Document Control is told it was typed over', !!note && note.active && note.week === week && Math.abs(note.typed - typed) < 1e-9);

// Document Control changes after: one document in the group is removed (a
// fixture copy), which moves the group's percent in that week.
const victim = sqlite.prepare(`
  select d.id from documents d where d.category_id in (
    with recursive t(id) as (select ? union all select c.id from doc_categories c join t on c.parent_id = t.id) select id from t)
  order by d.id limit 1`).get(categoryId) as { id: string };
sqlite.prepare('delete from documents where id = ?').run(victim.id);
const docsNow = registerActualByWeek(projectId, [categoryId]).get(categoryId)!;
const moved = Math.abs((docsNow.get(week) ?? 0) - docsThen) > 1e-6;
const taken = figures().find((w) => w.week === week)!.pct;
check('a later change in Document Control takes the week back',
  moved && Math.abs(taken - (docsNow.get(week) ?? 0)) < 1e-9, `now ${taken.toFixed(2)}%`);
const told = getActivityLinks(projectId).links[leafId]?.note;
check('Data Overall is told Document Control changed after', !!told && !told.active && Math.abs(told.typed - typed) < 1e-9);
sqlite.prepare("delete from audit_log where entity_type = 'dc_override' and entity_id = ?").run(leafId);
sqlite.prepare('delete from leaf_progress where node_id = ? and week_id = ?').run(leafId, weekId);
for (const r of keptRows) {
  const cols = Object.keys(r);
  sqlite.prepare(`insert into leaf_progress (${cols.join(',')}) values (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => r[c]));
}

// Following the plan: a plan activity with no discipline, and a renamed one, are reported.
const name = (sqlite.prepare('select deskripsi d from wbs_nodes where id = ?').get(leafId) as { d: string }).d;
sqlite.prepare("insert into audit_log (id, project_id, entity_type, entity_id, new_value, at) values ('verify-mode', ?, ?, ?, ?, ?)")
  .run(projectId, EDL_MODE, projectId, JSON.stringify({ follows: true, fromPlan: [categoryId], names: { [leafId]: name.trim() } }), new Date().toISOString());
const catName = (sqlite.prepare('select name n from doc_categories where id = ?').get(categoryId) as { n: string }).n;
sqlite.prepare('update doc_categories set name = ? where id = ?').run(catName + ' (our name)', categoryId);
check('a discipline renamed in Document Control is not offered back', !planChangesOf(projectId)!.renamed.some((r) => r.categoryId === categoryId));
sqlite.prepare('update doc_categories set name = ? where id = ?').run(catName, categoryId);
sqlite.prepare('update wbs_nodes set deskripsi = ? where id = ?').run(name + ' (renamed)', leafId);
let changes = planChangesOf(projectId)!;
check('a renamed activity is offered as a rename', changes.renamed.some((r) => r.categoryId === categoryId));
sqlite.prepare('update wbs_nodes set deskripsi = ?, linked_category_id = null where id = ?').run(name, leafId);
changes = planChangesOf(projectId)!;
// Projects is only the starting point: a discipline Document Control removed stays removed.
check('an activity whose discipline Document Control removed is not offered back', !changes.added.some((a) => a.nodeId === leafId));
sqlite.prepare("update audit_log set new_value = ? where id = 'verify-mode'")
  .run(JSON.stringify({ follows: true, fromPlan: [categoryId], names: {} }));
changes = planChangesOf(projectId)!;
check('an activity new in Projects is offered as new', changes.added.some((a) => a.nodeId === leafId));
check('a discipline that left the plan is offered, with its documents', changes.removed.some((r) => r.categoryId === categoryId && r.documents > 0));
sqlite.prepare("delete from audit_log where id = 'verify-mode'").run();
setLink(categoryId);

// The mirror is the plan's own nesting less its top engineering heading:
// what that heading holds is the EDL's main disciplines, deeper headings
// follow with their children under them; nothing that holds other work.
{
  const nodes = orm.select().from(schema.wbsNodes).where(eq(schema.wbsNodes.projectId, projectId)).all();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const tree = planEngineeringTree(nodes);
  const inTree = new Map(tree.map((t) => [t.node.id, t.parentId]));
  const leavesUnder = (id: string): typeof nodes =>
    nodes.filter((n) => n.parentId === id).flatMap((n) => (n.isLeaf ? [n] : leavesUnder(n.id)));
  check('every engineering activity is mirrored', nodes.every((n) => !n.isLeaf || n.workKind !== 'engineering' || inTree.has(n.id)));
  check('a mirrored heading holds only engineering', tree.every(({ node }) => node.isLeaf || leavesUnder(node.id).every((l) => l.workKind === 'engineering')));
  check('nested exactly as the plan', tree.every(({ node, parentId }) =>
    parentId === null ? !node.parentId || !inTree.has(node.parentId) : parentId === node.parentId));
  const allEng = (n: (typeof nodes)[number]): boolean =>
    n.isLeaf ? n.workKind === 'engineering' : leavesUnder(n.id).length > 0 && leavesUnder(n.id).every((l) => l.workKind === 'engineering');
  const engHeadings = nodes.filter((n) => !n.isLeaf && allEng(n));
  const isTop = (n: (typeof nodes)[number]) => { const p = n.parentId ? byId.get(n.parentId) : undefined; return !p || !allEng(p); };
  check('a heading that also holds other work is not taken', nodes.every((n) => n.isLeaf || allEng(n) || !inTree.has(n.id)));
  check('the top engineering heading is left out, what it holds is a main discipline', engHeadings.filter(isTop).every((h) =>
    !inTree.has(h.id) && nodes.filter((c) => c.parentId === h.id && allEng(c)).every((c) => inTree.get(c.id) === null)));
  check('deeper engineering headings follow nested', engHeadings.filter((h) => !isTop(h)).every((h) => inTree.has(h.id)));
  const headings = tree.filter((t) => !t.node.isLeaf).length;
  console.log(`      mirror: ${tree.length} rows, ${headings} headings, e.g. ${tree.filter((t) => !t.node.isLeaf).slice(0, 2).map((t) => byId.get(t.node.id)!.deskripsi).join(', ')}`);
}

// A discipline made from the plan starts empty: linked, it must change nothing.
sqlite.prepare("insert into doc_categories (id, project_id, register, parent_id, code, name, sort_order) values ('verify-empty', ?, 'edl', null, 'VE', 'Verify empty', 999)").run(projectId);
setLink('verify-empty');
const empty = figures();
check('an empty group keeps the typed figure', empty.every((w, i) => w.data === before[i].data));

setLink(null);
const back = figures();
check('unlinking gives back every typed figure', back.every((w, i) => w.data === before[i].data));

// One formula: the percent Document Control shows for a discipline (its
// sub-disciplines' documents included) is the percent Data Overall reads, every week.
{
  const { getRegisterTree } = await import('../lib/register.ts');
  type Node = { id: string; documents: number; actual: number; children: Node[] };
  const flat = (ns: Node[]): Node[] => ns.flatMap((n) => [n, ...flat(n.children)]);
  const weeks = (sqlite.prepare('select week_no w from weeks where project_id = ? order by week_no').all(projectId) as { w: number }[]).map((r) => r.w);
  const cats = flat(getRegisterTree(projectId, 'edl', weeks.at(-1)!) as unknown as Node[]).filter((n) => n.documents > 0).map((n) => n.id);
  const read = registerActualByWeek(projectId, cats);
  let off = 0;
  for (const w of weeks) {
    for (const n of flat(getRegisterTree(projectId, 'edl', w) as unknown as Node[])) {
      const r = read.get(n.id)?.get(w);
      if (r !== undefined && Math.abs(r - n.actual) > 1e-6) off++;
    }
  }
  check(`Document Control and Data Overall read the same percent (${cats.length} disciplines x ${weeks.length} weeks)`, off === 0);
}

console.log(failed === 0 ? `\nAll passed (${pick.categoryName}).` : `\n${failed} failed.`);
process.exit(failed === 0 ? 0 : 1);
