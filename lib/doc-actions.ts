'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { and, eq, inArray } from 'drizzle-orm';

import { beforeWrite, db, schema } from './sqlite';
import { transmittalId, writeDocumentStatus, writeStage, writeTransmittal, type TransmittalInput } from './transmittal-write';
import { STAGE_ORDER, baseOfAdded, isAddedStage, isStageKey, stageRank } from './register-shared';
import type { StatusWhere } from './register-status';
import { isAddedCode, parseCodes } from './register-settings';
import { writeDraft, type DraftGroup } from './register-seed';
import type { DocStage, RegisterKind } from './schema';
import { EDL_MODE, getEdlFollow, planChangesOf, planEngineeringTree } from './register';
import { addRowAction } from './sheet-structure';
import { setLeafKind } from './kind-plan';

/**
 * The register's write path — the thing item 15 exists for.
 *
 * Until now the document register could only be read: the importer filled it
 * from a workbook and every screen looked at it. A document controller had
 * nowhere to record that a transmittal went out, so the Excel file stayed the
 * real register and this app stayed a viewer.
 *
 * Two rules hold everything here together:
 *
 * **A field is saved as it was typed, one at a time.** The first attempt made
 * people tick documents and then choose a mode — "record submission" or
 * "record return" — before they could touch anything, and the modes were what
 * confused them. Correcting a wrong date is the commonest thing a controller
 * does, so it costs one click and one keystroke.
 *
 * **Progress is never typed.** Nothing here writes a percentage. What happened
 * is written down, and every figure on every screen — the category, the
 * register total, the weekly curve, and the WBS leaf once it is linked — is
 * recomputed from it by `lib/register.ts`. That is decision 17 actually
 * running, rather than described.
 */

export type ActionResult = { ok: true; changed: number } | { ok: false; error: string };

function fail(err: unknown): { ok: false; error: string } {
  return { ok: false, error: err instanceof Error ? err.message : 'Something went wrong' };
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Empty is a real answer here: it means “clear this date”. */
function optionalDate(value: string, what: string): string | null {
  const v = value.trim();
  if (v === '') return null;
  if (!ISO_DATE.test(v)) throw new Error(`${what} is not a date`);
  return v;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function assertRegister(value: string): RegisterKind {
  if (value !== 'edl' && value !== 'vdrl') throw new Error(`Unknown register "${value}"`);
  return value;
}

function assertStage(value: string): DocStage {
  if (!isStageKey(value)) throw new Error(`Unknown stage "${value}"`);
  return value;
}

/** Documents that really belong to this project and this register. */
function ownedDocuments(projectId: string, register: RegisterKind, documentIds: string[]) {
  if (documentIds.length === 0) throw new Error('No documents selected');
  const rows = db.select().from(schema.documents)
    .where(and(
      eq(schema.documents.projectId, projectId),
      eq(schema.documents.register, register),
      inArray(schema.documents.id, documentIds),
    )).all();
  if (rows.length !== documentIds.length) throw new Error('Some documents are not in this register');
  return rows;
}

/**
 * A transmittal number is the same letter for everyone on it, so it is looked
 * up before it is created. Its date is the date of the first thing recorded
 * under it — a later correction updates the letter, not a second letter.
 */
function refreshRegister() {
  // Every read in this module is a synchronous SQLite query that prerenders
  // into the static shell (see lib/sqlite.ts), so nothing here carries a cache
  // tag to expire — the route itself is what has to be rebuilt.
  revalidatePath('/dokumen', 'layout');
  // Engineering in Data Overall can follow a group here, so every weekly
  // figure and the dashboard read these documents too.
  revalidatePath('/weekly', 'layout');
  revalidatePath('/');
}

/* ------------------------------------------------------------ one stage */

export interface StageInput {
  projectId: string;
  register: RegisterKind;
  documentId: string;
  stage: string;
  /** All four are free text. An empty string clears the field. */
  sentAt: string;
  sentTransmittal: string;
  returnedAt: string;
  returnTransmittal: string;
  /**
   * Left out by the working screen, which no longer asks for it. Undefined
   * means "leave whatever is stored alone" — an imported APP/AWC is what marks
   * a document as still out for comment, and a screen that stopped asking must
   * not quietly erase it.
   */
  returnCode?: string;
  /**
   * The date this stage is planned to go out. It is what the engineering plan
   * curve is counted from (decided 3 Oct 2026: plan comes from the EDL), and
   * until then nothing in the app could type one. Undefined leaves it alone;
   * an empty string clears it. A plan never marks a stage as sent.
   */
  planSubmitDate?: string;
}

/**
 * Save one stage of one document, exactly as it was typed.
 *
 * This replaced a tick-the-boxes-then-fill-a-dialog flow that made people stop
 * and think about which mode they were in before they could correct anything.
 * A controller is not filing a transaction; they are fixing a row that is
 * wrong. So every field is editable in place and this writes what is there —
 * including clearing it again.
 *
 * `submitted` is DERIVED, never asked for: a stage counts as reached when
 * anything at all is known about it going out. The percentage that follows is
 * then ours to compute, which is the whole arrangement — they keep the facts
 * right, the app keeps the arithmetic right.
 */
export async function saveStage(input: StageInput): Promise<ActionResult> {
  await beforeWrite();
  try {
    const stage = assertStage(input.stage);
    const [doc] = ownedDocuments(input.projectId, input.register, [input.documentId]);

    const sentAt = optionalDate(input.sentAt, 'Sent');
    const returnedAt = optionalDate(input.returnedAt, 'Returned');
    const plan = input.planSubmitDate === undefined
      ? undefined
      : optionalDate(input.planSubmitDate, 'Plan');
    const sentNo = input.sentTransmittal.trim();
    const returnNo = input.returnTransmittal.trim();

    db.transaction((tx) => {
      const outId = sentNo
        ? transmittalId(input.projectId, input.register, sentNo, 'out', sentAt ?? returnedAt ?? today(), tx)
        : null;
      const inId = returnNo
        ? transmittalId(input.projectId, input.register, returnNo, 'in', returnedAt ?? sentAt ?? today(), tx)
        : null;

      const existing = tx.select().from(schema.docStages)
        .where(and(eq(schema.docStages.documentId, doc.id), eq(schema.docStages.stage, stage)))
        .all()[0];

      const code = input.returnCode === undefined
        ? existing?.returnCode ?? null
        : input.returnCode.trim().toUpperCase() || null;
      // Anything known about the outbound leg means it went out.
      const submitted = Boolean(sentAt || sentNo || returnedAt || returnNo || code);

      const values = {
        submitted,
        submittedAt: sentAt,
        submitTransmittalId: outId,
        returnedAt,
        returnTransmittalId: inId,
        returnCode: code,
        ...(plan !== undefined ? { planSubmitDate: plan } : {}),
      };

      // One writer for a stage row, shared with Record transmittal.
      writeStage(tx, doc.id, stage, values);
    });

    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

/* ------------------------------------------------- status, set directly */

/**
 * Stage + who has it (lib/register-status.ts, written by
 * `writeDocumentStatus`). Anything it would replace comes back as `confirm`
 * until the person has seen the list and said yes.
 */
export async function setDocumentStatus(input: {
  projectId: string; register: RegisterKind; documentId: string;
  stage: string; where: StatusWhere; code: string | null; date: string; letter: string;
  confirmed: boolean;
}): Promise<ActionResult | { ok: false; error: string; confirm: string[] }> {
  await beforeWrite();
  try {
    const r = writeDocumentStatus({ ...input, register: assertRegister(input.register), stage: assertStage(input.stage) });
    if ('confirm' in r) return { ok: false, error: 'Already recorded', confirm: r.confirm };
    refreshRegister();
    return { ok: true, changed: r.written };
  } catch (err) {
    return fail(err);
  }
}

/* ---------------------------------------------------- one letter, many */

/**
 * Record one transmittal for every document in it (3 Oct 2026). The letter is
 * the unit people hold in their hand; typing its date and number into each
 * document separately was the chore this replaces. See lib/transmittal-write.ts.
 */
export async function recordTransmittal(input: TransmittalInput): Promise<ActionResult> {
  await beforeWrite();
  try {
    const changed = writeTransmittal({ ...input, register: assertRegister(input.register) });
    refreshRegister();
    return { ok: true, changed };
  } catch (err) {
    return fail(err);
  }
}

/* --------------------------------------------------------- the document */

export interface DocumentInput {
  projectId: string;
  register: RegisterKind;
  documentId: string;
  docNo: string;
  title: string;
  /** Each left out keeps what is stored (the detail sheet saves one field at a time). */
  kind?: string;
  categoryId?: string;
  revision?: string;
  pic?: string;
  remarks?: string;
}

/** Fix the document itself — its number and its title. */
export async function saveDocument(input: DocumentInput): Promise<ActionResult> {
  await beforeWrite();
  try {
    const [doc] = ownedDocuments(input.projectId, input.register, [input.documentId]);
    const title = input.title.trim();
    if (!title) throw new Error('Title cannot be empty');

    const docNo = input.docNo.trim() || null;
    if (docNo && docNo !== doc.docNo) {
      const clash = db.select().from(schema.documents)
        .where(and(
          eq(schema.documents.projectId, input.projectId),
          eq(schema.documents.register, input.register),
          eq(schema.documents.docNo, docNo),
        )).all()[0];
      if (clash) throw new Error(`${docNo} is already used`);
    }

    const extra: Partial<typeof schema.documents.$inferInsert> = {};
    if (input.kind !== undefined) extra.kind = input.kind.trim().toLowerCase().startsWith('dw') ? 'Dwg' : 'Doc';
    if (input.revision !== undefined) extra.revision = input.revision.trim() || null;
    if (input.pic !== undefined) extra.pic = input.pic.trim() || null;
    if (input.remarks !== undefined) extra.remarks = input.remarks.trim() || null;
    if (input.categoryId !== undefined && input.categoryId !== doc.categoryId) {
      const target = db.select().from(schema.docCategories)
        .where(and(
          eq(schema.docCategories.id, input.categoryId),
          eq(schema.docCategories.projectId, input.projectId),
          eq(schema.docCategories.register, input.register),
        )).all()[0];
      if (!target) throw new Error('That discipline is not in this register');
      extra.categoryId = target.id;
    }

    db.update(schema.documents).set({ docNo, title, ...extra })
      .where(eq(schema.documents.id, doc.id)).run();

    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

/* --------------------------------------------------------- a new document */

export interface NewDocumentInput {
  projectId: string;
  register: RegisterKind;
  categoryId: string;
  docNo: string;
  title: string;
  kind: string;
}

export async function addDocument(input: NewDocumentInput): Promise<ActionResult> {
  await beforeWrite();
  try {
    const title = input.title.trim();
    if (!title) throw new Error('Document title is required');

    const category = db.select().from(schema.docCategories)
      .where(and(
        eq(schema.docCategories.id, input.categoryId),
        eq(schema.docCategories.projectId, input.projectId),
        eq(schema.docCategories.register, input.register),
      )).all()[0];
    if (!category) throw new Error('Category not found');

    const docNo = input.docNo.trim() || null;
    if (docNo) {
      const clash = db.select().from(schema.documents)
        .where(and(
          eq(schema.documents.projectId, input.projectId),
          eq(schema.documents.register, input.register),
          eq(schema.documents.docNo, docNo),
        )).all()[0];
      if (clash) throw new Error(`Number ${docNo} is already in use`);
    }

    // Adding a document changes every percentage in its category: the weight is
    // one document out of the register, so the denominator moves too. That is
    // the point — a register that grows should dilute, not quietly ignore.
    const siblings = db.select().from(schema.documents)
      .where(eq(schema.documents.categoryId, category.id)).all();

    db.insert(schema.documents).values({
      id: randomUUID(),
      projectId: input.projectId,
      register: input.register,
      categoryId: category.id,
      docNo,
      title,
      kind: input.kind.trim() || 'Doc',
      order: siblings.reduce((a, s) => Math.max(a, s.order), 0) + 1,
    }).run();

    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

/* ------------------------------------------------- building a new register */

/**
 * The numbering rule, set once and editable afterwards.
 *
 * Kept deliberately small: a prefix, the per-section and per-group codes that
 * differ from the defaults, and how many digits. Everything else is derived, so
 * there is nothing here to drift out of step with the register itself.
 */
export async function saveNumbering(input: {
  projectId: string;
  register: RegisterKind;
  prefix: string;
  disciplines: Record<string, string>;
  types: Record<string, string>;
  /** Left out keeps the stored area. */
  area?: string;
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const prefix = input.prefix.trim().toUpperCase();
    if (!prefix) throw new Error('A project code is required');
    if (!/^[A-Z0-9-]{2,10}$/.test(prefix)) {
      throw new Error('A project code is 2 to 10 letters, digits or dashes');
    }

    const values = {
      prefix,
      disciplines: JSON.stringify(input.disciplines ?? {}),
      types: JSON.stringify(input.types ?? {}),
      digits: 3,
      ...(input.area !== undefined ? { area: input.area.trim().toUpperCase() || null } : {}),
    };

    const existing = db.select().from(schema.docNumbering)
      .where(and(
        eq(schema.docNumbering.projectId, input.projectId),
        eq(schema.docNumbering.register, input.register),
      )).all()[0];

    if (existing) {
      db.update(schema.docNumbering).set(values)
        .where(eq(schema.docNumbering.id, existing.id)).run();
    } else {
      db.insert(schema.docNumbering).values({
        id: randomUUID(), projectId: input.projectId, register: input.register, ...values,
      }).run();
    }

    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

/**
 * The sections someone filled in, written as one register. The structure was
 * chosen by pressing sections, so it arrives as paths and nothing has to be
 * inferred.
 */
export async function addFromDraft(input: {
  projectId: string;
  register: RegisterKind;
  groups: DraftGroup[];
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const edlIds = () => db.select({ id: schema.docCategories.id }).from(schema.docCategories)
      .where(and(eq(schema.docCategories.projectId, input.projectId), eq(schema.docCategories.register, 'edl'))).all().map((c) => c.id);
    const before = input.register === 'edl' && getEdlFollow(input.projectId).follows ? new Set(edlIds()) : null;
    const written = writeDraft(input);
    if (before) await planNewDisciplines(input.projectId, before);
    refreshRegister();
    return { ok: true, changed: written.documents + written.updated };
  } catch (err) {
    return fail(err);
  }
}

/**
 * Stage weights are an agreement per contract, not a law — Gundih and Petrogas
 * happen to share 0.5/0.3/0.2, but another contract may not. What is not
 * allowed is a total other than 100: every percentage in the register is
 * computed from these, so a total of 90 reads a finished document as 90%.
 */
export async function saveStageWeights(input: {
  projectId: string; register: RegisterKind; weights: { stage: string; weight: number }[];
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const total = input.weights.reduce((a, w) => a + w.weight, 0);
    if (Math.abs(total - 100) > 0.001) throw new Error(`The weights add up to ${total}, not 100`);

    db.transaction((tx) => {
      for (const { stage, weight } of input.weights) {
        if (weight < 0) throw new Error('A weight cannot be negative');
        tx.update(schema.docStageWeights)
          .set({ weight })
          .where(and(
            eq(schema.docStageWeights.projectId, input.projectId),
            eq(schema.docStageWeights.register, input.register),
            eq(schema.docStageWeights.stage, assertStage(stage)),
          )).run();
      }
    });

    refreshRegister();
    return { ok: true, changed: input.weights.length };
  } catch (err) {
    return fail(err);
  }
}

/* ---------------------------------------------------------- tending it */

/**
 * A group can only be deleted once it is EMPTY.
 *
 * `docCategories` cascades to `documents`, which cascades to `doc_stages`:
 * deleting a group that still holds documents would take their whole history
 * with it and nobody would be asked. This condition is what stands in the way.
 */
/**
 * A register's own words, weights and colours (Setup, 4 Oct 2026). The stage
 * and code KEYS never change here; only what they are called and how they
 * look. Weights must close at 100, because every percentage is computed from
 * them; a total of 90 would read a finished document as 90%.
 */
export async function saveRegisterSettings(input: {
  projectId: string;
  register: RegisterKind;
  stages: { stage: string; weight: number; label: string; name: string; color: string; revStart?: string }[];
  codes?: { key: string; label: string; meaning: string }[];
  area?: string;
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const register = assertRegister(input.register);
    const total = input.stages.reduce((a, w) => a + (Number.isFinite(w.weight) ? w.weight : 0), 0);
    if (Math.abs(total - 100) > 0.001) throw new Error(`The weights add up to ${total}%, not 100%`);
    const COLOR = /^#[0-9a-f]{6}$/i;

    db.transaction((tx) => {
      const rows = tx.select().from(schema.docStageWeights)
        .where(and(eq(schema.docStageWeights.projectId, input.projectId), eq(schema.docStageWeights.register, register)))
        .all();
      if (rows.length === 0) {
        tx.insert(schema.docStageWeights).values(STAGE_ORDER.map((stage, order) => ({
          id: randomUUID(), projectId: input.projectId, register, stage, weight: 0, order,
        }))).run();
      }
      // A stage added on Setup and removed again (9 Oct 2026). The three are
      // never removed; an added one only while no document has gone out at it,
      // so no send or reply history is ever thrown away with it.
      const kept = new Set(input.stages.map((s) => s.stage));
      const gone = rows.filter((r) => isAddedStage(r.stage) && !kept.has(r.stage)).map((r) => r.stage);
      if (gone.length) {
        const keys = gone.flatMap((s) => [s, `RE_${s}` as DocStage]);
        const docIds = tx.select({ id: schema.documents.id }).from(schema.documents)
          .where(and(eq(schema.documents.projectId, input.projectId), eq(schema.documents.register, register)))
          .all().map((d) => d.id);
        const used = docIds.length === 0 ? [] : tx.select().from(schema.docStages)
          .where(and(inArray(schema.docStages.documentId, docIds), inArray(schema.docStages.stage, keys)))
          .all();
        const sent = used.filter((u) => u.submitted || u.submittedAt || u.returnedAt || u.returnCode);
        if (sent.length) {
          const label = rows.find((r) => r.stage === baseOfAdded(sent[0].stage))?.label || sent[0].stage;
          throw new Error(`${label} has already been sent on ${sent.length === 1 ? 'a document' : `${sent.length} documents`}, so it stays`);
        }
        if (used.length) tx.delete(schema.docStages).where(inArray(schema.docStages.id, used.map((u) => u.id))).run();
        tx.delete(schema.docStageWeights).where(and(
          eq(schema.docStageWeights.projectId, input.projectId),
          eq(schema.docStageWeights.register, register),
          inArray(schema.docStageWeights.stage, keys),
        )).run();
      }

      for (const s of input.stages) {
        const stage = assertStage(s.stage);
        if (s.weight < 0) throw new Error('A weight cannot be negative');
        if (!s.label.trim()) throw new Error(`Give ${stage} a short name`);
        if (isAddedStage(stage) && !rows.some((r) => r.stage === stage)) {
          tx.insert(schema.docStageWeights).values({
            id: randomUUID(), projectId: input.projectId, register, stage, weight: 0, order: stageRank(stage),
          }).run();
        }
        tx.update(schema.docStageWeights)
          .set({
            weight: s.weight,
            label: s.label.trim().slice(0, 12),
            fullName: s.name.trim().slice(0, 60) || null,
            color: COLOR.test(s.color) ? s.color : null,
            ...(s.revStart !== undefined ? { revStart: s.revStart.trim().slice(0, 6) } : {}),
          })
          .where(and(
            eq(schema.docStageWeights.projectId, input.projectId),
            eq(schema.docStageWeights.register, register),
            eq(schema.docStageWeights.stage, stage),
          )).run();
      }

      if (input.codes !== undefined || input.area !== undefined) {
        const values: Partial<typeof schema.docNumbering.$inferInsert> = {};
        const numbering = tx.select().from(schema.docNumbering)
          .where(and(eq(schema.docNumbering.projectId, input.projectId), eq(schema.docNumbering.register, register)))
          .all()[0];
        if (input.codes !== undefined) {
          const codes = input.codes.filter((c) => ['APP', 'AWC', 'RWC'].includes(c.key) || isAddedCode(c.key));
          const labels = new Set<string>();
          for (const c of codes) {
            const label = c.label.trim().toUpperCase();
            if (!label) throw new Error('Give every client code its letters');
            if (labels.has(label)) throw new Error(`Two codes read ${label}`);
            labels.add(label);
          }
          // An added code goes again only while no reply was recorded with it, as an added stage.
          const kept = new Set(codes.map((c) => c.key));
          const gone = parseCodes(numbering?.codes).filter((c) => isAddedCode(c.key) && !kept.has(c.key));
          if (gone.length) {
            const docIds = tx.select({ id: schema.documents.id }).from(schema.documents)
              .where(and(eq(schema.documents.projectId, input.projectId), eq(schema.documents.register, register)))
              .all().map((d) => d.id);
            const used = docIds.length === 0 ? [] : tx.select({ code: schema.docStages.returnCode }).from(schema.docStages)
              .where(and(inArray(schema.docStages.documentId, docIds), inArray(schema.docStages.returnCode, gone.map((c) => c.key))))
              .all();
            if (used.length) {
              const label = gone.find((c) => c.key === used[0].code)?.label || used[0].code;
              throw new Error(`${label} is already on ${used.length === 1 ? 'a reply' : `${used.length} replies`}, so it stays`);
            }
          }
          values.codes = JSON.stringify(codes
            .map((c) => ({ key: c.key, label: c.label.trim().toUpperCase().slice(0, 8), meaning: c.meaning.trim().slice(0, 60) })));
        }
        if (input.area !== undefined) values.area = input.area.trim().toUpperCase().slice(0, 8) || null;
        if (numbering) {
          tx.update(schema.docNumbering).set(values).where(eq(schema.docNumbering.id, numbering.id)).run();
        } else {
          const project = tx.select().from(schema.projects).where(eq(schema.projects.id, input.projectId)).all()[0];
          tx.insert(schema.docNumbering).values({
            id: randomUUID(), projectId: input.projectId, register,
            prefix: (project?.alias?.trim() || 'DOC').toUpperCase(), ...values,
          }).run();
        }
      }
    });

    refreshRegister();
    return { ok: true, changed: input.stages.length };
  } catch (err) {
    return fail(err);
  }
}

export async function deleteCategory(input: {
  projectId: string; register: RegisterKind; categoryId: string;
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const category = db.select().from(schema.docCategories)
      .where(and(
        eq(schema.docCategories.id, input.categoryId),
        eq(schema.docCategories.projectId, input.projectId),
        eq(schema.docCategories.register, input.register),
      )).all()[0];
    if (!category) throw new Error('Group not found');

    const docs = db.select().from(schema.documents)
      .where(eq(schema.documents.categoryId, category.id)).all();
    if (docs.length > 0) {
      throw new Error(`Empty it first — ${docs.length} document${docs.length === 1 ? '' : 's'} still inside`);
    }

    const children = db.select().from(schema.docCategories)
      .where(eq(schema.docCategories.parentId, category.id)).all();
    if (children.length > 0) throw new Error('Delete the groups inside it first');

    db.transaction((tx) => {
      // An activity following this group goes back to what was typed for it.
      tx.update(schema.wbsNodes).set({ linkedCategoryId: null })
        .where(eq(schema.wbsNodes.linkedCategoryId, category.id)).run();
      tx.delete(schema.docCategories).where(eq(schema.docCategories.id, category.id)).run();
    });
    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

/**
 * Setup's changes to SAVED headings: renames, and removals that take every
 * heading and document under them (`doc_stages` cascades from `documents`).
 * A plan row reading a removed heading goes back to a typed percent, exactly
 * as switching its link off does, so no leaf points at a category that is gone.
 */
export async function editSavedHeadings(input: {
  projectId: string; register: RegisterKind;
  renames: { id: string; name: string }[];
  removals: string[];
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const all = db.select().from(schema.docCategories)
      .where(and(eq(schema.docCategories.projectId, input.projectId), eq(schema.docCategories.register, input.register)))
      .all();
    const gone = new Set<string>();
    const take = (id: string) => {
      if (gone.has(id) || !all.some((c) => c.id === id)) return;
      gone.add(id);
      for (const c of all) if (c.parentId === id) take(c.id);
    };
    input.removals.forEach(take);
    const ids = [...gone];

    db.transaction((tx) => {
      for (const r of input.renames) {
        const name = r.name.trim();
        if (!name || gone.has(r.id) || !all.some((c) => c.id === r.id)) continue;
        tx.update(schema.docCategories).set({ name }).where(eq(schema.docCategories.id, r.id)).run();
      }
      if (ids.length > 0) {
        tx.update(schema.wbsNodes)
          .set({ linkedCategoryId: null, linkedStage: null })
          .where(inArray(schema.wbsNodes.linkedCategoryId, ids)).run();
        tx.delete(schema.documents).where(inArray(schema.documents.categoryId, ids)).run();
        tx.delete(schema.docCategories).where(inArray(schema.docCategories.id, ids)).run();
      }
    });

    refreshRegister();
    if (ids.length > 0) revalidatePath('/weekly', 'layout');
    return { ok: true, changed: input.renames.length + ids.length };
  } catch (err) {
    return fail(err);
  }
}

/** `General Prosedur` → `GENERAL-PROSEDUR`, and `-2` when that is taken. */
function categoryCode(name: string, taken: Set<string>): string {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'CATEGORY';
  let code = base;
  let n = 2;
  while (taken.has(code)) { code = `${base}-${n}`; n += 1; }
  return code;
}

/**
 * Every heading and activity of the plan's engineering with no discipline gets
 * one, nested as in Projects and linked (`planEngineeringTree`). A free
 * discipline of the same name under the same parent is linked rather than made
 * twice. Nothing moves in Data Overall until a discipline holds a document
 * (`registerActualByWeek` counts only groups with documents).
 */
function linkPlanEngineering(projectId: string, only?: Set<string>): void {
  const nodes = db.select().from(schema.wbsNodes).where(eq(schema.wbsNodes.projectId, projectId)).all();
  const cats = db.select().from(schema.docCategories)
    .where(and(eq(schema.docCategories.projectId, projectId), eq(schema.docCategories.register, 'edl'))).all();
  const catIds = new Set(cats.map((c) => c.id));
  const tree = planEngineeringTree(nodes);
  const catOf = new Map(tree.flatMap(({ node }) =>
    node.linkedCategoryId && catIds.has(node.linkedCategoryId) ? [[node.id, node.linkedCategoryId] as const] : []));
  const used = new Set(nodes.map((n) => n.linkedCategoryId).filter(Boolean));
  const codes = new Set(cats.map((c) => c.code));
  let order = cats.reduce((a, c) => Math.max(a, c.order), -1);

  db.transaction((tx) => {
    for (const { node, parentId } of tree) {
      if (catOf.has(node.id) || (only && !only.has(node.id))) continue;
      const parentCat = parentId ? catOf.get(parentId) ?? null : null;
      const name = node.deskripsi.trim();
      let id = cats.find((c) => (c.parentId ?? null) === parentCat && c.name.toLowerCase() === name.toLowerCase() && !used.has(c.id))?.id;
      if (!id) {
        id = randomUUID();
        const code = categoryCode(name, codes);
        codes.add(code);
        order += 1;
        tx.insert(schema.docCategories).values({
          id, projectId, register: 'edl', parentId: parentCat, code, name, order,
        }).run();
      }
      catOf.set(node.id, id);
      used.add(id);
      tx.update(schema.wbsNodes).set({ linkedCategoryId: id }).where(eq(schema.wbsNodes.id, node.id)).run();
    }
  });
}

/**
 * A MAIN discipline made in Document Control while the EDL follows the plan is
 * added to Projects as an Engineering activity and linked, so Data Overall
 * counts its documents (2 Dec 2026, "nambah di edl nambah juga di projects").
 * It goes after the last of the plan's engineering, beside it, through the
 * planner's own Add row (dates and weights as any new row: no budget yet). A
 * sub-discipline stays Document Control's and counts towards its parent. The
 * new activity is written into the plan as taken in, so the banner never
 * offers it as a change.
 */
async function planNewDisciplines(projectId: string, before: Set<string>): Promise<void> {
  const fresh = db.select().from(schema.docCategories)
    .where(and(eq(schema.docCategories.projectId, projectId), eq(schema.docCategories.register, 'edl'))).all()
    .filter((c) => !c.parentId && !before.has(c.id)).sort((a, b) => a.order - b.order);
  for (const c of fresh) {
    const tree = planEngineeringTree(db.select().from(schema.wbsNodes).where(eq(schema.wbsNodes.projectId, projectId)).all());
    const anchor = tree.filter((t) => t.parentId === null).at(-1)?.node.id ?? null;
    const row = await addRowAction(projectId, { afterNodeId: anchor, name: c.name });
    if (!row.ok || !row.newId) throw new Error(row.ok ? `${c.name} could not be added to Projects` : row.error);
    setLeafKind(row.newId, c.name, 'engineering');
    db.update(schema.wbsNodes).set({ linkedCategoryId: c.id }).where(eq(schema.wbsNodes.id, row.newId)).run();
    const mode = getEdlFollow(projectId);
    db.insert(schema.auditLog).values({
      id: randomUUID(), projectId, entityType: EDL_MODE, entityId: projectId, at: new Date().toISOString(),
      newValue: JSON.stringify({
        follows: true, fromPlan: [...mode.fromPlan, c.id], was: mode.was,
        names: { ...(mode.names ?? {}), [row.newId]: c.name.trim() },
        parents: { ...(mode.parents ?? {}), [row.newId]: null },
      }),
    }).run();
  }
}

/** Writes the EDL's mode, with the disciplines the plan's engineering holds now. */
function writeEdlMode(projectId: string, follows: boolean, was: Record<string, string> = {}): void {
  const tree = follows ? planEngineeringTree(db.select().from(schema.wbsNodes).where(eq(schema.wbsNodes.projectId, projectId)).all()) : [];
  const fromPlan = tree.flatMap(({ node }) => (node.linkedCategoryId ? [node.linkedCategoryId] : []));
  // The plan as taken in, so only a later change IN PROJECTS is offered.
  const names = Object.fromEntries(tree.map(({ node }) => [node.id, node.deskripsi.trim()]));
  const parents = Object.fromEntries(tree.map(({ node, parentId }) => [node.id, parentId]));
  db.insert(schema.auditLog).values({
    id: randomUUID(), projectId, entityType: EDL_MODE, entityId: projectId,
    newValue: JSON.stringify({ follows, fromPlan, was, names, parents }), at: new Date().toISOString(),
  }).run();
}

/**
 * The EDL follows the plan's engineering, or keeps its own disciplines
 * (2 Dec 2026). Following makes one discipline per engineering activity and
 * links each, so its documents give that activity's percent in Data Overall.
 * Stopping unlinks every one: Data Overall goes back to what was typed, and no
 * discipline or document is removed.
 */
export async function setEdlFollow(input: { projectId: string; follows: boolean }): Promise<ActionResult> {
  await beforeWrite();
  try {
    const ids = db.select({ id: schema.docCategories.id }).from(schema.docCategories)
      .where(and(eq(schema.docCategories.projectId, input.projectId), eq(schema.docCategories.register, 'edl')))
      .all().map((c) => c.id);
    let was: Record<string, string> = {};
    if (input.follows) {
      // Back to following: each row takes back the discipline it had, even if
      // it was renamed meanwhile, before anything is matched by name.
      const prior = getEdlFollow(input.projectId).was;
      const live = new Set(ids);
      const engineering = new Set(planEngineeringTree(db.select().from(schema.wbsNodes)
        .where(eq(schema.wbsNodes.projectId, input.projectId)).all()).map((t) => t.node.id));
      const taken = new Set(db.select({ c: schema.wbsNodes.linkedCategoryId }).from(schema.wbsNodes)
        .where(eq(schema.wbsNodes.projectId, input.projectId)).all().map((r) => r.c).filter(Boolean));
      db.transaction((tx) => {
        for (const [nodeId, catId] of Object.entries(prior)) {
          if (!engineering.has(nodeId) || !live.has(catId) || taken.has(catId)) continue;
          taken.add(catId);
          tx.update(schema.wbsNodes).set({ linkedCategoryId: catId })
            .where(and(eq(schema.wbsNodes.id, nodeId), eq(schema.wbsNodes.projectId, input.projectId))).run();
        }
      });
      linkPlanEngineering(input.projectId);
    } else if (ids.length) {
      // Remembered, so following again gives every row its own discipline back.
      was = Object.fromEntries(db.select().from(schema.wbsNodes)
        .where(and(eq(schema.wbsNodes.projectId, input.projectId), inArray(schema.wbsNodes.linkedCategoryId, ids))).all()
        .map((n) => [n.id, n.linkedCategoryId!]));
      db.update(schema.wbsNodes).set({ linkedCategoryId: null })
        .where(and(eq(schema.wbsNodes.projectId, input.projectId), inArray(schema.wbsNodes.linkedCategoryId, ids))).run();
    }
    writeEdlMode(input.projectId, input.follows, was);
    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

/**
 * Takes in what changed in the plan's engineering (`planChangesOf`), once
 * Document Control said Update: new activities get their discipline, renamed
 * ones rename it, and a discipline whose activity left the plan is removed
 * only while it is empty. One that holds documents stays, unlinked, for the
 * team to decide.
 */
export async function applyPlanChanges(input: { projectId: string }): Promise<ActionResult> {
  await beforeWrite();
  try {
    const changes = planChangesOf(input.projectId);
    if (!changes) throw new Error('This EDL keeps its own disciplines');
    // Only what is new in Projects: a discipline Document Control removed stays removed.
    linkPlanEngineering(input.projectId, new Set(changes.added.map((a) => a.nodeId)));
    const moved = new Set(changes.moved.map((m) => m.categoryId));
    db.transaction((tx) => {
      for (const r of changes.renamed) {
        tx.update(schema.docCategories).set({ name: r.to }).where(eq(schema.docCategories.id, r.categoryId)).run();
      }
      // Nesting follows the plan's, read after the new disciplines exist.
      const nodes = tx.select().from(schema.wbsNodes).where(eq(schema.wbsNodes.projectId, input.projectId)).all();
      const catOfNode = new Map(nodes.map((n) => [n.id, n.linkedCategoryId]));
      for (const { node, parentId } of planEngineeringTree(nodes)) {
        if (!node.linkedCategoryId || !moved.has(node.linkedCategoryId)) continue;
        tx.update(schema.docCategories).set({ parentId: parentId ? catOfNode.get(parentId) ?? null : null })
          .where(eq(schema.docCategories.id, node.linkedCategoryId)).run();
      }
      // Deepest first, so an emptied heading can go after its children.
      const depth = (id: string): number => {
        const c = tx.select().from(schema.docCategories).where(eq(schema.docCategories.id, id)).all()[0];
        return c?.parentId ? 1 + depth(c.parentId) : 0;
      };
      for (const r of [...changes.removed].sort((x, y) => depth(y.categoryId) - depth(x.categoryId))) {
        tx.update(schema.wbsNodes).set({ linkedCategoryId: null }).where(eq(schema.wbsNodes.linkedCategoryId, r.categoryId)).run();
        const children = tx.select().from(schema.docCategories).where(eq(schema.docCategories.parentId, r.categoryId)).all();
        if (r.documents === 0 && children.length === 0) {
          tx.delete(schema.docCategories).where(eq(schema.docCategories.id, r.categoryId)).run();
        }
      }
    });
    writeEdlMode(input.projectId, true);
    refreshRegister();
    return { ok: true, changed: changes.added.length + changes.renamed.length + changes.moved.length + changes.removed.length };
  } catch (err) {
    return fail(err);
  }
}

export async function addCategory(input: {
  projectId: string; register: RegisterKind; name: string; parentId: string | null;
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const name = input.name.trim();
    if (!name) throw new Error('Group name is required');

    const siblings = db.select().from(schema.docCategories)
      .where(and(
        eq(schema.docCategories.projectId, input.projectId),
        eq(schema.docCategories.register, input.register),
      )).all();

    if (siblings.some((c) => (c.parentId ?? null) === input.parentId
      && c.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`"${name}" is already here`);
    }

    db.insert(schema.docCategories).values({
      id: randomUUID(),
      projectId: input.projectId,
      register: input.register,
      parentId: input.parentId,
      code: categoryCode(name, new Set(siblings.map((c) => c.code))),
      name,
      order: siblings.reduce((a, c) => Math.max(a, c.order), -1) + 1,
    }).run();

    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

export async function renameCategory(input: {
  projectId: string; register: RegisterKind; categoryId: string; name: string;
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const name = input.name.trim();
    if (!name) throw new Error('Group name is required');

    const updated = db.update(schema.docCategories)
      .set({ name })
      .where(and(
        eq(schema.docCategories.id, input.categoryId),
        eq(schema.docCategories.projectId, input.projectId),
        eq(schema.docCategories.register, input.register),
      )).run();
    if (updated.changes === 0) throw new Error('Group not found');

    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}

/**
 * Deleting a document deletes its history with it — that is what was asked for,
 * and `doc_stages` already cascades from `documents`. What moves quietly is the
 * denominator: every percentage in this group is recomputed from the documents
 * that remain.
 */
export async function deleteDocument(input: {
  projectId: string; register: RegisterKind; documentId: string;
}): Promise<ActionResult> {
  await beforeWrite();
  try {
    const [doc] = ownedDocuments(input.projectId, input.register, [input.documentId]);
    db.delete(schema.documents).where(eq(schema.documents.id, doc.id)).run();
    refreshRegister();
    return { ok: true, changed: 1 };
  } catch (err) {
    return fail(err);
  }
}
