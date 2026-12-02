# Data Overall reads engineering from Document Control — Implementation Plan

> **For agentic workers:** executed natively in the session (the user asked to see it built). Steps use checkbox (`- [ ]`) syntax.

**Goal:** an engineering activity in Data Overall can be linked to one EDL group; linked, its percent is that group's register percent for every week.

**Architecture:** the link is `wbs_nodes.linked_category_id` (existing column). The method column is NOT touched, so unlinking restores the activity exactly. `buildProjectDashboardData` (the one origin every weekly reader goes through) replaces a linked leaf's `cumProgressPct` per week with the register's `percentOf` for that week, and hands the leaf to the rollup as `lumpsum`.

**Spec:** `docs/superpowers/specs/2026-12-02-data-overall-links-document-control-design.md`

## Global Constraints

- Weights unchanged; only actual progress moves.
- Typed `leaf_progress` rows are never written or deleted by a link.
- Only EDL groups of the same project; one group per activity, one activity per group.
- `/print/*` untouched.

## Review Focus

- A group with no documents: linked activity reads 0, says "0 documents".
- A group deleted while linked: `deleteCategory` must clear the link (existing code at `lib/doc-actions.ts:664` clears by `linkedCategoryId`, keep it).
- A document change in Document Control must reach Data Overall (revalidate `/weekly` too).
- Unlink: the typed figures come back byte for byte.
- A linked activity is not "due" in Fill in.

---

### Task 1: Register figures per week (`lib/register.ts`)

- `registerActualByWeek(projectId: string, categoryIds: string[]): Map<string, Map<number, number>>`: one `loadRegister(projectId, 'edl')`, subtree documents per category, `percentOf(docs, loaded, weekNo)` for every project week.
- `getActivityLinks(projectId: string): ActivityLinks` (types in `register-shared.ts`): links by leaf id (category id, label, documents), every EDL category (id, label "Parent · Name", documents, linked leaf id), every engineering leaf (id, code, name, linked category id).

### Task 2: Apply in `lib/dashboard-db.ts`

- Linked leaves: `progressMethod: 'lumpsum'`; per week `cumProgressPct` = register pct, no qty/milestones; one change-log entry per week so the worklist counts it dealt with.

### Task 3: Write action (`lib/doc-actions.ts`)

- `setActivityLink({ projectId, leafId, categoryId: string | null })`: leaf must be a leaf of the project with `workKind === 'engineering'`; category must be an EDL category of the project and not linked to another leaf ("Already reported in <name>"). Revalidates `/dokumen`, `/weekly`, `/`. `refreshRegister` also revalidates `/weekly` and `/`.

### Task 4: Data Overall panel

- `app/weekly/[week]/overall/page.tsx` passes `getActivityLinks(open.id)` to `OverallMap` → `ActivityPanel`.
- Engineering leaf shows a "Document Control" card: linked → "Follows Document Control · <group> · N documents", open-group link, Unlink; not linked → native `<select>` of free groups + Link. Linked hides `ProgressEntry`, the percent input, `WeekLog` and Save.

### Task 5: Document Control group menu

- `RegisterWorkbench` (EDL only) gets a `links` prop; a linked group header shows "In plan: <activity>"; `GroupMenu` gains "Report in Data Overall" with a native `<select>` of free engineering activities, and Unlink.

### Task 6: Proof

- `scripts/verify-activity-link.ts` on a `copyDbFixture` copy: link a leaf, assert every week's figure equals `registerActualByWeek`, unlink, assert the pre-link figures are back. `npx tsc --noEmit`, `next build` to a file, screenshots at 1440 and 390.
