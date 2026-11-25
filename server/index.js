const express = require('express');
const path = require('path');
const cookieSession = require('cookie-session');

const searchRoutes = require('./routes/search');
const reviewRoutes = require('./routes/reviews');
const youtubeRoutes = require('./routes/youtube');
const categoriesRoutes = require('./routes/categories');
const noticesRoutes = require('./routes/notices');
const modsRoutes = require('./routes/mods');
const { router: adminRoutes } = require('./routes/admin');
const { getSetting } = require('./db');

const app = express();
const PORT = process.env.PORT || 8080;
// SESSION_SECRET is optional — if not set, db.js generates and persists a
// random one on first boot so it stays stable across restarts.
const SESSION_SECRET = process.env.SESSION_SECRET || getSetting('session_secret');

// Set TRUST_PROXY=1 when running behind a reverse proxy so client IPs (login throttle) are correct.
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : process.env.TRUST_PROXY);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'same-origin');
  res.set('Content-Security-Policy', "object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use(cookieSession({
  name: 'mcmodhub_session',
  secret: SESSION_SECRET,
  maxAge: 12 * 60 * 60 * 1000,
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.COOKIE_SECURE === '1' // set COOKIE_SECURE=1 when served over HTTPS
}));

// Cross-site request guard: a state-changing API call that carries an Origin must come from this same host.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    let ok = false;
    try { ok = new URL(origin).host === req.get('host'); } catch { /* bad Origin */ }
    if (!ok) return res.status(403).json({ error: 'Cross-origin request refused' });
  }
  next();
});

// Public search endpoints fan out to many third-party sites. Limit each address to 60 calls a minute.
const hits = new Map();
app.use(['/api/search', '/api/reviews', '/api/youtube', '/api/notices'], (req, res, next) => {
  const now = Date.now();
  const e = hits.get(req.ip);
  if (!e || now - e.start > 60000) hits.set(req.ip, { start: now, n: 1 });
  else if (++e.n > 60) return res.status(429).json({ error: 'Too many requests. Slow down.' });
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v.start > 60000) hits.delete(k);
  next();
});

app.use('/api', searchRoutes);
app.use('/api', reviewRoutes);
app.use('/api', youtubeRoutes);
app.use('/api', categoriesRoutes);
app.use('/api', noticesRoutes);
app.use('/api', modsRoutes);
app.use('/api/admin', adminRoutes);

app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/healthz', (req, res) => res.json({ ok: true }));

module.exports = app;

if (require.main === module) app.listen(PORT, () => {
  console.log(`mc-mod-hub listening on port ${PORT}`);
});
