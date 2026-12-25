import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { isAdmin, manages, only, passwordLink } from '../auth.js';
import { audit, one, q, tx } from '../db.js';
import { receive, removeFile, saveFile } from '../files.js';
import { queueEmail } from '../mailer.js';
import { fail, found, optional, paging, parse, today, Where, zDate, zEmail, zId, zText } from '../util.js';

export const people = Router();

export const personFields = {
  name: zText(120), mobile: optional(z.string().trim().regex(/^\+?[\d ()-]{7,20}$/, 'Enter a valid phone number')),
  dob: optional(zDate.refine((d) => d < today(), 'This must be in the past')),
  gender: optional(zText(40)), pronouns: optional(zText(40)), occupation: optional(zText(160)), city: optional(zText(80)),
  emergency_name: optional(zText(120)),
  emergency_phone: optional(z.string().trim().regex(/^\+?[\d ()-]{7,20}$/, 'Enter a valid phone number')),
  skills: optional(zText(500)), availability: optional(zText(200)),
};
const adminFields = {
  email: zEmail, department_id: optional(zId), position: zText(80), joined_on: zDate,
  role: z.enum(['volunteer', 'coordinator', 'admin']), status: z.enum(['active', 'inactive', 'alumni']),
};

/** Loads a person if the viewer may see them. Out-of-scope people look the same as missing ones. */
export async function visiblePerson(viewer, id, client) {
  const p = found(await one('select * from people where id = $1', [parse(zId, id)], client), 'That person');
  if (p.id !== viewer.id && !manages(viewer, p.department_id)) fail(404, 'That person could not be found.');
  if (p.set_status === 'pending' && !isAdmin(viewer)) fail(404, 'That person could not be found.');
  return p;
}

const duplicateEmail = (e) => {
  if (e.code === '23505' && e.constraint === 'users_email') fail(409, 'Someone already uses that email address.');
  throw e;
};

const APPROVED = `(select coalesce(sum(h.hours), 0) from hour_entries h where h.user_id = p.id and h.status = 'approved')`;
const LAST = `(select max(h.worked_on) from hour_entries h where h.user_id = p.id and h.status = 'approved')`;

people.get('/people', only('admin', 'coordinator'), async (req, res) => {
  const f = parse(z.object({
    q: optional(zText(100)), status: optional(z.enum(['pending', 'active', 'inactive', 'alumni', 'quiet'])),
    role: optional(z.enum(['volunteer', 'coordinator', 'admin'])), department_id: optional(zId), city: optional(zText(80)),
    min_hours: optional(z.coerce.number().min(0)), joined_from: optional(zDate), joined_to: optional(zDate),
    sort: optional(z.enum(['name', 'hours', 'joined'])), page: z.unknown().optional(), size: z.unknown().optional(),
  }), req.query);
  const w = new Where();
  if (!isAdmin(req.user)) w.add(`p.department_id = ? and p.set_status <> 'pending'`, req.user.department_id);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
    w.add('(p.name ilike ? or p.volunteer_code ilike ? or p.email ilike ? or p.mobile ilike ?)', like, like, like, like);
  }
  if (f.status === 'quiet') {
    w.add(`p.status = 'active' and p.joined_on < current_date - (select value::int from settings where key = 'quiet_after_days')
      and not exists (select 1 from hour_entries h where h.user_id = p.id and h.status in ('approved','pending')
        and h.worked_on >= current_date - (select value::int from settings where key = 'quiet_after_days'))`);
  } else if (f.status) w.add('p.status = ?', f.status);
  else w.add(`p.status <> 'pending'`);
  if (f.role) w.add('p.role = ?', f.role);
  if (f.department_id) w.add('p.department_id = ?', f.department_id);
  if (f.city) w.add('p.city ilike ?', `%${f.city.replace(/[\\%_]/g, '\\$&')}%`);
  if (f.min_hours) w.add(`${APPROVED} >= ?`, f.min_hours);
  if (f.joined_from) w.add('p.joined_on >= ?', f.joined_from);
  if (f.joined_to) w.add('p.joined_on <= ?', f.joined_to);
  const order = { hours: 'hours desc, p.name', joined: 'p.joined_on desc, p.id desc' }[f.sort] || 'p.name, p.id';
  const { size, offset } = paging(req.query);
  const [rows, { count }] = await Promise.all([
    q(`select p.id, p.volunteer_code, p.name, p.email, p.mobile, p.city, p.department, p.position, p.role, p.status, p.joined_on,
         p.photo_file, p.created_at, ${APPROVED} as hours, ${LAST} as last_activity
       from people p ${w.sql} order by ${order} limit ${size} offset ${offset}`, w.params),
    one(`select count(*) from people p ${w.sql}`, w.params),
  ]);
  res.json({ rows, count, size });
});

people.get('/people/:id', async (req, res) => {
  const p = await visiblePerson(req.user, req.params.id);
  // Coordinators need contact details, not everyone's date of birth.
  if (p.id !== req.user.id && !isAdmin(req.user)) delete p.dob;
  const [totals, certificates, breaks, recent, meetings] = await Promise.all([
    one(`select coalesce(sum(hours) filter (where status = 'approved'), 0) as hours,
           count(*) filter (where status = 'approved') as activities from hour_entries where user_id = $1`, [p.id]),
    q('select id, number, title, issued_on, revoked_at from certificates where user_id = $1 order by id desc', [p.id]),
    q('select id, starts_on, ends_on, reason from inactivity_periods where user_id = $1 order by starts_on desc', [p.id]),
    q(`select id, worked_on, activity, hours, status from hour_entries where user_id = $1 order by worked_on desc, id desc limit 10`, [p.id]),
    one('select count(*) from meeting_people where user_id = $1 and attended', [p.id]),
  ]);
  res.json({ ...p, ...totals, meetings_attended: meetings.count, certificates, breaks, recent });
});

const insertPerson = async (client, fields) => {
  const names = Object.keys(fields);
  const { id } = await one(`insert into users (${names.join(',')}) values (${names.map((_, i) => `$${i + 1}`).join(',')}) returning id`,
    Object.values(fields), client).catch(duplicateEmail);
  return one('select * from people where id = $1', [id], client);
};

export async function welcome(client, person) {
  const link = await passwordLink(client, person.id, 7 * 24);
  await queueEmail(client, person, 'welcome', { code: person.volunteer_code, link });
}

const checkRole = (role, departmentId) => {
  if (role === 'coordinator' && !departmentId) fail(400, 'Choose a department for this coordinator.');
};

people.post('/people', only('admin'), async (req, res) => {
  const { status, ...fields } = parse(z.object({
    ...personFields, ...adminFields, status: z.unknown().optional(),
    position: adminFields.position.default('Volunteer'), joined_on: optional(zDate), role: adminFields.role.default('volunteer'),
  }), req.body);
  checkRole(fields.role, fields.department_id);
  fields.joined_on ??= today();
  const person = await tx(async (c) => {
    const p = await insertPerson(c, { ...fields, status: 'active' });
    await audit(c, req.user, 'person.added', 'person', p.id, { role: p.role });
    await welcome(c, p);
    return p;
  });
  res.status(201).json(person);
});

people.post('/people/:id/approve', only('admin'), async (req, res) => {
  await tx(async (c) => {
    const row = await one(`update users set status = 'active', joined_on = current_date where id = $1 and status = 'pending' returning id`,
      [parse(zId, req.params.id)], c);
    if (!row) fail(409, 'This registration has already been dealt with.');
    await audit(c, req.user, 'person.approved', 'person', row.id);
    await welcome(c, await one('select * from people where id = $1', [row.id], c));
  });
  res.json({ ok: true });
});

people.post('/people/:id/decline', only('admin'), async (req, res) => {
  await tx(async (c) => {
    // A declined applicant's personal details aren't kept.
    const row = await one(`delete from users where id = $1 and status = 'pending' returning id`, [parse(zId, req.params.id)], c);
    if (!row) fail(409, 'This registration has already been dealt with.');
    await audit(c, req.user, 'person.declined', 'person', row.id);
  });
  res.json({ ok: true });
});

people.post('/people/:id/password-link', only('admin'), async (req, res) => {
  const p = await visiblePerson(req.user, req.params.id);
  if (p.set_status === 'pending') fail(400, 'Approve this person first.');
  const link = await tx(async (c) => {
    await audit(c, req.user, 'password.link_created', 'person', p.id);
    return passwordLink(c, p.id, 24);
  });
  res.json({ link });
});

people.patch('/people/:id', async (req, res) => {
  const before = await visiblePerson(req.user, req.params.id);
  const admin = isAdmin(req.user), self = before.id === req.user.id;
  if (!admin && !self) fail(403, 'Only the person or an admin can edit this profile.');
  if (before.set_status === 'pending') fail(400, 'Approve this person first.');
  const shape = { ...personFields, ...(self && { wants_news: z.boolean() }), ...(admin && adminFields) };
  const patch = parse(z.object(shape).partial(), req.body);
  // Optional fields left out of the request must stay as they are, not become blank.
  for (const k of Object.keys(patch)) if (!(k in req.body)) delete patch[k];
  if (!Object.keys(patch).length) return res.json(before);
  if (self && ((patch.role && patch.role !== 'admin' && admin) || (patch.status && patch.status !== 'active'))) {
    fail(400, 'Another admin has to change your own role or status.');
  }
  const next = { ...before, status: before.set_status, ...patch };
  if (next.status === 'alumni') { patch.role = 'volunteer'; next.role = 'volunteer'; }
  checkRole(next.role, next.department_id);

  await tx(async (c) => {
    const names = Object.keys(patch);
    await q(`update users set ${names.map((n, i) => `${n} = $${i + 2}`).join(', ')} where id = $1`, [before.id, ...Object.values(patch)], c)
      .catch(duplicateEmail);
    // Which fields changed is worth keeping. Old values are not, except for access and status.
    const changed = names.filter((n) => patch[n] !== (n === 'status' ? before.set_status : before[n]));
    const track = Object.fromEntries(['role', 'status', 'department_id'].filter((n) => changed.includes(n))
      .map((n) => [n, [n === 'status' ? before.set_status : before[n], patch[n]]]));
    if (changed.length) await audit(c, req.user, 'person.updated', 'person', before.id, { fields: changed, ...track });
    if (changed.includes('email')) await q('delete from password_tokens where user_id = $1', [before.id], c);

    const after = await one('select * from people where id = $1', [before.id], c);
    if (changed.includes('status') && next.status === 'alumni') {
      const { hours } = await one(`select coalesce(sum(hours),0) as hours from hour_entries where user_id = $1 and status = 'approved'`, [before.id], c);
      await queueEmail(c, after, 'exit', { hours });
      await q(`delete from meeting_people mp using meetings m where m.id = mp.meeting_id and m.starts_at > now() and mp.user_id = $1`, [before.id], c);
    } else {
      const promoted = changed.includes('role') && next.role === 'coordinator' && before.role === 'volunteer';
      if (promoted) {
        await q(`insert into nominations (user_id, type, reason, nominated_by) values ($1, 'coordinator', '', $2)`, [before.id, req.user.id], c);
        if (!changed.includes('position') && before.position === 'Volunteer') {
          await q(`update users set position = 'Coordinator' where id = $1`, [before.id], c);
          after.position = 'Coordinator';
        }
      }
      if (promoted || changed.includes('position')) await queueEmail(c, after, 'role_change', { position: after.position });
    }
    if (changed.includes('department_id')) {
      await q(`delete from meeting_people mp using meetings m where m.id = mp.meeting_id and m.starts_at > now()
               and m.department_id is not null and m.department_id is distinct from $2 and mp.user_id = $1`, [before.id, next.department_id], c);
    }
  });
  res.json(await one('select * from people where id = $1', [before.id]));
});

people.post('/people/:id/photo', receive, async (req, res) => {
  const p = await visiblePerson(req.user, req.params.id);
  if (p.id !== req.user.id && !isAdmin(req.user)) fail(403, 'Only the person or an admin can change this photo.');
  const file = await saveFile(req.file, 'photo', p.id);
  await q('update users set photo_file = $1 where id = $2', [file.id, p.id]);
  await removeFile(p.photo_file);
  res.json({ photo_file: file.id });
});

// Breaks: a volunteer can set their own, a coordinator can set one for their department.
const zBreak = z.object({ starts_on: zDate, ends_on: zDate, reason: optional(zText(300)) })
  .refine((b) => b.ends_on >= b.starts_on, 'The end date must be on or after the start date.');

people.post('/people/:id/breaks', async (req, res) => {
  const p = await visiblePerson(req.user, req.params.id);
  const b = parse(zBreak, req.body);
  if (b.ends_on < today()) fail(400, 'The end date is already in the past.');
  await tx(async (c) => {
    await q('select 1 from users where id = $1 for no key update', [p.id], c);
    if (await one('select 1 from inactivity_periods where user_id = $1 and starts_on <= $3 and ends_on >= $2', [p.id, b.starts_on, b.ends_on], c)) {
      fail(409, 'These dates overlap another break.');
    }
    const { id } = await one('insert into inactivity_periods (user_id, starts_on, ends_on, reason, created_by) values ($1,$2,$3,$4,$5) returning id',
      [p.id, b.starts_on, b.ends_on, b.reason, req.user.id], c);
    await audit(c, req.user, 'break.added', 'person', p.id, { break: id, starts_on: b.starts_on, ends_on: b.ends_on });
  });
  res.status(201).json({ ok: true });
});

/** Ends a current break today, or cancels one that hasn't started. */
people.post('/people/:id/breaks/:breakId/end', async (req, res) => {
  const p = await visiblePerson(req.user, req.params.id);
  await tx(async (c) => {
    const args = [parse(zId, req.params.breakId), p.id];
    const cut = await one(`update inactivity_periods set ends_on = current_date - 1
      where id = $1 and user_id = $2 and starts_on < current_date and ends_on >= current_date returning id`, args, c);
    const gone = cut || await one('delete from inactivity_periods where id = $1 and user_id = $2 and starts_on >= current_date returning id', args, c);
    if (!gone) fail(409, 'This break is already over.');
    await audit(c, req.user, 'break.ended', 'person', p.id, { break: gone.id });
  });
  res.json({ ok: true });
});

// Privacy: everyone can take a copy of their data, and an admin can erase someone on request.
people.get('/people/:id/export', async (req, res) => {
  const p = await visiblePerson(req.user, req.params.id);
  if (p.id !== req.user.id && !isAdmin(req.user)) fail(403, 'Only the person or an admin can download this.');
  const rows = (sql) => q(sql, [p.id]);
  const data = {
    profile: p,
    hours: await rows('select worked_on, activity, hours, description, status, review_note from hour_entries where user_id = $1 order by worked_on'),
    certificates: await rows('select number, title, body, issued_on, revoked_at from certificates where user_id = $1'),
    breaks: await rows('select starts_on, ends_on, reason from inactivity_periods where user_id = $1'),
    meetings: await rows('select m.title, m.starts_at, mp.rsvp, mp.attended from meeting_people mp join meetings m on m.id = mp.meeting_id where mp.user_id = $1'),
  };
  await audit(undefined, req.user, 'person.exported', 'person', p.id);
  res.attachment(`${p.volunteer_code}.json`).send(JSON.stringify(data, null, 2));
});

people.post('/people/:id/erase', only('admin'), async (req, res) => {
  const p = await visiblePerson(req.user, req.params.id);
  if (p.id === req.user.id) fail(400, 'Another admin has to erase your account.');
  if (req.body?.confirm !== p.volunteer_code) fail(400, `Type ${p.volunteer_code} to confirm.`);
  const files = await q(`select id from files where kind in ('photo','proof') and owner_id = $1`, [p.id]);
  await tx(async (c) => {
    // Hours stay so organisation totals remain true, but nothing links them to a person any more.
    await q(`update users set name = 'Former volunteer', email = concat('erased-', id, '@invalid'), role = 'volunteer', status = 'alumni',
      mobile = null, dob = null, gender = null, pronouns = null, occupation = null, city = null, emergency_name = null,
      emergency_phone = null, skills = null, availability = null, photo_file = null, password_hash = null,
      erased_at = now() where id = $1`, [p.id], c);
    await q(`update hour_entries set description = null, proof_file = null, import_key = null,
      review_note = case when review_note is null then null else 'Erased' end where user_id = $1`, [p.id], c);
    await q(`update certificates set recipient = 'Erased', body = '', revoked_at = coalesce(revoked_at, now()), revoke_reason = 'Erased on request' where user_id = $1`, [p.id], c);
    await q(`update nominations set reason = null, status = case when status = 'pending' then 'declined' else status end where user_id = $1`, [p.id], c);
    for (const t of ['sessions', 'password_tokens', 'inactivity_periods', 'email_outbox', 'meeting_people']) await q(`delete from ${t} where user_id = $1`, [p.id], c);
    await audit(c, req.user, 'person.erased', 'person', p.id);
  });
  for (const f of files) await removeFile(f.id);
  res.json({ ok: true });
});
