# Household Replacement Tracker — Architecture Reference

> A self-hosted, local-first web app for tracking when household items (filters,
> batteries, oil, etc.) need replacement. This document is a durable reference for
> future work on the codebase.

## 1. Tech Stack

| Layer      | Technology |
|------------|------------|
| Runtime    | Node.js 22 (Alpine in Docker) |
| Backend    | Express 4 |
| Database   | SQLite via **sql.js** (in-memory, persisted to file) |
| Auth       | OIDC SSO via authentik — vendored `lib/express-sso.js` middleware (openid-client v5) |
| Realtime   | `ws` WebSocket server |
| Scheduling | `node-cron` (v4) |
| Cloud backup | `dropbox` SDK |
| Frontend   | Vanilla HTML/CSS/JS (no framework) |
| Notifications | Telegram Bot API |
| TLS        | Node `https`, self-signed or Let's Encrypt |
| Deployment | Docker (multi-stage) + docker-compose |

**Dependencies** (`package.json`): `dropbox`, `express`, `node-cron`,
`openid-client` (PINNED v5 — v6+ breaks the middleware), `sql.js`, `uuid`, `ws`.
(`bcrypt` removed 2026-12-23 with the legacy login.)

**Scripts:**
- `npm start` → `node server/index.js`
- `npm run dev` → `node --watch server/index.js`

## 2. Directory Structure

```
HouseholdReplacementTracker/
├── lib/                     # Vendored libraries (never edited locally)
│   └── express-sso.js       # OIDC SSO middleware (bsk-sso-middleware v1.1.0)
├── server/                  # Backend (CommonJS)
│   ├── index.js             # Express app, routes, WebSocket, cron, TLS, startup
│   ├── database.js          # sql.js layer: schema, CRUD, date/usage logic
│   ├── telegram.js          # Telegram bot + daily due-item notifications
│   └── backup.js            # Dropbox backup/restore + retention cleanup
├── public/                  # Frontend (static, served by Express)
│   ├── index.html           # Single-page app markup
│   ├── css/                 # Styles
│   └── js/app.js            # All frontend logic
├── data/                    # SQLite DB (hrt.db) + backups/ (Docker volume)
├── certs/                   # TLS certs + Let's Encrypt scripts
│   ├── cert.pem / key.pem   # Active certs
│   ├── generate-cert.sh     # Self-signed cert generator
│   └── setup-letsencrypt.sh # Let's Encrypt setup
├── Dockerfile               # Multi-stage build, non-root user, healthcheck
├── docker-compose.yml       # Main service, port-mapped (host 13000 → container 3000)
├── .env.example             # Config template
├── .dockerignore
├── .gitignore
└── package.json
```

## 3. Data Model (SQLite)

Database file: `data/hrt.db`. Loaded into memory via sql.js, saved back to disk
on every mutation **and** every 30 seconds. WAL mode + foreign keys enabled.

### `items` (main entity)
| Column | Type | Notes |
|--------|------|-------|
| `id` | TEXT PK | UUID v4 |
| `name` | TEXT NOT NULL | |
| `category` | TEXT | |
| `description` | TEXT | |
| `time_interval_type` | TEXT | `days` / `weeks` / `months` / `years` (default `months`) |
| `time_interval_value` | INTEGER | default 6 |
| `last_replaced_date` | TEXT | `YYYY-MM-DD` |
| `next_due_date` | TEXT | `YYYY-MM-DD` |
| `is_overdue` | INTEGER | 0/1 (recomputed on read) |
| `days_until_due` | INTEGER | recomputed on read |
| `usage_enabled` | INTEGER | 0/1 — enables counter-based tracking |
| `usage_interval_value` | INTEGER | threshold that triggers due |
| `usage_unit` | TEXT | e.g. `units`, `km`, `miles` |
| `current_usage_count` | REAL | |
| `last_reset_date` | TEXT | |
| `usage_percentage` | REAL | 0–100 (recomputed on read) |
| `part_number` | TEXT | |
| `manufacturer` | TEXT | |
| `specifications` | TEXT | |
| `reorder_url` | TEXT | |
| `notes` | TEXT | |
| `created_at` / `updated_at` | TEXT | `datetime('now')` |

Indexes: `idx_items_category`, `idx_items_next_due`, `idx_history_item_id`.

### `replacement_history`
| Column | Type | Notes |
|--------|------|-------|
| `id` | TEXT PK | UUID v4 |
| `item_id` | TEXT FK | → `items(id)` ON DELETE CASCADE |
| `replaced_date` | TEXT | `YYYY-MM-DD` |
| `notes` | TEXT | |
| `replaced_by` | TEXT | |
| `created_at` | TEXT | |

### `settings` (key/value)
| Column | Type |
|--------|------|
| `key` | TEXT PK |
| `value` | TEXT |

Default settings seeded on first run: `app_name`, `default_time_interval_value`
(6), `default_time_interval_type` (months), `warning_days_before` (7).

## 4. Core Business Logic (in `database.js`)

- **Dual-interval tracking** — every item can be tracked by *time* (interval
  type/value) and/or *usage* (counter threshold).
- **`calculateNextDueDate(lastReplaced, value, type)`** — adds the interval to a
  date (days/weeks/months/years) → `YYYY-MM-DD`.
- **`calculateDaysUntilDue(nextDueDate)`** — computes days from "today" to the due
  date. **Timezone-aware**: uses `NOTIFICATION_TIMEZONE` env (default
  `Europe/Bucharest`) to derive "today".
- **`calculateUsagePercentage(count, threshold)`** — `min(100, count/threshold*100)`.
- **`recordReplacement(itemId, replacedBy)`** — "One-Tap Reset": logs history,
  sets `last_replaced_date` = today, recomputes `next_due_date`, and (if usage
  enabled) resets the usage counter to 0.
- **`incrementUsage(itemId, amount)`** — adds to the counter; if the threshold is
  reached/exceeded, it auto-resets (wraps around) and logs an auto-reset history
  entry.
- **Read-time freshness** — `getAllItems()` / `getItemById()` recompute
  `days_until_due`, `is_overdue`, and `usage_percentage` on every load so status
  is always current.

## 5. Authentication (`lib/express-sso.js` — SSO-only)

- **SSO-only** since 2026-12-23: auth is delegated to **authentik** (OIDC
  authorization-code flow, PKCE S256 + one-time state + nonce). The legacy
  `server/auth.js` (bcrypt admin/password, Bearer sessions) was **removed**.
- Middleware vendored from `bsk-sso-middleware` (repo) — **never edit the copy**;
  re-sync per the middleware README's sync rule.
- **Env**: `OIDC_ISSUER_URL` (per-app discovery URL
  `https://auth.bsk-software.ro/application/o/hrt`), `OIDC_CLIENT_ID`,
  `OIDC_CLIENT_SECRET`. Missing = fail-soft: server runs, SSO routes 503.
- **Sessions**: opaque tokens (32 random bytes, hex) in an in-memory `Map`;
  **7-day absolute TTL** (user decision; no sliding); lost on restart.
- **Token transport**: `X-HRT-Token` header for API calls; `?token=` query for
  WebSocket; frontend stores it as `hrt_auth_token` in localStorage.
- **Routes** (mounted at `/api/auth`): `GET /login`, `GET /callback`,
  `GET /status` (public); `GET /session`, `POST /logout` (protected).
- **Middleware**: `sso.authenticate` on every protected route (401
  `{error, loginUrl}` when invalid); WS uses `sso.getSession(token)`.
- **Redirect-URI allowlist** (strict, derived via `trust proxy` headers —
  `app.set('trust proxy', 1)` is required behind NPM):
  `https://hrt.bsk-software.ro`, `http://192.168.66.51:13000`,
  `http://localhost:3000` (dev) — each with `/api/auth/callback`.
- **Full SSO logout**: frontend navigates to `logoutUrl` (IdP end-session) from
  `/api/auth/status` after `POST /logout`; requires the authentik provider's
  Invalidation flow = `default-invalidation-flow`.

## 6. API Endpoints

All responses use the shape `{ success: boolean, data?: any, error?: string }`.

### Public
| Method | Path | Purpose |
|--------|------|---------|
| GET  | `/api/auth/login` | Start OIDC flow (302 to authentik) |
| GET  | `/api/auth/callback` | OIDC redirect target (middleware) |
| GET  | `/api/auth/status` | `{authRequired, sso, configured, loginUrl, logoutUrl}` |
| GET  | `/api/health` | Status, client count, uptime, `ssoConfigured` |
| GET  | `/api/version` | Build timestamp |
| GET  | `/api/telegram/status` | Telegram config status |

### Protected (`sso.authenticate`, `X-HRT-Token` header)
| Method | Path | Purpose |
|--------|------|---------|
| GET    | `/api/items` | List all items |
| GET    | `/api/items/:id` | Get one item |
| POST   | `/api/items` | Create item |
| PUT    | `/api/items/:id` | Update item |
| DELETE | `/api/items/:id` | Delete item (+ history) |
| POST   | `/api/items/:id/replace` | Record replacement (one-tap reset) |
| POST   | `/api/items/:id/usage` | Increment usage `{amount}` |
| GET    | `/api/items/:id/history` | Replacement history |
| GET    | `/api/settings` | All settings |
| PUT    | `/api/settings/:key` | Update one setting `{value}` |
| POST   | `/api/telegram/configure` | `{bot_token, chat_id}` |
| POST   | `/api/telegram/disable` | Disable notifications |
| POST   | `/api/telegram/test` | Test bot connection |
| GET    | `/api/telegram/due-items` | Due-items report |
| POST   | `/api/telegram/notify` | Manually trigger daily notification |
| GET    | `/api/backup/status` | Backup status |
| POST   | `/api/backup/run` | Trigger manual backup |
| GET    | `/api/backup/list` | List backups |

### SPA shell + 404 catch-all
The SPA has no client-side routing, so only `GET /` serves `public/index.html`
(no-cache headers). Every other unmatched path — API or not — gets a
`404 {success:false, error}` JSON response (unknown `/api/*` keeps the
"API endpoint not found" message). Unknown paths intentionally do NOT get
200 + index.html: that previously handed signature-path fuzzers a 2xx on
attack-signature probes (see homelab runbook, 2026-12-16 incident).

## 7. WebSocket (realtime sync)

- Server: `ws` attached to the HTTP(S) server.
- Connect: `ws://host?token=<session-token>` (or `wss` when TLS active).
  Unauthenticated → close code **4401** (valid RFC-6455 application code —
  never use invalid codes like 401; `ws.close()` with one throws).
- On connect, server pushes `{type:'state_update', payload:{items}}`.
- Client → server: `ping` → `pong`.
- Server → clients (broadcast, excluding sender where relevant):
  - `item_created`, `item_updated`, `item_deleted`
  - `replacement_recorded`, `usage_incremented`
  - `client_disconnected`
- Clients tracked in a `Map` keyed by `${username}-${timestamp}` (username
  from the SSO session).

## 8. Scheduling (node-cron v4)

Timezone: `NOTIFICATION_TIMEZONE` env (default `Europe/Bucharest`).

| Schedule | Default | Action |
|----------|---------|--------|
| Daily notification | `0 8 * * *` (8:00 AM) | `telegram.sendDailyNotification()` |
| Backup | `BACKUP_SCHEDULE` env (default `0 2 * * *`, 2:00 AM) | `backup.performBackup()` |

## 9. TLS / HTTPS

Controlled by `TLS_MODE` env (`auto` default, or `off`).
- `off` → plain HTTP.
- `auto` + existing `certs/cert.pem` & `certs/key.pem` → HTTPS with those certs.
- `auto` + no certs → **self-signed cert auto-generated at startup** via
  `openssl` (CN from `TLS_CN` env or first LAN IPv4; 10-year validity, with SAN).
- Cert paths overridable via `TLS_CERT` / `TLS_KEY`.
- Let's Encrypt: `certs/setup-letsencrypt.sh`.
- In the standard deployment `TLS_MODE=off` and TLS is terminated by an
  external reverse proxy (e.g. nginx) instead.

## 10. Backup & Restore (`backup.js`)

- **Dropbox** cloud backup using app-key/secret + long-lived refresh token
  (lazy token refresh inside `performBackup()` / `restoreLatestBackup()`).
- Local backups written to `data/backups/`.
- **Retention**: `BACKUP_RETENTION_DAYS` (default 30) — old backups pruned.
- **Restore on boot**: if `RESTORE_LATEST_BACKUP=true`, the latest Dropbox backup
  is restored **before** DB init. A **safety backup** (`hrt_pre_restore_*.sqlite`)
  is taken first; if DB init fails after restore, it rolls back to the safety
  backup and retries.
- Config: `BACKUP_ENABLED`, `BACKUP_DROPBOX_REFRESH_TOKEN`,
  `BACKUP_DROPBOX_APP_KEY`, `BACKUP_DROPBOX_APP_SECRET`, `BACKUP_DROPBOX_FOLDER`
  (default `/Backup`), `BACKUP_RETENTION_DAYS`, `BACKUP_SCHEDULE`.

## 11. Startup Sequence (`startServer()` in `index.js`)

1. If `RESTORE_LATEST_BACKUP=true` → `backup.restoreLatestBackup()` (with safety
   backup + rollback on failure).
2. `db.initDatabase()` — load/create SQLite, create tables, seed settings, save.
3. `telegram.initTelegram()`.
4. Start HTTP/HTTPS server on `PORT` (default 3000), bound to `0.0.0.0`.
5. Start 30s periodic DB save.
6. Start cron jobs (daily notification + backup).

**Graceful shutdown** on `SIGINT`/`SIGTERM`: save DB, close WebSockets, close server.

## 12. Configuration (env vars)

| Var | Default | Purpose |
|-----|---------|---------|
| `OIDC_ISSUER_URL` | _(empty)_ | Per-app authentik discovery URL (REQUIRED — fail-soft 503 without it) |
| `OIDC_CLIENT_ID` | _(empty)_ | authentik "HRT" provider client ID |
| `OIDC_CLIENT_SECRET` | _(empty)_ | authentik "HRT" provider client secret |
| `PORT` | `3000` | Listen port |
| `TLS_MODE` | `auto` | `auto` / `off` |
| `TLS_CERT` / `TLS_KEY` | `certs/cert.pem` / `certs/key.pem` | Cert paths |
| `TLS_CN` | first LAN IP | Self-signed cert CN |
| `NOTIFICATION_TIMEZONE` | `Europe/Bucharest` | Cron + due-date timezone |
| `BACKUP_ENABLED` | `true` | Enable backups |
| `BACKUP_DROPBOX_REFRESH_TOKEN` | — | Dropbox refresh token |
| `BACKUP_DROPBOX_APP_KEY` | — | Dropbox app key |
| `BACKUP_DROPBOX_APP_SECRET` | — | Dropbox app secret |
| `BACKUP_DROPBOX_FOLDER` | `/Backup` | Dropbox folder |
| `BACKUP_RETENTION_DAYS` | `30` | Retention |
| `BACKUP_SCHEDULE` | `0 2 * * *` | Backup cron |
| `RESTORE_LATEST_BACKUP` | `false` | One-shot restore on boot |
| `CORS_ORIGINS` | _(empty)_ | Comma-separated extra origins allowed cross-origin; empty = no CORS headers |

## 13. Deployment

- **Dockerfile**: multi-stage, `node:22-alpine`, runs as non-root `appuser`,
  includes a healthcheck.
- **docker-compose.yml**: main service on a bridge network with port mapping
  `${HRT_HOST_PORT:-13000}:3000`; TLS terminated externally (nginx); data
  persisted in the external `hrt-data` volume.
- **CORS**: no CORS headers by default (the SPA is served same-origin); set
  `CORS_ORIGINS` to allow specific external origins.
- **Caching**: all `.js`/`.css`/`.html` served with `no-cache, no-store,
  must-revalidate` to avoid stale assets after updates.
- **Security headers** (set in `server/index.js` on every response):
  strict CSP (no `unsafe-inline`; `connect-src` scoped to the request's
  `Host` for `ws:`/`wss:`), `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`.

## 14. Frontend (`public/`)

- Single-page app in `index.html` + `js/app.js` + `css/`.
- Two views: **List** (search/filter, status badges) and **Calendar** (month grid
  with due-date events + day popups).
- Status derived from `days_until_due`: overdue / due-today / due-soon / ok.
- Uses the REST API (`X-HRT-Token` header) and the WebSocket for live updates.
- Modals for item create/edit, replacement logging, usage increment, settings,
  Telegram config, and backup management.

## 15. Key Gotchas / Notes

- **sql.js is in-memory** — all writes go through `saveDatabase()`; the 30s
  interval + per-mutation saves keep the file in sync. Don't assume direct file
  access reflects unsaved state.
- **Sessions are in-memory** — a server restart logs everyone out.
- **`days_until_due` / `is_overdue` / `usage_percentage` are computed on read**,
  not stored as source of truth.
- **Timezone matters** — due-date math uses `NOTIFICATION_TIMEZONE`
  (default `Europe/Bucharest`), not the host's local time.
- **`RESTORE_LATEST_BACKUP` is one-shot** — set it, let it restore, then set it
  back to `false` (it runs on every boot while true).
- **`BUILD_TIMESTAMP`** is hardcoded at the top of `server/index.js` (bump it on
  releases to verify deployed builds).