import { Suspense } from 'react';

import BillingScreen from '@/components/billing/BillingScreen';
import SectionSkeleton from '@/components/ui/SectionSkeleton';
import { getActiveProjectId } from '@/lib/projects';
import { billingAccessFor } from '@/lib/termins-access';
import { billingViewOf } from '@/lib/termins-read';

export const metadata = { title: 'Payment Milestones' };

export default function BillingPage() {
  return (
    <Suspense fallback={<SectionSkeleton />}>
      <BillingBody />
    </Suspense>
  );
}

/**
 * Money is read only after the access check, so an account without Billing gets the
 * message and nothing else from the server. The open project is a cookie, so this
 * stays behind `<Suspense>` (see the daily page's note).
 */
async function BillingBody() {
  const id = await getActiveProjectId();
  if (!id) return <Message text="Open a project first, then its termins appear here." />;

  const level = await billingAccessFor(id);
  if (level === 'none') return <Message text="You do not have access to Payment Milestones for this project." />;

  const view = billingViewOf(id);
  if (!view) return <Message text="This project has no weekly progress yet, so there is nothing to bill against." />;

  return (
    <div className="px-3 py-5 sm:p-6 lg:p-8">
      <BillingScreen view={view} projectId={id} canEdit={level === 'edit'} />
    </div>
  );
}

function Message({ text }: { text: string }) {
  return (
    <div className="p-4 sm:p-6 lg:p-8">
      <div className="rounded-lg border border-dashed bg-card p-10 text-center text-muted-foreground">{text}</div>
    </div>
  );
}
