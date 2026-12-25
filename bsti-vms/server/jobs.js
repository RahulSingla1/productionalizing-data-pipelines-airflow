import { config } from './config.js';
import { pool, q, tx } from './db.js';
import { meetingVars, queueEmail, sendDue } from './mailer.js';
import { longDate } from './util.js';

const INVITE_DAYS = 14;

/** Active people who belong in a meeting but aren't on its list yet, e.g. someone who joined last week. */
export const syncAudience = (client = pool) => q(
  `insert into meeting_people (meeting_id, user_id)
   select m.id, p.id from meetings m
   join people p on p.status = 'active' and (m.department_id is null or m.department_id = p.department_id)
   where m.starts_at > now() and m.cancelled_at is null
   on conflict do nothing`, [], client);

const audience = (where) => `
  select m.*, row_to_json(p) as person from meetings m
  join meeting_people mp on mp.meeting_id = m.id
  join people p on p.id = mp.user_id and p.status = 'active'
  where m.cancelled_at is null and m.starts_at > now() and ${where}`;

export async function sendInvites(client = pool) {
  await syncAudience(client);
  const due = await q(audience(`m.starts_at < now() + interval '${INVITE_DAYS} days'
    and not exists (select 1 from email_outbox o where o.dedupe_key = concat('invite:', m.id, ':', m.sequence, ':', p.id))`), [], client);
  for (const { person, ...m } of due) {
    await queueEmail(client, person, 'meeting_invite', meetingVars(m), { calendar: m, dedupe: `invite:${m.id}:${m.sequence}:${person.id}` });
  }
}

async function reminders(client) {
  for (const [days, from] of [[3, 2], [1, 0]]) {
    const due = await q(audience(`m.starts_at::date - current_date between ${from} and ${days}
      and m.created_at::date < current_date and mp.rsvp is distinct from 'no'`), [], client);
    for (const { person, ...m } of due) {
      await queueEmail(client, person, 'meeting_reminder', meetingVars(m), { dedupe: `remind${days}:${m.id}:${m.sequence}:${person.id}` });
    }
  }
}

async function birthdays(client) {
  // People born on 29 February are greeted on the 28th in other years.
  const people = await q(
    `select *, extract(year from current_date)::int as year from people where status = 'active' and dob is not null
     and (to_char(dob, 'MM-DD') = to_char(current_date, 'MM-DD')
       or (to_char(dob, 'MM-DD') = '02-29' and to_char(current_date, 'MM-DD') = '02-28'
           and to_char(current_date + 1, 'MM-DD') = '03-01'))`, [], client);
  for (const p of people) await queueEmail(client, p, 'birthday', {}, { dedupe: `birthday:${p.id}:${p.year}` });
}

async function breaks(client) {
  const link = `${config.appUrl}/profile`;
  const rows = await q(
    `select i.id as period_id, i.starts_on, i.ends_on, i.ends_on < current_date as over, p.* from inactivity_periods i
     join people p on p.id = i.user_id
     where p.set_status = 'active' and (current_date between i.starts_on and i.ends_on
       or (i.ends_on between current_date - 7 and current_date - 1 and p.status = 'active'))`, [], client);
  for (const p of rows) {
    await queueEmail(client, p, p.over ? 'inactivity_end' : 'inactivity_start',
      { from: longDate(p.starts_on), to: longDate(p.ends_on), link },
      { dedupe: `break-${p.over ? 'end' : 'start'}:${p.period_id}:${p.over ? p.ends_on : p.starts_on}` });
  }
}

async function approvalsDigest(client) {
  const rows = await q(
    `select c.*, current_date as day, w.waiting, w.oldest from people c
     cross join lateral (
       select count(*) as waiting, current_date - min(h.created_at)::date as oldest from hour_entries h
       where h.status = 'pending' and h.department_id = c.department_id and h.user_id <> c.id) w
     where c.role = 'coordinator' and c.status = 'active' and w.waiting > 0
       and extract(isodow from current_date) = 1`, [], client);
  for (const c of rows) {
    await queueEmail(client, c, 'approvals_digest',
      { count: c.waiting, oldest: c.oldest, department: c.department, link: `${config.appUrl}/approvals` },
      { dedupe: `digest:${c.id}:${c.day}` });
  }
}

/** Safe to run as often as you like: every email carries a key that lets it be queued only once. */
export const runDaily = () => tx(async (client) => {
  const { rows } = await client.query('select pg_try_advisory_xact_lock(7302) as locked');
  if (!rows[0].locked) return;
  for (const job of [sendInvites, reminders, birthdays, breaks, approvalsDigest]) await job(client);
  await client.query('delete from sessions where expires_at < now()');
  await client.query('delete from password_tokens where expires_at < now()');
});

export function startJobs() {
  let sending = false;
  const guard = (name, fn) => async () => { try { await fn(); } catch (e) { console.error(`${name} failed:`, e); } };
  const send = guard('Sending email', async () => {
    if (sending) return;
    sending = true;
    try { await sendDue(); } finally { sending = false; }
  });
  const daily = guard('Daily jobs', async () => {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: config.timezone }).format(new Date()));
    if (hour >= 8) await runDaily();
  });
  const timers = [setInterval(send, 30_000), setInterval(daily, 10 * 60_000)];
  send(); daily();
  return () => timers.forEach(clearInterval);
}
