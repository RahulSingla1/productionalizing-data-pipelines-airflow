import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';
import { one, q } from './db.js';
import { fail, randomToken, sha } from './util.js';

const scrypt = promisify(crypto.scrypt);
const COOKIE = 'vms_session';
const SESSION_DAYS = 7;
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, SCRYPT);
  return `${salt.toString('base64')}:${key.toString('base64')}`;
}

const dummy = hashPassword(randomToken());
export async function checkPassword(password, stored) {
  // Hash even when the account doesn't exist, so timing doesn't reveal which emails do.
  const [salt, key] = (stored || (await dummy)).split(':').map((s) => Buffer.from(s, 'base64'));
  const same = crypto.timingSafeEqual(await scrypt(password, salt, 64, SCRYPT), key);
  return Boolean(stored) && same;
}

const cookieOptions = () => ({
  httpOnly: true, sameSite: 'lax', secure: config.appUrl.startsWith('https:'), path: '/',
});

export async function startSession(res, userId) {
  const token = randomToken();
  await q(`insert into sessions values ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha(token), userId]);
  await q('update users set last_login = now() where id = $1', [userId]);
  res.cookie(COOKIE, token, { ...cookieOptions(), maxAge: SESSION_DAYS * 864e5 });
}

const readCookie = (req) =>
  (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

export async function endSession(req, res) {
  const token = readCookie(req);
  if (token) await q('delete from sessions where token_hash = $1', [sha(token)]);
  res.clearCookie(COOKIE, cookieOptions());
}

export async function loadUser(req, _res, next) {
  const token = readCookie(req);
  if (token) {
    req.user = await one(
      `select p.* from sessions s join people p on p.id = s.user_id
       where s.token_hash = $1 and s.expires_at > now() and p.set_status <> 'pending'`,
      [sha(token)],
    );
  }
  next();
}

export const signedIn = (req, _res, next) => (req.user ? next() : fail(401, 'Please sign in.'));
export const only = (...roles) => (req, _res, next) =>
  roles.includes(req.user?.role) ? next() : fail(403, 'You don’t have permission to do this.');

export async function passwordLink(client, userId, hours) {
  const token = randomToken();
  await q('delete from password_tokens where user_id = $1', [userId], client);
  await q(`insert into password_tokens values ($1, $2, now() + make_interval(hours => $3))`, [sha(token), userId, hours], client);
  return `${config.appUrl}/set-password/${token}`;
}

export const isAdmin = (u) => u.role === 'admin';
/** True when `viewer` manages `departmentId`: any department for admins, their own for coordinators. */
export const manages = (viewer, departmentId) =>
  isAdmin(viewer) || (viewer.role === 'coordinator' && departmentId != null && viewer.department_id === departmentId);
