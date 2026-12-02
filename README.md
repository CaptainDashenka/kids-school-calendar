# Kids school calendar for an e-ink display

A single-file Cloudflare Worker that turns a shared Google Calendar into a
7-day grid (one row per child) sized for an 800x480 e-ink screen
(Seeed reTerminal E1001 via SenseCraft HMI "Web Content").

## How it works
- Reads the calendar's private iCal link (server-side, so no Google Apps Script banner).
- Shows today plus the next 6 days, today's column inverted, weekends shaded.
- An event goes in a child's row when the title contains that child's name or
  short form (for example `Alex` or `A`). Naming both children shows it in both rows.
  Events naming neither child are ignored.
- The child's name is stripped from the note ("Alex - No uniform" -> "No uniform").
- One-letter short forms only match as a standalone capital (`A - No bus`; not `Mr Tan`).

## Configure
All settings are Cloudflare variables, so no names or links live in this repo.
Set them under Worker -> Settings -> Variables and Secrets (never commit them):

| Name | Type | Purpose |
|---|---|---|
| `ICS_URL` | secret | Calendar settings -> "Secret address in iCal format" |
| `KEY` | secret | Random letters/numbers; the page only opens with `?key=<KEY>` |
| `KID1` | secret | First child: comma-separated name and short forms, e.g. `Alex,A` (first = row label) |
| `KID2` | secret | Second child, e.g. `Sam,S` |
| `TZ_OFFSET_MIN` | text, optional | Minutes from UTC, default `480` (Singapore) |

## Deploy
Pushes to `main` deploy automatically through Cloudflare Workers Builds
(Worker -> Settings -> Builds -> connect this repo; build command `npm run check`,
deploy command `npx wrangler deploy`). The Worker name in `wrangler.toml` must match
the Worker in the dashboard. You can also run `npx wrangler deploy` yourself.
Wrangler compiles the TypeScript when it deploys; `npm run check` only type-checks and tests.

Then open `https://<worker>.workers.dev/?key=<KEY>`.
In SenseCraft HMI add that full URL as a Web Content page and assign it to the device.

## Develop
The code is TypeScript in `src/worker.ts` (strict mode).
- `npm run typecheck` generates Cloudflare's runtime types and runs `tsc --noEmit`.
- `npm test` runs the Worker against `test/sample.ics` with a fixed date and prints
the notes it placed. It writes `test/out.html`, which you can open in a browser.

## Known limits
- Recurrence: daily/weekly/monthly/yearly with INTERVAL, COUNT, UNTIL, BYDAY (weekly),
  EXDATE and edited single instances. Rules like "2nd Tuesday" are not supported.
- The calendar link is cached for up to 15 minutes.
- Up to 4 notes per day are shown, then "+N more".
