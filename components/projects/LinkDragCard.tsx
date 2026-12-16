'use client';

import { useState, useTransition } from 'react';
import { Link2 } from 'lucide-react';

import { wouldLoop } from '@/lib/chains';
import { LINK_TYPES, WAY_LABEL, type LinkType } from '@/lib/links';
import type { Sheet, SheetRow } from '@/lib/sheet';
import { saveRowLinksAction } from '@/lib/sheet-actions';
import NativeSelect from '@/components/ui/NativeSelect';
import WaitStepper from './WaitStepper';

/**
 * What a drag between two bar ends will save. Nothing is stored before Save;
 * the way the drag implied can still be changed here, and a link that would
 * loop says so and cannot be saved.
 */
export default function LinkDragCard({
  from,
  to,
  initialType,
  rows,
  onDone,
  onCancel,
}: {
  from: SheetRow;
  to: SheetRow;
  initialType: LinkType;
  rows: SheetRow[];
  onDone: (sheet: Sheet) => void;
  onCancel: () => void;
}) {
  const [type, setType] = useState<LinkType>(initialType);
  const [wait, setWait] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const names = new Map(rows.map((r) => [r.id, r.name]));
  const loop = wouldLoop(rows, from.id, to.id);
  const save = () =>
    start(async () => {
      setError(null);
      const own = [...(to.links ?? []).filter((l) => l.id !== from.id), { id: from.id, type, wait }];
      const holdsUp = rows.flatMap((r) =>
        (r.links ?? []).filter((l) => l.id === to.id).map((l) => ({ id: r.id, type: l.type, wait: l.wait }))
      );
      const res = await saveRowLinksAction(to.id, own, holdsUp);
      if (!res.ok) return setError(res.error);
      onDone(res.sheet);
    });
  // Look A of 16 Dec 2026: a titled card, the two activities as a small route,
  // the way and the wait in one row, Cancel and Save as two halves.
  return (
    <div
      role="dialog"
      aria-label="New link"
      className="animate-fade-in-up fixed bottom-6 left-1/2 z-50 w-[min(92vw,23rem)] -translate-x-1/2 rounded-2xl border bg-card text-[13px] shadow-[0_12px_40px_-12px_rgb(0_0_0/0.3)]"
    >
      <div className="flex items-center gap-2 border-b px-4 py-3">
        <span className="grid size-7 place-items-center rounded-lg bg-primary-soft text-primary">
          <Link2 className="size-4" aria-hidden />
        </span>
        <span className="text-[14px] font-semibold">New link</span>
      </div>
      <div className="px-4 py-3">
        <div className="rounded-xl border">
          <div className="flex items-center gap-2.5 px-3 py-2">
            <span className="size-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-semibold" title={to.name}>
              {to.name}
            </span>
          </div>
          <div className="flex items-center gap-2.5 border-y border-dashed bg-muted/50 px-3 py-1 text-[11.5px] text-muted-foreground">
            <span className="ml-[4px] h-3 w-px bg-border" aria-hidden /> waits for
          </div>
          <div className="flex items-center gap-2.5 px-3 py-2">
            <span className="size-2.5 shrink-0 rounded-full border-2 border-primary" aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={from.name}>
              {from.name}
            </span>
          </div>
        </div>
        <div className="mt-3 flex gap-2">
          <NativeSelect
            aria-label="How it waits"
            value={type}
            onChange={(e) => setType(e.target.value as LinkType)}
            wrapperClassName="min-w-0 flex-1"
            className="h-11 border-input bg-card pl-3 text-[13px] font-medium sm:h-10 md:text-[13px]"
          >
            {LINK_TYPES.map((t) => (
              <option key={t} value={t}>
                {WAY_LABEL[t]}
              </option>
            ))}
          </NativeSelect>
          <WaitStepper value={wait} onChange={setWait} />
        </div>
        {loop && <p className="mt-2 text-bad">Would loop back: {loop.map((id) => names.get(id) ?? id).join(' → ')}</p>}
        {error && <p className="mt-2 text-bad">{error}</p>}
      </div>
      <div className="grid grid-cols-2 gap-2 border-t px-4 py-3">
        <button type="button" onClick={onCancel} className="btn-cancel min-h-11 rounded-lg px-4 sm:min-h-10">
          Cancel
        </button>
        <button
          type="button"
          disabled={pending || Boolean(loop)}
          onClick={save}
          className="btn-primary min-h-11 rounded-lg px-5 font-semibold sm:min-h-10"
        >
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
