'use client';

import { Minus, Plus } from 'lucide-react';

import { MAX_WAIT } from '@/lib/links';

/**
 * A link's wait in days: − / + around a number that can still be typed, all
 * inside one outline. Chosen 16 Dec 2026 with the outlined pop-up look; the
 * daily report's `Stepper` is a different shape (loose buttons, no typing).
 * Native elements, because the Links panel renders one per link (Radix per
 * screen, never per row). The number is 16px on a phone so iOS does not zoom.
 */
export default function WaitStepper({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const set = (v: number) => onChange(Math.max(0, Math.min(MAX_WAIT, Math.floor(Number(v) || 0))));
  const side =
    'grid h-full w-9 place-items-center text-muted-foreground transition-colors duration-200 ease-ios hover:bg-muted hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent';
  return (
    <div className="flex h-11 shrink-0 items-stretch overflow-hidden rounded-lg border border-input bg-card focus-within:ring-2 focus-within:ring-primary/30 sm:h-10">
      <button type="button" aria-label="One day less" disabled={value <= 0} onClick={() => set(value - 1)} className={`${side} border-r border-input`}>
        <Minus className="size-3.5" aria-hidden />
      </button>
      <label className="flex items-center gap-1 px-2 text-[13px]">
        <input
          type="number"
          inputMode="numeric"
          min={0}
          max={MAX_WAIT}
          value={value}
          aria-label="Wait in days"
          onChange={(e) => set(Number(e.target.value))}
          className="w-7 [appearance:textfield] bg-transparent text-right text-base font-semibold tabular-nums text-foreground outline-none sm:text-[13px] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <span className="text-muted-foreground">{value === 1 ? 'day' : 'days'}</span>
      </label>
      <button type="button" aria-label="One day more" disabled={value >= MAX_WAIT} onClick={() => set(value + 1)} className={`${side} border-l border-input`}>
        <Plus className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
