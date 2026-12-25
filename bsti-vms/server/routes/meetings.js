import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { isAdmin, only } from '../auth.js';
import { issueCertificate } from '../certificates.js';
import { audit, one, q, tx } from '../db.js';
import { sendInvites, syncAudience } from '../jobs.js';
import { meetingVars, queueEmail } from '../mailer.js';
import { fail, found, optional, paging, parse, zDate, zId, zText } from '../util.js';

export const meetings = Router();

const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time');
const zLink = z.url({ protocol: /^https?$/, error: 'Enter a full link starting with https://' }).max(500);
const base = { title: zText(150), date: zDate, start: zTime, end: zTime, location: optional(zText(300)), agenda: optional(zText(3000)) };
const zNew = z.object({
  ...base, type: z.enum(['monthly', 'quarterly', 'departmental', 'event']), department_id: optional(zId),
  repeat: z.coerce.number().int().min(1).max(12).default(1),
});

const canManage = (user, m) => isAdmin(user) || (user.role === 'coordinator' && m.type === 'departmental' && m.department_id === user.department_id);
const canSee = (user, m) => isAdmin(user) || m.department_id == null || m.department_id === user.department_id;

/** "Second Sunday" stays the second Sunday. A fifth weekday falls back to the last one. */
export function sameWeekday(date, monthsLater) {
  const d = new Date(`${date}T00:00:00Z`);
  const nth = Math.ceil(d.getUTCDate() / 7);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthsLater, 1));
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  let day = 1 + ((d.getUTCDay() - first.getUTCDay() + 7) % 7) + (nth - 1) * 7;
  if (day > days) day -= 7;
  first.setUTCDate(day);
  return first.toISOString().slice(0, 10);
}

const SELECT = `select m.*, d.name as department, mp.rsvp, mp.attended, (mp.user_id is not null) as invited from meetings m
  left join departments d on d.id = m.department_id left join meeting_people mp on mp.meeting_id = m.id and mp.user_id = $1`;

meetings.get('/meetings', async (req, res) => {
  const past = req.query.when === 'past';
  const { size, offset } = paging(req.query);
  const where = `where (m.department_id is null or $2 or m.department_id = $3) and m.ends_at ${past ? '<=' : '>'} now() ${past ? '' : 'and m.cancelled_at is null'}`;
  const args = [req.user.id, isAdmin(req.user), req.user.department_id];
  const rows = await q(`${SELECT} ${where} order by m.starts_at ${past ? 'desc' : ''} limit ${size + 1} offset ${offset}`, args);
  res.json({ rows: rows.slice(0, size), more: rows.length > size });
});

async function load(req, manage = false) {
  const m = found(await one(`${SELECT} where m.id = $2`, [req.user.id, parse(zId, req.params.id)]), 'That meeting');
  if (!canSee(req.user, m)) fail(404, 'That meeting could not be found.');
  if (manage && !canManage(req.user, m)) fail(403, 'You don’t have permission to change this meeting.');
  return m;
}

meetings.get('/meetings/:id', async (req, res) => {
  if (new Date((await load(req)).starts_at) > new Date()) await syncAudience();
  const m = await load(req);
  m.can_manage = canManage(req.user, m);
  if (m.can_manage) {
    m.people = await q(`select p.id, p.name, p.department, mp.rsvp, mp.attended from meeting_people mp join people p on p.id = mp.user_id
      where mp.meeting_id = $1 order by p.name`, [m.id]);
  }
  const stamp = (d) => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, '');
  m.google_link = `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: 'TEMPLATE', text: m.title, dates: `${stamp(m.starts_at)}/${stamp(m.ends_at)}`, location: m.location || '', details: m.agenda || '',
  })}`;
  res.json(m);
});

const instants = (client, date, start, end) =>
  one('select ($1::date + $2::time) at time zone $4 as s, ($1::date + $3::time) at time zone $4 as e', [date, start, end, config.timezone], client);

meetings.post('/meetings', only('admin', 'coordinator'), async (req, res) => {
  const b = parse(zNew, req.body);
  if (b.type === 'departmental') b.department_id ??= req.user.department_id;
  else b.department_id = null;
  if (b.type === 'departmental' && !b.department_id) fail(400, 'Choose a department.');
  if (!canManage(req.user, b)) fail(403, 'Coordinators can set up meetings for their own department only.');
  if (b.end <= b.start) fail(400, 'The end time must be after the start time.');
  const step = b.type === 'quarterly' ? 3 : 1;
  const ids = await tx(async (c) => {
    const out = [];
    for (let i = 0; i < b.repeat; i++) {
      const { s, e } = await instants(c, i ? sameWeekday(b.date, i * step) : b.date, b.start, b.end);
      if (s < new Date()) fail(400, 'Choose a time in the future.');
      const m = await one(`insert into meetings (type, title, department_id, starts_at, ends_at, location, agenda, created_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [b.type, b.title, b.department_id, s, e, b.location, b.agenda, req.user.id], c);
      await audit(c, req.user, 'meeting.created', 'meeting', m.id, { title: b.title, starts_at: s });
      out.push(m.id);
    }
    await sendInvites(c);
    return out;
  });
  res.status(201).json({ id: ids[0], ids });
});

meetings.patch('/meetings/:id', async (req, res) => {
  const m = await load(req, true);
  if (m.cancelled_at) fail(409, 'This meeting was cancelled.');
  if (new Date(m.starts_at) < new Date()) fail(409, 'This meeting has already started. You can still add minutes and attendance.');
  const b = parse(z.object(base), req.body);
  if (b.end <= b.start) fail(400, 'The end time must be after the start time.');
  await tx(async (c) => {
    const { s, e } = await instants(c, b.date, b.start, b.end);
    if (s < new Date()) fail(400, 'Choose a time in the future.');
    const moved = +s !== +new Date(m.starts_at) || +e !== +new Date(m.ends_at) || b.location !== m.location;
    // A new sequence number makes calendars replace the old invite and sends everyone the update.
    await q('update meetings set title=$2, starts_at=$3, ends_at=$4, location=$5, agenda=$6, sequence = sequence + $7 where id = $1',
      [m.id, b.title, s, e, b.location, b.agenda, moved ? 1 : 0], c);
    await audit(c, req.user, 'meeting.updated', 'meeting', m.id, { moved });
    await sendInvites(c);
  });
  res.json({ ok: true });
});

meetings.post('/meetings/:id/cancel', async (req, res) => {
  const m = await load(req, true);
  if (m.cancelled_at || new Date(m.starts_at) < new Date()) fail(409, 'Only upcoming meetings can be cancelled.');
  await tx(async (c) => {
    const row = await one('update meetings set cancelled_at = now(), sequence = sequence + 1 where id = $1 and cancelled_at is null returning *', [m.id], c);
    if (!row) return;
    await q(`delete from email_outbox where status = 'queued' and (dedupe_key like $1 or dedupe_key like $2)`, [`invite:${m.id}:%`, `remind%:${m.id}:%`], c);
    // Only people who were actually sent an invite need to hear that it's off.
    const people = await q(`select p.* from people p where exists (select 1 from email_outbox o where o.user_id = p.id and o.dedupe_key like $1)`, [`invite:${m.id}:%`], c);
    for (const p of people) await queueEmail(c, p, 'meeting_cancelled', meetingVars(row), { calendar: row, dedupe: `cancel:${m.id}:${p.id}` });
    await audit(c, req.user, 'meeting.cancelled', 'meeting', m.id);
  });
  res.json({ ok: true });
});

meetings.post('/meetings/:id/rsvp', async (req, res) => {
  const m = await load(req);
  const { rsvp } = parse(z.object({ rsvp: z.enum(['yes', 'no', 'maybe']) }), req.body);
  if (m.cancelled_at || new Date(m.starts_at) < new Date()) fail(409, 'This meeting is no longer taking replies.');
  await q(`insert into meeting_people (meeting_id, user_id, rsvp) values ($1,$2,$3)
    on conflict (meeting_id, user_id) do update set rsvp = excluded.rsvp`, [m.id, req.user.id, rsvp]);
  res.json({ ok: true });
});

meetings.post('/meetings/:id/record', async (req, res) => {
  const m = await load(req, true);
  if (new Date(m.starts_at) > new Date()) fail(409, 'You can add attendance and minutes once the meeting has started.');
  const b = parse(z.object({ minutes: optional(zText(20000)), recording_url: optional(zLink), attended: z.array(zId).max(20000) }), req.body);
  await tx(async (c) => {
    await q('update meetings set minutes = $2, recording_url = $3 where id = $1', [m.id, b.minutes, b.recording_url], c);
    await q('update meeting_people set attended = (user_id = any($2)) where meeting_id = $1', [m.id, b.attended], c);
    await audit(c, req.user, 'meeting.recorded', 'meeting', m.id, { attended: b.attended.length });
  });
  res.json({ ok: true });
});

meetings.post('/meetings/:id/certificates', only('admin'), async (req, res) => {
  const m = await load(req, true);
  if (m.type !== 'event') fail(400, 'Participation certificates are for events.');
  const issued = await tx(async (c) => {
    let n = 0;
    for (const p of await q('select p.id from meeting_people mp join people p on p.id = mp.user_id where mp.meeting_id = $1 and mp.attended order by p.id', [m.id], c)) {
      if (await issueCertificate(c, req.user, p.id, 'event', { vars: { event: m.title }, meetingId: m.id })) n++;
    }
    return n;
  });
  res.json({ issued });
});
