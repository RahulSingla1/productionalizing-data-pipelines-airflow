import fs from 'node:fs';
import { parse as parseCsv } from 'csv-parse/sync';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { isAdmin, manages, only } from '../auth.js';
import { awardMilestones } from '../certificates.js';
import { audit, one, q, tx } from '../db.js';
import { filePath, receive, removeFile, saveFile } from '../files.js';
import { emailReady, queueEmail } from '../mailer.js';
import { fail, found, optional, paging, parse, settings, sha, today, Where, zDate, zEmail, zId, zText } from '../util.js';
import { personFields, welcome } from './people.js';

export const admin = Router();

// ---- Files -------------------------------------------------------------------------------
admin.get('/files/:id', async (req, res) => {
  const f = found(await one(`select f.*, u.department_id from files f left join users u on u.id = f.owner_id where f.id = $1`,
    [parse(z.uuid(), req.params.id)]), 'That file');
  const me = req.user;
  let ok = f.kind === 'branding' ? f.id === (await settings()).logo_file || Boolean(me && isAdmin(me)) : false;
  if (me && f.kind === 'document') ok = true;
  if (me && ['photo', 'proof'].includes(f.kind)) ok = f.owner_id === me.id || manages(me, f.department_id);
  if (me && !ok && f.kind === 'proof') {
    // Hours can be logged with another department, whose coordinator then reviews the proof.
    ok = manages(me, (await one('select department_id from hour_entries where proof_file = $1', [f.id]))?.department_id);
  }
  if (!ok) fail(404, 'That file could not be found.');
  const inline = f.mime.startsWith('image/');
  res.set({
    'Content-Type': f.mime, 'Cache-Control': 'private, max-age=3600',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
  });
  fs.createReadStream(filePath(f.id)).on('error', () => res.destroy()).pipe(res);
});

// ---- Library -----------------------------------------------------------------------------
export const CATEGORIES = ['Policies', 'Code of Conduct', 'POSH', 'Training', 'Annual Calendar', 'Newsletters'];
admin.get('/documents', async (_req, res) => res.json({
  categories: CATEGORIES,
  rows: await q('select d.id, d.title, d.category, d.file_id, d.created_at, f.name, f.size from documents d join files f on f.id = d.file_id order by d.created_at desc'),
}));
admin.post('/documents', only('admin'), receive, async (req, res) => {
  const b = parse(z.object({ title: zText(150), category: z.enum(CATEGORIES), notify: z.enum(['true', 'false']).default('false') }), req.body);
  const file = await saveFile(req.file, 'document', req.user.id);
  await tx(async (c) => {
    const d = await one('insert into documents (title, category, file_id, uploaded_by) values ($1,$2,$3,$4) returning id', [b.title, b.category, file.id, req.user.id], c);
    await audit(c, req.user, 'document.added', 'document', d.id, { title: b.title });
    if (b.category === 'Newsletters' && b.notify === 'true') {
      for (const p of await q(`select * from people where status = 'active'`, [], c)) await queueEmail(c, p, 'newsletter', { title: b.title, link: `${config.appUrl}/library` });
    }
  });
  res.status(201).json({ ok: true });
});
admin.delete('/documents/:id', only('admin'), async (req, res) => {
  const d = found(await one('delete from documents where id = $1 returning *', [parse(zId, req.params.id)]), 'That document');
  await removeFile(d.file_id);
  await audit(undefined, req.user, 'document.deleted', 'document', d.id, { title: d.title });
  res.json({ ok: true });
});

// ---- Departments -------------------------------------------------------------------------
admin.get('/departments', async (_req, res) => res.json(await q(
  `select d.*, (select count(*) from people p where p.department_id = d.id and p.status in ('active','inactive')) as people from departments d order by d.active desc, d.name`)));
const sameName = (e) => { if (e.code === '23505') fail(409, 'A department with that name already exists.'); throw e; };
admin.post('/departments', only('admin'), async (req, res) => {
  const { name } = parse(z.object({ name: zText(80) }), req.body);
  const d = await one('insert into departments (name) values ($1) returning *', [name]).catch(sameName);
  await audit(undefined, req.user, 'department.added', 'department', d.id, { name });
  res.status(201).json(d);
});
admin.patch('/departments/:id', only('admin'), async (req, res) => {
  const b = parse(z.object({ name: zText(80), active: z.boolean() }), req.body);
  const d = found(await one('update departments set name = $2, active = $3 where id = $1 returning *', [parse(zId, req.params.id), b.name, b.active]).catch(sameName), 'That department');
  await audit(undefined, req.user, 'department.updated', 'department', d.id, b);
  res.json(d);
});

// ---- Settings ----------------------------------------------------------------------------
admin.get('/settings', only('admin'), async (_req, res) => res.json({ ...(await settings()), email_ready: emailReady() }));
admin.put('/settings', only('admin'), async (req, res) => {
  const b = parse(z.object({
    org_name: zText(120), signatory_name: z.string().trim().max(80), signatory_title: z.string().trim().max(80),
    milestones: z.array(z.number().int().min(1).max(100000)).min(1).max(20), quiet_after_days: z.number().int().min(7).max(365),
  }), req.body);
  b.milestones = [...new Set(b.milestones)].sort((x, y) => x - y);
  await tx(async (c) => {
    for (const [k, v] of Object.entries(b)) await q('update settings set value = $2 where key = $1', [k, JSON.stringify(v)], c);
    await audit(c, req.user, 'settings.updated', 'settings', null, b);
  });
  res.json({ ok: true });
});
admin.post('/settings/:image', only('admin'), receive, async (req, res) => {
  const key = parse(z.enum(['logo_file', 'signature_file', 'seal_file']), req.params.image);
  const old = (await settings())[key];
  const file = await saveFile(req.file, 'branding', req.user.id);
  await q('update settings set value = $2 where key = $1', [key, JSON.stringify(file.id)]);
  await removeFile(old);
  await audit(undefined, req.user, 'settings.updated', 'settings', null, { image: key });
  res.json({ id: file.id });
});

// ---- Email -------------------------------------------------------------------------------
admin.get('/email-templates', only('admin'), async (_req, res) => res.json(await q('select * from email_templates order by key')));
admin.put('/email-templates/:key', only('admin'), async (req, res) => {
  const b = parse(z.object({ subject: zText(200), body: zText(10000) }), req.body);
  if (['welcome', 'password_reset'].includes(req.params.key) && !/\{\{\s*link\s*\}\}/.test(b.body)) fail(400, 'Keep {{link}} in this email. People need it to sign in.');
  found(await one('update email_templates set subject = $2, body = $3 where key = $1 returning key', [req.params.key, b.subject, b.body]), 'That template');
  await audit(undefined, req.user, 'template.updated', 'email_template', req.params.key);
  res.json({ ok: true });
});
admin.get('/outbox', only('admin'), async (req, res) => {
  const { size, offset } = paging(req.query);
  // The body is left out on purpose: password emails contain live links.
  const rows = await q(`select id, recipient, template, subject, status, last_error, created_at, sent_at from email_outbox order by id desc limit ${size} offset ${offset}`);
  const { count } = await one('select count(*) from email_outbox');
  res.json({ rows, count, size, ready: emailReady() });
});
admin.post('/outbox/:id/retry', only('admin'), async (req, res) => {
  found(await one(`update email_outbox set status = 'queued', attempts = 0, created_at = now(), next_attempt_at = now() where id = $1 and status in ('failed','expired') returning id`,
    [parse(zId, req.params.id)]), 'That email');
  res.json({ ok: true });
});

function recipients(user, f, count) {
  const w = new Where().add(`p.status = 'active' and p.wants_news`);
  if (!isAdmin(user)) w.add('p.department_id = ?', user.department_id);
  if (f.department_id) w.add('p.department_id = ?', f.department_id);
  if (f.role) w.add('p.role = ?', f.role);
  return q(`select ${count ? 'count(*)' : 'p.*'} from people p ${w.sql}`, w.params);
}
const audienceFields = { department_id: optional(zId), role: optional(z.enum(['volunteer', 'coordinator'])) };
admin.get('/broadcast/count', only('admin', 'coordinator'), async (req, res) => res.json((await recipients(req.user, parse(z.object(audienceFields), req.query), true))[0]));
admin.post('/broadcast', only('admin', 'coordinator'), async (req, res) => {
  const b = parse(z.object({ ...audienceFields, subject: zText(200), body: zText(10000) }), req.body);
  const people = await recipients(req.user, b);
  if (!people.length) fail(400, 'Nobody matches this audience.');
  await tx(async (c) => {
    for (const p of people) await queueEmail(c, p, 'broadcast', {}, { template: b });
    await audit(c, req.user, 'email.broadcast', 'email', null, { subject: b.subject, people: people.length, department_id: b.department_id, role: b.role });
  });
  res.json({ queued: people.length });
});

// ---- Audit log ---------------------------------------------------------------------------
admin.get('/audit', only('admin'), async (req, res) => {
  const f = parse(z.object({ action: optional(zText(40)), from: optional(zDate), to: optional(zDate), page: z.unknown().optional(), size: z.unknown().optional() }), req.query);
  const w = new Where();
  if (f.action) w.add('a.action like ?', `${f.action.replace(/[\\%_]/g, '\\$&')}%`);
  if (f.from) w.add('a.at >= ?::date', f.from);
  if (f.to) w.add('a.at < ?::date + 1', f.to);
  const { size, offset } = paging(req.query);
  const rows = await q(`select a.*, u.name as actor from audit_logs a left join users u on u.id = a.actor_id ${w.sql} order by a.id desc limit ${size} offset ${offset}`, w.params);
  const { count } = await one(`select count(*) from audit_logs a ${w.sql}`, w.params);
  res.json({ rows, count, size });
});

// ---- Import from Google Sheets -------------------------------------------------------------
const ALIASES = {
  name: ['name', 'full name', 'volunteer name'], email: ['email', 'email address', 'email id', 'e-mail'],
  mobile: ['mobile', 'phone', 'mobile number', 'phone number', 'contact number', 'whatsapp number'], dob: ['dob', 'date of birth', 'birthday'],
  gender: ['gender'], pronouns: ['pronouns', 'gender/pronouns'], city: ['city'], department: ['department', 'team'],
  occupation: ['occupation', 'college', 'profession', 'college/academics/profession', 'college/profession'],
  joined_on: ['joining date', 'joined', 'date joined', 'date of joining', 'joined on'], skills: ['skills'], availability: ['availability'],
  worked_on: ['date', 'date of volunteering', 'activity date', 'volunteering date'], activity: ['activity', 'task', 'activity name', 'work done'],
  hours: ['hours', 'number of hours', 'volunteering hours', 'total hours', 'no. of hours'], description: ['description', 'details', 'remarks'],
};
const NEEDS = { people: ['name', 'email', 'department'], hours: ['email', 'worked_on', 'activity', 'hours'] };

function sheetDate(value, order) {
  const v = (value || '').trim().split(/[ T]/)[0];
  if (!v) return null;
  const iso = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const parts = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!iso && !parts) return 'invalid';
  const [y, m, d] = iso ? iso.slice(1) : order === 'mdy' ? [parts[3], parts[1], parts[2]] : [parts[3], parts[2], parts[1]];
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

/** Checks the whole sheet first. Nothing is saved unless every row is good and `commit` is set. */
admin.post('/import', only('admin'), receive, async (req, res) => {
  const o = parse(z.object({
    kind: z.enum(['people', 'hours']), dates: z.enum(['dmy', 'mdy']).default('dmy'), commit: z.enum(['true', 'false']).default('false'),
    invite: z.enum(['true', 'false']).default('false'),
  }), req.body);
  if (!req.file) fail(400, 'Choose a CSV file first.');
  let raw;
  try {
    raw = parseCsv(req.file.buffer, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  } catch { fail(400, 'This file isn’t a CSV. In Google Sheets choose File, Download, Comma-separated values.'); }
  if (raw.length < 2) fail(400, 'This file has no rows.');
  if (raw.length > 50001) fail(400, 'Import at most 50,000 rows at a time.');
  const header = raw[0].map((h) => h.toLowerCase().replace(/\s+/g, ' ').trim());
  const at = Object.fromEntries(Object.entries(ALIASES).map(([k, names]) => [k, header.findIndex((h) => names.includes(h))]).filter(([, i]) => i >= 0));
  const missing = NEEDS[o.kind].filter((k) => !(k in at));
  if (missing.length) fail(400, `These columns are missing: ${missing.map((k) => ALIASES[k][0]).join(', ')}.`);

  const result = await tx(async (c) => {
    await q('select pg_advisory_xact_lock(7303)', [], c);
    const departments = new Map((await q('select id, name from departments', [], c)).map((d) => [d.name.toLowerCase(), d.id]));
    const known = new Map((await q('select id, email, department_id from people', [], c)).map((p) => [p.email.toLowerCase(), p]));
    const errors = [], good = [], seen = new Map();
    let skipped = 0;
    const schema = o.kind === 'people'
      ? z.object({ ...personFields, email: zEmail, joined_on: optional(zDate), department_id: zId })
      : z.object({ email: zEmail, worked_on: zDate.refine((d) => d <= today(), 'This is in the future'), activity: zText(200), hours: z.coerce.number().min(0.01).max(24), description: optional(zText(2000)) });
    raw.slice(1).forEach((cells, i) => {
      const row = Object.fromEntries(Object.entries(at).map(([k, col]) => [k, cells[col] ?? '']));
      const problem = (m) => errors.push({ row: i + 2, message: m });
      for (const k of ['dob', 'joined_on', 'worked_on']) if (k in row) row[k] = sheetDate(row[k], o.dates) ?? '';
      if (row.department) {
        row.department_id = departments.get(row.department.toLowerCase());
        if (!row.department_id) return problem(`There is no department called “${row.department}”. Add it in Settings first.`);
      } else if (o.kind === 'people') return problem('The department is empty.');
      const r = schema.safeParse(row);
      if (!r.success) {
        const issue = r.error.issues[0], key = issue.path[0];
        return problem(`${ALIASES[key]?.[0] || key}: ${issue.message}`);
      }
      const v = r.data;
      if (o.kind === 'people') {
        if (known.has(v.email) || seen.has(v.email)) { skipped++; return undefined; }
        seen.set(v.email, true);
        return good.push(v);
      }
      const person = known.get(v.email);
      if (!person) return problem(`Nobody here has the email ${v.email}. Import people first.`);
      const department = row.department_id || person.department_id;
      if (!department) return problem(`${v.email} has no department.`);
      // Two identical rows in one sheet are both kept; importing the same sheet again adds nothing.
      const id = [v.email, v.worked_on, v.activity.toLowerCase(), v.hours, v.description ?? ''].join('|');
      seen.set(id, (seen.get(id) || 0) + 1);
      return good.push({ ...v, user_id: person.id, department_id: department, key: sha(`${id}|${seen.get(id)}`) });
    });
    if (o.kind === 'hours' && good.length) {
      const done = new Set((await q('select import_key from hour_entries where import_key = any($1)', [good.map((g) => g.key)], c)).map((r) => r.import_key));
      skipped = good.filter((g) => done.has(g.key)).length;
      good.splice(0, good.length, ...good.filter((g) => !done.has(g.key)));
    }
    const out = { ready: good.length, skipped, errors: errors.slice(0, 100), error_count: errors.length, committed: false };
    if (o.commit !== 'true' || errors.length) return out;

    if (o.kind === 'people') {
      for (const { joined_on, ...v } of good) {
        const row = { ...v, joined_on: joined_on ?? today(), status: 'active' };
        const names = Object.keys(row);
        const { id } = await one(`insert into users (${names.join(',')}) values (${names.map((_, i) => `$${i + 1}`).join(',')}) returning id`, Object.values(row), c);
        if (o.invite === 'true') await welcome(c, await one('select * from people where id = $1', [id], c));
      }
    } else {
      for (const g of good) {
        await q(`insert into hour_entries (user_id, department_id, worked_on, activity, hours, description, status, review_note, reviewed_by, reviewed_at, import_key)
          values ($1,$2,$3,$4,$5,$6,'approved','Imported from earlier records',$7,now(),$8)`,
        [g.user_id, g.department_id, g.worked_on, g.activity, g.hours, g.description, req.user.id, g.key], c);
      }
      out.certificates = 0;
      // Certificates appear in people's accounts, but old milestones don't trigger a burst of emails.
      for (const id of [...new Set(good.map((g) => g.user_id))].sort((a, b) => a - b)) out.certificates += await awardMilestones(c, id, false);
    }
    await audit(c, req.user, `import.${o.kind}`, 'import', null, { rows: good.length, skipped });
    return { ...out, committed: true };
  });
  res.json(result);
});
