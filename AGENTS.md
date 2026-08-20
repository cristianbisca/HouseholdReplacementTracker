# Agent Guide — Household Replacement Tracker

Guidance for AI agents working in this repo. Full reference: `ARCHITECTURE.md`.

## What This Is

Self-hosted, local-first web app for tracking household item replacements
(filters, batteries, oil). Dual-interval tracking (time-based + usage counter),
WebSocket real-time sync across devices on the LAN, Telegram reminders,
Dropbox backup. Single admin user, bearer-token auth.

## Tech Stack & Conventions

- Node.js 18, **CommonJS** (`require`/`module.exports`) — do NOT introduce ESM or TypeScript.
- Backend: Express 4 in `server/`. No framework, no build step, no test suite.
- DB: SQLite via **sql.js** (in-memory, persisted to `data/hrt.db`).
- Frontend: vanilla HTML/CSS/JS in `public/` (IIFE pattern in `public/js/app.js`) — no framework, no bundler.
- Dependencies are fixed: `bcrypt`, `dropbox`, `express`, `node-cron`, `sql.js`, `uuid`, `ws`. Do not add new dependencies without explicit approval.

## Commands

```bash
npm start        # run (node server/index.js), port 3000
npm run dev      # run with --watch for auto-restart
npm install      # install deps
```

There is no lint, typecheck, or test command. Verify changes by running
`npm start` and exercising endpoints (login at `/api/auth/login` first;
default creds `admin`/`admin`, overridable via `ADMIN_USER`/`ADMIN_PASS`).
Curl against `http://localhost:3000`; note `TLS_MODE` defaults to `auto`
(HTTP still works via generated self-signed cert).

## Code Map

| File | Responsibility |
|------|----------------|
| `server/index.js` | Express app, all REST routes, WebSocket server, cron jobs, TLS setup, startup sequence. `BUILD_TIMESTAMP` hardcoded at top — **bump it on every release**. |
| `server/database.js` | sql.js layer: schema, all CRUD, date/usage calculations, `recordReplacement`, `incrementUsage`, `saveDatabase`. |
| `server/auth.js` | Bearer-token sessions (in-memory Map), bcrypt, `requireAuth` / `optionalAuth` middleware. |
| `server/telegram.js` | Telegram bot, daily due-item notifications with dedupe. |
| `server/backup.js` | Dropbox backup/restore, retention cleanup, boot-restore with rollback. |
| `public/index.html` + `public/js/app.js` + `public/css/styles.css` | Entire SPA: list + calendar views, modals, REST + WS client. |

## Rules That Matter

### Database
- sql.js is **in-memory**: every mutation must go through `saveDatabase()`.
  There are per-mutation saves plus a 30s interval — never assume direct file
  access reflects unsaved state, and never replace sql.js with better-sqlite3
  or native sqlite without explicit approval.
- `days_until_due`, `is_overdue`, `usage_percentage` are **computed on read**
  in `getAllItems()` / `getItemById()`, not stored as source of truth.
- Dates are `YYYY-MM-DD` text stored in the DB.

### Timezone
- All due-date math and cron scheduling use `NOTIFICATION_TIMEZONE`
  (default `Europe/Bucharest`), **not** host local time. Use the existing
  helpers in `database.js` for "today"/date arithmetic instead of
  `new Date()` comparisons against stored dates.

### API
- Every response is `{ success: boolean, data?: any, error?: string }`.
- Protected routes use `auth.requireAuth`; public: login/health/version/
  telegram-status. Client sends `Authorization: Bearer <token>`.
- New item-mutating routes should broadcast the matching WebSocket event
  (`item_created`, `item_updated`, `item_deleted`, `replacement_recorded`,
  `usage_incremented`) so other devices stay in sync.

### Frontend
- Keep it framework-free. All frontend logic lives in `public/js/app.js`;
  static assets are served with no-cache headers, so no build/rebuild steps.
- CSP is strict (no `unsafe-inline`): never add inline event handlers
  (`onclick=`) or inline `style=` attributes to markup. Use
  `data-action` attributes + the delegated click handler in `app.js`
  (`handleDataActionClick`), and CSSOM (`el.style.x = ...`) for dynamic
  styles. Initial-hidden elements use the `.hidden` class (no `!important`,
  it must stay overridable by CSSOM and at the end of `styles.css`).
- State arrives two ways: REST (initial + actions) and WebSocket `state_update`
  (full item list on connect) + event broadcasts. New UI mutations should go
  through the same REST endpoints and let WS events drive other tabs.

### Auth / Sessions
- Sessions are an in-memory `Map` — server restart logs everyone out.
  Don't "fix" this by persisting tokens without explicit approval.

### Config
- All configuration is via environment variables (see `.env.example` and
  ARCHITECTURE.md §12). No config files, no process.env defaults that
  silently differ from the documented ones.
- `RESTORE_LATEST_BACKUP=true` is **one-shot** behavior (runs on every boot
  while true); document that.

### Releases
- Bump `BUILD_TIMESTAMP` at the top of `server/index.js` when changing
  behavior that gets deployed, so `/api/version` distinguishes builds.

## Gotchas (don't step in these)

- Restore-on-boot takes a `hrt_pre_restore_*.sqlite` safety backup and rolls
  back if DB init fails after restore — preserve that behavior when touching
  `backup.js` / startup sequence in `server/index.js` (`startServer()`).
- Cron: daily notification `0 8 * * *`, backup per `BACKUP_SCHEDULE`
  (default `0 2 * * *`).
- Static/CORS: no CORS headers by default (same-origin SPA); `CORS_ORIGINS`
  (comma-separated) opts specific external origins in.
- Graceful shutdown (SIGINT/SIGTERM) saves the DB and closes WebSockets —
  keep it working.
