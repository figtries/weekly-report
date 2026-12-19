'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Flag, Info, Plus, Search, Trash2, TriangleAlert, type LucideIcon } from 'lucide-react';

import { whySentence, wouldLoop, type Network } from '@/lib/chains';
import { LINK_TYPES, WAY_LABEL, type LinkType, type StoredLink } from '@/lib/links';
import type { Sheet, SheetRow } from '@/lib/sheet';
import { saveRowLinksAction } from '@/lib/sheet-actions';
import { cn } from '@/lib/utils';
import { matchesSearch, searchWords } from '@/lib/search';
import NativeSelect from '@/components/ui/NativeSelect';
import WaitStepper from './WaitStepper';

/**
 * One activity's links: what it waits for, what waits for it, and one sentence
 * saying why its date is what it is. Nothing is saved before Save. Native
 * inputs: both lists can run long (Radix per screen, never per row).
 *
 * A "holds up" entry's way is the FOLLOWER's: "After it finishes" there means
 * the follower starts after THIS activity finishes.
 *
 * Loaded through next/dynamic from RowMenu, so the planner's first load does
 * not carry it; EPC order's guesses are fetched only when this opens on a row
 * nobody has answered.
 */
export default function LinksPanel({
  projectId,
  row,
  rows,
  network,
  names,
  suggestions,
  onBack,
  onCancel,
  onSaved,
}: {
  projectId: string;
  row: SheetRow;
  rows: SheetRow[];
  network: Network;
  names: Map<string, string>;
  /** The date-chain guesses, worked out on the client. */
  suggestions: string[];
  /** Back to the row menu; absent when the panel was opened on its own. */
  onBack?: () => void;
  /** Cancel closes the pop-up; Back returns to the row menu. */
  onCancel: () => void;
  onSaved: (sheet: Sheet, touched: string[]) => void;
}) {
  const logic = network.rows.get(row.id);
  const [waits, setWaits] = useState<StoredLink[]>(() => row.links ?? []);
  const [holds, setHolds] = useState<StoredLink[]>(() =>
    rows.flatMap((r) => (r.links ?? []).filter((l) => l.id === row.id).map((l) => ({ id: r.id, type: l.type, wait: l.wait })))
  );
  const [adding, setAdding] = useState<'waits' | 'holds' | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [epc, setEpc] = useState<string[]>([]);
  const [pending, start] = useTransition();

  // EPC order's guesses, only for a row nobody has answered. One retry; a
  // failure just shows the date guesses, which already stand.
  useEffect(() => {
    if (row.links !== null) return;
    let alive = true;
    const url = `/api/projects/${encodeURIComponent(projectId)}/link-suggestions`;
    const get = () => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
    get()
      .catch(() => get())
      .then((json: Record<string, string[]>) => {
        if (alive) setEpc(json[row.id] ?? []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [projectId, row.id, row.links]);

  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const why = whySentence(row.id, network, byId, names);
  const offered = [...suggestions, ...epc.filter((id) => !suggestions.includes(id))].filter(
    (id) => !waits.some((w) => w.id === id) && byId.get(id)?.isLeaf
  );

  // The graph as it would stand with this panel's edits, for the loop check.
  const draft = useMemo(
    () =>
      rows.map((r) => {
        if (r.id === row.id) return { ...r, links: waits };
        const rest = (r.links ?? []).filter((l) => l.id !== row.id);
        const h = holds.find((x) => x.id === r.id);
        return h
          ? { ...r, links: [...rest, { id: row.id, type: h.type, wait: h.wait }] }
          : { ...r, links: r.links === null ? null : rest };
      }),
    [rows, row.id, waits, holds]
  );
  const loops = (other: string, side: 'waits' | 'holds') =>
    Boolean(side === 'waits' ? wouldLoop(draft, other, row.id) : wouldLoop(draft, row.id, other));

  // The status line's closing words, bold, in the tone of what they say.
  const chip = why.conflict
    ? null
    : logic?.setsProjectFinish
      ? { text: 'Sets the project finish.', tone: 'text-bad' }
      : logic?.canSlip != null
        ? { text: `Can slip ${logic.canSlip} ${logic.canSlip === 1 ? 'day' : 'days'}.`, tone: 'text-foreground' }
        : logic && logic.outgoing.length === 0
          ? { text: 'Nothing waits for this yet.', tone: 'text-muted-foreground' }
          : { text: 'Not linked through to the finish yet.', tone: 'text-muted-foreground' };
  const alarm = why.conflict || logic?.setsProjectFinish;
  const StatusIcon = why.conflict ? TriangleAlert : logic?.setsProjectFinish ? Flag : Info;

  const contractGap =
    row.contractFinish && row.finishDate && row.contractFinish !== row.finishDate
      ? Math.round((Date.parse(row.finishDate + 'T00:00:00Z') - Date.parse(row.contractFinish + 'T00:00:00Z')) / 86_400_000)
      : 0;

  const save = () =>
    start(async () => {
      setError(null);
      const res = await saveRowLinksAction(row.id, waits, holds);
      if (!res.ok) return setError(res.error);
      onSaved(res.sheet, [row.id, ...waits.map((w) => w.id)]);
    });

  // Look B of 16 Dec 2026: each side is ONE outlined list with dividers; a
  // link is a row with a red trash button, the way and the wait under it.
  const list = (side: 'waits' | 'holds') => {
    const items = side === 'waits' ? waits : holds;
    const set = side === 'waits' ? setWaits : setHolds;
    return items.map((l, i) => (
      <div key={l.id} className="px-3 py-2.5">
        <div className="flex items-center gap-2 text-[13px]">
          <span className="min-w-0 flex-1 truncate font-medium" title={names.get(l.id) ?? l.id}>
            {names.get(l.id) ?? l.id}
          </span>
          {side === 'waits' && logic?.setsDateBy.includes(l.id) && (
            <span className="shrink-0 rounded-md bg-primary-soft px-2 py-0.5 text-[10.5px] font-semibold text-primary">Sets the date</span>
          )}
          <button
            type="button"
            aria-label={`Remove ${names.get(l.id) ?? ''}`}
            onClick={() => set(items.filter((_, k) => k !== i))}
            className="grid size-10 shrink-0 place-items-center rounded-lg bg-bad-soft text-bad transition-colors duration-200 ease-ios hover:bg-bad hover:text-white sm:size-9"
          >
            <Trash2 className="size-4" aria-hidden />
          </button>
        </div>
        <div className="mt-1.5 flex gap-2">
          <NativeSelect
            aria-label="How it waits"
            value={l.type}
            onChange={(e) => set(items.map((x, k) => (k === i ? { ...x, type: e.target.value as LinkType } : x)))}
            wrapperClassName="min-w-0 flex-1"
            className="h-11 border-input bg-card pl-3 text-[13px] font-medium sm:h-10 md:text-[13px]"
          >
            {LINK_TYPES.map((t) => (
              <option key={t} value={t}>
                {WAY_LABEL[t]}
              </option>
            ))}
          </NativeSelect>
          <WaitStepper value={l.wait} onChange={(v) => set(items.map((x, k) => (k === i ? { ...x, wait: v } : x)))} />
        </div>
      </div>
    ));
  };

  const picker = (side: 'waits' | 'holds') => {
    const taken = new Set((side === 'waits' ? waits : holds).map((l) => l.id));
    const q = query.trim().toLowerCase();
    const words = searchWords(q);
    // A heading's name counts for the activities under it (lib/search.ts).
    const byId = new Map(rows.map((r) => [r.id, r]));
    const above = (r: SheetRow) => {
      const names: string[] = [];
      for (let p = r.parentId ? byId.get(r.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) names.push(p.name);
      return names;
    };
    const shown = rows
      .filter((r) => r.isLeaf && r.id !== row.id && !taken.has(r.id))
      .filter((r) => !q || r.code.startsWith(q) || matchesSearch(words, r.name, ...above(r)))
      .slice(0, 50);
    return (
      <div className="p-2">
        <div className="flex items-center gap-1">
          <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border border-input px-3 focus-within:ring-2 focus-within:ring-primary/30 sm:h-10">
            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find an activity"
              className="min-w-0 flex-1 bg-transparent text-base outline-none sm:text-[13px]"
            />
          </label>
          <button
            type="button"
            onClick={() => setAdding(null)}
            className="min-h-11 shrink-0 rounded-lg px-3 text-[13px] font-semibold text-primary transition-colors duration-200 ease-ios hover:bg-primary-soft sm:min-h-10"
          >
            Cancel
          </button>
        </div>
        <ul className="mt-1.5 max-h-64 overflow-y-auto">
          {shown.map((r) => {
            const loop = loops(r.id, side);
            return (
              <li key={r.id}>
                <button
                  type="button"
                  disabled={loop}
                  onClick={() => {
                    const add = { id: r.id, type: 'FS' as const, wait: 0 };
                    if (side === 'waits') setWaits([...waits, add]);
                    else setHolds([...holds, add]);
                    setAdding(null);
                    setQuery('');
                  }}
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 text-left text-[13px] transition-colors duration-200 ease-ios hover:bg-muted/60 active:bg-muted disabled:opacity-50"
                >
                  <span className="shrink-0 rounded border px-1.5 text-[10.5px] font-semibold tabular-nums text-muted-foreground">{r.code}</span>
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  {loop && <span className="shrink-0 text-[11px] text-muted-foreground">Would loop back</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  const addButton = (side: 'waits' | 'holds', label: string) =>
    adding === side ? (
      picker(side)
    ) : (
      <button
        type="button"
        onClick={() => {
          setAdding(side);
          setQuery('');
        }}
        className="flex min-h-11 w-full items-center gap-2 bg-muted/40 px-3 text-[13px] font-semibold text-primary transition-colors duration-200 ease-ios hover:bg-primary-soft"
      >
        <Plus className="size-4" aria-hidden />
        {label}
      </button>
    );

  const heading = (Icon: LucideIcon, tint: string, title: string) => (
    <div className="mb-2 flex items-center gap-2">
      <span className={cn('grid size-6 place-items-center rounded-md', tint)} aria-hidden>
        <Icon className="size-3.5" />
      </span>
      <span className="text-[13px] font-semibold text-foreground">{title}</span>
    </div>
  );

  return (
    <div className="animate-fade-in-up pt-3 text-[13px]">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="mb-3 flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs text-muted-foreground transition-colors duration-200 ease-ios hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="size-3.5" aria-hidden /> Back
        </button>
      )}

      <div
        className={cn(
          'flex items-start gap-2.5 rounded-xl border px-3 py-2.5 leading-snug',
          why.conflict ? 'border-bad/30 bg-bad-soft text-bad' : alarm ? 'border-bad/25 bg-bad-soft/50' : 'border-border'
        )}
      >
        <StatusIcon className={cn('mt-px size-4 shrink-0', alarm ? 'text-bad' : 'text-muted-foreground')} aria-hidden />
        <div className="min-w-0 flex-1">
          {why.text}
          {chip && <b className={cn('ml-1 font-semibold', chip.tone)}>{chip.text}</b>}
          {contractGap !== 0 && (
            <p className="mt-1 text-[12px] text-muted-foreground">
              {Math.abs(contractGap)} {Math.abs(contractGap) === 1 ? 'day' : 'days'} {contractGap > 0 ? 'later' : 'earlier'} than contract
            </p>
          )}
        </div>
      </div>

      <div className="mt-4">
        {heading(ArrowDownLeft, 'bg-primary-soft text-primary', 'Waits for')}
        <div className="divide-y overflow-hidden rounded-xl border">
          {list('waits')}
          {row.links === null &&
            offered.map((id) => (
              <div key={id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                <span className="text-[11px] font-semibold text-muted-foreground">Suggested</span>
                <span className="min-w-0 flex-1 truncate">{names.get(id) ?? id}</span>
                <button
                  type="button"
                  onClick={() => setWaits([...waits, { id, type: 'FS', wait: 0 }])}
                  className="min-h-9 rounded-lg border border-primary/30 bg-primary-soft px-3 text-[12px] font-semibold text-primary"
                >
                  Use
                </button>
              </div>
            ))}
          {addButton('waits', 'Add what it waits for')}
        </div>
      </div>

      <div className="mt-4">
        {heading(ArrowUpRight, 'bg-check-soft text-check', 'Holds up')}
        <div className="divide-y overflow-hidden rounded-xl border">
          {list('holds')}
          {addButton('holds', 'Add what waits for this')}
        </div>
      </div>

      {error && <p className="mt-3 rounded-lg border border-bad/25 bg-bad-soft px-3 py-2 text-[13px] text-bad">{error}</p>}
      <div className="sticky -bottom-4 -mx-4 -mb-4 mt-4 grid grid-cols-2 gap-2 border-t bg-card px-4 py-3">
        <button type="button" onClick={onCancel} className="btn-cancel min-h-11 rounded-lg px-4 text-[13px] sm:min-h-10">
          Cancel
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={save}
          className="btn-primary min-h-11 rounded-lg px-5 text-[13px] font-semibold disabled:opacity-60 sm:min-h-10"
        >
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
