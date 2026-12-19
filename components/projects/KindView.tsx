'use client';

import { useMemo, useRef, useState, useTransition } from 'react';
import { m } from 'framer-motion';

import { pressMotion } from '@/components/motion/Press';
import WorkKindPicker, { type WorkKindPeer, type WorkKindPickerHandle } from '@/components/weekly/WorkKindPicker';
import type { Sheet, SheetRow } from '@/lib/sheet';
import type { BarFact } from '@/lib/bar-facts';
import { reachOf } from '@/lib/kind-reach';
import { changeFor, impactOf, ladderFor } from '@/lib/work-kind-apply';
import { setKindInPlanAction } from '@/lib/kind-plan-actions';
import { BUILT_IN_KINDS, shapeOf, type Shape } from '@/lib/work-kind';
import type { Milestone } from '@/lib/types';

const fmt1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

/**
 * "What kind of work is this?", asked in the plan (7 Oct 2026).
 *
 * The same picker Data Overall used to ask it with, so the answers and their
 * suggestions are the ones people already know. Under it, the bar this row
 * will get, and the one thing worth saying before Save when progress is
 * already recorded: what the figure becomes in the new kind's stages.
 */
export default function KindView({
  row,
  rows,
  facts,
  projectId,
  onBack,
  onSaved,
}: {
  row: SheetRow;
  rows: SheetRow[];
  facts: Record<string, BarFact>;
  projectId: string;
  onBack: () => void;
  onSaved: (sheet: Sheet, facts: Record<string, BarFact>) => void;
}) {
  const fact = facts[row.id];
  const picker = useRef<WorkKindPickerHandle>(null);
  const [pick, setPick] = useState<{ kindId: string; shape: Shape; steps: Milestone[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  // Every row with an answer, for the picker's "same as …" suggestion.
  const peers = useMemo<WorkKindPeer[]>(
    () =>
      rows.flatMap((r) => {
        const f = facts[r.id];
        return !r.isSummary && f?.kindId && f.shape ? [{ name: r.name, kindId: f.kindId, shape: f.shape }] : [];
      }),
    [rows, facts]
  );
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

  // On a heading, the rows the answer would reach, by the same walk the write uses.
  const reach = useMemo(() => {
    if (!row.isSummary) return null;
    const kids = new Map<string, { id: string; kind: string | null }[]>();
    for (const r of rows) {
      if (!r.parentId) continue;
      const entry = { id: r.id, kind: facts[r.id]?.kindId ?? null };
      const list = kids.get(r.parentId);
      if (list) list.push(entry);
      else kids.set(r.parentId, [entry]);
    }
    const heading = { id: row.id, kind: facts[row.id]?.kindId ?? null };
    // Before an answer is picked, count what a NEW kind would reach.
    return reachOf(heading, pick?.kindId ?? '\u0000', kids).filter((id) => !byId.get(id)?.isSummary);
  }, [row, rows, facts, pick, byId]);

  // What recorded progress becomes, said BEFORE Save, in the project's own
  // points: a kind change restates each row to the last stage it has fully
  // reached, and how far that moves the project is the person's call to make.
  // Construction has no stages until Data Overall gives the part, so nothing
  // recorded moves.
  let impact: string | null = null;
  if (pick && pick.shape !== 'qty' && pick.kindId !== 'construction') {
    const kind = BUILT_IN_KINDS.find((k) => k.id === pick.kindId);
    // The same ladder each row will get from the server (lib/kind-plan.ts).
    const changes = (row.isSummary ? reach ?? [] : [row.id]).flatMap((id) => {
      const r = byId.get(id);
      const pct = facts[id]?.donePct ?? 0;
      if (!r || r.isSummary || pct <= 0 || !kind) return [];
      const steps = row.isSummary
        ? ladderFor(pick.kindId, shapeOf(r.name, kind), r.name, BUILT_IN_KINDS)
        : pick.steps;
      return steps.length ? [changeFor({ id, name: r.name, bobot: r.bobot ?? 0, pct }, steps)] : [];
    });
    const { movedRows, pointsDelta } = impactOf(changes);
    const points =
      Math.abs(pointsDelta) < 0.005
        ? 'the project figure does not move'
        : `the project moves ${pointsDelta > 0 ? '+' : ''}${pointsDelta.toFixed(2)} points`;
    if (!row.isSummary && movedRows) {
      const ch = changes[0];
      impact = `Its ${fmt1(ch.fromPct)}% becomes ${fmt1(ch.toPct)}%, the last stage it has fully reached: ${points}.`;
    } else if (row.isSummary && movedRows) {
      impact = `${movedRows} of the ${reach?.length ?? 0} rows keep only the stages they have fully reached: ${points}.`;
    }
  }

  function save() {
    const c = picker.current?.choice() ?? null;
    if (!c || c === 'same') return onBack();
    setError(null);
    startSaving(async () => {
      const res = await setKindInPlanAction(projectId, row.id, c.kindId, c.shape, c.steps);
      if (!res.ok) return setError(res.error);
      onSaved(res.sheet, res.facts);
    });
  }

  return (
    <div className="mt-3">
      {reach && (
        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
          {reach.length
            ? `Applies to the ${reach.length} ${reach.length === 1 ? 'row' : 'rows'} under it that have no kind of their own.`
            : 'Every row under it already has a kind of its own; only the heading changes.'}
        </p>
      )}

      {/* No grey box around the question (16 Dec 2026): the tiles carry
          their own outlines. */}
      <div className="mt-3">
        <WorkKindPicker
          ref={picker}
          node={{ id: row.id, name: row.name }}
          peers={peers}
          current={fact?.kindId ?? null}
          onPick={(kindId, shape, steps) => setPick({ kindId, shape, steps })}
          onCancel={() => setPick(null)}
        />
      </div>

      {/* The stage strip that stood here ("On the timeline") was removed on
          12 Nov 2026: on a phone its labels were cut to "St…", "NDT …", and it
          said nothing the Gantt bar does not. What is left is only what the
          person needs before Save. */}
      {(pick?.kindId ?? fact?.kindId) === 'construction' && (
        <p className="mt-3 rounded-lg border px-3 py-2 text-[13px] leading-snug text-muted-foreground">
          The part of construction and its stages are set in Data Overall.
        </p>
      )}

      {impact && <p className="mt-3 rounded-lg bg-warn/10 px-3 py-2 text-[13px] leading-snug text-warn">{impact}</p>}
      {error && <p className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{error}</p>}

      {/* Look B of 16 Dec 2026: a hairline, then Cancel and Save on the right,
          sized to their words so they never echo the tiles above. */}
      <div className="sticky -bottom-4 -mx-4 -mb-4 mt-4 flex justify-end gap-2 border-t bg-card px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          className="btn-cancel min-h-11 rounded-lg px-4 text-[13px] sm:min-h-10"
        >
          Cancel
        </button>
        <m.button
          {...pressMotion}
          type="button"
          onClick={save}
          disabled={saving}
          className="btn-primary min-h-11 rounded-lg px-6 text-[13px] font-semibold disabled:opacity-60 sm:min-h-10"
        >
          {saving ? 'Saving…' : 'Save'}
        </m.button>
      </div>
    </div>
  );
}
