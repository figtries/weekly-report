'use client';

import Link from 'next/link';
import { Files } from 'lucide-react';

import type { ActivityLinks } from '@/lib/register-shared';

const pill =
  'flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-primary/6 px-3.5 text-[13px] font-medium text-primary transition-colors duration-200 ease-ios hover:bg-primary hover:text-primary-foreground active:bg-primary/85';

/**
 * An engineering activity whose discipline lives in Document Control
 * (2 Dec 2026). The figure is counted from that discipline's documents; a
 * figure typed here still wins for its week until Document Control changes
 * again (latest change wins), and both sides say so. With no link yet while
 * the EDL follows the plan, the activity is new in the plan and Document
 * Control has been asked to take it in. The link is made there, never here.
 */
export default function DocControlLinkCard({
  link,
  week,
}: {
  link: ActivityLinks['links'][string] | null;
  week: number;
}) {
  const note = link?.note;
  return (
    <div className="mb-4 rounded-xl border border-input bg-card py-1.5 pl-3.5 pr-1.5">
      <div className="flex min-h-11 items-center gap-3">
        <Files className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] text-muted-foreground">
            {link ? 'Follows Document Control' : 'New in the plan · waiting for Document Control'}
          </span>
          {link && (
            <span className="block truncate text-[14px] font-medium text-foreground">
              {link.label} · {link.documents} document{link.documents === 1 ? '' : 's'}
            </span>
          )}
        </span>
        <Link href={`/dokumen/${week}/data`} className={pill}>Open</Link>
      </div>
      {note && (
        <p className={`mb-1 mr-2 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium leading-snug ${note.active ? 'bg-warn-soft text-warn' : 'bg-primary-soft text-primary'}`}>
          {note.active
            ? `Week ${note.week} is your ${note.typed.toFixed(1)}%. The documents give ${note.docs.toFixed(1)}%.`
            : `Document Control changed after you set week ${note.week} to ${note.typed.toFixed(1)}%. It now counts ${note.docs.toFixed(1)}%.`}
        </p>
      )}
    </div>
  );
}
