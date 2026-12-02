/**
 * The register engine — one arithmetic for both registers.
 *
 * The EDL (what we owe Pertamina) and the VDRL (what our vendors owe us) run
 * the same chain and the same sums, so they share these functions and differ
 * only by the `register` argument.
 *
 * Three decisions are worth knowing before reading the code:
 *
 * **Every curve is derived from dates.** The client's own summary keeps a
 * hand-typed block of W1–W13 figures per discipline; W1 to W12 are literals
 * pasted each week and only W13 is a formula, so its history cannot be trusted
 * and cannot be corrected. Here both curves — planned and actual — are counted
 * from the dates already in the register, exactly as the project's own S-curve
 * is derived rather than imported.
 *
 * **A stage row is a promise; `submitted` is the fact.** The importer writes a
 * row for a stage that was merely planned too, which is what makes the plan
 * curve possible. Only the flag counts as progress.
 *
 * **Everything is measured as of the register's own date**, not today. This
 * file is `R2, 15 Jan 2026`; judging it against August would report every
 * document as months late and say nothing about the work. The as-of date is
 * returned with every summary so the screen can say which day it is talking
 * about.
 *
 * Percentages are 0..100 throughout. Every read is synchronous — see the note
 * at the top of `lib/sqlite.ts`.
 */
import { and, asc, desc, eq, inArray } from 'drizzle-orm';

import { db, schema } from './sqlite';
import {
  LOOKAHEAD_DAYS, REPLY_DAYS, STAGE_ORDER, codeAct, compareStages, daysBetween, isAddedStage, isApproved, isFull, stageChain,
  type DocumentCard, type LogEvent, type Obstacle,
  type ObstacleKind, type RegisterNode, type RegisterSummary, type StageReach,
  type LinkStage, type Trend, type WeekPoint, type DisciplineLink,
  type EngineeringBridge, type Movement, type WeekMovement, type RegisterSource, type ActivityLinks, type LinkNote, type PlanChanges,
} from './register-shared';
import { kindOf, type ExistingNode, type OutlineNode } from './builder-model';
import { deriveInitial } from './initial';
import type { DocStage, RegisterKind } from './schema';
import { detectPrefix, type NumberingRule } from './register-numbering';
import { MAIN_STAGES, defaultStage, parseCodes, type RegisterSettings } from './register-settings';
import { outlineCode } from './register-outline';

export * from './register-shared';

/* -------------------------------------------------------------- internals */

type DocumentRow = typeof schema.documents.$inferSelect;
type StageRow = typeof schema.docStages.$inferSelect;
type CategoryRow = typeof schema.docCategories.$inferSelect;
type WeekRow = typeof schema.weeks.$inferSelect;

interface Loaded {
  weeks: WeekRow[];
  categories: CategoryRow[];
  documents: DocumentRow[];
  stages: StageRow[];
  weights: Array<{ stage: DocStage; weight: number }>;
  byDoc: Map<string, StageRow[]>;
  docsByCategory: Map<string, DocumentRow[]>;
  transmittalNo: Map<string, string>;
  /** The week being looked at. Everything is counted as it stood at its end. */
  asOfWeek: number;
  asOfDate: string;
  /** The last week anything actually happened in the register, whatever week is being viewed. */
  evidenceWeek: number;
  evidenceDate: string;
  weekOf: (iso: string) => number;
}

/**
 * @param week the week to read the register as of. Left out, it is the last
 *   week anything happened — which is what "now" means for a register whose
 *   own file stops in January.
 */
function loadRegister(projectId: string, register: RegisterKind, week?: number): Loaded | null {
  const documents = db.select().from(schema.documents)
    .where(and(eq(schema.documents.projectId, projectId), eq(schema.documents.register, register)))
    .all();
  if (documents.length === 0) return null;

  const stages = db.select().from(schema.docStages)
    .where(inArray(schema.docStages.documentId, documents.map((d) => d.id))).all();

  const categories = db.select().from(schema.docCategories)
    .where(and(eq(schema.docCategories.projectId, projectId), eq(schema.docCategories.register, register)))
    .all();

  const weights = db.select().from(schema.docStageWeights)
    .where(and(
      eq(schema.docStageWeights.projectId, projectId),
      eq(schema.docStageWeights.register, register),
    )).all()
    .filter((w) => w.weight > 0)
    .sort((a, b) => compareStages(a.stage, b.stage))
    .map((w) => ({ stage: w.stage, weight: w.weight }));

  const weeks = db.select().from(schema.weeks)
    .where(eq(schema.weeks.projectId, projectId)).all()
    .sort((a, b) => a.weekNo - b.weekNo);

  const byDoc = new Map<string, StageRow[]>();
  for (const s of stages) {
    const list = byDoc.get(s.documentId) ?? [];
    list.push(s);
    byDoc.set(s.documentId, list);
  }
  for (const list of byDoc.values()) {
    list.sort((a, b) => compareStages(a.stage, b.stage));
  }

  const docsByCategory = new Map<string, DocumentRow[]>();
  for (const d of documents) {
    const list = docsByCategory.get(d.categoryId) ?? [];
    list.push(d);
    docsByCategory.set(d.categoryId, list);
  }

  const transmittalNo = new Map(
    db.select().from(schema.transmittals)
      .where(and(eq(schema.transmittals.projectId, projectId), eq(schema.transmittals.register, register)))
      .all().map((t) => [t.id, t.no]),
  );

  // The register's own date: the last thing that actually happened in it.
  let evidenceDate = weeks[0]?.startDate ?? '2025-10-27';
  for (const s of stages) {
    if (s.submittedAt && s.submittedAt > evidenceDate) evidenceDate = s.submittedAt;
    if (s.returnedAt && s.returnedAt > evidenceDate) evidenceDate = s.returnedAt;
  }

  const weekOf = (iso: string): number => {
    if (weeks.length === 0) return 1;
    for (const w of weeks) if (iso <= w.endDate) return w.weekNo;
    return weeks[weeks.length - 1].weekNo;
  };

  const evidenceWeek = weekOf(evidenceDate);
  const lastWeek = weeks[weeks.length - 1]?.weekNo ?? evidenceWeek;
  // A week outside the project is not an error worth throwing over — it is a
  // stale bookmark, and clamping shows the nearest week that exists.
  const asOfWeek = week === undefined ? evidenceWeek : Math.min(Math.max(1, Math.trunc(week)), lastWeek);
  const asOfDate = weeks.find((w) => w.weekNo === asOfWeek)?.endDate ?? evidenceDate;

  return {
    weeks, categories, documents, stages, weights, byDoc, docsByCategory,
    transmittalNo, asOfWeek, asOfDate, evidenceWeek, evidenceDate, weekOf,
  };
}

/**
 * The week a document reached a stage.
 *
 * 42 submissions in the EDL are marked with a bare `1` because nobody wrote the
 * date down. They count — the client's own summary counts them, and dropping
 * them would leave the curve's last point below the headline it is meant to
 * explain — so they are placed at the week they were promised for, capped at
 * the register's own date. That is an estimate and the screen says so; piling
 * all 42 onto the as-of week instead would invent a twelve-point cliff in the
 * last column, which is a worse lie than an acknowledged one.
 */
function reachedWeek(s: StageRow, loaded: Loaded): number | null {
  if (!s.submitted) return null;
  if (s.submittedAt) return loaded.weekOf(s.submittedAt);
  // Anchored to the register's own last movement, never to the week being
  // viewed: otherwise looking at week 43 would drag 42 dateless submissions
  // forward with it and the earlier weeks would lose them.
  if (s.planSubmitDate) return Math.min(loaded.weekOf(s.planSubmitDate), loaded.evidenceWeek);
  return loaded.evidenceWeek;
}

/** Whether the document had reached this stage by the week being viewed. */
function reachedBy(s: StageRow, loaded: Loaded): boolean {
  const week = reachedWeek(s, loaded);
  return week !== null && week <= loaded.asOfWeek;
}

/** The week a stage came back, on the same terms. */
function returnedWeek(s: StageRow, loaded: Loaded): number | null {
  if (!s.returnedAt && !s.returnCode) return null;
  return s.returnedAt ? loaded.weekOf(s.returnedAt) : loaded.evidenceWeek;
}

function returnedBy(s: StageRow, loaded: Loaded): boolean {
  const week = returnedWeek(s, loaded);
  return week !== null && week <= loaded.asOfWeek;
}

function plannedWeek(s: StageRow, loaded: Loaded): number | null {
  return s.planSubmitDate ? loaded.weekOf(s.planSubmitDate) : null;
}

/** Weighted percent for one set of documents. */
function percentOf(docs: DocumentRow[], loaded: Loaded, upToWeek = loaded.asOfWeek): number {
  if (docs.length === 0) return 0;
  let total = 0;
  for (const { stage, weight } of loaded.weights) {
    let reached = 0;
    for (const d of docs) {
      const row = loaded.byDoc.get(d.id)?.find((s) => s.stage === stage);
      if (!row) continue;
      const week = reachedWeek(row, loaded);
      if (week !== null && week <= upToWeek) reached += 1;
    }
    total += (reached / docs.length) * weight;
  }
  return total;
}

/**
 * How many of a document's weighted stages carry no plan date. Each one holds
 * the register's plan below 100% for good (`planPercentOf` counts it as never
 * planned), so the Summary names them and Data filters them (2 Dec 2026).
 */
function planGapsOf(docId: string, loaded: Loaded): number {
  const rows = loaded.byDoc.get(docId) ?? [];
  return loaded.weights.filter((w) => !rows.find((s) => s.stage === w.stage)?.planSubmitDate).length;
}

function planPercentOf(docs: DocumentRow[], loaded: Loaded, upToWeek: number): number | null {
  if (docs.length === 0) return null;
  let anyPlan = false;
  let total = 0;
  for (const { stage, weight } of loaded.weights) {
    let planned = 0;
    for (const d of docs) {
      const row = loaded.byDoc.get(d.id)?.find((s) => s.stage === stage);
      if (!row) continue;
      const week = plannedWeek(row, loaded);
      if (week === null) continue;
      anyPlan = true;
      if (week <= upToWeek) planned += 1;
    }
    total += (planned / docs.length) * weight;
  }
  return anyPlan ? total : null;
}

export function trendOf(deviation: number | null): Trend {
  if (deviation === null) return 'unplanned';
  if (deviation >= 1) return 'ahead';
  if (deviation >= -1) return 'on-track';
  if (deviation >= -10) return 'slipping';
  return 'behind';
}

interface OpenState {
  kind: ObstacleKind;
  stage: DocStage | null;
  returnCode: string | null;
  next: DocStage | null;
  since: string | null;
  days: number | null;
}

/**
 * Where one document stands as of the week being viewed: who holds the ball,
 * and whether that makes it outstanding. ONE place, so the summary's tiles,
 * its list, the data screen's badges and its worklist cannot disagree.
 *
 * `awaiting` is the days since its latest send when that send has had no reply
 * (null when the ball is not with the other side, or the send has no date).
 */
/**
 * Who holds a document as of the week being viewed: the furthest stage that
 * went out, and whether it is still with the other side (sent, no reply).
 * Outstanding and the document cards both start here.
 */
function ballOf(rows: StageRow[], loaded: Loaded): { furthest: number; latest: StageRow | null; out: boolean } {
  let furthest = -1;
  rows.forEach((s, i) => { if (reachedBy(s, loaded)) furthest = i; });
  const latest = furthest >= 0 ? rows[furthest] : null;
  return { furthest, latest, out: Boolean(latest && !returnedBy(latest, loaded)) };
}

/**
 * The stage a document goes out at next, when the ball is ours (null while it
 * is out, or once the last weighted stage came back approved).
 *
 * Read off the last reply, the way a document controller reads it: APP moves
 * on to the next weighted stage; RWC is a rejection and goes back out as the
 * RE- stage (IFR to RE-IFR, AFC to RE-AFC 1, RE-AFC 1 to RE-AFC 2); AWC moves
 * on, or past the last weighted stage goes out as the RE- one after it. The
 * first cut offered RE-AFC 1 again after an AWC at RE-AFC 1, which overwrote
 * the round it was answering (found by pressing, 4 Oct 2026).
 */
function sendNextOf(rows: StageRow[], loaded: Loaded): DocStage | null {
  const { latest, out } = ballOf(rows, loaded);
  if (out) return null;
  const weighted = loaded.weights.map((w) => w.stage);
  if (!latest) return rows[0]?.stage ?? weighted[0] ?? null;
  const chain = stageChain(weighted);
  const order = (stage: DocStage) => chain.indexOf(stage);
  const nextWeighted = weighted.find((stage) => order(stage) > order(latest.stage)) ?? null;
  const nextInOrder = chain[order(latest.stage) + 1] ?? null;
  const code = (latest.returnCode ?? '').trim().toUpperCase();
  if (isApproved(code)) return nextWeighted;
  if (codeAct(code) === 'RWC') return nextInOrder;
  return nextWeighted ?? nextInOrder;
}

function openStateOf(rows: StageRow[], loaded: Loaded): {
  open: OpenState | null;
  withOtherSide: boolean;
  awaiting: number | null;
} {
  const { asOfDate } = loaded;
  const { furthest, latest, out } = ballOf(rows, loaded);

  // With the other side: the furthest stage sent has not come back. Nothing on
  // our side can be late or due then; the next stage waits on their reply.
  if (latest && out) {
    const awaiting = latest.submittedAt ? daysBetween(latest.submittedAt, asOfDate) : null;
    const open: OpenState | null = awaiting !== null && awaiting > REPLY_DAYS
      ? { kind: 'waiting', stage: latest.stage, returnCode: null, next: null, since: latest.submittedAt, days: awaiting }
      : null;
    return { open, withOtherSide: true, awaiting };
  }

  // The ball is with us: nothing sent yet, or the last send came back.
  const ahead = rows.slice(furthest + 1).filter((s) => s.planSubmitDate)
    .sort((a, b) => (a.planSubmitDate! < b.planSubmitDate! ? -1 : 1));
  const unanswered = latest && latest.returnCode && !isApproved(latest.returnCode) ? latest : null;

  const late = ahead.find((s) => s.planSubmitDate! < asOfDate);
  if (late) {
    return {
      open: {
        kind: 'late',
        stage: late.stage,
        returnCode: unanswered?.returnCode ?? null,
        // What goes out, not the stage whose date passed: rejected at IFA with
        // AFC's date gone, it is RE-IFA that has to be sent (8 Oct 2026).
        next: sendNextOf(rows, loaded),
        since: late.planSubmitDate,
        days: daysBetween(late.planSubmitDate!, asOfDate),
      },
      withOtherSide: false,
      awaiting: null,
    };
  }

  if (unanswered) {
    return {
      open: {
        kind: 'comments',
        stage: unanswered.stage,
        returnCode: unanswered.returnCode,
        // The answer to a comment is whatever goes out next (see sendNextOf).
        next: sendNextOf(rows, loaded),
        since: unanswered.returnedAt,
        days: unanswered.returnedAt ? daysBetween(unanswered.returnedAt, asOfDate) : null,
      },
      withOtherSide: false,
      awaiting: null,
    };
  }

  const soon = ahead.find((s) => daysBetween(asOfDate, s.planSubmitDate!) <= LOOKAHEAD_DAYS);
  if (soon) {
    return {
      open: {
        kind: 'soon',
        stage: soon.stage,
        returnCode: null,
        next: sendNextOf(rows, loaded),
        since: soon.planSubmitDate,
        days: daysBetween(asOfDate, soon.planSubmitDate!),
      },
      withOtherSide: false,
      awaiting: null,
    };
  }

  if (furthest < 0) {
    return {
      open: { kind: 'untouched', stage: null, returnCode: null, next: null, since: null, days: null },
      withOtherSide: false,
      awaiting: null,
    };
  }
  return { open: null, withOtherSide: false, awaiting: null };
}

/**
 * What one document needs, as of the week viewed: THE rule behind the
 * Summary's Needs action and every chip, row and sheet on Data. A document at
 * 100% needs nothing (`isFull`), whoever holds it.
 */
function actionOf(doc: DocumentRow, rows: StageRow[], loaded: Loaded): OpenState | null {
  if (isFull(percentOf([doc], loaded))) return null;
  return openStateOf(rows, loaded).open;
}

function countsFor(docs: DocumentRow[], loaded: Loaded) {
  let untouched = 0;
  let returnedOpen = 0;
  let overdue = 0;
  let awaiting = 0;
  let withUs = 0;
  let longestWait: number | null = null;

  for (const d of docs) {
    const rows = loaded.byDoc.get(d.id) ?? [];
    if (!rows.some((s) => reachedBy(s, loaded))) untouched += 1;

    const state = openStateOf(rows, loaded);
    const open = actionOf(d, rows, loaded);
    if (open?.kind === 'comments') returnedOpen += 1;
    if (open?.kind === 'late') overdue += 1;
    if (state.withOtherSide) {
      awaiting += 1;
      if (state.awaiting !== null) longestWait = Math.max(longestWait ?? 0, state.awaiting);
    } else if (!isFull(percentOf([d], loaded))) {
      withUs += 1;
    }
  }

  return { untouched, returnedOpen, overdue, awaiting, longestWait, withUs };
}

/* ----------------------------------------------------------------- public */

export interface RegisterWeek {
  weekNo: number;
  startDate: string;
  endDate: string;
}

/** Every week of the project, for the week picker. */
export function getRegisterWeeks(projectId: string): RegisterWeek[] {
  return db.select().from(schema.weeks)
    .where(eq(schema.weeks.projectId, projectId)).all()
    .sort((a, b) => a.weekNo - b.weekNo)
    .map((w) => ({ weekNo: w.weekNo, startDate: w.startDate, endDate: w.endDate }));
}


/**
 * How far this register exists at all — two cheap counts, not its contents.
 *
 * Pages use it to choose between the working screen and the paste screen. It
 * must not go through `loadRegister`, which gives up on zero documents: a
 * category somebody just created and has not filled yet is still a register,
 * and hiding it takes their work out of their sight.
 */
export function getRegisterShape(projectId: string, register: RegisterKind): {
  documents: number; categories: number;
} {
  const documents = db.select().from(schema.documents)
    .where(and(eq(schema.documents.projectId, projectId), eq(schema.documents.register, register)))
    .all().length;
  const categories = db.select().from(schema.docCategories)
    .where(and(eq(schema.docCategories.projectId, projectId), eq(schema.docCategories.register, register)))
    .all().length;
  return { documents, categories };
}

/**
 * The two sides' names, to fill the paste screen in ahead of the person.
 *
 * Read straight from the `projects` table rather than through `lib/data.ts` —
 * that file reads the older JSON store and knows nothing about this table. A
 * synchronous read like this prerenders as it is (see `lib/sqlite.ts`), so it
 * needs neither `'use cache'` nor a `<Suspense>` around it.
 */
export function getRegisterParties(projectId: string): {
  clientName: string; contractorName: string;
} {
  const project = db.select().from(schema.projects)
    .where(eq(schema.projects.id, projectId)).all()[0];
  return { clientName: project?.clientName ?? '', contractorName: project?.contractorName ?? '' };
}

/**
 * The numbering rule for this register, and the numbers already spoken for.
 *
 * Both travel together because the builder needs both to propose the next
 * number: the rule gives its shape, the existing numbers give its sequence.
 */
export function getNumbering(projectId: string, register: RegisterKind): {
  rule: NumberingRule | null;
  /** Every number already in this register, so a proposal cannot collide. */
  taken: string[];
  /** A guess at the project code, for a register that has none yet. */
  suggestedPrefix: string;
} {
  // A vendor document carries the number its vendor gave it, typed as it
  // comes (9 Oct 2026): the VDRL has no number format, so no rule and no
  // prefix, which is what keeps Setup and Add from proposing one.
  if (register === 'vdrl') {
    const taken = db.select().from(schema.documents)
      .where(and(eq(schema.documents.projectId, projectId), eq(schema.documents.register, register)))
      .all().map((d) => d.docNo).filter((n): n is string => Boolean(n));
    return { rule: null, taken, suggestedPrefix: '' };
  }
  const row = db.select().from(schema.docNumbering)
    .where(and(
      eq(schema.docNumbering.projectId, projectId),
      eq(schema.docNumbering.register, register),
    )).all()[0];

  const taken = db.select().from(schema.documents)
    .where(and(eq(schema.documents.projectId, projectId), eq(schema.documents.register, register)))
    .all().map((d) => d.docNo).filter((n): n is string => Boolean(n));

  const parse = (raw: string): Record<string, string> => {
    try {
      const value: unknown = JSON.parse(raw);
      return value && typeof value === 'object' ? value as Record<string, string> : {};
    } catch { return {}; }
  };

  const project = db.select().from(schema.projects)
    .where(eq(schema.projects.id, projectId)).all()[0];

  return {
    rule: row
      ? {
        prefix: row.prefix,
        disciplines: parse(row.disciplines),
        types: parse(row.types),
        digits: row.digits,
        area: row.area ?? undefined,
      }
      : null,
    taken,
    suggestedPrefix: detectPrefix(taken)
      // A register with no numbers yet takes the project's initial (JPI,
      // MRB), the three letters people already write it by.
      ?? (project?.alias?.trim() || project?.docNoPrefix?.split('-')[0]
        // No initial stored: the same guess the sidebar card shows ("ASD").
        || (project ? deriveInitial(project.name) : '')),
  };
}

export interface ExportRow {
  /** `A`, `A.1`, `A.1.1` for a group; a running number for a document. */
  no: string;
  docNo: string;
  title: string;
  kind: string;
  isCategory: boolean;
  stages: { stage: DocStage; submittedAt: string | null; submitTransmittal: string | null;
    returnedAt: string | null; returnTransmittal: string | null; returnCode: string | null }[];
}

/**
 * The register flattened for export, in the order it reads on screen.
 *
 * It lives here rather than in the route because the SQL belongs with the rest
 * of the register's reads — and because the shape it produces is the shape the
 * PASTE PARSER understands, which is what lets an exported file be edited in
 * Excel and imported straight back.
 */
export function getRegisterExportRows(projectId: string, register: RegisterKind): ExportRow[] {
  const loaded = loadRegister(projectId, register);
  if (!loaded) return [];

  const childrenOf = new Map<string | null, CategoryRow[]>();
  for (const c of loaded.categories) {
    const list = childrenOf.get(c.parentId) ?? [];
    list.push(c);
    childrenOf.set(c.parentId, list);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => a.order - b.order);

  const out: ExportRow[] = [];
  let running = 0;

  const walk = (nodes: CategoryRow[], path: number[]) => {
    nodes.forEach((category, index) => {
      const here = [...path, index + 1];
      out.push({
        no: outlineCode(here),
        // The name sits in the number column exactly as Gundih's and Petrogas'
        // own sheets write it — first filled cell right of the outline code.
        docNo: category.name,
        title: '',
        kind: '',
        isCategory: true,
        stages: [],
      });

      for (const doc of (loaded.docsByCategory.get(category.id) ?? []).sort((a, b) => a.order - b.order)) {
        running += 1;
        out.push({
          no: String(running),
          docNo: doc.docNo ?? '',
          title: doc.title,
          kind: doc.kind ?? '',
          isCategory: false,
          stages: (loaded.byDoc.get(doc.id) ?? [])
            .filter((s) => s.submitted || s.returnedAt || s.returnCode)
            .map((s) => ({
              stage: s.stage,
              submittedAt: s.submittedAt,
              submitTransmittal: s.submitTransmittalId
                ? loaded.transmittalNo.get(s.submitTransmittalId) ?? null : null,
              returnedAt: s.returnedAt,
              returnTransmittal: s.returnTransmittalId
                ? loaded.transmittalNo.get(s.returnTransmittalId) ?? null : null,
              returnCode: s.returnCode,
            })),
        });
      }

      walk(childrenOf.get(category.id) ?? [], here);
    });
  };

  walk(childrenOf.get(null) ?? [], []);
  return out;
}

/**
 * The stage weights as they stand, zeros included — the screen that edits them
 * needs every row, not just the ones that carry weight.
 */
export function getStageWeights(projectId: string, register: RegisterKind): {
  stage: DocStage; weight: number;
}[] {
  return db.select().from(schema.docStageWeights)
    .where(and(
      eq(schema.docStageWeights.projectId, projectId),
      eq(schema.docStageWeights.register, register),
    )).all()
    .sort((a, b) => a.order - b.order)
    .map((w) => ({ stage: w.stage, weight: w.weight }));
}

/**
 * The register's own words and colours (lib/register-settings.ts): its stages
 * as stored, else the defaults, and its client codes and area segment.
 */
export function getRegisterSettings(projectId: string, register: RegisterKind): RegisterSettings {
  const rows = db.select().from(schema.docStageWeights)
    .where(and(eq(schema.docStageWeights.projectId, projectId), eq(schema.docStageWeights.register, register)))
    .all().sort((a, b) => a.order - b.order);
  const numbering = db.select().from(schema.docNumbering)
    .where(and(eq(schema.docNumbering.projectId, projectId), eq(schema.docNumbering.register, register)))
    .all()[0];
  // The three always, every stage the register added, and any other that carries weight.
  const shown = rows.filter((r) => MAIN_STAGES.includes(r.stage) || isAddedStage(r.stage) || r.weight > 0)
    .sort((a, b) => compareStages(a.stage, b.stage));
  const stages = (shown.length ? shown : MAIN_STAGES.map((stage) => ({ stage, weight: undefined, label: null, fullName: null, color: null, revStart: null })))
    .map((r) => {
      const d = defaultStage(r.stage, r.weight ?? undefined);
      return { ...d, label: r.label?.trim() || d.label, name: r.fullName?.trim() || d.name, color: r.color || d.color, revStart: r.revStart ?? d.revStart };
    });
  return { stages, codes: parseCodes(numbering?.codes), area: numbering?.area ?? '' };
}

/**
 * The next letter number each way, continuing the register's own pattern
 * (`MRB-TRM-O-0017` → `MRB-TRM-O-0018`). Empty when there is no pattern yet:
 * a first letter's number is the person's to type.
 */
export function getNextLetterNumbers(projectId: string, register: RegisterKind): { out: string; in: string } {
  const letters = db.select().from(schema.transmittals)
    .where(and(eq(schema.transmittals.projectId, projectId), eq(schema.transmittals.register, register)))
    .all();
  const next = (direction: 'out' | 'in') => {
    let best: { head: string; n: number; width: number } | null = null;
    for (const l of letters) {
      if (l.direction !== direction) continue;
      const m = /^(.*?)(\d+)$/.exec(l.no.trim());
      if (!m) continue;
      const n = Number(m[2]);
      if (!best || n > best.n) best = { head: m[1], n, width: m[2].length };
    }
    return best ? `${best.head}${String(best.n + 1).padStart(best.width, '0')}` : '';
  };
  return { out: next('out'), in: next('in') };
}

export function getRegisterSummary(
  projectId: string,
  register: RegisterKind,
  week?: number,
): RegisterSummary | null {
  const loaded = loadRegister(projectId, register, week);
  if (!loaded) return null;
  const { documents, weights, asOfWeek } = loaded;

  const stages: StageReach[] = weights.map(({ stage, weight }) => ({
    stage,
    weight,
    reached: documents.filter((d) => {
      const row = loaded.byDoc.get(d.id)?.find((s) => s.stage === stage);
      return row ? reachedBy(row, loaded) : false;
    }).length,
  }));

  // The curve runs to whichever ends latest: the week being viewed, the last
  // evidence, or the last promise. Anything beyond that is empty chart.
  let lastPlanWeek = Math.max(asOfWeek, loaded.evidenceWeek);
  for (const s of loaded.stages) {
    const w = plannedWeek(s, loaded);
    if (w !== null && w > lastPlanWeek) lastPlanWeek = w;
  }

  const series: WeekPoint[] = [];
  for (const week of loaded.weeks) {
    if (week.weekNo > lastPlanWeek) break;
    series.push({
      weekNo: week.weekNo,
      endDate: week.endDate,
      actual: percentOf(documents, loaded, week.weekNo),
      plan: planPercentOf(documents, loaded, week.weekNo),
    });
  }

  const actual = percentOf(documents, loaded);
  const plan = planPercentOf(documents, loaded, asOfWeek);
  const previous = series.find((p) => p.weekNo === asOfWeek - 1)?.actual ?? 0;
  const counts = countsFor(documents, loaded);

  const leaves = loaded.categories.filter(
    (c) => !loaded.categories.some((o) => o.parentId === c.id),
  );

  return {
    register,
    documents: documents.length,
    numbered: documents.filter((d) => d.docNo).length,
    categories: leaves.length,
    transmittals: loaded.transmittalNo.size,
    stages,
    actual,
    plan,
    deviation: plan === null ? null : actual - plan,
    thisWeek: actual - previous,
    asOfWeek,
    asOfDate: loaded.asOfDate,
    series,
    evidenceWeek: loaded.evidenceWeek,
    evidenceDate: loaded.evidenceDate,
    undated: loaded.stages.filter((s) => s.submitted && !s.submittedAt).length,
    planGaps: documents.filter((d) => planGapsOf(d.id, loaded) > 0).length,
    ...counts,
  };
}

/**
 * The register as a tree — sections and packages with their groups inside.
 *
 * A parent's figures are its whole subtree's, so a vendor package reads as one
 * number without anyone adding up its groups by hand.
 */
export function getRegisterTree(projectId: string, register: RegisterKind, week?: number): RegisterNode[] {
  const loaded = loadRegister(projectId, register, week);
  if (!loaded) return [];

  const childrenOf = new Map<string | null, CategoryRow[]>();
  for (const c of loaded.categories) {
    const list = childrenOf.get(c.parentId) ?? [];
    list.push(c);
    childrenOf.set(c.parentId, list);
  }
  for (const list of childrenOf.values()) list.sort((a, b) => a.order - b.order);

  const subtreeDocs = (category: CategoryRow): DocumentRow[] => {
    const own = loaded.docsByCategory.get(category.id) ?? [];
    const kids = childrenOf.get(category.id) ?? [];
    return kids.reduce<DocumentRow[]>((acc, k) => acc.concat(subtreeDocs(k)), own.slice());
  };

  const build = (category: CategoryRow, depth: number): RegisterNode => {
    const docs = subtreeDocs(category);
    const actual = percentOf(docs, loaded);
    const plan = planPercentOf(docs, loaded, loaded.asOfWeek);
    const deviation = plan === null ? null : actual - plan;
    const kids = childrenOf.get(category.id) ?? [];
    const ownDocs = loaded.docsByCategory.get(category.id) ?? [];

    return {
      id: category.id,
      code: category.code,
      name: category.name,
      parentId: category.parentId,
      depth,
      documents: docs.length,
      reached: loaded.weights.map(({ stage, weight }) => ({
        stage,
        weight,
        reached: docs.filter((d) =>
          loaded.byDoc.get(d.id)?.some((s) => s.stage === stage && reachedBy(s, loaded))).length,
      })),
      actual,
      plan,
      deviation,
      trend: trendOf(deviation),
      ...countsFor(docs, loaded),
      own: kids.length > 0 && ownDocs.length > 0
        ? { documents: ownDocs.length, actual: percentOf(ownDocs, loaded), plan: planPercentOf(ownDocs, loaded, loaded.asOfWeek) }
        : null,
      children: kids.map((c) => build(c, depth + 1)),
    };
  };

  return (childrenOf.get(null) ?? []).map((c) => build(c, 0));
}

/**
 * Every document that is outstanding, each once, in the order decided with the
 * user: late, then comments, then waiting too long, then due soon, then (for
 * the vendor register) never sent. The rule is `openStateOf`.
 *
 * Within a kind the longest-standing comes first, except due soon, which runs
 * soonest first because that is the order the work has to happen in.
 */
export function getObstacles(projectId: string, register: RegisterKind, week?: number): Obstacle[] {
  const loaded = loadRegister(projectId, register, week);
  if (!loaded) return [];

  const categoryName = new Map(loaded.categories.map((c) => [c.id, c.name]));
  const out: Obstacle[] = [];

  for (const doc of loaded.documents) {
    const open = actionOf(doc, loaded.byDoc.get(doc.id) ?? [], loaded);
    if (!open) continue;
    out.push({
      documentId: doc.id,
      docNo: doc.docNo,
      title: doc.title,
      categoryId: doc.categoryId,
      categoryName: categoryName.get(doc.categoryId) ?? '',
      ...open,
    });
  }

  const rank: Record<ObstacleKind, number> = { late: 0, comments: 1, waiting: 2, soon: 3, untouched: 4 };
  return out.sort((a, b) =>
    rank[a.kind] - rank[b.kind]
    || (a.kind === 'soon' ? (a.days ?? 0) - (b.days ?? 0) : (b.days ?? 0) - (a.days ?? 0)));
}

/**
 * Every movement in the register, most recent first.
 *
 * This is the thing the Excel file can never answer: its columns are overwritten
 * on each revision, so how many times a drawing went round, and how long each
 * lap took, is gone. An extension-of-time argument is built out of exactly this.
 */
export function getRegisterLog(
  projectId: string,
  register: RegisterKind,
  limit = 200,
  week?: number,
): LogEvent[] {
  const loaded = loadRegister(projectId, register, week);
  if (!loaded) return [];

  const categoryName = new Map(loaded.categories.map((c) => [c.id, c.name]));
  const documentById = new Map(loaded.documents.map((d) => [d.id, d]));
  const events: LogEvent[] = [];

  for (const s of loaded.stages) {
    const doc = documentById.get(s.documentId);
    if (!doc) continue;
    const base = {
      documentId: doc.id,
      docNo: doc.docNo,
      title: doc.title,
      categoryName: categoryName.get(doc.categoryId) ?? '—',
      stage: s.stage,
    };
    if (reachedBy(s, loaded)) {
      events.push({
        ...base,
        at: s.submittedAt ?? loaded.evidenceDate,
        dated: s.submittedAt !== null,
        kind: 'submit',
        transmittal: s.submitTransmittalId ? loaded.transmittalNo.get(s.submitTransmittalId) ?? null : null,
        returnCode: null,
      });
    }
    if (returnedBy(s, loaded)) {
      events.push({
        ...base,
        at: s.returnedAt ?? loaded.evidenceDate,
        dated: s.returnedAt !== null,
        kind: 'return',
        transmittal: s.returnTransmittalId ? loaded.transmittalNo.get(s.returnTransmittalId) ?? null : null,
        returnCode: s.returnCode,
      });
    }
  }

  return events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit);
}

/**
 * Every document in the register, keyed by category.
 *
 * The whole register goes to the client in one payload, history and all. It is
 * affordable — 143 documents and 445 stage rows in the EDL, 311 and 67 in the
 * VDRL — and it is what lets the working screen open a document's timeline
 * without a round trip, on a site connection that may not have one to spare.
 */
export function getRegisterCards(
  projectId: string,
  register: RegisterKind,
  week?: number,
): Record<string, DocumentCard[]> {
  const loaded = loadRegister(projectId, register, week);
  if (!loaded) return {};

  const out: Record<string, DocumentCard[]> = {};

  for (const [categoryId, docs] of loaded.docsByCategory) {
    out[categoryId] = docs
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((d) => {
        const rows = loaded.byDoc.get(d.id) ?? [];
        const moved = rows.filter((s) => reachedBy(s, loaded));
        const last = moved[moved.length - 1] ?? null;
        const ball = ballOf(rows, loaded);
        // Read off the LATEST stage, as the Summary's `comments` is: an RWC at
        // IFA is answered once RE-IFA has gone out, and stopped showing then.
        const open = ball.latest && !ball.out && ball.latest.returnCode && !isApproved(ball.latest.returnCode)
          ? ball.latest.returnCode : null;
        // After the furthest stage reached, never a stage skipped before it.
        const next = rows[ball.furthest + 1] ?? null;

        return {
          id: d.id,
          categoryId,
          docNo: d.docNo,
          title: d.title,
          revision: d.revision,
          kind: d.kind,
          pic: d.pic,
          remarks: d.remarks,
          percent: percentOf([d], loaded),
          stage: last?.stage ?? null,
          returnCode: open,
          waiting: last?.submittedAt && !last.returnedAt
            ? daysBetween(last.submittedAt, loaded.asOfDate)
            : null,
          nextStage: next?.stage ?? null,
          plannedAt: next?.planSubmitDate ?? null,
          action: actionOf(d, rows, loaded),
          planGaps: planGapsOf(d.id, loaded),
          laps: rows.filter((s) => s.stage.startsWith('RE_') && reachedBy(s, loaded)).length,
          sendNext: sendNextOf(rows, loaded),
          out: (() => {
            if (!ball.out || !ball.latest) return null;
            const since = ball.latest.submittedAt;
            return { stage: ball.latest.stage, since, days: since ? daysBetween(since, loaded.asOfDate) : null };
          })(),
          stages: rows.map((s) => ({
            stage: s.stage,
            planSubmitDate: s.planSubmitDate,
            submitted: reachedBy(s, loaded),
            submittedAt: s.submittedAt,
            submitTransmittal: s.submitTransmittalId ? loaded.transmittalNo.get(s.submitTransmittalId) ?? null : null,
            returnedAt: s.returnedAt,
            returnTransmittal: s.returnTransmittalId ? loaded.transmittalNo.get(s.returnTransmittalId) ?? null : null,
            returnCode: s.returnCode,
            waiting: s.submittedAt ? daysBetween(s.submittedAt, s.returnedAt ?? loaded.asOfDate) : null,
          })),
        };
      });
  }

  return out;
}

/* ----------------------------------------------------- the link to the WBS */

/**
 * Gundih's WBS splits engineering into five disciplines, each with an IFR, an
 * IFA and an AFC leaf — the same five the EDL Summary counts. That is the seam
 * the `linked` method exists for: the leaf reads its figure from the register
 * instead of being measured a second time.
 *
 * The proposal is by name — the WBS's `General`/`Process`/`Mechanical`/
 * `Electrical`/`Instrument` against the register's top-level sections — and it
 * is only a proposal until someone turns the switch on, because this register
 * is thirty weeks older than the report it would feed.
 */
const DISCIPLINE_CATEGORY: Record<string, string> = {
  general: 'A',
  process: 'B.1',
  mechanical: 'B.2',
  electrical: 'B.3',
  instrument: 'B.4',
};

export function getDisciplineLinks(projectId: string, week?: number): DisciplineLink[] {
  const loaded = loadRegister(projectId, 'edl', week);
  if (!loaded) return [];

  const nodes = db.select().from(schema.wbsNodes)
    .where(eq(schema.wbsNodes.projectId, projectId)).all();

  // The last week that was actually REPORTED, not the last week on the
  // calendar: Gundih's schedule runs to week 60 while the workbook stops at 43,
  // and reading the empty tail would show every leaf at zero and make the
  // register look like pure gain.
  const weeks = db.select().from(schema.weeks)
    .where(eq(schema.weeks.projectId, projectId)).all()
    .sort((a, b) => b.weekNo - a.weekNo);
  const recorded = new Set(db.selectDistinct({ weekId: schema.leafProgress.weekId })
    .from(schema.leafProgress).all().map((r) => r.weekId));
  // Compare like with like: the WBS figure for the week being viewed, if that
  // week was reported at all, otherwise the last week that was.
  const latestWeek = weeks.find((w) => w.weekNo <= loaded.asOfWeek && recorded.has(w.id))
    ?? weeks.find((w) => recorded.has(w.id))
    ?? null;
  const progress = latestWeek
    ? new Map(db.select().from(schema.leafProgress)
        .where(eq(schema.leafProgress.weekId, latestWeek.id)).all()
        .map((p) => [p.nodeId, p.cumProgressPct]))
    : new Map<string, number>();

  const categoryByCode = new Map(loaded.categories.map((c) => [c.code, c]));
  const subtreeDocs = (code: string) =>
    loaded.documents.filter((d) => {
      const cat = loaded.categories.find((c) => c.id === d.categoryId);
      return cat ? cat.code === code || cat.code.startsWith(`${code}.`) : false;
    });

  const out: DisciplineLink[] = [];

  for (const node of nodes) {
    const key = node.deskripsi.trim().toLowerCase();
    const code = DISCIPLINE_CATEGORY[key];
    if (!code) continue;

    const leaves = nodes
      .filter((n) => n.parentId === node.id && n.isLeaf)
      .sort((a, b) => a.order - b.order);
    if (leaves.length === 0) continue;

    const category = categoryByCode.get(code) ?? null;
    const docs = category ? subtreeDocs(code) : [];

    out.push({
      nodeId: node.id,
      name: node.deskripsi,
      wbsWeek: latestWeek?.weekNo ?? null,
      categoryId: category?.id ?? null,
      categoryName: category?.name ?? null,
      bobot: leaves.reduce((a, l) => a + (l.bobot ?? 0), 0),
      stages: leaves
        .map((leaf) => {
          const stage = leaf.deskripsi.trim().toUpperCase().replace('-', '_') as DocStage;
          if (!(STAGE_ORDER as DocStage[]).includes(stage)) return null;
          const reached = docs.filter(
            (d) => loaded.byDoc.get(d.id)?.some((s) => s.stage === stage && reachedBy(s, loaded)),
          ).length;
          return {
            nodeId: leaf.id,
            stage,
            linked: leaf.progressMethod === 'linked' && leaf.linkedCategoryId === category?.id,
            wbsPercent: progress.get(leaf.id) ?? 0,
            registerPercent: docs.length === 0 ? 0 : (reached / docs.length) * 100,
          };
        })
        .filter((s): s is LinkStage => s !== null),
    });
  }

  const order = Object.keys(DISCIPLINE_CATEGORY);
  return out.sort((a, b) => order.indexOf(a.name.toLowerCase()) - order.indexOf(b.name.toLowerCase()));
}

/**
 * What moved inside one week, counted from the dates in the register.
 *
 * The summary used to report the week as a single delta — `+0.00 this week` —
 * which cannot tell a quiet week apart from a stale file. A controller's week
 * is three events: what went out, what came back with comments, and what was
 * finally approved. All three are counted the same way progress is, from the
 * stage rows, so the block can never disagree with the headline above it.
 *
 * Dateless submissions are deliberately left out. `reachedWeek` places them on
 * the week they were promised for so the curve keeps its shape, but claiming a
 * particular week saw them go out would be inventing a fact about that week.
 */
export function getWeekMovement(
  projectId: string,
  register: RegisterKind,
  week?: number,
): WeekMovement | null {
  const loaded = loadRegister(projectId, register, week);
  if (!loaded) return null;

  const { asOfWeek, documents } = loaded;
  const bounds = loaded.weeks.find((w) => w.weekNo === asOfWeek);
  const startDate = bounds?.startDate ?? loaded.asOfDate;
  const endDate = bounds?.endDate ?? loaded.asOfDate;
  const inWeek = (iso: string | null) => iso !== null && iso >= startDate && iso <= endDate;

  const categoryName = new Map(loaded.categories.map((c) => [c.id, c.name]));
  const documentById = new Map(documents.map((d) => [d.id, d]));
  const events: Movement[] = [];

  for (const s of loaded.stages) {
    const doc = documentById.get(s.documentId);
    if (!doc) continue;
    const base = {
      documentId: doc.id,
      docNo: doc.docNo,
      title: doc.title,
      categoryName: categoryName.get(doc.categoryId) ?? '—',
      stage: s.stage,
    };

    if (s.submitted && inWeek(s.submittedAt)) {
      events.push({ ...base, kind: 'submitted', returnCode: null, at: s.submittedAt! });
    }
    if (s.returnCode && inWeek(s.returnedAt)) {
      events.push({
        ...base,
        kind: isApproved(s.returnCode) ? 'approved' : 'returned',
        returnCode: s.returnCode,
        at: s.returnedAt!,
      });
    }
  }

  events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  return {
    weekNo: asOfWeek,
    startDate,
    endDate,
    submitted: events.filter((e) => e.kind === 'submitted').length,
    returned: events.filter((e) => e.kind === 'returned').length,
    approved: events.filter((e) => e.kind === 'approved').length,
    gain: percentOf(documents, loaded, asOfWeek) - percentOf(documents, loaded, asOfWeek - 1),
    events,
    evidenceWeek: loaded.evidenceWeek,
    evidenceDate: loaded.evidenceDate,
  };
}

/**
 * The seam between the EDL and the weekly report, weighted the same way.
 *
 * Both screens describe the same engineering work and used to do it without
 * ever mentioning each other, so a reader could leave one and be surprised by
 * the other. This rolls `getDisciplineLinks` up into a single pair of figures —
 * what the report carries, what the register counts — and each screen shows it
 * as a band pointing at the other.
 *
 * Weighted by each discipline's project weight rather than averaged flat: a
 * discipline worth six times another should move this number six times as far.
 */
export function getEngineeringBridge(projectId: string, week?: number): EngineeringBridge | null {
  const links = getDisciplineLinks(projectId, week);
  if (links.length === 0) return null;

  const loaded = loadRegister(projectId, 'edl', week);
  if (!loaded) return null;

  let weight = 0;
  let typed = 0;
  let counted = 0;
  let linked = 0;

  for (const d of links) {
    if (d.stages.length === 0) continue;
    const w = d.bobot > 0 ? d.bobot : 1;
    weight += w;
    typed += w * (d.stages.reduce((a, s) => a + s.wbsPercent, 0) / d.stages.length);
    counted += w * (d.stages.reduce((a, s) => a + s.registerPercent, 0) / d.stages.length);
    if (d.stages.every((s) => s.linked)) linked += 1;
  }

  if (weight === 0) return null;

  return {
    weekNo: loaded.asOfWeek,
    wbsWeek: links[0]?.wbsWeek ?? null,
    typedPercent: typed / weight,
    registerPercent: counted / weight,
    disciplines: links.length,
    linked,
    documents: loaded.documents.length,
  };
}

/* ------------------------------------- Data Overall reads Document Control */

/** Every category's documents, its sub-groups' included. */
function subtreeDocsOf(loaded: Loaded, categoryId: string): DocumentRow[] {
  const out = (loaded.docsByCategory.get(categoryId) ?? []).slice();
  for (const c of loaded.categories) if (c.parentId === categoryId) out.push(...subtreeDocsOf(loaded, c.id));
  return out;
}

/**
 * The EDL group's percent at the end of every project week, the same
 * `percentOf` Document Control prints. Past weeks are counted from the dates,
 * so a linked activity's history is the register's, not what was typed.
 */
export function registerActualByWeek(projectId: string, categoryIds: string[]): Map<string, Map<number, number>> {
  const out = new Map<string, Map<number, number>>();
  if (categoryIds.length === 0) return out;
  const loaded = loadRegister(projectId, 'edl');
  if (!loaded) return out;
  for (const id of categoryIds) {
    // A group with no documents yet has nothing to count: it is left out, and
    // the activity keeps what was typed until the first document arrives.
    const docs = subtreeDocsOf(loaded, id);
    if (docs.length === 0) continue;
    const byWeek = new Map<number, number>();
    for (const w of loaded.weeks) byWeek.set(w.weekNo, percentOf(docs, loaded, w.weekNo));
    out.set(id, byWeek);
  }
  return out;
}

/*
 * Two facts this feature keeps in `audit_log` rather than in a table of its
 * own (a new table is a deployment question, see AGENTS.md):
 *   edl_mode     whether the EDL follows the plan, and which disciplines it made
 *   dc_override  a figure Data Overall typed over a linked activity, with what
 *                the documents gave for that week at that moment
 * Each is read latest-first. Rows are stamped with an ISO time so they order.
 */
export const EDL_MODE = 'edl_mode';
export const DC_OVERRIDE = 'dc_override';

/**
 * Whether the EDL follows the plan's engineering, and the disciplines that made.
 * `names` and `parents` are the plan as the EDL last took it in, so the
 * banner offers only what changed IN PROJECTS since: Projects is the starting
 * point and Document Control may rename, add and remove as it likes (2 Dec
 * 2026, "projects itu hanya jadi acuan"). Null on a row written before them.
 */
export function getEdlFollow(projectId: string): {
  follows: boolean; fromPlan: string[]; was: Record<string, string>;
  names: Record<string, string> | null; parents: Record<string, string | null> | null;
} {
  const row = db.select().from(schema.auditLog)
    .where(and(eq(schema.auditLog.projectId, projectId), eq(schema.auditLog.entityType, EDL_MODE)))
    .orderBy(desc(schema.auditLog.at)).limit(1).all()[0];
  if (!row?.newValue) return { follows: false, fromPlan: [], was: {}, names: null, parents: null };
  const v = JSON.parse(row.newValue) as {
    follows?: boolean; fromPlan?: string[]; was?: Record<string, string>;
    names?: Record<string, string>; parents?: Record<string, string | null>;
  };
  return { follows: !!v.follows, fromPlan: v.fromPlan ?? [], was: v.was ?? {}, names: v.names ?? null, parents: v.parents ?? null };
}

type Override = { typed: number; seen: number; at: string };

/** Data Overall's typed figures over linked activities, latest per leaf and week. */
export function linkOverrides(projectId: string): Map<string, Map<number, Override>> {
  const rows = db.select().from(schema.auditLog)
    .where(and(eq(schema.auditLog.projectId, projectId), eq(schema.auditLog.entityType, DC_OVERRIDE)))
    .orderBy(asc(schema.auditLog.at)).all();
  const out = new Map<string, Map<number, Override>>();
  for (const r of rows) {
    const byWeek = out.get(r.entityId) ?? new Map<number, Override>();
    byWeek.set(Number(r.field), { typed: Number(r.oldValue), seen: Number(r.newValue), at: r.at });
    out.set(r.entityId, byWeek);
  }
  return out;
}

/** The documents have not moved since the figure was typed over them. */
export const stillOverrides = (o: Override | undefined, docs: number | undefined): boolean =>
  o !== undefined && docs !== undefined && Math.abs(o.seen - docs) < 1e-6;

function latestNote(byWeek: Map<number, Override> | undefined, figures: Map<number, number> | undefined): LinkNote | undefined {
  if (!byWeek || !figures) return undefined;
  let best: [number, Override] | null = null;
  for (const e of byWeek) if (!best || e[1].at > best[1].at) best = e;
  if (!best) return undefined;
  const [week, o] = best;
  const docs = figures.get(week) ?? 0;
  return { week, typed: o.typed, docs, active: stillOverrides(o, docs) };
}

type WbsRow = typeof schema.wbsNodes.$inferSelect;

/**
 * The plan's engineering as the EDL mirrors it (2 Dec 2026): every activity
 * whose kind is Engineering, and every heading whose activities are ALL
 * Engineering, nested exactly as in Projects. A heading that also holds other
 * work (SPK-001 holding procurement and construction) is not taken; its
 * engineering heading becomes a top discipline instead. Kinds on headings are
 * not trusted, since a sub-heading is often left without one. Parents come
 * before their children.
 *
 * The TOP engineering heading is left out, one level only: what sits in it
 * becomes the EDL's main disciplines and anything deeper follows nested.
 * "Procurement Material Solar" holding kuy and iuy gave the EDL a discipline
 * that was only the plan's grouping ("judul utama g usah masuk"), so kuy and
 * iuy are main disciplines, and Engineering > Process > activities gives
 * Process with its activities under it.
 */
export function planEngineeringTree(nodes: WbsRow[]): { node: WbsRow; parentId: string | null }[] {
  const kids = new Map<string | null, WbsRow[]>();
  for (const n of [...nodes].sort((x, y) => x.order - y.order)) {
    const list = kids.get(n.parentId) ?? [];
    list.push(n);
    kids.set(n.parentId, list);
  }
  const memo = new Map<string, boolean>();
  const allEngineering = (n: WbsRow): boolean => {
    if (memo.has(n.id)) return memo.get(n.id)!;
    const children = kids.get(n.id) ?? [];
    const v = n.isLeaf ? n.workKind === 'engineering' : children.length > 0 && children.every(allEngineering);
    memo.set(n.id, v);
    return v;
  };
  const out: { node: WbsRow; parentId: string | null }[] = [];
  const walk = (parentId: string | null, mirroredParent: string | null, unwrapped: boolean) => {
    for (const n of kids.get(parentId) ?? []) {
      if (!allEngineering(n)) walk(n.id, null, false);
      else if (mirroredParent === null && !unwrapped && !n.isLeaf) walk(n.id, null, true);
      else {
        out.push({ node: n, parentId: mirroredParent });
        walk(n.id, n.id, unwrapped);
      }
    }
  };
  walk(null, null, false);
  return out;
}

/**
 * What the plan's engineering says now that the EDL does not yet (2 Dec 2026):
 * headings or activities with no discipline, disciplines named differently,
 * disciplines nested differently, and disciplines made from the plan whose row
 * is gone. Document Control asks before applying any of it. Null while the EDL
 * keeps its own disciplines.
 */
export function planChangesOf(projectId: string): PlanChanges | null {
  const { follows, fromPlan, names, parents } = getEdlFollow(projectId);
  if (!follows) return null;
  const categories = db.select().from(schema.docCategories)
    .where(and(eq(schema.docCategories.projectId, projectId), eq(schema.docCategories.register, 'edl'))).all();
  const byId = new Map(categories.map((c) => [c.id, c]));
  const nodes = db.select().from(schema.wbsNodes).where(eq(schema.wbsNodes.projectId, projectId)).all();
  const nameOf = new Map(nodes.map((n) => [n.id, n.deskripsi.trim()]));
  const tree = planEngineeringTree(nodes);
  const docs = db.select({ categoryId: schema.documents.categoryId }).from(schema.documents)
    .where(and(eq(schema.documents.projectId, projectId), eq(schema.documents.register, 'edl'))).all();
  const count = (id: string): number =>
    docs.filter((d) => d.categoryId === id).length + categories.filter((c) => c.parentId === id).reduce((a, c) => a + count(c.id), 0);

  const catOf = new Map(tree.flatMap(({ node }) =>
    node.linkedCategoryId && byId.has(node.linkedCategoryId) ? [[node.id, node.linkedCategoryId] as const] : []));
  const kept = new Set(catOf.values());
  return {
    // New in Projects since the last Update; one Document Control removed is not offered back.
    added: tree.filter(({ node }) => !catOf.has(node.id) && !(names && node.id in names))
      .map(({ node }) => ({ nodeId: node.id, name: node.deskripsi.trim(), children: tree.filter((t) => t.parentId === node.id).length })),
    renamed: tree.flatMap(({ node }) => {
      const c = byId.get(catOf.get(node.id) ?? '');
      // Renamed in the plan since the EDL took it in; a name changed here is the team's own.
      // A mode row from before names were kept offers no rename until the next Update writes them.
      const seen = names ? names[node.id] ?? c?.name : node.deskripsi.trim();
      return c && seen !== node.deskripsi.trim() ? [{ categoryId: c.id, from: c.name, to: node.deskripsi.trim() }] : [];
    }),
    moved: tree.flatMap(({ node, parentId }) => {
      const c = byId.get(catOf.get(node.id) ?? '');
      if (!c) return [];
      // Moved in Projects since the last Update, never where Document Control put it.
      const same = parents
        ? parents[node.id] === undefined || parents[node.id] === parentId
        : (c.parentId ?? null) === (parentId ? catOf.get(parentId) ?? '?' : null);
      return same ? [] : [{ categoryId: c.id, name: c.name, under: parentId ? nameOf.get(parentId) ?? null : null }];
    }),
    removed: fromPlan.filter((id) => byId.has(id) && !kept.has(id))
      .map((id) => ({ categoryId: id, name: byId.get(id)!.name, documents: count(id) })),
  };
}

/** The links between engineering activities and EDL groups, for both screens. */
export function getActivityLinks(projectId: string): ActivityLinks {
  const categories = db.select().from(schema.docCategories)
    .where(and(eq(schema.docCategories.projectId, projectId), eq(schema.docCategories.register, 'edl')))
    .all().sort((a, b) => a.order - b.order);
  const documents = db.select({ categoryId: schema.documents.categoryId }).from(schema.documents)
    .where(and(eq(schema.documents.projectId, projectId), eq(schema.documents.register, 'edl'))).all();
  const own = new Map<string, number>();
  for (const d of documents) own.set(d.categoryId, (own.get(d.categoryId) ?? 0) + 1);
  const count = (id: string): number =>
    (own.get(id) ?? 0) + categories.filter((c) => c.parentId === id).reduce((a, c) => a + count(c.id), 0);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const labelOf = (c: CategoryRow) => {
    const parent = c.parentId ? byId.get(c.parentId) : undefined;
    return parent ? `${parent.name} · ${c.name}` : c.name;
  };

  const leaves = db.select().from(schema.wbsNodes)
    .where(and(eq(schema.wbsNodes.projectId, projectId), eq(schema.wbsNodes.isLeaf, true)))
    .all().sort((a, b) => a.order - b.order);
  const linkedBy = new Map<string, string>();
  const links: ActivityLinks['links'] = {};
  const figures = registerActualByWeek(projectId, [...new Set(leaves.map((l) => l.linkedCategoryId).filter((x): x is string => !!x && byId.has(x)))]);
  const overrides = linkOverrides(projectId);
  for (const l of leaves) {
    const c = l.linkedCategoryId ? byId.get(l.linkedCategoryId) : undefined;
    if (!c) continue;
    linkedBy.set(c.id, l.id);
    links[l.id] = { categoryId: c.id, label: labelOf(c), documents: count(c.id), note: latestNote(overrides.get(l.id), figures.get(c.id)) };
  }

  // Parents before their sub-groups, so the picker reads as the register does.
  const ordered: CategoryRow[] = [];
  const walk = (parentId: string | null) => {
    for (const c of categories) if (c.parentId === parentId) { ordered.push(c); walk(c.id); }
  };
  walk(null);

  const follows = getEdlFollow(projectId).follows;
  const plan = planEngineeringTree(db.select().from(schema.wbsNodes).where(eq(schema.wbsNodes.projectId, projectId)).all());
  return {
    follows,
    planNodes: plan.length,
    planCats: follows ? plan.map((p) => p.node.linkedCategoryId).filter((c): c is string => !!c && byId.has(c)) : [],
    waiting: follows ? planChangesOf(projectId)?.added.map((a) => a.nodeId) ?? [] : [],
    links,
    groups: ordered.map((c) => ({ id: c.id, label: labelOf(c), documents: count(c.id), leafId: linkedBy.get(c.id) ?? null })),
    activities: leaves
      .filter((l) => l.workKind === 'engineering' || links[l.id])
      .map((l) => ({ id: l.id, code: l.wbsCode, name: l.deskripsi, categoryId: links[l.id]?.categoryId ?? null })),
  };
}

/**
 * Every week number that exists in any project's register.
 *
 * Used only by `generateStaticParams` for Document Control, which runs at build
 * time and therefore cannot ask which project a person has open — that answer
 * is a cookie now (see lib/projects.ts). A superset across all projects is the
 * honest thing to prerender: no visitor gets somebody else's week list baked
 * into their shell, and a week that belongs to only one project still gets one.
 */
export function getAllRegisterWeekNumbers(): number[] {
  return db.select({ weekNo: schema.weeks.weekNo }).from(schema.weeks).all().map((w) => w.weekNo);
}

/* ------------------------------------------------- what a builder copies */

/**
 * A register as headings, sub-headings and titles, for the builder to start
 * from (3 Oct 2026). Dates, letters and status never travel: a copy is a list
 * of what to produce, not a record of what happened on another project.
 *
 * The whole tree, at the depth it was written in (4 Oct 2026): the builder is
 * one outline now, so a three-level register (A GENERAL > A.2 PROCEDURE >
 * A.2.1 General Procedure) arrives as the three levels it is.
 */
export function getRegisterOutline(projectId: string, register: RegisterKind): OutlineNode[] {
  const categories = db.select().from(schema.docCategories)
    .where(and(eq(schema.docCategories.projectId, projectId), eq(schema.docCategories.register, register)))
    .all().sort((a, b) => a.order - b.order);
  const documents = db.select().from(schema.documents)
    .where(and(eq(schema.documents.projectId, projectId), eq(schema.documents.register, register)))
    .all().sort((a, b) => a.order - b.order);

  const children = new Map<string | null, typeof categories>();
  for (const c of categories) {
    const list = children.get(c.parentId ?? null) ?? [];
    list.push(c);
    children.set(c.parentId ?? null, list);
  }
  const node = (c: (typeof categories)[number]): OutlineNode => ({
    id: c.id,
    name: c.name,
    documents: documents.filter((d) => d.categoryId === c.id).map((d) => ({ title: d.title, kind: kindOf(d.kind) })),
    children: (children.get(c.id) ?? []).map(node),
  });
  return (children.get(null) ?? []).map(node);
}

/**
 * What a register already holds, for the builder to add into: every heading
 * with the documents under it counted. Read from the categories, not from the
 * figures, so a register of headings with no document yet still has a shape.
 */
export function getRegisterExisting(projectId: string, register: RegisterKind): ExistingNode[] {
  const map = (n: OutlineNode): ExistingNode => {
    const children = n.children.map(map);
    return { id: n.id, name: n.name, documents: n.documents.length + children.reduce((sum, c) => sum + c.documents, 0), children };
  };
  return getRegisterOutline(projectId, register).map(map);
}

/** Every OTHER project with something in this register, to copy from. */
export function getRegisterSources(currentProjectId: string, register: RegisterKind): RegisterSource[] {
  const projects = db.select().from(schema.projects).all();
  const docs = db.select({ projectId: schema.documents.projectId }).from(schema.documents)
    .where(eq(schema.documents.register, register)).all();
  const roots = db.select({ projectId: schema.docCategories.projectId, parentId: schema.docCategories.parentId })
    .from(schema.docCategories).where(eq(schema.docCategories.register, register)).all()
    .filter((c) => c.parentId === null);

  return projects
    .filter((p) => p.id !== currentProjectId)
    .map((p) => ({
      projectId: p.id,
      name: p.name,
      documents: docs.filter((d) => d.projectId === p.id).length,
      headings: roots.filter((c) => c.projectId === p.id).length,
    }))
    .filter((s) => s.documents > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}
