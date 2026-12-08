import Image from 'next/image';

import { DashboardIcon, DataOverallIcon, ProjectsIcon } from '@/components/layout/NavIcons';
import { cn } from '@/lib/utils';

// Real screens of the demo project (public/login/*-v2.png, Dec 2026).
// Rename a file when re-capturing: next/image caches by URL.
const GANTT = { src: '/login/plan-gantt-v2.png', w: 1732, h: 1090 };
const DASH = { src: '/login/dash-v2.png', w: 1975, h: 1330 };
const PHONE = { src: '/login/phone-v2.png', w: 670, h: 1448 };

/**
 * The login's showcase (look "Tilt", chosen 8 Dec 2026 from four drafts): the
 * desktop screens lean back in 3D, the phone stands in front with its label
 * centred above it.
 */
export function Showcase({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn('relative min-h-0 flex-1 [container-type:size]', className)}>
      {/* A 16:10 stage, as large as the space allows. */}
      <div className="absolute left-0 top-1/2 aspect-[16/10] w-[min(100cqw,calc(100cqh*1.6))] -translate-y-1/2">
        <div className="absolute left-[30%] top-[10%] size-[60%] rounded-full bg-[#3b82f6]/30 blur-[90px]" />
        <div className="absolute inset-y-0 right-0 w-[80%] [perspective:2200px]">
          <div className="absolute inset-0 origin-right [transform:rotateY(-14deg)_rotateX(6deg)] [transform-style:preserve-3d]">
            <Window icon={ProjectsIcon} label="Plan" note="Links and delays" crop={1.8} img={GANTT} className="absolute right-0 top-[2%] w-[90%]" />
            <Window
              icon={DashboardIcon}
              label="Dashboard"
              note="Progress this week"
              crop={1.7}
              img={DASH}
              className="absolute bottom-0 right-[-4%] w-[56%] [transform:translateZ(60px)]"
            />
          </div>
        </div>
        <div className="absolute bottom-[1%] left-[3%] h-[84%]">
          <Tag icon={DataOverallIcon} className="absolute bottom-full left-1/2 mb-6 -translate-x-1/2">
            Update from site
          </Tag>
          <div className="h-full -rotate-[4deg]">
            <Phone />
          </div>
        </div>
      </div>
    </div>
  );
}

type Icon = typeof DashboardIcon;
type Img = { src: string; w: number; h: number };

function Window({
  icon: I,
  label,
  note,
  img,
  crop,
  className,
}: {
  icon: Icon;
  label: string;
  note: string;
  img: Img;
  /** Width / height of the visible part, cut from the top-left. */
  crop: number;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'overflow-hidden rounded-2xl border border-black/5 bg-white shadow-[0_1px_2px_rgba(16,24,40,0.06),0_32px_64px_-28px_rgba(20,60,140,0.55)]',
        className,
      )}
    >
      <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2">
        <span className="flex gap-1.5 pr-1">
          <i className="size-2 rounded-full bg-black/10" />
          <i className="size-2 rounded-full bg-black/10" />
          <i className="size-2 rounded-full bg-black/10" />
        </span>
        <span className="grid size-5 place-items-center rounded-md bg-primary-soft">
          <I className="scale-[0.72] text-primary" />
        </span>
        <span className="text-xs font-semibold text-foreground">{label}</span>
        <span className="ml-auto text-[0.6875rem] text-muted-foreground">{note}</span>
      </div>
      <div className="relative" style={{ aspectRatio: crop }}>
        <Image src={img.src} alt="" fill sizes="900px" className="object-cover object-left-top" priority />
      </div>
    </div>
  );
}

function Phone() {
  return (
    <div className="h-full rounded-[2.25rem] bg-neutral-900 p-[7px] shadow-[0_40px_80px_-30px_rgba(15,23,42,0.6)]">
      <div className="h-full overflow-hidden rounded-[1.8rem] bg-white">
        <Image src={PHONE.src} alt="" width={PHONE.w} height={PHONE.h} sizes="340px" className="h-full w-auto" priority />
      </div>
    </div>
  );
}

function Tag({ icon: I, className, children }: { icon: Icon; className?: string; children: string }) {
  return (
    <span
      className={cn(
        'flex items-center gap-1.5 whitespace-nowrap rounded-full border border-black/5 bg-white/90 py-1 pl-1 pr-3 text-xs font-semibold text-foreground shadow-[0_8px_20px_-10px_rgba(20,60,140,0.5)]',
        className,
      )}
    >
      <span className="grid size-5 place-items-center rounded-full bg-primary-soft">
        <I className="scale-[0.72] text-primary" />
      </span>
      {children}
    </span>
  );
}
