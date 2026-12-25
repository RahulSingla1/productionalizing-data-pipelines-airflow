import { Router } from 'express';
import PDFKit from 'pdfkit';
import writeExcel from 'write-excel-file/node';
import { z } from 'zod';
import { FONTS } from '../certificates.js';
import { isAdmin } from '../auth.js';
import { audit, one, q } from '../db.js';
import { fail, longDate, optional, parse, settings, today, Where, zDate, zId } from '../util.js';

export const insights = Router();

const BADGES = [[1, 'First hour'], [10, '10 hours'], [50, '50 hours'], [100, '100 hours'], [250, '250 hours'], [500, '500 hours'], [1000, '1,000 hours']];

const upcoming = (user) => q(
  `select m.id, m.title, m.type, m.starts_at, mp.rsvp from meetings m left join meeting_people mp on mp.meeting_id = m.id and mp.user_id = $1
   where m.ends_at > now() and m.cancelled_at is null and (m.department_id is null or m.department_id = $2)
   order by m.starts_at limit 4`, [user.id, user.department_id]);

/** Twelve months ending now, including months with no hours. */
const monthly = (condition, params) => q(
  `select to_char(m, 'YYYY-MM') as month, coalesce(sum(h.hours), 0) as hours
   from generate_series(date_trunc('month', current_date) - interval '11 months', date_trunc('month', current_date), interval '1 month') m
   left join hour_entries h on h.status = 'approved' and h.worked_on >= m::date and h.worked_on < (m + interval '1 month')::date and ${condition}
   group by m order by m`, params);

const totals = (condition, params) => one(
  `select coalesce(sum(hours), 0) as total,
     coalesce(sum(hours) filter (where worked_on >= date_trunc('month', current_date)), 0) as month,
     coalesce(sum(hours) filter (where worked_on >= date_trunc('quarter', current_date)), 0) as quarter,
     coalesce(sum(hours) filter (where worked_on >= date_trunc('year', current_date)), 0) as year
   from hour_entries h where status = 'approved' and ${condition}`, params);

const pendingFor = (user) => one(
  `select count(*) from hour_entries h join people p on p.id = h.user_id
   where h.status = 'pending' and h.user_id <> $1 and ($2::int is null or h.department_id = $2)`,
  [user.id, isAdmin(user) ? null : user.department_id]);

insights.get('/dashboard', async (req, res) => {
  const { user } = req;
  const mine = await totals('h.user_id = $1', [user.id]);
  const out = {
    mine,
    badges: BADGES.map(([at, name]) => ({ at, name, earned: mine.total >= at })),
    milestones: (await settings()).milestones,
    months: await monthly('h.user_id = $1', [user.id]),
    upcoming: await upcoming(user),
    certificates: await q('select id, title, number, issued_on from certificates where user_id = $1 and revoked_at is null order by id desc limit 3', [user.id]),
    recent: await q(`select h.id, h.activity, h.worked_on, h.hours, h.status from hour_entries h where user_id = $1 order by created_at desc limit 5`, [user.id]),
    coordinators: await q(`select name, email from people where role = 'coordinator' and status = 'active' and department_id = $1 and id <> $2 order by name`, [user.department_id, user.id]),
  };
  if (user.role !== 'volunteer') {
    const dept = isAdmin(user) ? null : user.department_id;
    const inDept = '($1::int is null or h.department_id = $1)';
    const [hours, pending, counts, months, departments, retention, stale] = await Promise.all([
      totals(inDept, [dept]),
      pendingFor(user),
      one(`select count(*) filter (where role = 'volunteer') as volunteers,
             count(*) filter (where role = 'coordinator') as coordinators,
             count(*) filter (where role = 'volunteer' and status = 'active') as active_volunteers,
             count(*) filter (where role = 'coordinator' and status = 'active') as active_coordinators,
             count(*) filter (where role = 'volunteer' and joined_on >= date_trunc('month', current_date)) as new_volunteers,
             count(*) filter (where role = 'coordinator' and joined_on >= date_trunc('month', current_date)) as new_coordinators
           from people where status in ('active','inactive') and ($1::int is null or department_id = $1)`, [dept]),
      monthly(inDept, [dept]),
      dept ? [] : q(`select d.name, (select count(*) from people p where p.department_id = d.id and p.status = 'active') as people,
           coalesce((select sum(hours) from hour_entries h where h.department_id = d.id and h.status = 'approved'
             and h.worked_on >= date_trunc('month', current_date)), 0) as hours
         from departments d where d.active order by people desc, d.name`),
      // Of the people who gave time 91 to 180 days ago, how many also did in the last 90 days?
      one(`with who as (select user_id, bool_or(worked_on > current_date - 90) as recent, bool_or(worked_on <= current_date - 90) as earlier
             from hour_entries h where status = 'approved' and worked_on > current_date - 180 and worked_on <= current_date and ${inDept} group by user_id)
           select count(*) filter (where earlier) as base, count(*) filter (where earlier and recent) as kept from who`, [dept]),
      isAdmin(user) ? one(`select count(*) from hour_entries h join people p on p.id = h.user_id where h.status = 'pending' and h.created_at < now() - interval '7 days'`) : { count: 0 },
    ]);
    out.team = { hours, pending: pending.count, ...counts, months, departments, retention, stale: stale.count };
    if (isAdmin(user)) {
      out.team.registrations = (await one(`select count(*) from people where status = 'pending'`)).count;
      out.team.nominations = (await one(`select count(*) from nominations where status = 'pending'`)).count;
    }
  }
  res.json(out);
});

insights.get('/leaderboard', async (req, res) => {
  const f = parse(z.object({
    period: z.enum(['month', 'quarter', 'year']).default('month'), date: optional(zDate), department_id: optional(zId),
    role: optional(z.enum(['volunteer', 'coordinator'])),
  }), req.query);
  const rows = await q(
    `select rank() over (order by sum(h.hours) desc) as rank, p.id, p.name, p.department, p.role, sum(h.hours) as hours
     from hour_entries h join people p on p.id = h.user_id
     where h.status = 'approved' and h.worked_on >= date_trunc($1, $2::date) and h.worked_on < date_trunc($1, $2::date) + $5::interval
       and ($3::int is null or h.department_id = $3) and ($4::text is null or p.role = $4) and p.role <> 'admin'
     group by p.id, p.name, p.department, p.role order by hours desc, p.name limit 50`,
    [f.period, f.date ?? today(), f.department_id, f.role, { month: '1 month', quarter: '3 months', year: '1 year' }[f.period]]);
  res.json(rows);
});

const GROUPS = {
  volunteer: {
    label: 'By volunteer', columns: [['volunteer_code', 'Volunteer ID'], ['name', 'Name'], ['department', 'Department'], ['role', 'Role'], ['entries', 'Entries'], ['hours', 'Hours']],
    select: 'p.volunteer_code, p.name, p.department, p.role', group: 'p.id, p.volunteer_code, p.name, p.department, p.role', order: 'hours desc, p.name',
  },
  department: {
    label: 'By department', columns: [['department', 'Department'], ['people', 'People'], ['entries', 'Entries'], ['hours', 'Hours']],
    select: 'd.name as department', group: 'd.id, d.name', order: 'hours desc, d.name',
  },
  ...Object.fromEntries([['month', 'YYYY-MM'], ['quarter', 'YYYY "Q"Q'], ['year', 'YYYY']].map(([unit, format]) => [unit, {
    label: `By ${unit}`, columns: [['period', unit[0].toUpperCase() + unit.slice(1)], ['people', 'People'], ['entries', 'Entries'], ['hours', 'Hours']],
    select: `to_char(date_trunc('${unit}', h.worked_on), '${format}') as period`, group: `date_trunc('${unit}', h.worked_on)`, order: `date_trunc('${unit}', h.worked_on)`,
  }])),
  entry: {
    label: 'Every entry', columns: [['worked_on', 'Date'], ['volunteer_code', 'Volunteer ID'], ['name', 'Name'], ['department', 'Department'], ['kind', 'Type'], ['activity', 'Activity'], ['hours', 'Hours']],
    raw: 'h.worked_on::text, p.volunteer_code, p.name, d.name as department, h.kind, h.activity, h.hours', order: 'h.worked_on, h.id',
  },
};

async function report(user, query) {
  const f = parse(z.object({
    group: z.enum([...Object.keys(GROUPS), 'attendance']).default('volunteer'), from: optional(zDate), to: optional(zDate),
    department_id: optional(zId), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
  }), query);
  if (f.from && f.to && f.from > f.to) fail(400, 'The start date must be before the end date.');
  const w = new Where();
  if (f.group === 'attendance') {
    w.add('m.starts_at < now() and m.cancelled_at is null');
    if (user.role === 'volunteer') w.add('p.id = ?', user.id);
    else if (!isAdmin(user)) w.add('p.department_id = ?', user.department_id);
    if (f.department_id) w.add('p.department_id = ?', f.department_id);
    if (f.from) w.add('m.starts_at::date >= ?', f.from);
    if (f.to) w.add('m.starts_at::date <= ?', f.to);
    const rows = await q(
      `select p.volunteer_code, p.name, p.department, count(*) as invited, count(*) filter (where mp.attended) as attended,
         round(100.0 * count(*) filter (where mp.attended) / count(*)) as percent
       from meeting_people mp join meetings m on m.id = mp.meeting_id join people p on p.id = mp.user_id ${w.sql}
       group by p.id, p.volunteer_code, p.name, p.department order by p.name`, w.params);
    return { ...f, label: 'Meeting attendance', rows, columns: [['volunteer_code', 'Volunteer ID'], ['name', 'Name'], ['department', 'Department'], ['invited', 'Meetings'], ['attended', 'Attended'], ['percent', 'Attended %']] };
  }
  w.add(`h.status = 'approved'`);
  if (user.role === 'volunteer') w.add('h.user_id = ?', user.id);
  else if (!isAdmin(user)) w.add('h.department_id = ?', user.department_id);
  if (f.department_id) w.add('h.department_id = ?', f.department_id);
  if (f.from) w.add('h.worked_on >= ?', f.from);
  if (f.to) w.add('h.worked_on <= ?', f.to);
  const g = GROUPS[f.group];
  const from = `from hour_entries h join departments d on d.id = h.department_id
    ${f.group === 'department' || g.raw === undefined && f.group !== 'volunteer' ? 'left ' : ''}join people p on p.id = h.user_id`;
  const rows = await q(
    g.raw ? `select ${g.raw} ${from} ${w.sql} order by ${g.order}`
      : `select ${g.select}, count(distinct h.user_id) as people, count(*) as entries, sum(h.hours) as hours ${from} ${w.sql} group by ${g.group} order by ${g.order}`,
    w.params);
  return { ...f, label: g.label, columns: g.columns, rows };
}

const range = (r) => (r.from || r.to ? `${r.from ? longDate(r.from) : 'Start'} to ${longDate(r.to || today())}` : 'All time');

function csv({ columns, rows }) {
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    // Text starting with these characters would run as a formula when opened in Excel or Sheets.
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return `\uFEFF${[columns.map((c) => c[1]), ...rows.map((r) => columns.map(([k]) => r[k]))].map((l) => l.map(cell).join(',')).join('\r\n')}\r\n`;
}

function pdf(res, r, org) {
  const doc = new PDFKit({ size: 'A4', margin: 40, bufferPages: true });
  doc.registerFont('regular', FONTS.regular).registerFont('bold', FONTS.bold);
  doc.pipe(res);
  const numeric = new Set(['hours', 'entries', 'people', 'invited', 'attended', 'percent']);
  const weights = r.columns.map(([k]) => ({ name: 3, activity: 3, department: 2.4, volunteer_code: 1.7, worked_on: 1.4, kind: 1.4 })[k] || 1.2);
  const unit = 515 / weights.reduce((a, b) => a + b);
  doc.font('bold').fontSize(18).fillColor('#8a1c50').text(org).fontSize(13).fillColor('#2a1a24').text(r.group === 'attendance' ? r.label : `Volunteer hours ${r.label.toLowerCase()}`);
  doc.font('regular').fontSize(10).fillColor('#6b5a64').text(range(r)).moveDown(0.6);
  let y = doc.y;
  const line = (values, face) => {
    let x = 40;
    doc.font(face).fontSize(9.5).fillColor('#2a1a24');
    values.forEach((v, i) => {
      const width = weights[i] * unit - 8;
      let text = v == null ? '' : String(v);
      if (doc.widthOfString(text) > width) { while (text && doc.widthOfString(`${text}…`) > width) text = text.slice(0, -1); text += '…'; }
      doc.text(text, x, y, { width, align: numeric.has(r.columns[i][0]) ? 'right' : 'left', lineBreak: false });
      x += weights[i] * unit;
    });
    y += 17;
    doc.moveTo(40, y - 2).lineTo(555, y - 2).lineWidth(0.4).stroke('#e3d8de');
  };
  const head = () => line(r.columns.map((c) => c[1]), 'bold');
  head();
  for (const row of r.rows) {
    if (y > 780) { doc.addPage(); y = 40; head(); }
    line(r.columns.map(([k]) => row[k]), 'regular');
  }
  if (!r.rows.length) doc.font('regular').text('No records in this period.', 40, y + 6);
  doc.end();
}

insights.get('/reports', async (req, res) => {
  const r = await report(req.user, req.query);
  if (r.format === 'json') return res.json({ label: r.label, columns: r.columns, rows: r.rows.slice(0, 500), count: r.rows.length, hours: r.rows.reduce((a, x) => a + (x.hours || 0), 0) });
  await audit(undefined, req.user, 'report.exported', 'report', r.group, { format: r.format, from: r.from, to: r.to, department_id: r.department_id });
  res.attachment(`bsti-${r.group}-report-${today()}.${r.format}`);
  if (r.format === 'csv') return res.send(csv(r));
  if (r.format === 'pdf') return pdf(res, r, (await settings()).org_name);
  const sheet = [r.columns.map((c) => ({ value: c[1], fontWeight: 'bold' })),
    ...r.rows.map((row) => r.columns.map(([k]) => (row[k] == null ? null : { value: row[k], type: typeof row[k] === 'number' ? Number : String })))];
  res.send(await writeExcel(sheet, { columns: r.columns.map(([k]) => ({ width: ['name', 'activity', 'department'].includes(k) ? 28 : 15 })) }).toBuffer());
});
