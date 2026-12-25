# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

pipntick.trade — a trading journal / performance analytics web app. Users log trades, view them on a calendar, analyze performance over time ranges, plan trades on a weekly board, and review individual trades on a price chart. See [docs/app-flow.md](docs/app-flow.md) for the full route map and page flow, and `docs/architecture/*.puml` (PlantUML, render with `plantuml.jar`) for C4 diagrams. [docs/production-readiness.md](docs/production-readiness.md) tracks the step-by-step checklist for taking Phase 1 to production on Railway — check it for current progress before assuming deploy/testing/infra work hasn't started.

## Phase 1 scope

Phase 1 ships Dashboard, Trade Plan, Journal, Performance, and Trade Review as the working product surface. Market News is intentionally gated behind a "Coming Soon" placeholder rather than removed:

- The **sidebar no longer links to Market News** (user decision). The route still exists and shows the gate; when News ships, add its nav item back in `dashboard/layout.tsx`.
- `apps/web/src/app/dashboard/_components/ComingSoon.tsx` is the shared placeholder component.
- `apps/web/src/app/dashboard/news/page.tsx` renders it; the full original Market News/economic-calendar implementation (~900 lines) was preserved as-is at `apps/web/src/app/dashboard/news/NewsPageContent.tsx` — it's not wired into the route, but not deleted either. To re-enable, swap `page.tsx`'s body back to rendering that component.
- The former "AI Analysis — Coming Soon" sidebar item became **Trade Review** (user decision); `dashboard/ai/page.tsx` now just redirects to `/dashboard/review` (kept so old links work).
- **No AI, and no unbuilt features advertised (user decision):** every AI mention was removed from the home page, Terms and Privacy, along with claims for MT4/MT5 sync, broker sync, screenshot OCR, CSV import and Market News. The public pages advertise only what works: trade logging, calendar, performance, Trade Plan, Trade Review and chart screenshots. Don't reintroduce AI or unbuilt-feature copy unless the feature ships. If AI analysis is added later, Terms and Privacy need their AI-provider sections back.

Don't delete either the `ComingSoon` gate or the preserved News implementation without being asked — the gate is a deliberate product decision, not a stub to clean up.

**Trade Review** (`apps/web/src/app/dashboard/review/`) shows a selected trade (`?trade=<id>`, defaulting to the newest) on a TradingView **Lightweight Charts** candlestick chart (`review/_components/TradeChart.tsx`; Apache-2.0, keep its default attribution logo). The chart shows entry/exit markers, dashed entry/exit price lines, and axis times in the account's timezone (`chartTimeZone`). Candles come from `GET /api/candles` (see API notes), via `useCandles`. Trade wall-clock times are converted to real instants with the account's timezone first (`tradeInstants` in `lib/trade-review-utils.ts`). Entry/exit marks are drawn by a custom series primitive (`review/_components/tradeMarkersPrimitive.ts`), because the built-in markers can't be outlined or have their text styled separately.
- **Shapes:** outlined arrows for entries (buy: light green with dark green; sell: light red with dark red). The exit is a dot, green for a winner and red for a loss/stop (`MARK_COLORS`). All sit at the trade's exact price.
- **Labels:** bold "Entry …" / "Exit …", dark navy text outlined in white. Entry labels go left of the mark and exit labels right, so they don't collide on the same candle.
- The prices are also on the labeled Entry/Exit price lines and in the header ("Entry … → Exit …"). Autoscale keeps the price lines in view. The timeframe switcher (15m/30m/1h/4h) persists across trades.

**Mismatch guard:** before drawing, `checkTradeAgainstCandles` checks that each leg's price traded around its time. That means the containing candle ±1 neighbor, with a `PRICE_TOLERANCE` of 0.1% for exact sources and 0.6% for `approximate` stand-ins (spot metals via futures, index CFDs via cash index). 0.5% was too loose: it let a gold trade read 8 hours off through. If a price never traded there, or there's no data near the time, the page shows a "doesn't match the market data" error listing what actually traded, instead of a misleading chart. For accounts still on a legacy fixed offset, the error also suggests setting Broker Timezone, since a wrong zone is the usual cause.

**Position box:** when a trade has a stop and/or targets, `review/_components/positionBoxPrimitive.ts` draws a TradingView-style box under the candles, built from `buildPositionBox`.
- **Zones:** green from entry to the furthest target, with a line and "TP1 …" label per target; red from entry to the stop ("SL …"). Only the parts that exist are drawn.
- **Path:** a dashed line runs from entry to exit.
- **Width:** the real entry→exit span, positioned mid-candle by `timeToX`. Trades under 5 minutes get a fixed 72 px (`SHORT_TRADE_SECONDS`), and any trade gets a 24 px floor.
- **Axis:** SL/TP also get dotted price-axis lines, and autoscale includes them.

The chart opens on the trade plus about 30 candles either side (`tradeFocusRange`), not the whole fetched window. The Journal's expanded row and the calendar day view have a **View on chart** button (`_components/ViewOnChartButton.tsx`), shown even for archived accounts.

**Trade Plan** (`apps/web/src/app/dashboard/trade-plan/`, spec in `docs/trade-plan-spec.md`, mockup in `docs/trade-plan-design.html`) is a weekly Sun–Sat board of plan tiles. Each tile ticks the account's rules, gets a grade, then is Skipped or Logged to Journal. **Log to Journal** opens `LogTradeModal`, which is the shared `TradeForm` prefilled with symbol/direction. Its `onCreated` callback PATCHes the plan to `logged` with `journalTradeId`. `toJournalSymbol` in `lib/trade-plan-utils.ts` maps a typed `EURUSD` to the Journal's `EUR/USD` format, which `getContractSize` needs for lot sizing. Tile expanded/collapsed state is client-only and deliberately not persisted. The "My Rules" editor (`app/dashboard/_components/RulesDrawer.tsx`) is shared by the Trade Plan toolbar and Settings → Trading rules. `useUpdatePlan` applies changes optimistically and refetches only after the last in-flight plan update settles. Skipped/logged plans are read-only (controls sit in a disabled `fieldset.plan-lock`; the API rejects any PATCH to them except reopening with `status: "planned"`). Undo on a logged plan asks **Keep trade / Delete trade**. Keep reopens it for editing but **keeps `journalTradeId`**. While a planned plan still has a linked trade, its main button is **Mark as logged**, which just PATCHes `status: "logged"` with no Add Trade form and no duplicate, and Skip is hidden. Delete deletes the Journal trade first (the FK's `ON DELETE SET NULL` clears the link) and leaves the plan untouched if that delete fails. Planned tiles can be dragged to another day of the visible week (HTML5 drag-and-drop, desktop only, `PATCH planDate`).

Dashboard, Journal, and Performance are now wired to the live API (see below) via React Query — no more local mock arrays. `apps/web/src/lib/trade-utils.ts` holds all the derived-data logic (period bucketing, duration formatting, calendar/chart aggregation) shared across the three pages, so page components stay focused on rendering.

The Dashboard's monthly calendar has an 8th **Week** column after Saturday. It shows each row's net P&L and trade count from `calendarWeeks` + `weekTotal` in `trade-utils.ts`. Only the week's days inside the viewed month count, since the calendar data is per month, and days before the account's start are excluded. A week with no trades shows "—".

## Stack & monorepo layout

pnpm workspaces + Turborepo. TypeScript throughout.

- `apps/web` — Next.js 15 (App Router) + React 19 + Tailwind CSS 4 frontend, port 3000
- `apps/api` — Fastify 5 backend, port 3001, run via `tsx watch`
- `packages/db` — Drizzle ORM schema/client for Postgres, shared by web/api via `@pipntick/db`
- `packages/shared` — shared TypeScript types (`Trade`, `TradingAccount`, `PerformanceSummary`, etc.), imported as `@pipntick/shared`
- `design-system/` — color palette (`colors.md`) and logo guidelines (`logo.md`), not code

Auth is Clerk, wired on both sides:
- `apps/api` registers `@clerk/fastify`'s `clerkPlugin` and guards every `/api/*` route through `getUserId(request)` (`apps/api/src/lib/auth.ts`) — **but only when `CLERK_SECRET_KEY` is set**. Without it, `registerAuth()` skips `clerkPlugin` entirely and every request is attributed to a fixed `DEV_USER_ID` (default `"user_dev_001"`) instead, with a startup warning logged. This is a local-dev-only escape hatch so the API is usable before real Clerk keys exist — it activates automatically (never in a real deployment, where the key is set) and is not something to "clean up". `/health` is registered outside the auth scope entirely, so it stays up regardless of Clerk config.
- `apps/web` wraps the root layout in `ClerkProvider` (`apps/web/src/app/layout.tsx`) and gates `/dashboard/*` via `clerkMiddleware()` in `apps/web/src/middleware.ts`. `/login` and `/register` use `useSignIn()`/`useSignUp()` directly against the existing hand-styled forms (no Clerk prebuilt `<SignIn />`/`<SignUp />` components) — `/register` is a two-stage flow (details, then an email verification code) since Clerk requires email verification by default. `apps/web/src/lib/api.ts`'s `request()` takes a `token: string | null` first/second argument and sets `Authorization: Bearer <token>`; `apps/web/src/lib/hooks.ts` resolves that token per-call via `useAuth().getToken()`. The dashboard sidebar shows the real signed-in user via `useUser()` and has a working sign-out button via `useClerk().signOut()`.
- **Both sides require real Clerk keys to actually authenticate.** These are now filled in locally: `apps/web/.env.local` and `apps/api/.env` both carry real `pk_test_`/`sk_test_` keys for a dev Clerk app (`elegant-racer-15.clerk.accounts.dev`) with Email+Password and Name enabled, so `pnpm dev` renders and auth works. Neither `.env` file is committed (`.gitignore`), so a fresh clone still needs keys added from a Clerk app before the web app will render — there's no web-side equivalent of the API's `DEV_USER_ID` bypass (ClerkProvider throws on an invalid publishable key).

Realtime (WebSockets + React Query — React Query itself is now wired for data fetching, but WebSocket realtime is not) is aspirational per the README; `@fastify/websocket` is an installed-but-unused dependency.

### Local database

Postgres runs in Docker (Docker Desktop, WSL2 backend). Managed by `docker-compose.yml` at the repo root (service `postgres`, container name `pipntick-postgres`, data in the named volume `pipntick-pgdata` so it survives `docker compose down`). Root `package.json` wraps it:

```bash
pnpm setup      # first run / fresh clone: pnpm install + db:up + db:push + db:seed
pnpm dev:full   # db:up (idempotent) then turbo dev — the normal daily command
pnpm db:up      # start Postgres, block until it passes its healthcheck
pnpm db:down    # stop + remove the container (volume/data kept)
pnpm db:reset   # down -v (wipe volume) + up + db:push + db:seed
```

`pnpm db:up` runs `docker compose up -d --wait`, so schema/seed steps never race the container coming up. Docker Desktop still has to be running first.

`packages/db/.env` and `apps/api/.env` both point `DATABASE_URL` at `postgresql://pipntick:pipntick@localhost:5432/pipntick` (matches the compose credentials). Schema/seed can also be run directly from `packages/db/`:

```bash
pnpm db:push    # or db:generate + db:migrate
pnpm db:seed
```

**`.env` loading**: `apps/api`'s `dev`/`start` scripts and `packages/db`'s `db:seed` script all run with Node's native `--env-file-if-exists=.env` flag (Node 20.6+; this repo uses Node 24) — that's what makes `DATABASE_URL` in `.env` actually reach `process.env` for those entry points. It degrades silently if `.env` doesn't exist, so a fresh clone without env files still runs (just without a DB connection). `drizzle-kit` commands (`db:push`/`db:generate`/`db:migrate`/`db:studio`) load `.env` on their own regardless — that's built into drizzle-kit, not something this repo wires up.

Without a reachable database, every `/api/*` route 500s with a Drizzle `ECONNREFUSED` error (not an auth error) — the frontend pages handle this gracefully (loading → error state), they just show no data.

### Local dev environment (this machine, Windows)

- **pnpm isn't preinstalled** and `corepack enable`/`corepack prepare pnpm@latest --activate` fails here with `EPERM: operation not permitted, open 'C:\Program Files\nodejs\yarnpkg'` (a pre-existing yarn shim in a non-writable location). Fix used: `npm install -g pnpm` instead — installs fine and doesn't touch that shim.
- **PowerShell blocked pnpm's shim script** (`pnpm.ps1 cannot be loaded because running scripts is disabled on this system`) because bare `pnpm` resolves to the `.ps1` shim before `pnpm.cmd`. Fixed permanently via `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` (user-scope only, no admin needed) — already applied on this machine, so plain `pnpm` works in any new terminal now.
- **Docker Desktop must be started manually** before `pnpm db:up` will work — `docker ps` fails with a named-pipe error (`dockerDesktopLinuxEngine`) if the Desktop app isn't running yet.
- `apps/web/.env.local` and `apps/api/.env` exist locally with real Clerk dev keys plus `DATABASE_URL`/`NEXT_PUBLIC_API_URL` (see auth + local-database notes above).
- Python 3.13 (`Python.Python.3.13`) was installed via `winget` for the UI/UX Pro Max skill's search script — see below.

## Commands

Run from repo root (Turborepo fans these out per-package; use `--filter` to target one):

```bash
pnpm install                        # install all workspace deps
pnpm setup                          # one-shot: install + start Postgres + push schema + seed

pnpm dev                            # run web + api dev servers (assumes DB already up)
pnpm dev:full                       # start Postgres (if needed) then run web + api
pnpm --filter @pipntick/web dev     # web only (port 3000)
pnpm --filter @pipntick/api dev     # api only (port 3001)

pnpm db:up                          # start the Postgres container, wait for healthcheck
pnpm db:down                        # stop + remove it (data kept in the volume)
pnpm db:reset                       # wipe volume, recreate, re-push schema, re-seed

pnpm build                          # turbo build (web + api)
pnpm lint                           # turbo lint (next lint, web only has a lint script)
pnpm typecheck                      # turbo typecheck (tsc --noEmit in every package)
pnpm test                           # turbo test (vitest run in web, api, shared)
```

Package-specific, run from `packages/db/`:

```bash
pnpm db:generate   # generate drizzle migration from schema changes
pnpm db:migrate    # apply migrations
pnpm db:push       # push schema directly to db (no migration file)
pnpm db:studio     # open Drizzle Studio
pnpm db:seed       # run src/seed/index.ts
```

**Testing**: Vitest, added to `apps/web`, `apps/api`, and `packages/shared` (each has its own
`vitest.config.mts` + `test`/`test:watch` scripts); `packages/db` has none (no pure logic worth
unit testing there). Tests live under each package's `src/test/`, mirroring the source tree they
cover (e.g. `apps/api/src/routes/trades.ts` → `apps/api/src/test/routes/trades.pure.test.ts`) —
not colocated next to the source file. In `apps/api`, files split `*.pure.test.ts` (pure
functions, no I/O) vs `*.route.test.ts` (Fastify `app.inject()` route tests) where a route module
has both. Route tests mock `@pipntick/db`'s `db` export with a minimal fake chainable query
builder (`vi.hoisted` + `vi.mock`, see `apps/api/src/test/routes/trades.route.test.ts`) rather
than hitting a real Postgres — `vi.importActual`
for the real `trades`/`tradingAccounts` schema objects is safe since `postgres()` connects lazily
and never touches the network just from being constructed. There's no real-Postgres integration
test path yet (see [docs/production-readiness.md](docs/production-readiness.md) §7 for the
tradeoff and what a future CI Postgres service container would unlock). `pnpm lint` currently fails
on `apps/web` (`next lint` has no committed ESLint config and prompts interactively) — pre-existing,
unrelated to the test setup.

Env vars: `apps/web/.env.example` (Clerk keys), `apps/api/.env.example` (`DATABASE_URL`, Clerk keys, `CORS_ORIGIN`, `PORT`), and `packages/db/.env.example` (`DATABASE_URL`) show what's needed; copy each to `.env.local` (web) / `.env` (api, db).

## Database schema

`packages/db/src/schema/`, Postgres via `drizzle-orm/postgres-js`. Migrations live in `packages/db/migrations/` (`0000_clumsy_komodo.sql` = initial tables, `0001_trade_plans.sql` = Trade Plan tables + the previously-unmigrated `broker_utc_offset_minutes` column, written as `ADD COLUMN IF NOT EXISTS` since some DBs got it via `db:push`; `0002_account_status.sql` = account `status` + the one-default index, with a hand-written data fix before the index that keeps each user's oldest default and gives default-less users their oldest account; `0003_trade_mistakes.sql` = `trades.is_mistake`; `0004_broker_timezone.sql` = `trading_accounts.broker_timezone`; `0005_trade_stops_targets.sql` = `trades.stop_loss` + `trades.take_profits`; `0006_account_asset_class.sql` = `trading_accounts.asset_class`, with a hand-written data fix that sets each existing account to its trades' majority class, leaving empty accounts on `forex`; `0007_commission_always_cost.sql` = data-only fix that flips positive commissions negative and takes 2 × commission back out of auto-calculated P&L; `0008_trade_screenshot_links.sql` = `trades.pre_trade_url` + `trades.post_trade_url`; `0009_trade_followed_plan.sql` = `trades.followed_plan`). Run `pnpm db:generate` after any schema change. Production (Railway) syncs with `db:migrate`; local dev DBs are created with `db:push` (no migration history table), so keep using `db:push` locally — `db:migrate` against a pushed DB would try to re-create `0000`'s tables.

- **`users`** (`users.ts`) — `id` (text, Clerk user ID, PK), `email`, `createdAt`, `updatedAt`.
- **`trading_accounts`** (`accounts.ts`, exported as `tradingAccounts`) — `id` (uuid), `userId` (FK → `users.id`, cascade delete), `name` (default `"Default"`), `broker` (nullable), `currency` (default `"USD"`), `startingBalance` (`numeric(18,2)`, default `"0"`), `isDefault` (boolean, default `false`; **at most one per user** via the partial unique index `trading_accounts_one_default_per_user`, never an archived account), `status` (`pgEnum account_status`: `active`/`inactive`/`archived`, default `active`; archived = read-only, see the API notes), `brokerUtcOffsetMinutes` (`integer`, nullable — legacy fixed broker-clock UTC offset, e.g. `120` for UTC+2; only used when `brokerTimezone` is null), `brokerTimezone` (`text`, nullable — IANA zone of the broker clock, e.g. `America/New_York`, **daylight-saving aware**; preferred; see the time-handling note below), `assetClass` (`pgEnum asset_class`: `futures`/`forex`/`stocks`/`crypto`, default `forex`; see "Asset classes" below), `createdAt`, `updatedAt`. Represents a "trading account" per `docs/app-flow.md`'s Add/Create Trading Account step — a user can have several, but Journal/Performance currently only ever operate on the default one.
- **`trades`** (`trades.ts`) — the journal entry itself: `id` (uuid), `accountId` (FK → `trading_accounts.id`, cascade delete), `symbol`, `direction` (`pgEnum trade_direction`: `long`/`short`), `status` (`pgEnum trade_status`: `open`/`closed`, default `closed`), `entryPrice`/`exitPrice` (`numeric(18,8)`, `exitPrice` nullable for open trades), `lotSize` (`numeric(18,8)`), `pnl` (`numeric(18,2)`, nullable until closed), `entryTime`/`exitTime` (timestamps, `exitTime` nullable), `session` (text, e.g. `"London"` — resolved from `entryTime` at write time, not recomputed on read), `source` (`pgEnum trade_source`: `manual`/`screenshot`/`csv`/`mt4`), `screenshotUrl` (nullable), `notes` (nullable), `isMistake` (boolean, default `false` — the trader's own "this was a mistake" flag; the trade form's **Mistake?** checkbox sits on the Notes line and turns Notes into a required "What was the mistake?" description), `stopLoss` (`numeric(18,8)`, nullable), `takeProfits` (jsonb `string[]`, default `[]`, up to 5, stored nearest-to-entry first), `preTradeUrl` / `postTradeUrl` (text, nullable; TradingView snapshot links, see "Trade screenshots" below), `followedPlan` (boolean, **nullable**: the answer to "Did you follow your plan?", null only for trades saved before the question existed), `createdAt`, `updatedAt`. The old `screenshotUrl` column is unused. Stop and targets are **both optional and independent**. They're reference levels for review only; P&L still comes from the single exit price, and partial exits aren't modeled.

- **`trading_rules`** (`trade-plans.ts`, exported as `tradingRules`) — the account's pre-trade checklist ("My Rules"), one ordered set per trading account: `id`, `accountId` (FK, cascade), `position`, `text`, `type` (`pgEnum rule_type`: `check`/`choice`), `options` (jsonb `string[]`, answer options for `choice`), timestamps.
- **`trade_plans`** (`trade-plans.ts`, exported as `tradePlans`) — a tile on the weekly Trade Plan board: `id`, `accountId` (FK, cascade), `planDate` (`date`, local calendar day as `"YYYY-MM-DD"`, not broker time), `symbol`, `direction`, `grade` (`pgEnum trade_grade`: `F`/`D`/`C`/`B`/`A`/`A++`, nullable), `status` (`pgEnum plan_status`: `planned`/`logged`/`skipped`), `rulesSnapshot` (jsonb `[{ text, type, options, done, value }]`), `journalTradeId` (nullable FK → `trades.id`, **set null** on trade delete), timestamps. The snapshot is copied from the account's rules **server-side at creation** and its rule text/type/options are never writable afterwards (PATCH only accepts per-index `done`/`value` answers), so editing My Rules never changes existing plans.

This replaced an earlier `portfolios`/`positions` pair that modeled open holdings (buy/sell + avg cost) — that shape didn't match what the Journal UI actually needed (closed trades with entry/exit price and P&L), so it was redesigned rather than extended. Since no migrations existed yet, this was a clean schema replacement, not a migration.

**Trade-time timezone handling**: `entryTime`/`exitTime` store the **broker-server wall-clock digits** the user typed (or that screenshot OCR read), labeled `Z` but *not* a real UTC instant — `apps/web/src/lib/trade-utils.ts` explains why, and everything downstream (Journal/calendar/dashboard display, calendar day-bucketing, `formatDateTime`) reads them back verbatim with no conversion. The trade form's date fields are labeled with the account's zone and the offset in force on that date, e.g. `Entry Date & Time (New York, UTC−4)` in September and `UTC−5` in December (`accountZoneLabel`). Only a few things convert the wall clock to a real instant, all through `accountWallClockToUtc` in `time-format.ts`:
- the "not in the future" check;
- the "not before account start" check;
- `detectSession`'s UTC-hour London/NY/Tokyo lookup;
- Trade Review's chart.

It uses `brokerTimezone` when set (`zonedWallClockToUtc`, pure `Intl`, DST-aware). Otherwise it falls back to the legacy fixed `brokerUtcOffsetMinutes` (`brokerWallClockToUtc`), and with neither set the fields are plain UTC. The account timezone picker (`BrokerTimezoneField`) lists IANA zones plus a search box. Legacy fixed-offset accounts are prompted to pick a zone, and picking one clears the old offset. The API's `POST`/`PATCH /api/trades` future-time guard can't see the account offset, so it uses a deliberately wide (~14 h) tolerance and leaves the precise check to the client. Legacy fixed-offset accounts still don't track DST until they pick a zone. Trades logged before this (typed into the old `(UTC)` field) may have a stored `session` that's off by the offset until re-edited.

`pnpm db:seed` (from `packages/db/`) inserts one dev user, one default account, and a few sample trades mirroring the mock data shape used in the frontend.

## Server API (`apps/api`)

All routes below live under `/api/*` and require a caller identity via `getUserId(request)` — real Clerk session if configured, `DEV_USER_ID` otherwise (see auth note above). They return `401` if somehow no user id is available. `/health` is unauthenticated.

Requests with no `accountId` are resolved against the caller's default `trading_accounts` row, auto-creating both the `users` row and a default account on first use — see `apps/api/src/lib/ensure-account.ts`.

- `GET /api/accounts` — list the caller's trading accounts, ordered default first, then active → inactive → archived, oldest first.
- `POST /api/accounts` — create an account (`name` required; `broker`, `currency`, `startingBalance`, `createdAt`, `brokerUtcOffsetMinutes`, `brokerTimezone`, `assetClass` optional; `assetClass` defaults to `forex`). Becomes the default if the user has none.
- `PATCH /api/accounts/:id` — edit details, `status`, or `isDefault: true`. Setting the default clears the old one in the same transaction. `isDefault: false` returns 400, since the default moves by picking another account. An archived account can't be made the default. Archiving the default hands it to the oldest non-archived account (`handOffDefault`). An archived account accepts only a status change (reactivation); other edits return 409. Reactivating when the user has no default makes this account the default. Changing `assetClass` returns 409 `{ error, symbols }` when `classChangeMisfits` finds trades that block it.
- `DELETE /api/accounts/:id` — cascades to its trades, rules and plans; hands the default on if needed.
- **Archived accounts are read-only.** Every trade/plan/rules write route returns `409` (`ARCHIVED_ACCOUNT_ERROR`, `apps/api/src/lib/account-guard.ts`). `resolveAccount` (`lib/resolve-account.ts`) returns `{ id, status }` for this, and the trade/plan PATCH/DELETE ownership joins select `tradingAccounts.status`. On the web side, `useSelectedAccount().readOnly` hides the add/edit controls, `ArchivedAccountBanner` offers Reactivate, and `TradeForm` renders a notice instead of the form. The account switcher groups archived accounts into a collapsible "Archived (N)" section.
- `GET /api/trades?accountId=` — list trades for an account (defaults to the caller's default account), newest `entryTime` first.
- `POST /api/trades` — create a trade. `symbol`, `direction`, `entryPrice`, `lotSize`, `entryTime` required; omitting `exitPrice` creates an `open` trade with `pnl: null`. `pnl` is computed server-side from direction/entry/exit/lotSize, never accepted from the client. **Commission is always a cost:** `commissionAsCost` (shared) stores and applies it as a negative whatever sign was typed (the form's preview uses the same rule). Swap stays signed, because brokers can pay it. Optional `isMistake` (boolean; PATCH omits it to keep the stored value).
  - Optional `stopLoss` (number, `null` clears) and `takeProfits` (number[], `[]` clears).
  - They're validated by `normalizeLevels`: positive prices, at most 5 targets, de-duplicated and sorted nearest-to-entry.
  - There's deliberately no side-of-entry rule, since breakeven/trailing stops are legitimate. The form warns instead and shows the planned R:R (`plannedRewardRisk` in shared).
- `PATCH /api/trades/:id` — partial update; recomputes `pnl`/`status` the same way. Scoped to trades owned (via account) by the caller.
- `DELETE /api/trades/:id` — scoped the same way.
- `GET /api/performance?accountId=&period=weekly|monthly|yearly` — aggregates closed trades in the account within the period window (last 7 days / 1 month / 1 year from now) into `{ pnl, winRate, profitFactor, avgWin, avgLoss, totalTrades, avgDurationMinutes, byInstrument[], byDirection[] }`.

- `GET /api/rules?accountId=` — the account's rules ordered by `position`.
- `PUT /api/rules?accountId=` — replace the whole rule set (delete + insert in one transaction). Blank-text rules are dropped, `choice` rules need ≥2 distinct options, ≤50 rules.
- `GET /api/plans?accountId=&from=YYYY-MM-DD&to=YYYY-MM-DD` — plans in a date range.
- `POST /api/plans` — `{ accountId?, planDate }`; snapshots the account's current rules into the plan.
- `PATCH /api/plans/:id` — `planDate` (move to another day; only while `status` is `planned` — the board's drag-to-reschedule uses this), `symbol` (upper-cased), `direction`, `grade`, `status`, `journalTradeId` (must be a trade in the same account), `answers` (per-snapshot-index `{ done, value }`, choice values must be one of the rule's options). `status: "logged"` requires a grade. A skipped/logged plan accepts no edits except `status: "planned"` (Undo).
- `DELETE /api/plans/:id`.
- `GET /api/candles?symbol=&entry=&exit=&interval=15m|30m|1h|4h` returns OHLC candles around a trade for Trade Review. The default is 15m, and the user chose this set of timeframes.
  - `entry` and `exit` are **real UTC ISO instants**; the client converts the wall clock first.
  - Auth is required so it isn't an open proxy.
  - The data source is Yahoo Finance's free, unofficial public chart endpoint, wrapped entirely in `apps/api/src/lib/market-data.ts`. That's the one file to replace when moving to a paid feed such as Databento.
  - Symbol mapping is in `toYahooTicker`:
    - futures use Yahoo's continuous front-month contract (`ES=F`), with micros mapped to their parent (MES→`ES=F`);
    - forex → `EURUSD=X`;
    - spot XAU/XAG → GC/SI futures, flagged `approximate`;
    - index CFDs → cash index;
    - crypto → `BTC-USD`;
    - stocks pass through.
  - Yahoo's history limits drive `allowedIntervals`/`pickWindow`: 15m/30m for about 60 days, 1h for about 2 years.
  - **4h isn't offered by Yahoo.** It's fetched as 1h and merged into UTC-aligned bars (`aggregateCandles`), so bars can be offset from TradingView's session-aligned 4h candles.
  - If the requested interval's history doesn't reach the trade, the API falls back to the next coarser one and reports it in `interval`. Trades older than about 2 years get a 400.
  - Responses are cached in memory: windows that ended more than an hour ago for a day, live windows for 60 s.
  - Errors: 404 for an unsupported symbol, 400 for an interval that's invalid or out of range, 502 for an upstream failure.

Shared route helper: `apps/api/src/lib/resolve-account.ts`'s `resolveAccountId` (requested account if owned, else default) — used by trades, rules and plans.

`apps/web/src/lib/api.ts` is a thin fetch wrapper around these routes (`NEXT_PUBLIC_API_URL`, defaults to `http://localhost:3001`), consumed via the React Query hooks in `apps/web/src/lib/hooks.ts` (`useTrades`, `useAccounts`, `useCreateTrade`). Note: the Performance page does **not** call `GET /api/performance` — it fetches the same `useTrades()` list Journal uses and derives stats/charts client-side via `trade-utils.ts`, so both pages share one cached data source instead of the browser needing two divergent aggregation implementations to agree. `GET /api/performance` still exists and works (e.g. for a future mobile client) but has no current caller. Two Performance cards exist only in that client-side path (`computePeriodStats` in `trade-utils.ts`):
- **Avg Reward:Risk** = avg win ÷ |avg loss|, shown as a plain ratio like `2.06`, or `—` without both wins and losses. It's "realized" R:R from outcomes, not the per-trade planned R:R from stop/targets (that one appears only in the trade form and Trade Review).
- **Cost of Mistakes** = the summed P&L of **losing** `isMistake` trades in the period (`mistakeCost`). A winning mistake doesn't offset it.
- **Best Day / Worst Day** = the weekdays with the highest and lowest summed P&L in the period, from `weekdayPnl`, which groups closed trades by the weekday of their entry using broker wall-clock dates (`utcWallClock`, like the calendar). The sub-line shows that weekday's net and trade count. Worst Day shows "—" until trades fall on at least two weekdays, so it never repeats the best. The stat grid is 2 rows of 6 at `lg`, with Best Day ending row 1 and Worst Day row 2.

The Performance **Account Balance** chart replaced the old "Portfolio Growth" line, which plotted a per-day balance from a $0 axis and read as flat.
- **Data:** one point per closed trade in the period, plotting the **actual balance** after each trade. That's the period's opening balance (`balanceBefore`) plus the running P&L from `computeCumulativePnl`.
- **Drawing:** the opening balance is a "Start" `ReferenceLine` **centered** on the Y axis (symmetric domain sized by the biggest move either way). Line and fill are green above it and red below, via a gradient split at that offset. The user wants the start balance, not $0, as the baseline.
- **Header:** the period's net, max run-up and max drawdown, plus the balance at the period's start (`balanceBefore`) and end.
- `computeCharts` still feeds the P&L Breakdown bars.

## Architecture notes

- **Workspace deps**: `@pipntick/shared` and `@pipntick/db` are referenced as `workspace:*`. `apps/web`'s `next.config.ts` sets `transpilePackages: ["@pipntick/shared"]` since it's consumed as raw TS source (`main`/`types` point at `src/index.ts`, no build step). `apps/api` consumes both `@pipntick/db` and `@pipntick/shared` the same way (no build step needed under `tsx`).
- **Asset classes** (`ASSET_CLASSES` in `packages/shared`): every account trades exactly one class, picked in Add Trading Account (required, no preselection) and editable in Account Settings via the shared `dashboard/AssetClassField.tsx`. There's deliberately no "Mixed" option (user decision).
  - **Classes and units:** Futures → contracts, Forex → lots (also covers spot metals and index CFDs, MT4/MT5-style), Stocks → shares, Crypto → coins. **Options** is shown disabled as "Soon": it would need strike/expiry/call-put, a ×100 multiplier and option price data.
  - **What the class drives:** the instrument picker (`matchInstruments` / `findInstrument(symbol, assetClass)` in `lib/instruments.ts`; the ~11k stock list is fetched only for stocks accounts), the size label/step/placeholder in `TradeForm`, the Journal's size column header ("Contracts", "Lots"…), and the day view's "Size: 5 contracts".
  - **Validation:** `symbolFitsClass` (shared) checks futures against known roots, forex/crypto against the curated `CURATED_INSTRUMENTS` (shared, so the server checks the same list), and stocks by ticker shape only. The API rejects a trade POST, or a PATCH that changes the symbol, when it doesn't fit, and does the same for a plan's symbol (`symbolClassError` in `lib/account-guard.ts`). Unchanged legacy symbols stay editable.
  - **Changing the class:** allowed only when `classChangeMisfits` returns nothing. A trade entered as the current class always blocks, since its size would change meaning: `MES` is stock-shaped, but contracts aren't shares. Only legacy misfits that fit the new class carry over. Legacy trades that don't fit their account's class show a muted unit after the size (`sizeUnitSuffix`, guessed with `inferAssetClass`).
- **Trade form layout** (`_components/TradeForm.tsx`, the one entry form everywhere):
  - **No tabs:** the Manual / Screenshot tabs were removed from the Journal modal and the Dashboard panel (user decision). The screenshot-OCR UI is gone, but the API's `/api/screenshot` route, `useParseTradeScreenshot` and the form's `prefill` prop (still used by Log to Journal) remain, so OCR can come back.
  - **Extras in popups:** two soft-grey buttons sit side by side after the size field (`.form-extra-btn` in `globals.css`: a translucent grey tint, deliberately not bright), each opening a popup, with a one-line summary of what's set.
    - **SL, targets & fees** opens `_components/FormPopup.tsx` with Stop loss, targets, planned R:R and Swap / Commission. The fields stay bound to the form's state, so Done just closes the popup.
    - **Screenshots** opens `ScreenshotLinksModal`.
- **"Did you follow your plan?"** is a required Yes / No row just above the trade form's submit button, styled like the Long / Short toggle (user decision).
  - **Form:** the trade can't be saved without an answer ("Plan followed" joins the missing-fields message). Old trades with `followedPlan: null` must be answered when edited.
  - **API:** `POST /api/trades` rejects a missing or non-boolean `followedPlan` with a 400. `PATCH` keeps it when absent and only validates the type when sent, so the form, not the API, forces the answer on edits.
  - **Journal:** a **Plan followed** column with "✓ Yes" / "✗ No" pills in the action-token colors, or "—" when unanswered.
  - **Performance:** a **Plan Followed** card (`planAdherence` in `trade-utils.ts`) shows followed ÷ *answered* closed trades as a %. Unanswered trades are counted separately in the sub-line. The color is green at 50% or more and red below. It replaced the Total Trades card (user decision), and the trade count moved into the P&L card's sub-line.
- **Trade screenshots:** optional **pre-trade** and **post-trade** chart links, set from the form's **Screenshots** button, which opens `_components/ScreenshotLinksModal.tsx`. Either or both can be skipped.
  - **TradingView only** (user decision): `parseTradingViewSnapshot` (shared) accepts `tradingview.com/x/<id>` and normalizes it to `https://www.tradingview.com/x/<id>/`. The API's `normalizeScreenshotLinks` rejects anything else with a 400; on PATCH, an absent field keeps the stored link and `null` clears it.
  - **Thumbnails:** `_components/TradeScreenshots.tsx` shows labeled "Pre-trade" / "Post-trade" thumbnails in the Journal expanded row and the calendar day view; clicking one opens the snapshot on TradingView. There's deliberately no separate Journal column for them (user decision: the thumbnails are enough). Thumbnails use `https://s3.tradingview.com/snapshots/<first char lowercased>/<id>.png`. That's an undocumented TradingView path, so a failed image falls back to an "Open on TradingView ↗" link. Only links are stored, never images; TradingView documents no expiry for snapshot links.
- **P&L sizing** (`getContractSize(symbol, assetClass?)` in `packages/shared`, used by both the API's `computePnl` and the web form's live preview):
  - futures roots in `FUTURES_CONTRACTS` (e.g. `MES` → $5/point) use their point value, with lot size = contracts;
  - slashed forex pairs = 100,000, with `XAU/USD`/`XAG/USD` overrides;
  - everything else = 1.
  - The account's class settles root/ticker collisions (`ES` Eversource, `CL` Colgate, `NG`, `HG`, `PL`): stocks and crypto always size at 1. `toYahooTicker` and `GET /api/candles?assetClass=` use it too, so `ES` in a stocks account charts Eversource. The review page sends the class only when the trade fits it.
  - The trade form shows a "… futures · $X per point" hint for futures accounts.
- **Numeric fields are strings**: Postgres `numeric` columns come back from `postgres-js`/drizzle as strings, not numbers, to avoid float precision loss. `packages/shared`'s `Trade`/`TradingAccount` types reflect this (`entryPrice: string`, etc.); API route handlers `Number(...)` them before doing arithmetic and `String(...)` them before inserting.
- **tsconfig chain**: `packages/shared/tsconfig.base.json` is the base (ES2022, strict) that `apps/web/tsconfig.json`, `packages/shared/tsconfig.json`, `apps/api/tsconfig.json`, and `packages/db/tsconfig.json` all extend; `apps/web` additionally adds the `@/*` → `./src/*` path alias.
- **Web app structure**: App Router under `apps/web/src/app/`. `app/layout.tsx` wraps everything in `Providers` (`app/providers.tsx`, a client component holding the React Query `QueryClient` — required since `@tanstack/react-query` needs a client-side provider even though the root layout itself is a server component). `/dashboard` has its own `layout.tsx` (sidebar nav + `QuoteBar`) wrapping `/dashboard`, `/dashboard/journal`, `/dashboard/news`, `/dashboard/performance`, `/dashboard/ai`. Public pages (`/`, `/login`, `/register`) use `app/layout.tsx` directly with no shared chrome. Data-fetching code lives outside `app/`, in `apps/web/src/lib/` (`api.ts` fetch client, `hooks.ts` React Query hooks, `trade-utils.ts` derived-data helpers), not colocated with pages.
- **Styling**: no component library — pages are large single files (400-900+ lines) using Tailwind utility classes mixed with inline `style={{ ... }}` for hex colors pulled from [design-system/colors.md](design-system/colors.md) (e.g. background `#05090f`, primary green `#7bc13b`, loss red `#e05252`). When adding UI, match this existing pattern rather than introducing a new styling approach or component abstraction. The tinted View on chart / Edit / Delete row buttons use the `--color-action-{chart,edit,delete}` tokens (plus `-bg`/`-border` variants) from `globals.css`. Light mode overrides them with deeper, AA-contrast text, because the neon dark-mode colors are unreadable on pale backgrounds. Use those tokens for new tinted action buttons.
- **Charts**: `recharts` is the charting library used on `apps/web` (performance page etc.).

## UI/UX Pro Max skill

`.claude/skills/ui-ux-pro-max/` is a third-party Claude Code skill (from [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill), MIT licensed) providing a searchable local database of UI styles, color palettes, typography pairings, and UX guidelines, plus per-stack (Next.js/Tailwind, etc.) recommendations. It activates automatically for UI/design work — see `.claude/skills/ui-ux-pro-max/SKILL.md` for usage.

Only this one skill from the upstream repo was installed (it bundles 6 others — banner-design, brand, design-system, design, slides, ui-styling — that weren't relevant here and weren't pulled in). It was installed by copying `.claude/skills/ui-ux-pro-max/` directly from the upstream repo rather than via its own `ui-ux-pro-max-cli` npm installer, to avoid running an unreviewed third-party install script.

Its `scripts/search.py` requires `python` on `PATH` (installed via winget, `Python.Python.3.13`).

## MCP servers

- **`21st`** — HTTP MCP server at `https://21st.dev/api/mcp`, added via `claude mcp add --transport http 21st https://21st.dev/api/mcp --header "x-api-key: ..."`. Registered at **local scope** (stored per-project in the user-level `~/.claude.json`, not in a repo-committed `.mcp.json`), specifically so the API key never lands in git history. Anyone else working on this repo needs to add their own `21st` server the same way — it isn't shared via the repo.
