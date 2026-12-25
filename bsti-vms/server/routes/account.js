import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { checkPassword, endSession, hashPassword, passwordLink, signedIn, startSession } from '../auth.js';
import { audit, one, q, tx } from '../db.js';
import { emailReady, queueEmail } from '../mailer.js';
import { personFields } from './people.js';
import { config } from '../config.js';
import { fail, parse, sha, settings, today, zEmail, zId, zText } from '../util.js';

export const account = Router();

const limit = (max, key) => rateLimit({
  windowMs: 15 * 60_000, limit: max, standardHeaders: true, legacyHeaders: false, ...(key && { keyGenerator: key }),
  message: { error: 'Too many attempts. Please wait 15 minutes and try again.' },
});
// A whole team may share one office connection, so the per-address limit is loose and the per-account one is tight.
const byAddress = limit(100);
const byEmail = limit(10, (req) => `email:${String(req.body?.email).trim().toLowerCase()}`);
const zPassword = z.string().min(10, 'Use at least 10 characters').max(200);

account.get('/public', async (_req, res) => {
  const s = await settings();
  res.json({
    org_name: s.org_name, logo_file: s.logo_file, timezone: config.timezone, today: today(),
    departments: await q('select id, name from departments where active order by name'),
  });
});

account.get('/me', async (req, res) => {
  if (!req.user) return res.json(null);
  res.json({ ...req.user, email_ready: req.user.role === 'admin' ? emailReady() : undefined });
});

account.post('/login', byAddress, byEmail, async (req, res) => {
  const { email, password } = parse(z.object({ email: zEmail, password: z.string().min(1).max(200) }), req.body);
  const user = await one('select id, status, password_hash from users where lower(email) = $1 and erased_at is null', [email]);
  if (!(await checkPassword(password, user?.password_hash))) fail(401, 'That email and password don’t match.');
  if (user.status === 'pending') fail(403, 'Your registration is waiting for approval.');
  await startSession(res, user.id);
  res.json({ ok: true });
});

account.post('/logout', async (req, res) => { await endSession(req, res); res.json({ ok: true }); });

account.post('/register', byAddress, async (req, res) => {
  const body = parse(z.object({
    ...personFields, email: zEmail, department_id: zId,
    consent: z.literal(true, 'Please agree to how we use your details'),
  }), req.body);
  const { consent, ...fields } = body;
  if (!(await one('select 1 from departments where id = $1 and active', [fields.department_id]))) fail(400, 'Choose a department.');
  const names = Object.keys(fields);
  const row = await one(
    `insert into users (${names.join(',')}, consent_at) values (${names.map((_, i) => `$${i + 1}`).join(',')}, now())
     on conflict do nothing returning id`, Object.values(fields));
  if (row) await audit(undefined, null, 'person.registered', 'person', row.id);
  // Same answer either way, so this form can't be used to find out who volunteers here.
  res.json({ ok: true });
});

account.post('/forgot-password', byAddress, byEmail, async (req, res) => {
  const { email } = parse(z.object({ email: zEmail }), req.body);
  const user = await one(`select * from people where lower(email) = $1 and set_status <> 'pending'`, [email]);
  if (user) await tx(async (c) => queueEmail(c, user, 'password_reset', { link: await passwordLink(c, user.id, 1) }));
  res.json({ ok: true });
});

account.post('/set-password', byAddress, async (req, res) => {
  const { token, password } = parse(z.object({ token: zText(), password: zPassword }), req.body);
  const hash = await hashPassword(password);
  const userId = await tx(async (c) => {
    const row = await one('delete from password_tokens where token_hash = $1 and expires_at > now() returning user_id', [sha(token)], c);
    if (!row) fail(400, 'This link has expired or was already used. Ask for a new one.');
    await q('update users set password_hash = $1 where id = $2', [hash, row.user_id], c);
    await q('delete from sessions where user_id = $1', [row.user_id], c);
    await audit(c, { id: row.user_id }, 'password.set', 'person', row.user_id);
    return row.user_id;
  });
  await startSession(res, userId);
  res.json({ ok: true });
});

account.post('/change-password', signedIn, byAddress, async (req, res) => {
  const { current, password } = parse(z.object({ current: z.string().max(200), password: zPassword }), req.body);
  const { password_hash } = await one('select password_hash from users where id = $1', [req.user.id]);
  if (!(await checkPassword(current, password_hash))) fail(400, 'Your current password isn’t right.');
  await q('update users set password_hash = $1 where id = $2', [await hashPassword(password), req.user.id]);
  await q('delete from sessions where user_id = $1', [req.user.id]);
  await audit(undefined, req.user, 'password.changed', 'person', req.user.id);
  await startSession(res, req.user.id);
  res.json({ ok: true });
});

// Public: anyone scanning a certificate's QR code. Shows only what the paper already says.
account.get('/verify/:code', byAddress, async (req, res) => {
  const cert = await one(
    'select number, recipient, title, body, issued_on, revoked_at is not null as revoked from certificates where verify_code = $1',
    [req.params.code]);
  res.json({ org_name: (await settings()).org_name, certificate: cert ?? null });
});
