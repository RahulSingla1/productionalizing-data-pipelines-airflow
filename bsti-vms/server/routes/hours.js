import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { isAdmin, manages, only } from '../auth.js';
import { awardMilestones } from '../certificates.js';
import { audit, one, q, tx } from '../db.js';
import { receive, removeFile, saveFile } from '../files.js';
import { queueEmail } from '../mailer.js';
import { fail, found, longDate, optional, paging, parse, today, Where, zDate, zId, zText } from '../util.js';

export const hours = Router();

const zEntry = z.object({
  worked_on: zDate.refine((d) => d <= today(), 'This can’t be in the future'),
  department_id: zId, kind: z.enum(['volunteering', 'coordination']).default('volunteering'), activity: zText(200),
  hours: z.coerce.number().min(0.25, 'Enter at least 0.25').max(24, 'A day has 24 hours').multipleOf(0.25, 'Use quarter hours, e.g. 1.5 or 2.25'),
  description: optional(zText(2000)),
});

async function checkEntry(client, userId, entry, exceptId = 0) {
  await q('select 1 from users where id = $1 for no key update', [userId], client);
  if (!(await one('select 1 from departments where id = $1 and active', [entry.department_id], client))) fail(400, 'Choose a department.');
  const { used } = await one(
    `select coalesce(sum(hours), 0) as used from hour_entries where user_id = $1 and worked_on = $2 and status <> 'rejected' and id <> $3`,
    [userId, entry.worked_on, exceptId], client);
  if (used + entry.hours > 24) fail(400, `You already have ${used} hours on ${longDate(entry.worked_on)}. A day can’t go over 24.`);
}

const SELECT = `select h.*, p.name, p.volunteer_code, d.name as department, r.name as reviewer
  from hour_entries h join people p on p.id = h.user_id join departments d on d.id = h.department_id
  left join users r on r.id = h.reviewed_by`;

hours.get('/hours', async (req, res) => {
  const f = parse(z.object({
    mine: z.unknown().optional(), user_id: optional(zId), department_id: optional(zId), q: optional(zText(100)),
    status: optional(z.enum(['pending', 'approved', 'rejected', 'revision'])), from: optional(zDate), to: optional(zDate),
    page: z.unknown().optional(), size: z.unknown().optional(),
  }), req.query);
  const w = new Where();
  if (f.mine || req.user.role === 'volunteer') w.add('h.user_id = ?', req.user.id);
  else if (!isAdmin(req.user)) w.add('h.department_id = ?', req.user.department_id);
  if (f.user_id) w.add('h.user_id = ?', f.user_id);
  if (f.department_id) w.add('h.department_id = ?', f.department_id);
  if (f.status) w.add('h.status = ?', f.status);
  if (f.from) w.add('h.worked_on >= ?', f.from);
  if (f.to) w.add('h.worked_on <= ?', f.to);
  if (f.q) { const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`; w.add('(p.name ilike ? or p.volunteer_code ilike ? or h.activity ilike ?)', like, like, like); }
  const { size, offset } = paging(req.query);
  const order = f.status === 'pending' ? 'h.created_at, h.id' : 'h.worked_on desc, h.id desc';
  const [rows, { count }] = await Promise.all([
    q(`${SELECT} ${w.sql} order by ${order} limit ${size} offset ${offset}`, w.params),
    one(`select count(*) from hour_entries h join people p on p.id = h.user_id ${w.sql}`, w.params),
  ]);
  res.json({ rows, count, size });
});

hours.post('/hours', receive, async (req, res) => {
  if (req.user.set_status === 'alumni') fail(403, 'Alumni accounts can’t add hours.');
  const e = parse(zEntry, req.body);
  if (e.kind === 'coordination' && req.user.role === 'volunteer') fail(403, 'Only coordinators can log coordination hours.');
  const proof = req.file && (await saveFile(req.file, 'proof', req.user.id));
  try {
    const row = await tx(async (c) => {
      await checkEntry(c, req.user.id, e);
      const r = await one(
        `insert into hour_entries (user_id, department_id, kind, worked_on, activity, hours, description, proof_file)
         values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [req.user.id, e.department_id, e.kind, e.worked_on, e.activity, e.hours, e.description, proof?.id ?? null], c);
      await audit(c, req.user, 'hours.submitted', 'hours', r.id, { hours: e.hours, worked_on: e.worked_on });
      return r;
    });
    res.status(201).json(row);
  } catch (err) {
    await removeFile(proof?.id);
    throw err;
  }
});

/** Owners can change an entry until it's decided. Approved hours change only through an admin. */
hours.patch('/hours/:id', receive, async (req, res) => {
  const e = parse(zEntry, req.body);
  const id = parse(zId, req.params.id);
  const seen = found(await one('select * from hour_entries where id = $1', [id]), 'That entry');
  const owner = seen.user_id === req.user.id;
  if (!owner && !isAdmin(req.user)) fail(404, 'That entry could not be found.');
  if (e.kind === 'coordination' && req.user.role === 'volunteer') fail(403, 'Only coordinators can log coordination hours.');
  const proof = req.file && (await saveFile(req.file, 'proof', seen.user_id));
  try {
    await tx(async (c) => {
      const old = await one('select * from hour_entries where id = $1 for update', [id], c);
      if (!old) fail(409, 'This entry was deleted.');
      await checkEntry(c, seen.user_id, e, id);
      const open = ['pending', 'revision'].includes(old.status);
      if (!open && !isAdmin(req.user)) fail(403, `These hours are already ${old.status}. Ask an admin if something is wrong.`);
      // An admin fixing their own approved hours would be approving themselves.
      if (!open && owner) fail(403, 'Another admin has to change your own reviewed hours.');
      await q(
        `update hour_entries set worked_on=$2, department_id=$3, kind=$4, activity=$5, hours=$6, description=$7,
           proof_file=coalesce($8, proof_file), status = case when status = 'revision' then 'pending' else status end where id = $1`,
        [id, e.worked_on, e.department_id, e.kind, e.activity, e.hours, e.description, proof?.id ?? null], c);
      await audit(c, req.user, 'hours.edited', 'hours', id, { status: old.status, hours: [old.hours, e.hours], worked_on: [old.worked_on, e.worked_on] });
      if (old.status === 'approved') await awardMilestones(c, old.user_id);
    });
  } catch (err) {
    await removeFile(proof?.id);
    throw err;
  }
  if (proof) await removeFile(seen.proof_file);
  res.json({ ok: true });
});

hours.delete('/hours/:id', async (req, res) => {
  const row = await one(`delete from hour_entries where id = $1 and user_id = $2 and status in ('pending','revision') returning *`,
    [parse(zId, req.params.id), req.user.id]);
  if (!row) fail(409, 'Only your own entries that are still open can be deleted.');
  await removeFile(row.proof_file);
  await audit(undefined, req.user, 'hours.deleted', 'hours', row.id, { hours: row.hours, worked_on: row.worked_on });
  res.json({ ok: true });
});

/** Reviews one or many entries: all of them succeed or none do. */
hours.post('/hours/review', only('admin', 'coordinator'), async (req, res) => {
  const { ids, status, note } = parse(z.object({
    ids: z.array(zId).min(1).max(200), status: z.enum(['approved', 'rejected', 'revision']), note: optional(zText(1000)),
  }), req.body);
  if (status !== 'approved' && !note) fail(400, status === 'rejected' ? 'Give a reason for rejecting.' : 'Say what needs to change.');
  const certificates = await tx(async (c) => {
    const rows = await q('select * from hour_entries where id = any($1) order by id for update', [ids], c);
    if (rows.length !== new Set(ids).size) fail(404, 'Some of these entries no longer exist. Refresh and try again.');
    for (const r of rows) {
      if (!manages(req.user, r.department_id)) fail(403, 'You can only review hours in your own department.');
      if (r.user_id === req.user.id) fail(403, 'You can’t review your own hours. Another coordinator or an admin has to.');
      if (r.status !== 'pending' && !isAdmin(req.user)) fail(409, 'Some of these entries were already reviewed. Refresh and try again.');
    }
    for (const r of rows) {
      if (r.status === status) continue;
      await q('update hour_entries set status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now() where id = $1',
        [r.id, status, note, req.user.id], c);
      await audit(c, req.user, `hours.${status}`, 'hours', r.id, { was: r.status, hours: r.hours, note });
      const user = await one('select * from people where id = $1', [r.user_id], c);
      if (user) {
        await queueEmail(c, user, `hours_${status}`,
          { hours: r.hours, activity: r.activity, date: longDate(r.worked_on), reason: note, link: `${config.appUrl}/hours` });
      }
    }
    let issued = 0;
    // Sorted so that two reviewers can never wait on each other's locks.
    if (status === 'approved') {
      const live = await q('select id from people where id = any($1) order by id', [rows.map((r) => r.user_id)], c);
      for (const { id } of live) issued += await awardMilestones(c, id);
    }
    return issued;
  });
  res.json({ ok: true, certificates });
});
