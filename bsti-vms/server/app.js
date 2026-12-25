import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { loadUser, signedIn } from './auth.js';
import { config } from './config.js';
import { q } from './db.js';
import { account } from './routes/account.js';
import { admin } from './routes/admin.js';
import { certificates } from './routes/certificates.js';
import { hours } from './routes/hours.js';
import { insights } from './routes/insights.js';
import { meetings } from './routes/meetings.js';
import { people } from './routes/people.js';
import { HttpError } from './util.js';

export function createApp() {
  const app = express();
  const https = config.appUrl.startsWith('https:');
  app.set('trust proxy', config.trustProxy);
  app.use(helmet({
    contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', 'blob:'], 'style-src': ["'self'", "'unsafe-inline'"], 'upgrade-insecure-requests': https ? [] : null } },
    strictTransportSecurity: https,
  }));
  app.get('/healthz', async (_req, res) => { await q('select 1'); res.json({ ok: true }); });

  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Browsers won't let another site add this header, so forged requests stop here.
    if (!['GET', 'HEAD'].includes(req.method) && req.get('X-VMS') !== '1') throw new HttpError(403, 'This request didn’t come from the app.');
    next();
  });
  api.use(express.json({ limit: '1mb' }), loadUser, account);
  // The logo shows on the sign-in page. The route itself checks who may open every other file.
  api.use((req, res, next) => (req.method === 'GET' && req.path.startsWith('/files/') ? next() : signedIn(req, res, next)));
  api.use(admin, people, hours, certificates, meetings, insights);
  api.use(() => { throw new HttpError(404, 'Not found.'); });
  app.use('/api', api);

  const dist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(dist)) {
    app.use('/assets', express.static(`${dist}/assets`, { immutable: true, maxAge: '1y', fallthrough: false }));
    app.use(express.static(dist, { index: false }));
    app.get('/{*path}', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: dist }));
  }

  app.use((err, _req, res, _next) => {
    if (res.headersSent) return res.destroy();
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'The file is too large. The limit is 50 MB.' });
    const status = err.status || err.statusCode;
    if (status >= 400 && status < 500) return res.status(status).json({ error: 'This request could not be read.' });
    console.error(err);
    return res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });
  return app;
}
