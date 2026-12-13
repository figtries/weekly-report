# Daily report: Share

Decided 13 Dec 2026, from the team-approved deck "Lucille Desain Modul Baru"
(8 Dec 2026), module 7 "Daily report via WhatsApp", cut down on purpose.

## Intent

A field engineer fills in the daily report in the app, as today. At the end of
the day they send what they filled in to the people who follow the project,
usually a WhatsApp group with the client. Today they retype it by hand. Share
turns the report into a ready-to-send message, so the app is where the day is
written and the message is just a copy of it.

## Goals

- One "Share" button on the daily report screen that produces the report as
  plain text, in plain English, and hands it to the phone's share sheet
  (WhatsApp, email, Telegram, anything). On a desktop with no share sheet, it
  copies the text and the button reads "Copied".
- The message says what the report says, nothing more: what a person filled in
  that day. Empty sections do not appear.
- It ends with the project's overall progress for the report's week: week
  number and range, Plan and Actual, the same figures the dashboard and weekly
  report show.

## Non-goals

- No WhatsApp bot, no WhatsApp Business API, no `wa.me` link, no reading
  messages back into the app. The deck's chat-to-report flow and Site Manager
  approval are out.
- No photos in the shared message (iOS often drops the text when files and
  text are shared together to WhatsApp). Later, if asked.
- No progress on the daily screen, the daily list or the Excel export. That
  rule (30 Sep 2026) stands; the share text is the one exception and only
  QUOTES the weekly figure.
- No greeting or formal salutation ("Sir/Madam"): rejected as nobody writes it.

## Anti-goals

- A second progress figure. The daily never computes progress; the block reads
  the weekly rollup's `planPct` / `actualPct` for that week. If a daily-only
  figure ever differs from the dashboard, the feature has failed.
- A figure shown while the weights are open. The weight gate
  (`lib/weight-gate.ts`) holds this block like every other figure.

## The message

Sections in the order of the daily screen; any with nothing in it is left out,
except Work done today.

```
Daily Report · Wednesday, 9 Dec 2026 (Day 245)
RELOKASI 2 UNIT GTG TAURUS 60 ... KE CPP GUNDIH
Location: Pertamina EP CPP Gundih
Working time: 07.00 – 17.00

Weather
Clear 8.5 h · Moderate rain 1.5 h

Manpower: 42 people · 420 man-hours
- PT Kontraktor: 30
- Subcon A: 12

Work done today
1. Fabrikasi pipa Lube Oil Demister GTG-G
2. Commissioning GTG-F 3x24 jam

Not finished today
1. Continue terminasi di JB70

Delays
- Heavy rain · 1.5 h · site ditutup

Safety
- Near miss: 1
- Toolbox meeting: 1
Open permits: 3 (Hot work PTW-112, ...)
Area of concern: 1 open (crane dekat kabel)

Plan for tomorrow
1. Install pipa lube oil demister GTG-G
2. House keeping

Overall progress · Week 36 (31 Aug – 06 Sep 2026)
Plan 70.12% · Actual 66.01%
```

Where each line comes from (`DailyReport`, `lib/types.ts`):

| Line | Source |
|---|---|
| Date, Day N | report `date`; day from `dayOfProject` (`lib/daily-week.ts`) |
| Project name, Location | project name, `projects.work_location` |
| Working time | `weather.waktuMulai` – `weather.waktuSelesai` |
| Weather | ticked conditions with their hours: Heavy rain, Moderate rain, Cloudy, Clear |
| Manpower | sum of `pobQty` and `todayHours`; one line per company with people > 0 |
| Work done today | Today items that are ticked (`todayItemsOf`); "Nothing ticked yet" if none |
| Not finished today | Today items not ticked |
| Delays | non-effective rows with `today > 0`: cause · hours · remark |
| Safety | HSE rows with `today > 0`; open permits (`ptw`, status not closed); open AOC rows |
| Plan for tomorrow | Tomorrow items (`tomorrowItemsOf`) |
| Overall progress | week from `weekAndDay` + `weekRangeLabel`; `planPct` / `actualPct` of that week's `GrandTotal` |

Template words are English; anything a person typed is sent as typed.
Percentages print with two decimals, as on the dashboard.

## How it is built

- `lib/daily-share.ts`: one pure function, report + project facts + optional
  `{ week, range, planPct, actualPct }` in, string out.
- The report page (`app/daily/[date]/page.tsx`) resolves the week of the
  report's date and its figures on the server (through the same rollup the
  dashboard reads, behind the weight gate) and passes them as a prop. "Real
  time" means as of opening the screen.
- `DailyReportScreen` gets a Share button beside Export Excel, same size,
  outline. It builds the text from the screen's own optimistic copy (no wait
  for the save queue is needed: the text is what is on screen).
  `navigator.share({ text })` where it exists; otherwise
  `navigator.clipboard.writeText` and "Copied" for 2 s. A user cancelling the
  share sheet is not an error.
- AGENTS.md, daily section: note the exception to "no progress on the daily".

## Proof

- `scripts/verify-daily-share.ts`: builds the text for a fixture report and
  asserts sections, the empty-section rule, and that the progress block equals
  the dashboard's figures for that week; with the weights open, no block.
- Press the real button once at 390px and desktop (`scripts/shoot.mjs`), and
  check the clipboard text on desktop.

## Left to the builder

- Exact wording of the closed-permit test (status values as stored).
- Whether "Day N" is dropped when `dayOfProject` returns null (it should be).
