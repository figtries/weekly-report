import { Suspense } from 'react';
import SectionSkeleton from '@/components/ui/SectionSkeleton';

import { RouteTransition } from '@/components/motion/RouteTransition';
import { RegisterSetup } from '@/components/dokumen/RegisterSetup';
import { RegisterWorkbench } from '@/components/dokumen/RegisterWorkbench';
import {
  getNumbering, getObstacles, getRegisterCards, getRegisterParties, getRegisterShape, getRegisterSummary, getRegisterTree, getRegisterSettings, getNextLetterNumbers,
  getRegisterSources, getRegisterExisting, getActivityLinks, planChangesOf,
} from '@/lib/register';
import { isAddedStage } from '@/lib/register-shared';
import { PlanSync } from '@/components/dokumen/PlanSync';
import { getActiveProjectId } from '@/lib/projects';

export const metadata = { title: 'EDL Data' };


/** Where the engineering register is written to, not just read. */
/**
 * Behind a boundary because the open project is a cookie now, and a cookie is
 * an uncached read (see lib/projects.ts). Prerendering this screen would mean
 * baking one person's register into a page everyone is served.
 */
export default function EdlDataPage({ params }: { params: Promise<{ week: string }> }) {
  return (
    <Suspense fallback={<SectionSkeleton />}>
      <EdlDataPageBody params={params} />
    </Suspense>
  );
}

async function EdlDataPageBody({ params }: { params: Promise<{ week: string }> }) {
  const week = Number((await params).week);
  // The open project comes from a cookie now, so this is a per-request read
  // and cannot be baked into a shell. See lib/projects.ts.
  const projectId = (await getActiveProjectId()) ?? '';
  const shape = getRegisterShape(projectId, 'edl');
  const summary = shape.documents > 0 ? getRegisterSummary(projectId, 'edl', week) : null;

  const parties = getRegisterParties(projectId);
  const links = getActivityLinks(projectId);
  const changes = planChangesOf(projectId);
  const sync = changes && <PlanSync projectId={projectId} changes={changes} />;

  if (!summary) {
    return (
      <RouteTransition id="dokumen-edl-data">
        {sync}
        <RegisterSetup
          // Saved headings come back as fixed rows to keep adding into: the
          // page only becomes the workbench once a document exists.
          key={shape.categories}
          existing={getRegisterExisting(projectId, 'edl')}
          projectId={projectId}
          register="edl"
          clientName={parties.clientName}
          contractorName={parties.contractorName}
          hasDocuments={false}
          settings={getRegisterSettings(projectId, 'edl')}
          sources={getRegisterSources(projectId, 'edl')}
          numbering={getNumbering(projectId, 'edl')}
          planEngineering={links.planNodes}
          follows={links.follows}
          planCats={links.planCats}
        />
      </RouteTransition>
    );
  }

  return (
    <RouteTransition id="dokumen-edl-data">
    {sync}
    <RegisterWorkbench
      projectId={projectId}
      register="edl"
      links={links}
      tree={getRegisterTree(projectId, 'edl', week)}
      cards={getRegisterCards(projectId, 'edl', week)}
      totalDocuments={summary.documents}
      weekNo={summary.asOfWeek}
      clientName={parties.clientName}
      contractorName={parties.contractorName}
      numbering={getNumbering(projectId, 'edl')}
      sources={getRegisterSources(projectId, 'edl')}
      // Recording a letter is a fact about today, whatever week is on screen,
      // so the transmittal dialog reads the register as it stands now.
      currentCards={getRegisterCards(projectId, 'edl')}
      currentObstacles={getObstacles(projectId, 'edl')}
      settings={getRegisterSettings(projectId, 'edl')}
      nextLetters={getNextLetterNumbers(projectId, 'edl')}
      overview={{ actual: summary.actual, plan: summary.plan, stages: summary.stages.filter((x) => ['IFR', 'IFA', 'AFC'].includes(x.stage) || isAddedStage(x.stage)) }}
    />
    </RouteTransition>
  );
}
