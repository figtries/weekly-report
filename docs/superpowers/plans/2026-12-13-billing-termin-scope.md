# Billing termins as parts of the plan: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** A termin is a set of plan rows; its value defaults to their budgets, its condition reads their combined progress, and each row carries a billing status a person moves (Billing, Has an issue with a note, Paid).

**Architecture:** `lib/termins.ts` stays pure and gains `scope`, `'budget'` value kind, `scope` / `scopeDone` conditions and `issue`. Money for a scope comes from a `budget(scope)` function the caller passes (server: `deriveWeights(...).valueOf`; client: the same figures sent in the view). Progress for a scope comes from the rollup (`curWF / bobot` over the top rows of the scope), in `lib/termins-read.ts`.

**Spec:** `docs/superpowers/specs/2026-12-13-billing-termin-design.md` (Revision + Billing status).

## Global Constraints

- App copy English, no em dash, no all-caps, en-GB dates, `formatMoney` with no fractions.
- `/print/*` untouched. No Radix per row; native inputs inside lists.
- A dot in a money box is a thousands separator (`MoneyInput` / `stripAmount`).
- Gap and overlap are red reminders, never refusals.

## Review Focus

- Heading and its child both ticked: money and progress count the child once.
- Scope rows whose weights are all 0: progress falls back to the mean, never NaN.
- Stored termins from the first cut (`node` kind, no `scope`): read as `scope` with that row.
- Percent box emptied while typing: no 0 forced back in.
- "Has an issue" with an empty note: refused with a sentence.

### Task 1: Pure model (`lib/termins.ts`, `scripts/verify-termins.ts`)

- [ ] `Termin` gains `scope: string[]`, `issue: { note: string; date: string } | null`; `valueKind: 'budget' | 'percent' | 'amount'`; `ConditionKind = 'project' | 'scope' | 'scopeDone' | 'manual'`.
- [ ] `topOf(scope, parentOf: (id) => string | null): string[]` drops rows under another scoped row.
- [ ] `amountOf(t, contract, budget: (scope: string[]) => number)`; `totalsOf`, `readTermins`, `gapMessageOf` take the same `budget`.
- [ ] `readTermins` `valueAt(week, t: Termin)`; `parseTermins` upgrades `node` to `scope: [nodeId]`.
- [ ] `shapeProblemOf`: scope kinds need a scope; budget kind needs a scope; an issue needs a note.
- [ ] Tests: budget amount, legacy upgrade, issue note refused, topOf dedupe. Run `node --import ./scripts/ts-resolve.mjs scripts/verify-termins.ts` → `verify-termins: OK`.

### Task 2: Read + save (`lib/termins-read.ts`, `lib/termins-actions.ts`)

- [ ] View `nodes: { id; parentId; code; name; value; isLeaf }[]` with `value` = `deriveWeights(loadWeightNodes(id), contract).valueOf`.
- [ ] `valueAt` for `scope`: Σ curWF / Σ bobot × 100 over `topOf(scope)` nodes (mean of `curProgressPct` when Σ bobot = 0); `scopeDone`: 100 when every leaf under the scope is ≥ 100, else the combined figure capped below 100.
- [ ] `cleanOf` accepts the new fields, checks scope ids exist.

### Task 3: Screen (`components/billing/BillingScreen.tsx`, new `components/billing/PlanPicker.tsx`)

- [ ] Value: percent text box (empty allowed), `MoneyInput` for amount, budget read-only with Change; the other figure beside; "Rest X%" press.
- [ ] `PlanPicker`: tree, expand one level at a time, native checkboxes, ticked heading disables its children, shows each row's budget; overlap with another termin named in red.
- [ ] Status chip opens an inline editor: Billing (amount, date), Paid (amount, date), Has an issue (note), Resolved, Undo.
- [ ] Verify: `npx tsc -p tsconfig.json --noEmit`, press-through and `scripts/shoot.mjs` at 1440 and 390.
