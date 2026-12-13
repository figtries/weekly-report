# Billing: termins the project sets up itself

Decided 13 Dec 2026, from the team-approved deck "Lucille Desain Modul Baru"
(8 Dec 2026), module 2 "Billing & Cost", cut down on purpose. The termin
table is what survived; earned value, CPI, cost forecast, cash-flow chart,
BAPP and e-signature did not.

## Intent

Every EPC contract pays in termins, and every contract words them differently:
one pays at 20% done, another at 50%, another only at 100% or at a hand-over.
Today someone keeps that in a spreadsheet and checks the progress by hand, so a
termin can sit billable for weeks before anyone notices. Billing is ONE place
per project where the people allowed to see money:

1. set the termins up the way THEIR contract says (how many, what each is
   worth, what makes it billable),
2. see which have been reached, from the project's own data, and since when,
3. record what was billed and what was paid, and see what is still out.

The app is the container and the watcher. It never decides what a contract
says.

## Goals

- A setup that asks how many termins and, per termin: name, value (percent of
  contract or an amount), and "billable when", picked from the project's data.
- Reached / Not yet decided by the app from Data Overall, with the week it was
  reached, or where the figure stands against its threshold.
- Billed (amount, date) and Paid (amount, date) recorded by a person.
- Totals: Contract, Billable, Billed, Paid, Not billed yet, Unpaid.
- Its own destination in Access management: No access / View / Edit, and not
  visible to anyone the Master has not given it to.

## Non-goals

- No notification: no sidebar badge, no dashboard card, no e-mail. The screen
  is where it is seen.
- No invoice document, invoice number, BAPP, e-signature, PDF or Excel.
- No earned value, CPI, actual cost, cost forecast or cash-flow chart (the app
  holds no actual cost).
- No Document Control conditions ("AFC approved") until a contract asks.
- No instalments: one payment per termin. A list of payments if a termin is
  ever paid in parts.

## Anti-goals

- A figure Billing computes itself. "Reached" reads the same percentage Data
  Overall shows for that week (rollup through `lib/rollup.ts` /
  `lib/progress.ts`); a termin "reached" while Data Overall reads below its
  threshold is a failure.
- A progress condition judged while the weights are open. Under the weight
  gate (`lib/weight-gate.ts`) progress conditions read "Held until the weights
  close" and are never Reached; Manual ones still work.
- Money visible to an account with No access, including in the page's HTML or
  RSC payload.

## Setup

```
Termin setup · PHSS Samberah · Contract IDR 12.4 bn (from Projects)

How many termins?  [5]

T1  Name [Down payment]   Value [10] %  = IDR 1.24 bn
    Billable when  [Manual: I tick it]
T2  Name [Progress 30%]   Value [20] %  = IDR 2.48 bn
    Billable when  [Project progress] >= [30] %
T3  ...                                 [Work package: Construction] >= [90] %
T4  ...                                 [Activity: PHO] reaches 100 %
                                                 Total 100% ✓
```

- Value: percent of the contract value or an amount; the other is shown beside
  it, computed from `projects.contract_value` and `currency`. Money follows the
  app's rules: `formatMoney`, no fractions, a dot in a money box is a thousands
  separator (`stripAmount`).
- Billable when, one of:
  - Project progress >= X%
  - Work package progress >= X% (the Summary's packages, `SummaryRow.key`)
  - Activity progress >= X% (any row of the plan; 100% = finished)
  - Manual: a person ticks it (contract signed, PHO, retention release)
- The termins must add up to 100% of the contract. Until they do, a red
  sentence names the gap ("Short by IDR 620,000,000" / "Over by 5%"), the
  Weights pattern. It is a reminder, never a refusal: saving is allowed.
- Termins can be added, removed and reordered after setup. Removing one that
  is Billed or Paid asks first.

## Watching

```
Contract 12.4 bn · Billable 7.44 bn · Billed 4.96 bn · Paid 4.71 bn
Not billed yet 2.48 bn · Unpaid 0.25 bn

T1 Down payment 10%  1.24 bn  Reached       Billed 1.24 · 12 Jan  Paid 1.18 · 30 Jan
T2 Progress 30%      2.48 bn  Reached W11   Billed 2.48 · 20 Mar  Paid 2.48 · 15 Apr
T3 Progress 60%      2.48 bn  Reached W23   Not billed yet              [Mark billed]
T4 Construction 90%  2.48 bn  Not yet · now 46.9% (need 90%)
T5 PHO 100%          3.10 bn  Not yet · now 0%
```

- Reached / Not yet: the app's. "Reached W23" is the first week whose figure
  met the threshold. Reaching is sticky: a figure that later dips (a
  correction) does not un-reach a termin already Billed; one not yet billed
  shows the dip ("Reached W23 · now 58.4%").
- Billed: amount (defaults to the termin's value) and date. Paid: amount
  (defaults to billed) and date. A paid amount below billed shows the
  difference (tax withheld, deductions).
- Totals: Billable = sum of Reached termins; Not billed yet = Billable minus
  Billed; Unpaid = Billed minus Paid. Shown figures add up (`lib/figures.ts`).
- Marking billed is allowed before Reached, with a one-line note that the
  condition is not met yet (the contract may allow it; the app does not
  decide).

## Access

- New destination `billing` ("Billing", edit: "Set up termins and record
  payments") in `AREAS`, `lib/roles.ts`. Presets: Master edit; PM view;
  PC, Site Engineer, Document Control, Viewer none. Existing accounts get
  `none` for it until the Master changes it.
- Checked on the SERVER, unlike the other destinations today: the page
  resolves the account from the session (`accountOf` in `lib/auth-store.ts`)
  and renders no figures for `none` (and for a project not in the account's
  list); every Billing server action refuses unless `edit`. Money is the one
  place the client-side cover is not enough.
- Sidebar entry "Billing" shown only to accounts that can see it.

## Storage

- One JSON column `projects.termins` (text), read and written through one
  module `lib/termins.ts`. Appended to `EXPECTED_COLUMNS` in
  `lib/db-snapshot.ts`; migrated locally and into `data/seed.db` (then
  checkpointed). No new table, so no deployment question.
- Stored per termin: id, name, value kind + figure, condition (kind, target id,
  threshold), manual tick (+ date), billed (amount, date), paid (amount,
  date). Reached week is computed on read, never stored.

## Proof

- `scripts/verify-termins.ts`: on a fixture project, conditions reach in the
  same week Data Overall's figure crosses the threshold; weight gate holds
  progress conditions; totals add up; a No-access account gets no figures from
  the page and its actions are refused.
- Press through setup and Mark billed / Mark paid at 390px and desktop
  (`scripts/shoot.mjs`).

## Left to the builder

- Two looks for the screen, built in the real app, for him to pick
  (setup as a sheet over the list vs. its own step).
- Copy of every label, in the app's English, no all-caps, no em dash.
