const BUILD_TIMESTAMP = '2026-12-23T08:25:00Z';

const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const { execSync } = require('child_process');
const WebSocket = require('ws');
const path = require('path');
const cron = require('node-cron');
const db = require('./database');
const telegram = require('./telegram');
const backup = require('./backup');

const app = express();

// Behind NPM (reverse proxy): req.protocol/req.get('host') must reflect the
// original client request (X-Forwarded-Proto/Host) — the SSO middleware
// derives redirect URIs from these.
app.set('trust proxy', 1);

// --- TLS/HTTPS Configuration ---
// Controlled by TLS_MODE env var: 'auto' (default) or 'off'
// Certs are stored in /app/certs inside the container.
// If certs don't exist and TLS_MODE=auto, self-signed certs are generated at startup.
const CERTS_DIR = path.join(__dirname, '..', 'certs');
const CERT_PATH = process.env.TLS_CERT || path.join(CERTS_DIR, 'cert.pem');
const KEY_PATH  = process.env.TLS_KEY  || path.join(CERTS_DIR, 'key.pem');
const TLS_MODE  = (process.env.TLS_MODE || 'auto').toLowerCase();

let tlsActive = false;
let server;

if (TLS_MODE === 'off') {
  // Explicitly HTTP-only
  server = http.createServer(app);
  console.log('[TLS] HTTPS disabled (TLS_MODE=off)');
} else if (fs.existsSync(CERT_PATH) && fs.existsSync(KEY_PATH)) {
  // Use existing certificates
  const tlsOptions = {
    key: fs.readFileSync(KEY_PATH),
    cert: fs.readFileSync(CERT_PATH),
  };
  server = https.createServer(tlsOptions, app);
  tlsActive = true;
  console.log('[TLS] HTTPS enabled (existing certificates)');
} else {
  // Auto-generate self-signed certificate at startup
  try {
    const os = require('os');

    // Determine CN: use env var or first LAN IPv4
    let cn = process.env.TLS_CN || 'localhost';
    if (!process.env.TLS_CN) {
      const ifaces = os.networkInterfaces();
      for (const [name, list] of Object.entries(ifaces)) {
        for (const iface of list) {
          if (iface.family === 'IPv4' && !iface.internal) {
            cn = iface.address;
            break;
          }
        }
        if (cn !== 'localhost') break;
      }
    }

    // Ensure certs directory exists
    if (!fs.existsSync(CERTS_DIR)) {
      fs.mkdirSync(CERTS_DIR, { recursive: true });
    }

    // Generate self-signed cert with SAN using openssl
    execSync(
      `openssl req -x509 -newkey rsa:2048 -nodes -days 3650 ` +
      `-subj "/CN=${cn}" ` +
      `-addext "subjectAltName=DNS:${cn},IP:${cn},DNS:localhost,IP:127.0.0.1" ` +
      `-out "${CERT_PATH}" -keyout "${KEY_PATH}"`,
      { timeout: 15000 }
    );

    const tlsOptions = {
      key: fs.readFileSync(KEY_PATH),
      cert: fs.readFileSync(CERT_PATH),
    };
    server = https.createServer(tlsOptions, app);
    tlsActive = true;
    console.log(`[TLS] HTTPS enabled (self-signed cert generated for ${cn})`);

  } catch (err) {
    console.error('[TLS] Could not generate certificate:', err.message);
    server = http.createServer(app);
    console.log('[TLS] Running in HTTP mode');
  }
}

const wss = new WebSocket.Server({ server });

// --- Middleware ---
app.use(express.json());

// --- Security Headers ---
// CSP: no 'unsafe-inline' (the SPA uses delegated data-action clicks and
// CSSOM style changes only). connect-src allows WebSocket upgrades to the
// same host the page was loaded from (ws:// for LAN HTTP, wss:// for HTTPS).
app.use((req, res, next) => {
  // Sanitize the Host header before interpolating it into the policy
  const host = (req.headers.host || 'localhost').replace(/[^a-zA-Z0-9.:_-]/g, '') || 'localhost';
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; " +
    "script-src 'self'; " +
    "style-src 'self'; " +
    "img-src 'self' data:; " +
    "font-src 'self' data:; " +
    `connect-src 'self' ws://${host} wss://${host}; ` +
    "object-src 'none'; " +
    "base-uri 'self'; " +
    "form-action 'self'; " +
    "frame-ancestors 'none'"
  );
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, filePath) => {
    // No-cache for all assets to prevent stale files after updates
    if (/\.js$|\.css$|\.html$/.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// --- CORS Headers ---
// The SPA is served same-origin, so no CORS is needed by default. Set
// CORS_ORIGINS (comma-separated list) to allow specific external origins.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && CORS_ORIGINS.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-HRT-Token');
    res.header('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// --- SSO (OIDC — authentik) ---
// SSO-only build: the legacy admin/admin login (server/auth.js) was REMOVED
// 2026-12-23 (same decision as LND). Auth layer = lib/express-sso.js (vendored
// from the bsk-sso-middleware repo, v1.1.0 — never edit the copy).
// Required env: OIDC_ISSUER_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET.
// Missing config = fail-soft: server runs, SSO routes answer 503 (health stays up).
const { createSso } = require('../lib/express-sso');

const sso = createSso({
  issuerUrl: process.env.OIDC_ISSUER_URL || '',
  clientId: process.env.OIDC_CLIENT_ID || '',
  clientSecret: process.env.OIDC_CLIENT_SECRET || '',
  tokenHeader: 'X-HRT-Token',
  scopes: 'openid profile email',
  // 7 days, absolute (user decision 2026-12-23; same as LND — the middleware
  // has no sliding expiry; the authentik cookie carries the 45-day window)
  sessionTtlMs: 7 * 24 * 60 * 60 * 1000,
  redirectUris: [
    'https://hrt.bsk-software.ro/api/auth/callback',
    'http://192.168.66.51:13000/api/auth/callback',
    'http://localhost:3000/api/auth/callback', // local dev only
  ],
  log: (m) => console.log('[SSO]', m),
  logError: (m) => console.error('[SSO]', m),
  onLogin: (user) => console.log(`[SSO] login ok: ${user.username} (${user.sub})`),
});

console.log('[SSO] configured: ' + (sso.configured ? 'YES' : 'NO - set OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET'));

// --- WebSocket Connection Management ---
const clients = new Map();

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const token = url.searchParams.get('token');
  // SSO-only: every WS connection must carry a valid session token (4401 is a
  // valid RFC-6455 application close code — keep it that way)
  const session = sso.getSession(token);
  if (!session) {
    ws.close(4401, 'Unauthorized');
    return;
  }
  const user = session.user.username || session.user.sub;
  const clientId = `${user}-${Date.now()}`;

  clients.set(clientId, { ws, user });
  console.log(`Client connected: ${clientId} (${user})`);

  // Send current state on connect
  ws.send(JSON.stringify({
    type: 'state_update',
    payload: { items: db.getAllItems() }
  }));

  ws.on('message', (data) => {
    try {
      const message = JSON.parse(data);
      console.log(`Message from ${clientId}:`, message.type);
      
      switch (message.type) {
        case 'ping':
          ws.send(JSON.stringify({ type: 'pong' }));
          break;
        default:
          console.log('Unknown message type:', message.type);
      }
    } catch (error) {
      console.error('Error processing WebSocket message:', error);
    }
  });

  ws.on('close', () => {
    clients.delete(clientId);
    console.log(`Client disconnected: ${clientId}`);
    
    broadcast({
      type: 'client_disconnected',
      payload: { clientId, user }
    }, clientId);
  });

  ws.on('error', (error) => {
    console.error(`WebSocket error for ${clientId}:`, error);
    clients.delete(clientId);
  });
});

function broadcast(message, excludeClientId = null) {
  const data = JSON.stringify(message);
  
  for (const [clientId, client] of clients) {
    if (clientId !== excludeClientId && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data);
    }
  }
}

// --- SSO Routes (lib/express-sso, mounted at /api/auth) ---
// Public:    GET /api/auth/login | /api/auth/callback | /api/auth/status
// Protected: GET /api/auth/session | POST /api/auth/logout (by the middleware itself)
app.use('/api/auth', sso.router);

// --- API Routes (protected) ---

// Get all items
app.get('/api/items', sso.authenticate, (req, res) => {
  try {
    const items = db.getAllItems();
    res.json({ success: true, data: items });
  } catch (error) {
    console.error('Error getting items:', error);
    res.status(500).json({ success: false, error: 'Failed to get items' });
  }
});

// Get single item
app.get('/api/items/:id', sso.authenticate, (req, res) => {
  try {
    const item = db.getItemById(req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }
    res.json({ success: true, data: item });
  } catch (error) {
    console.error('Error getting item:', error);
    res.status(500).json({ success: false, error: 'Failed to get item' });
  }
});

// Create new item
app.post('/api/items', sso.authenticate, (req, res) => {
  try {
    const item = db.createItem(req.body);
    
    broadcast({
      type: 'item_created',
      payload: { item }
    });

    res.status(201).json({ success: true, data: item });
  } catch (error) {
    console.error('Error creating item:', error);
    res.status(500).json({ success: false, error: 'Failed to create item' });
  }
});

// Update item
app.put('/api/items/:id', sso.authenticate, (req, res) => {
  try {
    const item = db.updateItem(req.params.id, req.body);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }

    broadcast({
      type: 'item_updated',
      payload: { item }
    });

    res.json({ success: true, data: item });
  } catch (error) {
    console.error('Error updating item:', error);
    res.status(500).json({ success: false, error: 'Failed to update item' });
  }
});

// Delete item
app.delete('/api/items/:id', sso.authenticate, (req, res) => {
  try {
    const item = db.getItemById(req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }

    db.deleteItem(req.params.id);

    broadcast({
      type: 'item_deleted',
      payload: { id: req.params.id, name: item.name }
    });

    res.json({ success: true, data: { id: req.params.id } });
  } catch (error) {
    console.error('Error deleting item:', error);
    res.status(500).json({ success: false, error: 'Failed to delete item' });
  }
});

// Record replacement (One-Tap Reset)
app.post('/api/items/:id/replace', sso.authenticate, (req, res) => {
  try {
    const { notes, replaced_by } = req.body;
    
    const updatedItem = db.recordReplacement(req.params.id, replaced_by);
    if (!updatedItem) {
      return res.status(404).json({ success: false, error: 'Item not found' });
    }

    broadcast({
      type: 'replacement_recorded',
      payload: { item: updatedItem, notes, replaced_by }
    });

    res.json({ success: true, data: updatedItem });
  } catch (error) {
    console.error('Error recording replacement:', error);
    res.status(500).json({ success: false, error: 'Failed to record replacement' });
  }
});

// Increment usage counter
app.post('/api/items/:id/usage', sso.authenticate, (req, res) => {
  try {
    const { amount } = req.body;
    
    if (!amount || amount < 1) {
      return res.status(400).json({ success: false, error: 'Invalid amount' });
    }

    const updatedItem = db.incrementUsage(req.params.id, amount);
    if (!updatedItem) {
      return res.status(404).json({ success: false, error: 'Item not found or usage not enabled' });
    }

    broadcast({
      type: 'usage_incremented',
      payload: { item: updatedItem, amount }
    });

    res.json({ success: true, data: updatedItem });
  } catch (error) {
    console.error('Error incrementing usage:', error);
    res.status(500).json({ success: false, error: 'Failed to increment usage' });
  }
});

// Get replacement history for an item
app.get('/api/items/:id/history', sso.authenticate, (req, res) => {
  try {
    const history = db.getReplacementHistory(req.params.id);
    res.json({ success: true, data: history });
  } catch (error) {
    console.error('Error getting history:', error);
    res.status(500).json({ success: false, error: 'Failed to get history' });
  }
});

// Get settings
app.get('/api/settings', sso.authenticate, (req, res) => {
  try {
    const settings = db.getSettings();
    res.json({ success: true, data: settings });
  } catch (error) {
    console.error('Error getting settings:', error);
    res.status(500).json({ success: false, error: 'Failed to get settings' });
  }
});

// Update setting
app.put('/api/settings/:key', sso.authenticate, (req, res) => {
  try {
    db.updateSetting(req.params.key, req.body.value);
    const settings = db.getSettings();
    res.json({ success: true, data: settings });
  } catch (error) {
    console.error('Error updating setting:', error);
    res.status(500).json({ success: false, error: 'Failed to update setting' });
  }
});

// Health check
app.get('/api/version', (req, res) => {
  res.json({ success: true, buildTimestamp: BUILD_TIMESTAMP });
});

app.get('/api/health', (req, res) => {
  res.json({ 
    success: true, 
    data: { 
      status: 'ok', 
      clients: clients.size,
      uptime: process.uptime(),
      ssoConfigured: sso.configured
    } 
  });
});

// --- Telegram API Routes ---

// Get Telegram status
app.get('/api/telegram/status', (req, res) => {
  try {
    const status = telegram.getStatus();
    res.json({ success: true, data: status });
  } catch (error) {
    console.error('Error getting Telegram status:', error);
    res.status(500).json({ success: false, error: 'Failed to get Telegram status' });
  }
});

// Configure Telegram bot
app.post('/api/telegram/configure', sso.authenticate, (req, res) => {
  try {
    const { bot_token, chat_id } = req.body;
    
    if (!bot_token || !chat_id) {
      return res.status(400).json({ success: false, error: 'bot_token and chat_id are required' });
    }

    telegram.configureTelegram(bot_token, chat_id);
    res.json({ success: true, data: telegram.getStatus() });
  } catch (error) {
    console.error('Error configuring Telegram:', error);
    res.status(500).json({ success: false, error: 'Failed to configure Telegram' });
  }
});

// Disable Telegram notifications
app.post('/api/telegram/disable', sso.authenticate, (req, res) => {
  try {
    telegram.disableTelegram();
    res.json({ success: true, data: telegram.getStatus() });
  } catch (error) {
    console.error('Error disabling Telegram:', error);
    res.status(500).json({ success: false, error: 'Failed to disable Telegram' });
  }
});

// Test Telegram connection
app.post('/api/telegram/test', sso.authenticate, (req, res) => {
  telegram.testConnection()
    .then((result) => {
      res.json({ success: true, data: result });
    })
    .catch((error) => {
      res.status(500).json({ success: false, error: error.message });
    });
});

// Get due items report
app.get('/api/telegram/due-items', sso.authenticate, (req, res) => {
  try {
    const report = telegram.getDueItems();
    res.json({ success: true, data: report });
  } catch (error) {
    console.error('Error getting due items:', error);
    res.status(500).json({ success: false, error: 'Failed to get due items' });
  }
});

// Manual trigger notification
app.post('/api/telegram/notify', sso.authenticate, (req, res) => {
  telegram.sendDailyNotification()
    .then((result) => {
      res.json({ success: true, data: result });
    })
    .catch((error) => {
      if (error.message.includes('not configured')) {
        res.status(400).json({ success: false, error: error.message });
      } else {
        res.status(500).json({ success: false, error: error.message });
      }
    });
});

// --- Backup API Routes ---

// Get backup status
app.get('/api/backup/status', sso.authenticate, (req, res) => {
  try {
    const status = backup.getStatus();
    res.json({ success: true, data: status });
  } catch (error) {
    console.error('Error getting backup status:', error);
    res.status(500).json({ success: false, error: 'Failed to get backup status' });
  }
});

// Trigger manual backup
app.post('/api/backup/run', sso.authenticate, (req, res) => {
  backup.performBackup()
    .then((result) => {
      res.json({ success: true, data: result });
    })
    .catch((error) => {
      res.status(500).json({ success: false, error: error.message });
    });
});

// List all backups
app.get('/api/backup/list', sso.authenticate, (req, res) => {
  backup.listBackups()
    .then((result) => {
      res.json({ success: true, data: result });
    })
    .catch((error) => {
      res.status(500).json({ success: false, error: error.message });
    });
});

// Serve the SPA shell only at exactly '/'. The SPA has no client-side
// routing (list/calendar views are in-page toggles), so every other path
// is a dead route: respond 404 instead of 200 + index.html. This also
// stops signature-path fuzzing (e.g. /@fs/etc/passwd, /swagger.json)
// from tripping 2xx-based attack alerts.
app.get('/', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// 404 catch-all for everything not matched above (unknown /api/* routes
// and unknown non-API paths). Preserves the previous API 404 message.
app.use((req, res) => {
  const error = req.path.startsWith('/api') ? 'API endpoint not found' : 'Not found';
  res.status(404).json({ success: false, error });
});

// --- Server Startup ---
const PORT = process.env.PORT || 3000;

async function startServer() {
  try {
    // Restore from latest backup if enabled (MUST happen before database init)
    const rawRestoreEnv = process.env.RESTORE_LATEST_BACKUP;
    console.log('[Startup] === RESTORE DIAGNOSTICS ===');
    console.log(`[Startup] Raw RESTORE_LATEST_BACKUP env value: "${rawRestoreEnv}"`);
    console.log(`[Startup] Comparison result (=== 'true'): ${rawRestoreEnv === 'true'}`);
    console.log(`[Startup] All env vars with BACKUP/RESTORE prefix:`);
    for (const [key, val] of Object.entries(process.env)) {
      if (key.includes('BACKUP') || key.includes('RESTORE')) {
        // Mask credential-like values: TOKEN plus KEY/SECRET (Dropbox app key/secret) — 2026-12-23 security retest
        const sensitive = key.includes('TOKEN') || key.includes('KEY') || key.includes('SECRET');
        const masked = sensitive ? `${val.substring(0, 8)}...${val.substring(val.length - 4)}` : val;
        console.log(`[Startup]   ${key} = "${masked}"`);
      }
    }

    const RESTORE_LATEST_BACKUP = rawRestoreEnv === 'true';
    console.log(`[Startup] RESTORE_LATEST_BACKUP resolved to: ${RESTORE_LATEST_BACKUP}`);
    console.log('[Startup] ==============================');

    let restoreResult = null;
    let safetyBackupPath = null;

    if (RESTORE_LATEST_BACKUP) {
      console.log('[Startup] ENTERING restore block...');
      try {
        console.log('[Startup] Calling backup.restoreLatestBackup()...');
        restoreResult = await backup.restoreLatestBackup();
        console.log(`[Startup] restoreLatestBackup returned:`, JSON.stringify(restoreResult));

        // Track the safety backup path for potential rollback
        if (restoreResult) {
          const DB_PATH = path.join(__dirname, '..', 'data', 'hrt.db');
          const backupDir = path.join(__dirname, '..', 'data', 'backups');
          console.log(`[Startup] Looking for safety backup in: ${backupDir}`);
          // Find the most recent pre-restore safety backup
          if (fs.existsSync(backupDir)) {
            const safetyFiles = fs.readdirSync(backupDir)
              .filter(f => f.startsWith('hrt_pre_restore_') && f.endsWith('.sqlite'))
              .sort()
              .reverse();
            console.log(`[Startup] Safety backup files found: ${JSON.stringify(safetyFiles)}`);
            if (safetyFiles.length > 0) {
              safetyBackupPath = path.join(backupDir, safetyFiles[0]);
              console.log(`[Startup] Safety backup tracked at: ${safetyBackupPath}`);
            }
          } else {
            console.log(`[Startup] Backup directory does not exist yet`);
          }
        } else {
          console.log('[Startup] restoreResult was null/undefined, skipping safety backup tracking');
        }
      } catch (error) {
        console.error('[Startup] FATAL: Database restore failed:', error.message);
        console.error('[Startup] Full error stack:', error.stack);
        process.exit(1);
      }
    } else {
      console.log('[Startup] RESTORE_LATEST_BACKUP is NOT enabled, skipping restore');
    }

    // Initialize database (after potential restore so it loads restored data)
    try {
      await db.initDatabase();
      console.log('Database initialized successfully');
    } catch (error) {
      // If we just did a restore and have a safety backup, roll back and retry
      if (RESTORE_LATEST_BACKUP && safetyBackupPath && fs.existsSync(safetyBackupPath)) {
        console.error(`[Startup] Database initialization failed after restore: ${error.message}`);
        console.log('[Startup] Rolling back to safety backup...');

        try {
          const DB_PATH = path.join(__dirname, '..', 'data', 'hrt.db');
          fs.copyFileSync(safetyBackupPath, DB_PATH);
          console.log('[Startup] Safety backup restored successfully.');

          // Retry database initialization with the rolled-back database
          await db.initDatabase();
          console.log('[Startup] Database initialized successfully after rollback.');
        } catch (rollbackError) {
          console.error(`[Startup] FATAL: Rollback failed: ${rollbackError.message}`);
          process.exit(1);
        }
      } else {
        // No restore was done or no safety backup available - fatal error
        console.error('[Startup] FATAL: Database initialization failed:', error.message);
        process.exit(1);
      }
    }

    // Initialize Telegram bot
    telegram.initTelegram();

    // Dropbox backup is NOT initialized at startup anymore.
    // Token refresh happens lazily inside performBackup() and restoreLatestBackup()
    // so the access token is always fresh when actually needed.

    // Start server (HTTP or HTTPS)
    const protocol = tlsActive ? 'https' : 'http';
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`\n========================================`);
      console.log(` Household Replacement Tracker Server`);
      console.log(`========================================`);
      console.log(` BUILD TIMESTAMP: ${BUILD_TIMESTAMP}`);
      console.log(` Server started at: ${new Date().toISOString()}`);
      console.log(` Listening on port ${PORT} (${protocol.toUpperCase()})`);
      console.log(`========================================\n`);
      
      // Get network interfaces for local network access
      const os = require('os');
      const networks = os.networkInterfaces();
      
      for (const [name, interfaces] of Object.entries(networks)) {
        for (const iface of interfaces) {
          if (iface.family === 'IPv4' && !iface.internal) {
            console.log(`Network: ${protocol}://${iface.address}:${PORT}`);
          }
        }
      }
      
      console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`);
    });

    // Periodic database save every 30 seconds
    setInterval(() => {
      db.saveDatabase();
    }, 30000);

    // Determine timezone: use env var or default to Europe/Bucharest
    const tz = process.env.NOTIFICATION_TIMEZONE || 'Europe/Bucharest';

    // Daily Telegram notification at 8:00 AM in local timezone
    // node-cron v4.x: schedule(pattern, callback, options)
    cron.schedule('0 8 * * *', () => {
      console.log(`[Cron] Running daily Telegram notification check (${tz})...`);
      telegram.sendDailyNotification();
    }, { timezone: tz });
    console.log(`[Cron] Daily notification scheduler started (runs at 8:00 AM ${tz})`);

    // Daily backup at configured time (default 2:00 AM)
    // performBackup() now handles its own token refresh internally.
    const backupSchedule = process.env.BACKUP_SCHEDULE || '0 2 * * *';
    cron.schedule(backupSchedule, async () => {
      console.log(`[Cron] Running scheduled backup (${tz})...`);
      try {
        await backup.performBackup();
      } catch (err) {
        console.error('[Cron] Backup failed:', err.message);
      }
    }, { timezone: tz });
    console.log(`[Cron] Backup scheduler started (runs at ${backupSchedule} ${tz})`);

  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\nShutting down...');
  db.saveDatabase();
  
  for (const client of clients.values()) {
    client.ws.close();
  }
  
  server.close(() => {
    console.log('Server closed.');
    process.exit(0);
  });
});

process.on('SIGTERM', () => {
  console.log('\nTerminating...');
  db.saveDatabase();
  server.close(() => process.exit(0));
});

startServer();