const express = require('express');
const path = require('path');

const searchRoutes = require('./routes/search');
const reviewRoutes = require('./routes/reviews');
const youtubeRoutes = require('./routes/youtube');
const categoriesRoutes = require('./routes/categories');
const noticesRoutes = require('./routes/notices');
const modsRoutes = require('./routes/mods');
const { router: adminRoutes } = require('./routes/admin');
const { badProxies, ensureSetupCode, clientOf, sessionMiddleware, writeGuard, checkOldPasswordVariable } = require('./signin');

const app = express();
const PORT = process.env.PORT || 8080;
// Express "trust proxy" stays off: client addresses come from the socket and TRUSTED_PROXIES
// (server/signin.js, AoN Sign-In S-NET-*).

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'same-origin');
  res.set('Content-Security-Policy', "object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  next();
});

app.use(express.json({ limit: '100kb' }));
// Sessions from the database (AoN Sign-In S-SESS-*), and the cross-site write check (S-CSRF-*) on
// every write to the API.
app.use('/api', sessionMiddleware);
app.use('/api', writeGuard);

// Public search endpoints fan out to many third-party sites. Limit each address to 60 calls a minute.
const hits = new Map();
app.use(['/api/search', '/api/reviews', '/api/youtube', '/api/notices'], (req, res, next) => {
  const now = Date.now();
  const ip = clientOf(req).client;
  const e = hits.get(ip);
  if (!e || now - e.start > 60000) hits.set(ip, { start: now, n: 1 });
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

// The Docker health check calls this every 30 seconds, so a reset-password run from the command line
// gets a new setup code in the log without anyone opening the admin page (S-SETUP-7).
app.get('/healthz', (req, res) => {
  ensureSetupCode();
  res.json({ ok: true });
});

// Errors from async routes. Keep 4xx statuses (bad JSON body, body too large); hide the rest.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error('mc-mod-hub: request failed:', err);
  res.status(status).json({ error: status === 500 ? 'Server error' : 'Bad request' });
});

module.exports = app;

// Settings from 1.11 and older that are no longer read.
const RETIRED = {
  ADMIN_PASSWORD: 'Sign in as the AUTH_USERNAME account instead (first password: setup code in this log, or the old password if it was kept). While it is set, a password equal to it is cleared at every start (AoN Sign-In S-ACCT-5)',
  SESSION_SECRET: 'sessions are stored in the database now',
  TRUST_PROXY: 'use TRUSTED_PROXIES (IPs or CIDRs of your reverse proxy) instead',
};

if (require.main === module) {
  for (const [name, why] of Object.entries(RETIRED)) {
    if (process.env[name]) console.log(`mc-mod-hub: ${name} is set but no longer used: ${why}. Remove it from the container settings.`);
  }
  if (badProxies.length) console.log(`mc-mod-hub: TRUSTED_PROXIES entries ignored (not an IP or CIDR): ${badProxies.join(', ')}`);
  checkOldPasswordVariable().then(() => {
    ensureSetupCode();
    app.listen(PORT, () => {
      console.log(`mc-mod-hub listening on port ${PORT}`);
    });
  }, (err) => {
    console.error('mc-mod-hub: could not check ADMIN_PASSWORD:', err);
    process.exit(1);
  });
}
