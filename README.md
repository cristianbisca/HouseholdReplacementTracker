# 🏠 Household Replacement Tracker

A **local-first**, self-hosted web application for tracking household item replacements with dual-interval monitoring (time-based and usage/counter-based), real-time multi-device synchronization, Telegram notifications, and calendar view over your local network.

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Installation](#installation)
- [Usage](#usage)
- [Authentication](#authentication)
- [Telegram Notifications](#telegram-notifications)
- [Calendar View](#calendar-view)
- [API Reference](#api-reference)
- [WebSocket Events](#websocket-events)
- [Database Schema](#database-schema)
- [Configuration](#configuration)
- [Development](#development)
- [Deployment](#deployment)
- [License](#license)

---

## Features

### Dual-Interval Tracking
- **Time-Based Tracking**: Schedule replacements by days, weeks, months, or years. The app calculates the next due date and shows overdue warnings.
- **Usage/Counter-Based Tracking**: Track items by usage count (e.g., coffee machine shots, printer pages, HVAC filter cycles). Auto-resets when the threshold is reached.

### One-Tap Replacement Recording
- Record a replacement with a single tap. Automatically resets counters, updates dates, and logs the event to history.

### Real-Time Multi-Device Sync
- WebSocket-based real-time synchronization across all devices connected to the same local network.
- All clients see instant updates when any device creates, modifies, or deletes items.

### Multi-User Household Support
- Add multiple household members and track who performed each replacement.
- User selection is persisted per browser via `localStorage`.

### Replacement History
- Complete audit trail of all replacements with dates, notes, and the person who performed them.

### Part & Order Information
- Store part numbers, manufacturer details, specifications, and direct reorder links for quick reordering.

### Smart Filtering
- Filter items by: **All**, **Overdue**, **Due Soon** (within 7 days), or **Usage-Based**.

### Real-Time Search Filter
- Instantly filter items as you type. Searches across item name, category, description, part number, and manufacturer.

### Calendar View
- Visual calendar display showing all items by their next due date.
- Month navigation with previous/next buttons.
- Color-coded events: overdue (red), due today (orange), upcoming (green).
- Click any day to see a popup of items due on that date.
- Toggle between list and calendar views.

### Telegram Notifications
- Automated reminders sent via Telegram at **T-7 days**, **T-2 days**, and **T-day** (due date) before each item is due.
- Configurable bot token and chat ID through the web UI or API.
- Test connection button to verify setup.
- Deduplication ensures each reminder is sent only once per due date.

### Mobile-First Responsive Design
- Fully responsive UI that works on phones, tablets, and desktops.

### Authentication
- Single sign-on (SSO) via **authentik** (OIDC) — password + TOTP MFA handled by the IdP.
- No local credentials: the legacy admin/password login was removed 2026-12-23.
- 7-day app sessions (absolute); sign-out ends the SSO session too (full logout).
- All API routes protected (except health, version, and auth endpoints).

### Local-First & Private
- All data is stored locally in an SQLite database — no cloud dependencies, no accounts required.
- Runs entirely on your local network.

---

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                   Client Browsers                    │
│  (Phone / Tablet / Desktop on local network)         │
│                                                      │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐          │
│  │  Device 1│  │  Device 2│  │  Device 3│  ...     │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘          │
│       │              │             │                 │
│       └──────────────┼─────────────┘                │
│                      │                               │
│         ┌────────────▼────────────┐                  │
│         │   HTTP + WebSocket      │                  │
│         │   (REST API + Real-time)│                  │
│         └────────────┬────────────┘                  │
│                      │                               │
│         ┌────────────▼────────────┐                  │
│         │    Express.js Server    │                  │
│         │    (server/index.js)    │                  │
│         └────────────┬────────────┘                  │
│                      │                               │
│         ┌────────────▼────────────┐                  │
│         │   SQLite Database       │                  │
│         │   (sql.js / data/hrt.db)│                  │
│         └─────────────────────────┘                  │
│                                                       │
│  Telegram Bot ──────────► Telegram API                │
│  (server/telegram.js)    (notifications)              │
└─────────────────────────────────────────────────────┘
```

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Backend** | Node.js with Express.js |
| **Database** | SQLite via sql.js (JavaScript SQLite) |
| **Real-Time** | WebSocket via `ws` library |
| **Scheduling** | `node-cron` for daily notification jobs |
| **Authentication** | OIDC SSO via authentik (`openid-client` v5 + vendored `express-sso` middleware) |
| **Frontend** | Vanilla JavaScript (no framework) |
| **Styling** | Pure CSS with CSS Custom Properties |
| **UUID Generation** | `uuid` v1 library |

---

## Project Structure

```
HouseholdReplacementTracker/
├── package.json              # Project metadata and dependencies
├── package-lock.json         # Dependency lock file
├── README.md                 # This documentation
├── Dockerfile                # Production-ready Docker image
├── docker-compose.yml        # Docker Compose configuration
├── .dockerignore             # Docker build exclusions
├── .gitignore                # Git exclusions
├── data/
│   └── hrt.db               # SQLite database (auto-created, .gitignore recommended)
├── public/
│   ├── index.html           # Single-page application HTML
│   ├── css/
│   │   └── styles.css       # All application styles (mobile-first responsive)
│   └── js/
│       └── app.js           # Frontend application logic (IIFE pattern)
├── lib/
│   └── express-sso.js       # Vendored OIDC SSO middleware (bsk-sso-middleware v1.1.0)
└── server/
    ├── index.js             # Express server, REST API routes, WebSocket handler
    ├── database.js          # Database initialization, CRUD operations, query helpers
    └── telegram.js          # Telegram bot integration (notifications, reminders)
```

---

## Prerequisites

- **Node.js** >= 16.x (LTS recommended)
- **npm** >= 8.x (bundled with Node.js)

---

## Installation

### 1. Clone the Repository

```bash
git clone https://github.com/cristianbisca/HouseholdReplacementTracker.git
cd HouseholdReplacementTracker
```

### 2. Install Dependencies

```bash
npm install
```

This installs the following dependencies:
- `express` — Web framework for routing and static file serving
- `sql.js` — SQLite compiled to JavaScript/WebAssembly
- `ws` — WebSocket library for real-time communication
- `uuid` — UUID v1 generator for unique record IDs
- `openid-client` — OIDC client for SSO (PINNED to v5 — v6+ breaks the vendored middleware)
- `node-cron` — Scheduled task execution (daily Telegram notifications)

### 3. Configure Environment Variables

HRT is **SSO-only** (authentik). Set the OIDC client via environment variables
(see `.env.example` for the full list and the authentik app-registration steps):

```bash
export OIDC_ISSUER_URL=https://auth.bsk-software.ro/application/o/hrt
export OIDC_CLIENT_ID=...
export OIDC_CLIENT_SECRET=...
```

Or create a `.env` file (recommended for Docker deployment — see [Deployment](#deployment)).
Missing values = fail-soft: the server runs, but all logins answer 503.

### 4. Start the Server

```bash
npm start
```

The server will start on port **3000** (or the `$PORT` environment variable) and bind to all network interfaces (`0.0.0.0`).

```
========================================
 Household Replacement Tracker Server
========================================
 BUILD TIMESTAMP: 2026-07-29T18:18:00Z
 Server started at: 2026-07-30T...
 Listening on port 3000
========================================

Network: http://192.168.1.x:3000
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

### 5. Access the Application

- **Locally**: Open `http://localhost:3000` in your browser
- **On the network**: Open `http://<server-ip>:3000` from any device on the same local network
- **Login** via **Sign in with BSK** — the authentik flow (password + TOTP)

---

## Usage

### Adding an Item

1. Click the **+** button in the header
2. Fill in the item details:
   - **Basic Info**: Name (required), Category, Description
   - **Time-Based Tracking**: Replace interval (e.g., every 6 months), last replaced date
   - **Usage-Based Tracking**: Enable counter tracking with a reset threshold and unit
   - **Part & Order Info**: Part number, manufacturer, specs, reorder URL
   - **Notes**: Installation tips or special instructions
3. Click **Save Item**

### Recording a Replacement

1. On any item card, click **✓ Replaced Today**
2. Confirm the replacement (optionally add notes)
3. The app automatically:
   - Updates the last replaced date to today
   - Recalculates the next due date based on the interval
   - Resets the usage counter if enabled
   - Logs the event in replacement history

### Adding Usage Count

For items with usage-based tracking:
1. Click **+ Add Usage** on the item card or detail view
2. Enter the amount to add
3. The counter increments; auto-resets when reaching the threshold

### Filtering Items

Use the filter tabs to view:
- **All Items**: Every tracked item
- **Overdue**: Items past their due date
- **Due Soon**: Items due within 7 days
- **Usage-Based**: Items with counter tracking enabled

### Searching Items

Type in the search bar to instantly filter items by name, category, description, part number, or manufacturer. Results update in real-time as you type.

### Calendar View

Click the calendar icon in the header to switch from list view to calendar view:
- Items are displayed on their next due date
- Use **←** and **→** buttons to navigate between months
- Color-coded indicators show item status (overdue/due today/upcoming)
- Click any day to see a popup of items due on that date

### Managing Household Members

1. Click **+ Add** next to the "Tracking as:" selector
2. Enter a name for the household member
3. Select yourself from the dropdown before recording replacements

---

## Authentication

The application is **SSO-only**: authentication is delegated to **authentik**
(OIDC authorization-code flow with PKCE) via the vendored `lib/express-sso.js`
middleware (from the `bsk-sso-middleware` repo). The legacy admin/password
login (`server/auth.js`) was removed on 2026-12-23.

### How It Works

1. User clicks **Sign in with BSK** → redirected to authentik (password + TOTP MFA)
2. authentik redirects back to `/api/auth/callback` with an authorization code
3. The middleware exchanges the code and creates an opaque in-app session token
4. The browser lands on `/` with `#sso_token=<token>` — the frontend stores it in
   `localStorage` (`hrt_auth_token`) and strips the fragment
5. API calls carry the token in the `X-HRT-Token` header; WebSocket connections
   pass it as `?token=<token>`
6. Sessions expire after **7 days** (absolute); sessions are in-memory — a server
   restart logs everyone out

### Configuration

| Variable | Description |
|----------|-------------|
| `OIDC_ISSUER_URL` | Per-app authentik discovery URL: `https://auth.bsk-software.ro/application/o/hrt` (NOT the instance root) |
| `OIDC_CLIENT_ID` | Client ID of the authentik "HRT" OAuth2/OpenID Provider (Confidential) |
| `OIDC_CLIENT_SECRET` | Client secret — paste directly into the target (Portainer stack Env), never through chat |

Redirect URIs must be registered in the authentik app AND match the middleware
allowlist (strict): `https://hrt.bsk-software.ro/api/auth/callback`,
`http://192.168.66.51:13000/api/auth/callback`, `http://localhost:3000/api/auth/callback` (dev).

### Sign-Out

Logout destroys the app session (`POST /api/auth/logout`) and then navigates the
browser to the IdP end-session endpoint (`logoutUrl` from `/api/auth/status`) —
a **full SSO logout**: the next login in any app re-runs password + TOTP.
This requires the authentik provider's Invalidation flow = `default-invalidation-flow`
(see the middleware README).

### Session Management

- Sessions are stored in-memory and reset on server restart
- Logout invalidates the current session token server-side + ends the IdP session
- Multiple browsers/devices can each have their own active session

---

## Telegram Notifications

The application can send automated replacement reminders via Telegram.

### Setting Up a Telegram Bot

1. Open Telegram and search for **@BotFather**
2. Send `/newbot` and follow the prompts to create a bot
3. Copy the **Bot Token** provided by BotFather
4. Start a conversation with your new bot (send any message)
5. Find your **Chat ID**:
   - Search for **@myidbot** on Telegram
   - Send `/start` and it will reply with your Chat ID

### Configuring in the Application

#### Via Web UI

1. Click the **Telegram icon** in the header (or Settings → Telegram)
2. Enter your Bot Token and Chat ID
3. Click **Test Connection** to verify — you should receive a test message on Telegram
4. Click **Save** to enable notifications

#### Via API

```bash
curl -X POST http://localhost:3000/api/telegram/configure \
  -H "Content-Type: application/json" \
  -H "X-HRT-Token: YOUR_TOKEN" \
  -d '{
    "bot_token": "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    "chat_id": "123456789"
  }'
```

### Notification Schedule

Reminders are sent at **three intervals** before each item's due date:

| Reminder | Timing | Message Format |
|----------|--------|---------------|
| **T-7** | 7 days before due date | 🔵 "Due in 7 days" with item details |
| **T-2** | 2 days before due date | 🟡 "Due in 2 days" with item details |
| **T** | On the due date | 🔴 "DUE TODAY" with item details |

Each reminder is sent only once per due date (deduplication prevents duplicates).

### Daily Check

The server runs a cron job at **8:00 AM** (server time) that checks all items and sends any pending reminders. You can also manually trigger notifications via the API or web UI.

### Disabling Notifications

To disable Telegram notifications, use the **Disable** button in the Telegram settings panel, or call:

```bash
curl -X POST http://localhost:3000/api/telegram/disable \
  -H "X-HRT-Token: YOUR_TOKEN"
```

---

## Calendar View

The calendar view provides a visual overview of all upcoming replacements.

### Features

- **Month Navigation**: Browse forward and backward through months
- **Color-Coded Events**:
  - 🔴 Red — Overdue items
  - 🟠 Orange — Items due today
  - 🟢 Green — Upcoming items (not yet due)
- **Day Popup**: Click any day to see a detailed list of items due on that date
- **Smart Truncation**: Long item names are abbreviated for compact display
- **More Indicator**: Days with many events show a "+N more" indicator

### Toggle Between Views

Click the view toggle button in the header to switch between:
- 📋 **List View** — Traditional card-based layout
- 📅 **Calendar View** — Monthly calendar with due date visualization

---

## API Reference

All API endpoints (except auth, health, and version) return JSON in the format:

```json
{ "success": true, "data": { ... } }
// or
{ "success": false, "error": "Error message" }
```

Protected routes require the `X-HRT-Token: <session-token>` header.

### Authentication (SSO — provided by lib/express-sso.js)

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| `GET` | `/api/auth/login` | Start the OIDC login flow (redirects to authentik) | None |
| `GET` | `/api/auth/callback` | OIDC redirect target (handled by the middleware) | None |
| `GET` | `/api/auth/status` | SSO status + loginUrl/logoutUrl for the frontend | None |
| `GET` | `/api/auth/session` | Current session info (token validation) | Required |
| `POST` | `/api/auth/logout` | Invalidate current session | Required |

### Items

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/items` | Get all items |
| `GET` | `/api/items/:id` | Get a single item by ID |
| `POST` | `/api/items` | Create a new item |
| `PUT` | `/api/items/:id` | Update an existing item |
| `DELETE` | `/api/items/:id` | Delete an item and its history |

### Replacement & Usage

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/items/:id/replace` | Record a replacement (resets dates/counters) |
| `POST` | `/api/items/:id/usage` | Increment usage counter by amount |
| `GET` | `/api/items/:id/history` | Get replacement history for an item |

### Telegram

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/telegram/status` | Get Telegram configuration status | None* |
| `POST` | `/api/telegram/configure` | Configure bot token and chat ID |
| `POST` | `/api/telegram/disable` | Disable Telegram notifications |
| `POST` | `/api/telegram/test` | Send a test message to verify setup |
| `GET` | `/api/telegram/due-items` | Get items due/upcoming (for notification preview) |
| `POST` | `/api/telegram/notify` | Manually trigger daily notification check |

*\*Telegram status endpoint does not require authentication.*

### Settings & Health

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| `GET` | `/api/settings` | Get all application settings | Required |
| `PUT` | `/api/settings/:key` | Update a setting value | Required |
| `GET` | `/api/health` | Health check (status, client count, uptime) | None |
| `GET` | `/api/version` | Build timestamp | None |

### Example: Login

There is no API login — authentication is browser-based SSO. Open the app,
click **Sign in with BSK**, complete the authentik flow (password + TOTP);
the session token arrives in the page fragment (`#sso_token=…`) and is picked
up by the frontend. For API/script access, grab a token the same way (browser
DevTools → Application → Local Storage → `hrt_auth_token`) and send it as
`X-HRT-Token`.

### Example: Create an Item

```bash
curl -X POST http://localhost:3000/api/items \
  -H "Content-Type: application/json" \
  -H "X-HRT-Token: YOUR_TOKEN" \
  -d '{
    "name": "Fridge Water Filter",
    "category": "appliance",
    "time_interval_type": "months",
    "time_interval_value": 6,
    "part_number": "LF3000",
    "manufacturer": "Samsung"
  }'
```

### Example: Record a Replacement

```bash
curl -X POST http://localhost:3000/api/items/<item-id>/replace \
  -H "Content-Type: application/json" \
  -H "X-HRT-Token: YOUR_TOKEN" \
  -d '{
    "notes": "Replaced during monthly maintenance",
    "replaced_by": "John"
  }'
```

### Example: Configure Telegram

```bash
curl -X POST http://localhost:3000/api/telegram/configure \
  -H "Content-Type: application/json" \
  -H "X-HRT-Token: YOUR_TOKEN" \
  -d '{
    "bot_token": "123456:ABC-DEF...",
    "chat_id": "123456789"
  }'
```

---

## WebSocket Events

Connect to the WebSocket at `ws://<host>:13000?token=<session-token>` (or `wss` when TLS is terminated in front of the app; container-internal port is 3000). The token is the SSO session token (`hrt_auth_token`); unauthenticated connections are rejected with close code 4401.

### Server → Client Messages

| Type | Description | Payload |
|------|-------------|---------|
| `state_update` | Full item list (sent on connect) | `{ items: [...] }` |
| `item_created` | New item added | `{ item: {...} }` |
| `item_updated` | Item modified | `{ item: {...} }` |
| `item_deleted` | Item removed | `{ id: "...", name: "..." }` |
| `replacement_recorded` | Replacement logged | `{ item: {...}, notes: "...", replaced_by: "..." }` |
| `usage_incremented` | Usage counter updated | `{ item: {...}, amount: 1 }` |
| `client_disconnected` | Another client left | `{ clientId: "...", user: "..." }` |

### Client → Server Messages

| Type | Description |
|------|-------------|
| `ping` | Keep-alive ping (server responds with `pong`) |

---

## Database Schema

The application uses SQLite with three main tables:

### `items` Table

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT (PK) | UUID v1 unique identifier |
| `name` | TEXT | Item display name |
| `category` | TEXT | Category (appliance, hvac, kitchen, etc.) |
| `description` | TEXT | Optional description |
| `time_interval_type` | TEXT | Time unit: days, weeks, months, years |
| `time_interval_value` | INTEGER | Number of intervals between replacements |
| `last_replaced_date` | TEXT | ISO date of last replacement |
| `next_due_date` | TEXT | Calculated next due date |
| `is_overdue` | INTEGER | Boolean flag (0/1) |
| `days_until_due` | INTEGER | Days remaining until due |
| `usage_enabled` | INTEGER | Boolean flag for counter tracking |
| `usage_interval_value` | INTEGER | Counter reset threshold |
| `usage_unit` | TEXT | Unit label (shots, cycles, pages...) |
| `current_usage_count` | REAL | Current counter value |
| `last_reset_date` | TEXT | Date of last counter reset |
| `usage_percentage` | REAL | Percentage of threshold used |
| `part_number` | TEXT | Part/SKU number |
| `manufacturer` | TEXT | Brand/manufacturer name |
| `specifications` | TEXT | Size, dimensions, specs |
| `reorder_url` | TEXT | Direct reorder link URL |
| `notes` | TEXT | Free-form notes |
| `created_at` | TEXT | Creation timestamp |
| `updated_at` | TEXT | Last update timestamp |

### `replacement_history` Table

| Column | Type | Description |
|--------|------|-------------|
| `id` | TEXT (PK) | UUID v1 unique identifier |
| `item_id` | TEXT (FK) | Reference to items.id (CASCADE DELETE) |
| `replaced_date` | TEXT | ISO date of replacement |
| `notes` | TEXT | Optional notes about the replacement |
| `replaced_by` | TEXT | Name of person who performed it |
| `created_at` | TEXT | Record creation timestamp |

### `settings` Table

| Column | Type | Description |
|--------|------|-------------|
| `key` | TEXT (PK) | Setting key name |
| `value` | TEXT | Setting value |

**Default settings:**
- `app_name`: "Household Replacement Tracker"
- `default_time_interval_value`: "6"
- `default_time_interval_type`: "months"
- `warning_days_before`: "7"
- `telegram_bot_token`: (empty until configured)
- `telegram_chat_id`: (empty until configured)
- `telegram_notifications_enabled`: "false"

---

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | HTTP server port |
| `OIDC_ISSUER_URL` | (empty) | Per-app authentik discovery URL — REQUIRED for login (fail-soft 503 without it) |
| `OIDC_CLIENT_ID` | (empty) | authentik "HRT" provider client ID |
| `OIDC_CLIENT_SECRET` | (empty) | authentik "HRT" provider client secret |
| `TLS_MODE` | `auto` | TLS mode: `auto` (use or generate certs), `off` (HTTP only) |
| `TLS_CERT` | `/app/certs/cert.pem` | Path to TLS certificate file |
| `TLS_KEY` | `/app/certs/key.pem` | Path to TLS private key file |
| `TLS_CN` | Auto-detected LAN IP | Common Name for self-signed certificate CN and SAN |
| `BACKUP_ENABLED` | `false` | Set to `true` to enable automatic daily backups to Dropbox |
| `BACKUP_DROPBOX_REFRESH_TOKEN` | (empty) | Dropbox access token for backup uploads |
| `BACKUP_DROPBOX_FOLDER` | `/Backup` | Dropbox folder path where backups are stored |
| `BACKUP_RETENTION_DAYS` | `30` | Number of days to keep backup files before cleanup |
| `BACKUP_SCHEDULE` | `0 2 * * *` | Cron expression for daily backup time (default: 2 AM) |
| `RESTORE_LATEST_BACKUP` | `false` | Set to `true` to restore the newest backup from Dropbox at server startup |

### Database Restore from Backup

When `RESTORE_LATEST_BACKUP=true`, the server will attempt to restore the database from the most recent backup in the configured Dropbox folder **before** initializing the database. The restore process:

1. **Initializes Dropbox** using `BACKUP_DROPBOX_REFRESH_TOKEN`
2. **Finds the newest backup** by scanning `BACKUP_DROPBOX_FOLDER` for `hrt_backup_*.sqlite` files, sorted by modification date
3. **Downloads the backup** to a temporary local file
4. **Validates the SQLite file**: verifies it is a valid SQLite database, contains an `items` table, and has at least 1 row in that table
5. **Creates a safety backup** of the current `data/hrt.db` (if it exists) before overwriting — saved as `hrt_pre_restore_*.sqlite` in `data/backups/`
6. **Replaces the database** with the validated backup
7. **Initializes the database** normally, loading the restored data

#### Automatic Rollback

If database initialization fails after a successful restore (e.g., the restored file has an incompatible schema), the server will automatically:

1. Detect the failure during `db.initDatabase()`
2. Copy the safety backup (`hrt_pre_restore_*.sqlite`) back to `data/hrt.db`
3. Retry database initialization with the original data
4. Continue normal startup if the rollback succeeds

If the rollback also fails, or if no safety backup exists (e.g., there was no prior database), the server will exit with a fatal error. This ensures the application never runs with corrupted or empty data.

#### Pre-Restore Failures

If any step before the database replacement fails (Dropbox unavailable, no backups found, validation fails), the server will exit immediately with a fatal error and **will not start**.

#### Example: Restore on Docker Restart

```bash
docker run -d \
  --name hrt \
  -p 13000:3000 \
  -v ./data:/app/data \
  -e RESTORE_LATEST_BACKUP=true \
  -e BACKUP_DROPBOX_REFRESH_TOKEN=your_token_here \
  -e BACKUP_DROPBOX_FOLDER=/Backup \
  --restart unless-stopped \
  household-replacement-tracker:latest
```

After a successful restore, you can set `RESTORE_LATEST_BACKUP=false` (or remove it) on subsequent starts to avoid re-restoring.

### HTTP-Only Mode (Reverse Proxy)

To run the app in HTTP-only mode (e.g., when handling SSL termination at a reverse proxy like Nginx, Caddy, or Traefik):

```bash
# Docker
docker run -d \
  --name hrt \
  -p 13000:3000 \
  -v ./data:/app/data \
  -e PORT=3000 \
  -e TLS_MODE=off \
  -e OIDC_ISSUER_URL=https://auth.bsk-software.ro/application/o/hrt \
  -e OIDC_CLIENT_ID=your_client_id \
  -e OIDC_CLIENT_SECRET=your_client_secret \
  --restart unless-stopped \
  household-replacement-tracker:latest
```

```yaml
# docker-compose.yml
services:
  household-replacement-tracker:
    build: .
    container_name: household-replacement-tracker
    ports:
      - "${HRT_HOST_PORT:-13000}:3000"
    environment:
      - OIDC_ISSUER_URL=${OIDC_ISSUER_URL:-}
      - OIDC_CLIENT_ID=${OIDC_CLIENT_ID:-}
      - OIDC_CLIENT_SECRET=${OIDC_CLIENT_SECRET:-}
      - PORT=3000
      - TLS_MODE=off
    volumes:
      - hrt-data:/app/data
    restart: unless-stopped
```

When `TLS_MODE=off`, the server listens on plain HTTP only. Configure your reverse proxy to terminate SSL and forward traffic to the app (e.g. host port `13000`).

#### Example: Caddy Reverse Proxy

```
your-domain.com {
  reverse_proxy localhost:13000
}
```

#### Example: Nginx Reverse Proxy

```nginx
server {
    listen 443 ssl;
    server_name your-domain.com;

    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://localhost:13000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

#### Example: Traefik Labels (Docker)

```yaml
services:
  household-replacement-tracker:
    build: .
    environment:
      - TLS_MODE=off
    labels:
      - "traefik.http.routers.hrt.rule=Host(`your-domain.com`)"
      - "traefik.http.routers.hrt.tls=true"
      - "traefik.http.services.hrt.loadbalancer.server.port=3000"
```

### Database Location

The SQLite database is stored at `data/hrt.db`. The file is auto-created on first run. The data directory is also created automatically if it does not exist.

### Auto-Save

The database is persisted to disk:
- On every write operation (create, update, delete)
- Every 30 seconds as a periodic safety save
- On graceful shutdown (SIGINT/SIGTERM)

---

## Development

### Watch Mode

```bash
npm run dev
```

Uses Node.js `--watch` flag for automatic server restart on file changes.

### Adding a .gitignore

It is recommended to add the database file to `.gitignore`:

```
node_modules/
data/hrt.db
data/*.db-wal
data/*.db-shm
.env
```

---

## Deployment

### Running as a Background Service

#### Using PM2 (recommended)

```bash
npm install -g pm2
pm2 start server/index.js --name "hrt"
pm2 save
pm2 startup
```

#### Using systemd (Linux)

Create `/etc/systemd/system/hrt.service`:

```ini
[Unit]
Description=Household Replacement Tracker
After=network.target

[Service]
Type=simple
User=<your-user>
WorkingDirectory=/path/to/HouseholdReplacementTracker
ExecStart=/usr/bin/node server/index.js
Restart=on-failure
Environment=PORT=3000
Environment=OIDC_ISSUER_URL=https://auth.bsk-software.ro/application/o/hrt
Environment=OIDC_CLIENT_ID=your_client_id
Environment=OIDC_CLIENT_SECRET=your_client_secret

[Install]
WantedBy=multi-user.target
```

Then:
```bash
sudo systemctl enable hrt
sudo systemctl start hrt
```

### Docker Deployment

A production-ready `Dockerfile` is included in the repository. It uses a **multi-stage build** with Node.js 22 Alpine, runs as a **non-root user**, and includes a **health check**.

#### Build the Image

```bash
docker build -t household-replacement-tracker:latest .
```

#### Run the Container

```bash
docker run -d \
  --name hrt \
  -p 13000:3000 \
  -v ./data:/app/data \
  -e PORT=3000 \
  -e OIDC_ISSUER_URL=https://auth.bsk-software.ro/application/o/hrt \
  -e OIDC_CLIENT_ID=your_client_id \
  -e OIDC_CLIENT_SECRET=your_client_secret \
  --restart unless-stopped \
  household-replacement-tracker:latest
```

| Flag | Description |
|------|-------------|
| `-d` | Run in detached (background) mode |
| `--name hrt` | Assign a name to the container |
| `-p 13000:3000` | Map host port 13000 to container port 3000 |
| `-v ./data:/app/data` | Persist SQLite database on the host |
| `--restart unless-stopped` | Auto-restart on crash or docker daemon restart |

#### Docker Compose

The repository includes a `docker-compose.yml`:

```yaml
version: "3"

services:
  household-replacement-tracker:
    build: .
    container_name: household-replacement-tracker
    ports:
      - "${HRT_HOST_PORT:-13000}:3000"
    environment:
      - OIDC_ISSUER_URL=${OIDC_ISSUER_URL:-}
      - OIDC_CLIENT_ID=${OIDC_CLIENT_ID:-}
      - OIDC_CLIENT_SECRET=${OIDC_CLIENT_SECRET:-}
      - PORT=3000
    volumes:
      - hrt-data:/app/data
    restart: unless-stopped

volumes:
  hrt-data:
    external: true
```

Create the named volume and run:

```bash
docker volume create hrt-data
docker compose up -d
```

You can also set the SSO credentials via a `.env` file in the project root
(see `.env.example`):

```
OIDC_ISSUER_URL=https://auth.bsk-software.ro/application/o/hrt
OIDC_CLIENT_ID=your_client_id
OIDC_CLIENT_SECRET=your_client_secret
```

#### Push to a Registry

To push the image to a container registry (e.g., GitHub Container Registry, Docker Hub):

```bash
# Tag the image for your registry
docker tag household-replacement-tracker:latest <registry>/<username>/household-replacement-tracker:latest

# Login to the registry
docker login <registry>

# Push the image
docker push <registry>/<username>/household-replacement-tracker:latest
```

**Example — GitHub Container Registry (ghcr.io):**

```bash
docker tag household-replacement-tracker:latest ghcr.io/cristianbisca/household-replacement-tracker:latest
docker login ghcr.io
docker push ghcr.io/cristianbisca/household-replacement-tracker:latest
```

**Example — Docker Hub:**

```bash
docker tag household-replacement-tracker:latest dockerhub-username/household-replacement-tracker:latest
docker login
docker push dockerhub-username/household-replacement-tracker:latest
```

#### Docker Image Details

| Property | Value |
|----------|-------|
| Base image | `node:22-alpine` |
| Multi-stage build | Yes (builder + runtime stages) |
| Non-root user | `appuser` in `appgroup` |
| Health check | `/api/health` endpoint every 30s |
| Exposed port | `3000` |
| Data volume | `/app/data` (SQLite database) |

#### `.dockerignore`

The repository includes a `.dockerignore` file that excludes unnecessary files from the build context:

```
.git
.gitignore
node_modules
npm-debug.log
data/*.db
data/*.sqlite
README.md
.env
.DS_Store
Thumbs.db
```

---

## Browser Compatibility

The frontend uses modern JavaScript (ES6+) and CSS features. Supported browsers:

- Chrome/Edge 90+
- Firefox 88+
- Safari 14+
- Mobile Safari (iOS 14+)
- Chrome for Android

---

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `N` | Open "Add New Item" modal |
| `Escape` | Close any open modal |

---

## License

This project is provided as-is for personal and household use.