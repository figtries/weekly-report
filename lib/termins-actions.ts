'use server';

import { revalidatePath } from 'next/cache';
import { eq } from 'drizzle-orm';

import { billingAccessFor } from './termins-access';
import { nodeIdsOf } from './termins-read';
import { beforeWrite, db, schema } from './sqlite';
import { shapeProblemOf, type Condition, type Payment, type Termin } from './termins';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function payment(p: unknown): Payment | null {
  if (!p || typeof p !== 'object') return null;
  const { amount, date } = p as Payment;
  if (!Number.isFinite(amount) || amount < 0 || typeof date !== 'string' || !DATE.test(date)) {
    throw new Error('A payment needs an amount of 0 or more and a date');
  }
  return { amount, date };
}

/** Keeps only the fields a termin has, with their types checked. */
function cleanOf(t: Termin, nodes: Set<string>): Termin {
  const c = t.condition as Condition;
  if (!['project', 'node', 'manual'].includes(c?.kind)) throw new Error('Unknown condition');
  if (c.kind === 'node' && (!c.nodeId || !nodes.has(c.nodeId))) {
    throw new Error('That work package or activity is not in this plan');
  }
  if (t.valueKind !== 'percent' && t.valueKind !== 'amount') throw new Error('Unknown value kind');
  return {
    id: String(t.id),
    name: String(t.name ?? '').trim(),
    valueKind: t.valueKind,
    value: Number(t.value),
    condition:
      c.kind === 'manual'
        ? { kind: 'manual' }
        : { kind: c.kind, ...(c.kind === 'node' ? { nodeId: c.nodeId } : {}), threshold: Number(c.threshold) },
    ticked: t.ticked && DATE.test(t.ticked) ? t.ticked : null,
    billed: payment(t.billed),
    paid: payment(t.paid),
  };
}

/**
 * Saves the whole termin list. The screen holds the draft; this checks the access and
 * the shape, then stores it. A list that does not add up to 100% is still saved: the
 * screen shows the gap, it is never a refusal.
 */
export async function saveTerminsAction(
  projectId: string,
  input: Termin[]
): Promise<{ ok: true } | { ok: false; error: string }> {
  await beforeWrite();
  try {
    if ((await billingAccessFor(projectId)) !== 'edit') throw new Error('You can view Billing but not change it');
    const nodes = nodeIdsOf(projectId);
    if (!nodes) throw new Error('Project not found');
    const clean = (Array.isArray(input) ? input : []).map((t) => cleanOf(t, nodes));
    const problem = shapeProblemOf(clean);
    if (problem) throw new Error(problem);
    const res = db
      .update(schema.projects)
      .set({ termins: JSON.stringify(clean) })
      .where(eq(schema.projects.id, projectId))
      .run();
    if (res.changes === 0) throw new Error('Project not found');
    revalidatePath('/billing');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Something went wrong' };
  }
}
