import { Router } from 'express';
import { z } from 'zod';
import { isAdmin, manages, only } from '../auth.js';
import { certificatePdf, issueCertificate } from '../certificates.js';
import { audit, one, q, tx } from '../db.js';
import { fail, fill, found, optional, paging, parse, settings, today, Where, zId, zText } from '../util.js';
import { visiblePerson } from './people.js';

export const certificates = Router();

const zType = z.enum(['appreciation', 'coordinator', 'training', 'custom']);

certificates.get('/certificates', async (req, res) => {
  const w = new Where();
  if (req.query.mine || req.user.role === 'volunteer') w.add('c.user_id = ?', req.user.id);
  else if (!isAdmin(req.user)) w.add('p.department_id = ?', req.user.department_id);
  if (req.query.q) {
    const like = `%${String(req.query.q).slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;
    w.add('(c.recipient ilike ? or c.number ilike ?)', like, like);
  }
  const { size, offset } = paging(req.query);
  const from = 'from certificates c join people p on p.id = c.user_id';
  const [rows, { count }] = await Promise.all([
    q(`select c.id, c.number, c.title, c.recipient, c.type, c.issued_on, c.revoked_at, c.user_id ${from} ${w.sql} order by c.id desc limit ${size} offset ${offset}`, w.params),
    one(`select count(*) ${from} ${w.sql}`, w.params),
  ]);
  res.json({ rows, count, size });
});

certificates.get('/certificates/:id/pdf', async (req, res) => {
  const cert = found(await one('select c.*, p.department_id from certificates c join people p on p.id = c.user_id where c.id = $1',
    [parse(zId, req.params.id)]), 'That certificate');
  if (cert.user_id !== req.user.id && !manages(req.user, cert.department_id)) fail(404, 'That certificate could not be found.');
  if (cert.revoked_at) fail(410, 'This certificate has been withdrawn.');
  res.type('pdf').attachment(`${cert.number}.pdf`).send(await certificatePdf(cert));
});

certificates.post('/certificates', only('admin'), async (req, res) => {
  const b = parse(z.object({ user_id: zId, type: zType, title: optional(zText(80)), reason: optional(zText(300)) }), req.body);
  const cert = await tx((c) => issueCertificate(c, req.user, b.user_id, b.type, { title: b.type === 'custom' ? b.title : null, vars: { reason: b.reason } }));
  res.status(201).json(cert);
});

certificates.post('/certificates/:id/:action', only('admin'), async (req, res, next) => {
  const { action } = req.params;
  if (!['revoke', 'restore'].includes(action)) return next();
  const revoke = action === 'revoke';
  const { reason } = parse(z.object({ reason: revoke ? zText(300) : z.unknown().optional() }), req.body);
  await tx(async (c) => {
    const row = await one(
      revoke ? 'update certificates set revoked_at = now(), revoke_reason = $2 where id = $1 and revoked_at is null returning id'
        : `update certificates set revoked_at = null, revoke_reason = $2 where id = $1 and revoked_at is not null
           and exists (select 1 from people where id = certificates.user_id) returning id`,
      [parse(zId, req.params.id), revoke ? reason : null], c);
    if (!row) fail(409, 'This certificate has already changed. Refresh and try again.');
    await audit(c, req.user, `certificate.${action}d`, 'certificate', row.id, { reason });
  });
  res.json({ ok: true });
});

certificates.get('/nominations', only('admin', 'coordinator'), async (req, res) => {
  res.json(await q(
    `select n.*, p.name, p.department, t.title, b.name as nominated_by_name from nominations n join people p on p.id = n.user_id
     join certificate_templates t on t.type = n.type left join users b on b.id = n.nominated_by
     where ($1::int is null or p.department_id = $1) order by n.status = 'pending' desc, n.id desc limit 100`,
    [isAdmin(req.user) ? null : req.user.department_id]));
});

certificates.post('/nominations', only('admin', 'coordinator'), async (req, res) => {
  const b = parse(z.object({ user_id: zId, type: z.enum(['appreciation', 'coordinator', 'training']), reason: zText(300) }), req.body);
  const p = await visiblePerson(req.user, b.user_id);
  if (p.id === req.user.id) fail(400, 'You can’t recommend yourself.');
  if (await one(`select 1 from nominations where user_id = $1 and type = $2 and status = 'pending'`, [p.id, b.type])) fail(409, 'This person already has the same recommendation waiting.');
  const row = await one('insert into nominations (user_id, type, reason, nominated_by) values ($1,$2,$3,$4) returning id', [p.id, b.type, b.reason, req.user.id]);
  await audit(undefined, req.user, 'nomination.added', 'nomination', row.id, { type: b.type });
  res.status(201).json(row);
});

certificates.post('/nominations/:id/decide', only('admin'), async (req, res) => {
  const { approve } = parse(z.object({ approve: z.boolean() }), req.body);
  await tx(async (c) => {
    const n = await one(`update nominations set status = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'pending' returning *`,
      [parse(zId, req.params.id), approve ? 'approved' : 'declined', req.user.id], c);
    if (!n) fail(409, 'This recommendation was already decided.');
    if (approve) await issueCertificate(c, req.user, n.user_id, n.type, { vars: { reason: n.reason } });
    await audit(c, req.user, `nomination.${approve ? 'approved' : 'declined'}`, 'nomination', n.id);
  });
  res.json({ ok: true });
});

certificates.get('/certificate-templates', only('admin'), async (_req, res) => res.json(await q('select * from certificate_templates order by title')));

certificates.put('/certificate-templates/:type', only('admin'), async (req, res) => {
  const b = parse(z.object({ title: zText(80), body: zText(500) }), req.body);
  found(await one('update certificate_templates set title = $2, body = $3 where type = $1 returning type', [req.params.type, b.title, b.body]), 'That template');
  await audit(undefined, req.user, 'template.updated', 'certificate_template', req.params.type);
  res.json({ ok: true });
});

certificates.get('/certificate-templates/:type/preview', only('admin'), async (req, res) => {
  const t = found(await one('select * from certificate_templates where type = $1', [req.params.type]), 'That template');
  const s = await settings();
  const vars = { org: s.org_name, name: 'Sample Volunteer', milestone: 100, hours: 100, department: 'Sample department', event: 'Sample event', reason: 'Sample reason.' };
  res.type('pdf').send(await certificatePdf({ number: 'SAMPLE', verify_code: 'sample', recipient: 'Sample Volunteer', title: t.title, body: fill(t.body, vars), issued_on: today() }));
});
