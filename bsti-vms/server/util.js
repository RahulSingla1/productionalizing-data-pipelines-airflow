import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from './config.js';
import { q } from './db.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const fail = (status, message) => { throw new HttpError(status, message); };
export const found = (row, what = 'That record') => row ?? fail(404, `${what} could not be found.`);

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(new Date());

const isRealDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s && s >= '1900-01-01';
};
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid date').refine(isRealDate, 'Enter a valid date');
const blankToNull = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
export const optional = (schema) => z.preprocess(blankToNull, schema.nullish());
export const zText = (max = 200) => z.string().trim().min(1, 'This is required').max(max);
export const zId = z.coerce.number().int().positive().max(2147483647);
export const zEmail = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address'));

export function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue.path.join(' ').replaceAll('_', ' ');
  return fail(400, field ? `${field[0].toUpperCase()}${field.slice(1)}: ${issue.message}` : issue.message);
}

export async function settings(client) {
  return Object.fromEntries((await q('select key, value from settings', [], client)).map((r) => [r.key, r.value]));
}

export const fill = (text, vars) =>
  text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k]))).trim();

export const longDate = (d) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const longTime = (d) =>
  new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: config.timezone });

/** Reads limit/offset paging from the query string. */
export const paging = (query) => {
  const size = Math.min(Math.max(Number(query.size) || 50, 1), 200);
  const page = Math.min(Math.max(Math.trunc(Number(query.page)) || 1, 1), 100000);
  return { size, offset: (page - 1) * size };
};

/** Collects SQL conditions and their parameters. Each `?` becomes the next $n. */
export class Where {
  constructor() { this.parts = []; this.params = []; }
  add(sql, ...values) {
    let i = 0;
    this.parts.push(sql.replace(/\?/g, () => { this.params.push(values[i++]); return `$${this.params.length}`; }));
    return this;
  }
  get sql() { return this.parts.length ? `where ${this.parts.join(' and ')}` : ''; }
}
