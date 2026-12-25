import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

// Runs against a throwaway database. It is wiped first, so its name must end in "test".
const url = process.env.TEST_DATABASE_URL || 'postgres://localhost/vms_test';
if (!/test$/.test(url)) throw new Error('TEST_DATABASE_URL must point to a database whose name ends in "test".');
process.env.DATABASE_URL = url;
process.env.DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'vms-'));
process.env.APP_URL = 'http://vms.test';
delete process.env.SMTP_HOST;

const { migrate, one, pool, q } = await import('../server/db.js');
const { createApp } = await import('../server/app.js');
const { hashPassword } = await import('../server/auth.js');
const { sendDue, setTransport } = await import('../server/mailer.js');
const { runDaily } = await import('../server/jobs.js');
const { sameWeekday } = await import('../server/routes/meetings.js');
const { today } = await import('../server/util.js');

let server, base, art, web;
const who = {};
const day = (n) => { const d = new Date(`${today()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function call(user, method, url, body) {
  const form = body instanceof FormData;
  const r = await fetch(`${base}/api${url}`, {
    method, body: form ? body : body && JSON.stringify(body),
    headers: { 'X-VMS': '1', ...(body && !form && { 'Content-Type': 'application/json' }), ...(user && { cookie: user.cookie }) },
  });
  const type = r.headers.get('content-type') || '';
  return { status: r.status, headers: r.headers, body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
}
const ok = async (...a) => { const r = await call(...a); assert.ok(r.status < 300, `${a[1]} ${a[2]}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const refused = async (status, ...a) => { const r = await call(...a); assert.equal(r.status, status, `${a[1]} ${a[2]}: ${JSON.stringify(r.body)}`); return r.body.error; };

async function person(key, role, department) {
  const { id } = await one(`insert into users (name, email, role, status, department_id, password_hash, joined_on) values ($1,$2,$3,'active',$4,$5,current_date - 200) returning id`,
    [key, `${key}@example.org`, role, department, await hashPassword('correct horse')]);
  const r = await call(null, 'POST', '/login', { email: `${key}@example.org`, password: 'correct horse' });
  who[key] = { id, cookie: r.headers.get('set-cookie').split(';')[0] };
}
const entry = (over) => ({ worked_on: today(), department_id: art, activity: 'Poster design', hours: 2, ...over });
const upload = (fields, name, content) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  f.set('file', new Blob([content]), name);
  return f;
};

before(async () => {
  await q('drop schema public cascade');
  await q('create schema public');
  await migrate();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  art = (await one(`insert into departments (name) values ('Art') returning id`)).id;
  web = (await one(`insert into departments (name) values ('Web') returning id`)).id;
  await person('admin', 'admin', null);
  await person('admin2', 'admin', null);
  await person('artlead', 'coordinator', art);
  await person('artlead2', 'coordinator', art);
  await person('weblead', 'coordinator', web);
  await person('asha', 'volunteer', art);
  await person('ravi', 'volunteer', web);
});
after(async () => { server.close(); await pool.end(); await fs.rm(process.env.DATA_DIR, { recursive: true }); });

test('requests without a session or the app header are refused', async () => {
  await refused(401, null, 'GET', '/people');
  const r = await fetch(`${base}/api/logout`, { method: 'POST', headers: { cookie: who.asha.cookie } });
  assert.equal(r.status, 403);
});

test('registration, approval and first sign-in', async () => {
  const form = { name: 'Meera', email: 'Meera@Example.org ', department_id: art, consent: true };
  await refused(400, null, 'POST', '/register', { ...form, consent: false });
  await ok(null, 'POST', '/register', { ...form, role: 'admin', status: 'active' });
  await ok(null, 'POST', '/register', form); // same answer for an email that exists
  const list = await ok(who.admin, 'GET', '/people?status=pending');
  assert.equal(list.count, 1);
  assert.equal(list.rows[0].role, 'volunteer');
  const { id } = list.rows[0];
  await refused(404, who.artlead, 'GET', `/people/${id}`);
  await refused(403, who.artlead, 'POST', `/people/${id}/approve`);
  await ok(who.admin, 'POST', `/people/${id}/approve`);
  await refused(409, who.admin, 'POST', `/people/${id}/approve`);
  const mail = await one(`select body from email_outbox where template = 'welcome' and user_id = $1`, [id]);
  const token = mail.body.match(/set-password\/(\S+)/)[1];
  await refused(400, null, 'POST', '/set-password', { token, password: 'short' });
  await ok(null, 'POST', '/set-password', { token, password: 'a long password' });
  await refused(400, null, 'POST', '/set-password', { token, password: 'a long password' });
  await ok(null, 'POST', '/login', { email: 'meera@example.org', password: 'a long password' });
  await refused(401, null, 'POST', '/login', { email: 'meera@example.org', password: 'wrong' });
});

test('hours: scope, reasons, self-review, locking and the 24-hour day', async () => {
  const { id } = await ok(who.asha, 'POST', '/hours', entry());
  await refused(400, who.asha, 'POST', '/hours', entry({ worked_on: day(1) }));
  await refused(400, who.asha, 'POST', '/hours', entry({ hours: 23 }));
  await refused(400, who.asha, 'POST', '/hours', entry({ hours: 1.1 }));
  await refused(403, who.asha, 'POST', '/hours', entry({ kind: 'coordination' }));
  const review = (user, status, note, ids = [id]) => [user, 'POST', '/hours/review', { ids, status, note }];
  await refused(403, ...review(who.asha, 'approved'));
  await refused(403, ...review(who.weblead, 'approved'));
  await refused(400, ...review(who.artlead, 'rejected'));
  await ok(...review(who.artlead, 'revision', 'Add the poster name'));
  await ok(who.asha, 'PATCH', `/hours/${id}`, entry({ hours: 3 }));
  await ok(...review(who.artlead, 'approved'));
  await refused(409, ...review(who.artlead, 'rejected', 'Changed my mind'));
  await refused(403, who.asha, 'PATCH', `/hours/${id}`, entry({ hours: 9 }));
  await refused(409, who.asha, 'DELETE', `/hours/${id}`);
  await refused(404, who.artlead, 'PATCH', `/hours/${id}`, entry());
  await ok(who.admin, 'PATCH', `/hours/${id}`, entry({ hours: 4 }));
  await ok(...review(who.admin, 'rejected', 'Duplicate'));
  await ok(...review(who.admin, 'approved'));

  const lead = await ok(who.artlead, 'POST', '/hours', entry({ kind: 'coordination' }));
  await refused(403, ...review(who.artlead, 'approved', null, [lead.id]));
  await ok(...review(who.artlead2, 'approved', null, [lead.id]));
  const own = await ok(who.admin, 'POST', '/hours', entry());
  await refused(403, ...review(who.admin, 'approved', null, [own.id]));
  const sent = (await q(`select template from email_outbox where user_id = $1 and template like 'hours_%' order by id`, [who.asha.id])).map((r) => r.template);
  assert.deepEqual(sent, ['hours_revision', 'hours_approved', 'hours_rejected', 'hours_approved']);
});

test('a bulk review with one forbidden entry changes nothing', async () => {
  const a = await ok(who.asha, 'POST', '/hours', entry({ hours: 1 }));
  const b = await ok(who.ravi, 'POST', '/hours', entry({ department_id: web }));
  await refused(403, who.artlead, 'POST', '/hours/review', { ids: [a.id, b.id], status: 'approved' });
  assert.equal((await one('select status from hour_entries where id = $1', [a.id])).status, 'pending');
});

test('people, hours and certificates stay inside a coordinator’s department', async () => {
  const names = (await ok(who.artlead, 'GET', '/people')).rows.map((p) => p.name);
  assert.ok(names.includes('asha') && !names.includes('ravi') && !names.includes('admin'));
  await refused(404, who.artlead, 'GET', `/people/${who.ravi.id}`);
  await refused(404, who.asha, 'GET', `/people/${who.artlead.id}`);
  await refused(403, who.asha, 'GET', '/people');
  assert.ok((await ok(who.artlead, 'GET', `/hours?department_id=${web}`)).rows.length === 0);
  assert.ok((await ok(who.asha, 'GET', `/hours?user_id=${who.ravi.id}`)).rows.length === 0);
  assert.ok(!('dob' in await ok(who.artlead, 'GET', `/people/${who.asha.id}`)));
  for (const p of ['/audit', '/settings', '/outbox', '/email-templates']) await refused(403, who.artlead, 'GET', p);
});

test('nobody can raise their own access', async () => {
  await ok(who.asha, 'PATCH', `/people/${who.asha.id}`, { city: 'Pune', role: 'admin', status: 'alumni', department_id: web });
  const p = await one('select * from users where id = $1', [who.asha.id]);
  assert.deepEqual([p.city, p.role, p.status, p.department_id], ['Pune', 'volunteer', 'active', art]);
  await ok(who.asha, 'PATCH', `/people/${who.asha.id}`, { mobile: '+91 98765 43210' });
  assert.equal((await one('select city from users where id = $1', [who.asha.id])).city, 'Pune');
  await refused(403, who.artlead, 'PATCH', `/people/${who.asha.id}`, { city: 'X' });
  await refused(400, who.admin, 'PATCH', `/people/${who.admin.id}`, { role: 'volunteer' });
});

test('milestone certificates are issued once, even with approvals at the same moment', async () => {
  const ids = [];
  for (let i = 1; i <= 13; i++) ids.push((await ok(who.ravi, 'POST', '/hours', entry({ worked_on: day(-i), department_id: web, hours: 8 }))).id);
  await Promise.all(ids.map((id) => ok(who.weblead, 'POST', '/hours/review', { ids: [id], status: 'approved' })));
  const mine = (await ok(who.ravi, 'GET', '/certificates')).rows;
  assert.equal(mine.length, 1);
  const pdf = await call(who.ravi, 'GET', `/certificates/${mine[0].id}/pdf`);
  assert.equal(pdf.body.toString('latin1', 0, 5), '%PDF-');
  await refused(404, who.asha, 'GET', `/certificates/${mine[0].id}/pdf`);
  await refused(404, who.artlead, 'GET', `/certificates/${mine[0].id}/pdf`);
  await refused(403, who.weblead, 'POST', '/certificates', { user_id: who.ravi.id, type: 'custom', reason: 'x' });

  const { verify_code } = await one('select verify_code from certificates where id = $1', [mine[0].id]);
  assert.equal((await ok(null, 'GET', `/verify/${verify_code}`)).certificate.revoked, false);
  await ok(who.admin, 'POST', `/certificates/${mine[0].id}/revoke`, { reason: 'Mistake' });
  assert.equal((await ok(null, 'GET', `/verify/${verify_code}`)).certificate.revoked, true);
  assert.equal((await ok(null, 'GET', '/verify/nonsense')).certificate, null);
});

test('coordinators recommend, admins issue', async () => {
  const n = await ok(who.artlead, 'POST', '/nominations', { user_id: who.asha.id, type: 'appreciation', reason: 'Ran the poster drive.' });
  await refused(404, who.artlead, 'POST', '/nominations', { user_id: who.ravi.id, type: 'appreciation', reason: 'x' });
  await refused(403, who.artlead, 'POST', `/nominations/${n.id}/decide`, { approve: true });
  await ok(who.admin, 'POST', `/nominations/${n.id}/decide`, { approve: true });
  const c = await one(`select body from certificates where user_id = $1 and type = 'appreciation'`, [who.asha.id]);
  assert.match(c.body, /Ran the poster drive/);
});

test('breaks make someone inactive only while they last', async () => {
  const url = `/people/${who.ravi.id}/breaks`;
  await refused(404, who.artlead, 'POST', url, { starts_on: today(), ends_on: day(5) });
  await ok(who.weblead, 'POST', url, { starts_on: today(), ends_on: day(5) });
  await refused(409, who.ravi, 'POST', url, { starts_on: day(3), ends_on: day(9) });
  assert.equal((await ok(who.ravi, 'GET', '/me')).status, 'inactive');
  const [b] = (await ok(who.ravi, 'GET', `/people/${who.ravi.id}`)).breaks;
  await ok(who.ravi, 'POST', `${url}/${b.id}/end`);
  assert.equal((await ok(who.ravi, 'GET', '/me')).status, 'active');
});

test('meetings: invites, updates, reminders and access', async () => {
  const m = { type: 'monthly', title: 'Monthly meet', date: day(1), start: '18:00', end: '19:00', location: 'Online' };
  await refused(403, who.artlead, 'POST', '/meetings', m);
  await refused(403, who.artlead, 'POST', '/meetings', { ...m, type: 'departmental', department_id: web });
  await refused(400, who.admin, 'POST', '/meetings', { ...m, date: day(-1) });
  const { id } = await ok(who.admin, 'POST', '/meetings', m);
  const invites = () => one(`select count(*) from email_outbox where template = 'meeting_invite' and dedupe_key like $1`, [`invite:${id}:%`]).then((r) => r.count);
  const active = (await one(`select count(*) from people where status = 'active'`)).count;
  assert.equal(await invites(), active);
  const row = await one('select * from meetings where id = $1', [id]);
  assert.equal(new Date(row.starts_at).toISOString().slice(11, 16), '12:30'); // 18:00 in India
  await ok(who.admin, 'PATCH', `/meetings/${id}`, { ...m, title: 'Renamed' });
  assert.equal(await invites(), active); // a new title alone doesn't email everyone again
  await ok(who.admin, 'PATCH', `/meetings/${id}`, { ...m, start: '17:00' });
  assert.equal(await invites(), active * 2);

  await ok(who.asha, 'POST', `/meetings/${id}/rsvp`, { rsvp: 'no' });
  await q(`update meetings set created_at = now() - interval '5 days' where id = $1`, [id]);
  await runDaily(); await runDaily();
  const reminded = await q(`select user_id from email_outbox where template = 'meeting_reminder'`);
  assert.equal(new Set(reminded.map((r) => r.user_id)).size, active - 1);
  assert.ok(!reminded.some((r) => r.user_id === who.asha.id));

  const dep = await ok(who.weblead, 'POST', '/meetings', { ...m, type: 'departmental' });
  await refused(404, who.asha, 'GET', `/meetings/${dep.id}`);
  await refused(403, who.ravi, 'POST', `/meetings/${dep.id}/cancel`);
  await q(`update meetings set starts_at = now() - interval '1 hour', ends_at = now() where id = $1`, [dep.id]);
  await refused(400, who.weblead, 'POST', `/meetings/${dep.id}/record`, { attended: [], recording_url: 'javascript:alert(1)' });
  await ok(who.weblead, 'POST', `/meetings/${dep.id}/record`, { attended: [who.ravi.id], minutes: 'All good' });
  const rep = await ok(who.weblead, 'GET', '/reports?group=attendance');
  assert.equal(rep.rows.find((r) => r.name === 'ravi').attended, 1);

  assert.equal(sameWeekday('2026-01-11', 1), '2026-02-08'); // second Sunday
  assert.equal(sameWeekday('2026-01-31', 1), '2026-02-28'); // fifth Saturday becomes the last
});

test('reports are scoped, and spreadsheets can’t be made to run formulas', async () => {
  await ok(who.asha, 'PATCH', `/people/${who.asha.id}`, { name: '=HYPERLINK("x")' });
  const csv = (await call(who.artlead, 'GET', '/reports?group=volunteer&format=csv')).body.toString();
  assert.match(csv, /'=HYPERLINK/);
  assert.doesNotMatch(csv, /ravi/);
  await ok(who.asha, 'PATCH', `/people/${who.asha.id}`, { name: 'asha' });
  for (const group of ['volunteer', 'department', 'month', 'quarter', 'year', 'entry', 'attendance']) {
    for (const user of [who.admin, who.artlead, who.asha]) await ok(user, 'GET', `/reports?group=${group}`);
    const xlsx = await call(who.admin, 'GET', `/reports?group=${group}&format=xlsx`);
    assert.equal(xlsx.body.toString('latin1', 0, 2), 'PK');
    assert.equal((await call(who.admin, 'GET', `/reports?group=${group}&format=pdf`)).body.toString('latin1', 0, 4), '%PDF');
  }
  const own = await ok(who.asha, 'GET', '/reports?group=volunteer');
  assert.deepEqual(own.rows.map((r) => r.name), ['asha']);
  for (const u of [who.admin, who.artlead, who.asha]) { await ok(u, 'GET', '/dashboard'); for (const p of ['month', 'quarter', 'year']) await ok(u, 'GET', `/leaderboard?period=${p}`); }
});

test('uploads are checked by content and private to the right people', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
  await refused(400, who.asha, 'POST', '/hours', upload(entry({ hours: 1 }), 'proof.png', '<script>'));
  await refused(400, who.asha, 'POST', '/hours', upload(entry({ hours: 1 }), 'proof.html', png));
  const { id } = await ok(who.asha, 'POST', '/hours', upload(entry({ hours: 1, department_id: web }), 'proof.png', png));
  const { proof_file } = await one('select proof_file from hour_entries where id = $1', [id]);
  await ok(who.asha, 'GET', `/files/${proof_file}`);
  await ok(who.weblead, 'GET', `/files/${proof_file}`);
  await refused(404, who.ravi, 'GET', `/files/${proof_file}`);
  await refused(404, null, 'GET', `/files/${proof_file}`);
});

test('importing sheets: all or nothing, and safe to repeat', async () => {
  const send = (kind, text, over) => ok(who.admin, 'POST', '/import', upload({ kind, commit: 'true', ...over }, 'x.csv', text));
  const bad = await send('people', 'Full Name,Email Address,Department\nA,a@x.org,Art\nB,b@x.org,Nope\n');
  assert.deepEqual([bad.committed, bad.error_count, bad.errors[0].row], [false, 1, 3]);
  assert.equal(await one(`select 1 from users where email = 'a@x.org'`), undefined);
  assert.equal((await send('people', 'Full Name,Email Address,Department,Joining Date\nA,A@x.org,art,05/03/2024 10:22:01\n')).committed, true);
  assert.equal((await one(`select joined_on from users where email = 'a@x.org'`)).joined_on, '2024-03-05');
  const sheet = `Email,Date,Activity,Hours\n${Array.from({ length: 13 }, (_, i) => `a@x.org,${i + 1}/04/2024,Drive,8`).join('\n')}\n`;
  const first = await send('hours', sheet);
  assert.deepEqual([first.ready, first.certificates], [13, 1]);
  const again = await send('hours', sheet);
  assert.deepEqual([again.ready, again.skipped], [0, 13]);
  await refused(403, who.artlead, 'POST', '/import', upload({ kind: 'hours' }, 'x.csv', sheet));
});

test('announcements reach only the sender’s department', async () => {
  await ok(who.artlead, 'POST', '/broadcast', { subject: 'Hi {{name}}', body: 'News', department_id: null });
  const got = (await q(`select distinct subject from email_outbox where template = 'broadcast'`)).map((r) => r.subject);
  assert.ok(got.includes('Hi asha') && !got.includes('Hi ravi'));
  await refused(403, who.asha, 'POST', '/broadcast', { subject: 'x', body: 'y' });
});

test('email sends with attachments and calendar invites, and retries failures', async () => {
  const sent = [];
  setTransport({ sendMail: async (m) => { if (m.to === 'ravi@example.org') throw new Error('Mailbox full'); sent.push(m); } });
  for (let i = 0; i < 20 && (await sendDue(100)); i++);
  setTransport(null);
  assert.ok(sent.some((m) => m.attachments?.[0].filename.startsWith('BSTI-C-')));
  const ics = sent.find((m) => m.icalEvent).icalEvent;
  assert.match(ics.content, /METHOD:REQUEST[\s\S]*DTSTART:\d{8}T\d{6}Z/);
  const stuck = await one(`select * from email_outbox where recipient = 'ravi@example.org' and status = 'queued' limit 1`);
  assert.equal(stuck.last_error, 'Mailbox full');
});

test('leaving and erasing', async () => {
  await ok(who.admin, 'PATCH', `/people/${who.artlead2.id}`, { status: 'alumni' });
  assert.equal((await one('select role from users where id = $1', [who.artlead2.id])).role, 'volunteer');
  await refused(403, who.artlead2, 'GET', '/people');
  await refused(403, who.artlead2, 'POST', '/hours', entry());

  const total = async () => (await ok(who.admin, 'GET', '/reports?group=department')).hours;
  const beforeTotal = await total();
  const { volunteer_code } = await one('select volunteer_code from users where id = $1', [who.ravi.id]);
  await refused(400, who.admin, 'POST', `/people/${who.ravi.id}/erase`, { confirm: 'no' });
  await ok(who.admin, 'POST', `/people/${who.ravi.id}/erase`, { confirm: volunteer_code });
  await refused(401, who.ravi, 'GET', '/dashboard');
  assert.equal(await total(), beforeTotal);
  assert.doesNotMatch(JSON.stringify(await one('select * from users where id = $1', [who.ravi.id])), /ravi/);
});
