import nodemailer from 'nodemailer';
import { config } from './config.js';
import { one, q } from './db.js';
import { certificatePdf } from './certificates.js';
import { fill, longTime, settings } from './util.js';

/** Emails people can opt out of. Everything else is about their own account or duties. */
const OPTIONAL = new Set(['birthday', 'newsletter', 'broadcast']);

/** Queues an email. Nothing is sent inside a request, so a slow mail server never blocks anyone. */
export async function queueEmail(client, user, key, vars = {}, extra = {}) {
  if (OPTIONAL.has(key) && !user.wants_news) return;
  const template = extra.template || (await one('select subject, body from email_templates where key = $1', [key], client));
  const all = { org: (await settings(client)).org_name, name: user.name, ...vars };
  await q(
    `insert into email_outbox (user_id, recipient, template, subject, body, certificate_id, calendar, dedupe_key)
     values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (dedupe_key) do nothing`,
    [user.id, user.email, key, fill(template.subject, all).replace(/\s+/g, ' '), fill(template.body, all),
      extra.certificateId ?? null, extra.calendar ?? null, extra.dedupe ?? null],
    client,
  );
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const html = (body) =>
  `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#2a1a24;max-width:560px">${
    esc(body).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#8a1c50">${u}</a>`).replace(/\n/g, '<br>')}</div>`;

const icsText = (s) => String(s || '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');
const icsTime = (d) => new Date(d).toISOString().replace(/[-:]|\.\d{3}/g, '');
const fold = (line) => {
  // RFC 5545: lines are at most 75 bytes; count bytes so Hindi titles fold correctly.
  let out = '', width = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (width + n > 73) { out += '\r\n '; width = 1; }
    out += ch; width += n;
  }
  return out;
};

export function calendarFile(meeting, recipient) {
  const from = config.mailFrom.match(/<(.+)>/)?.[1] || config.mailFrom;
  const cancelled = Boolean(meeting.cancelled_at);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BSTI//VMS//EN', `METHOD:${cancelled ? 'CANCEL' : 'REQUEST'}`,
    'BEGIN:VEVENT', `UID:meeting-${meeting.id}@${new URL(config.appUrl).hostname}`, `SEQUENCE:${meeting.sequence}`,
    `DTSTAMP:${icsTime(new Date())}`, `DTSTART:${icsTime(meeting.starts_at)}`, `DTEND:${icsTime(meeting.ends_at)}`,
    `SUMMARY:${icsText(meeting.title)}`, `LOCATION:${icsText(meeting.location)}`, `DESCRIPTION:${icsText(meeting.agenda)}`,
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`, `ORGANIZER:mailto:${from}`,
    `ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:${recipient}`, 'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}

export const meetingVars = (m) => ({
  title: m.title, when: longTime(m.starts_at), where: m.location || 'To be confirmed', agenda: m.agenda,
  link: `${config.appUrl}/meetings/${m.id}`,
});

let transport = config.smtp && nodemailer.createTransport(config.smtp);
export const setTransport = (t) => { transport = t; };
export const emailReady = () => Boolean(transport);

/** Sends due emails. Failures retry with growing gaps, five times at most. */
export async function sendDue(limit = 25) {
  await q(`update email_outbox set status = 'expired', last_error = 'Not sent within 3 days'
           where status = 'queued' and created_at < now() - interval '3 days'`);
  if (!transport) return 0;
  const batch = await q(
    `update email_outbox set status = 'sending', attempts = attempts + 1, next_attempt_at = now() + interval '15 minutes'
     where id in (select id from email_outbox where status in ('queued','sending') and next_attempt_at <= now()
                  order by id limit $1 for update skip locked) returning *`, [limit]);
  for (const mail of batch) {
    try {
      const message = { from: config.mailFrom, to: mail.recipient, subject: mail.subject, text: mail.body, html: html(mail.body) };
      if (mail.certificate_id) {
        const cert = await one('select * from certificates where id = $1', [mail.certificate_id]);
        message.attachments = [{ filename: `${cert.number}.pdf`, content: await certificatePdf(cert) }];
      }
      if (mail.calendar) {
        message.icalEvent = {
          method: mail.calendar.cancelled_at ? 'CANCEL' : 'REQUEST', filename: 'invite.ics',
          content: calendarFile(mail.calendar, mail.recipient),
        };
      }
      await transport.sendMail(message);
      await q(`update email_outbox set status = 'sent', sent_at = now(), last_error = null where id = $1`, [mail.id]);
    } catch (e) {
      await q(
        `update email_outbox set status = case when attempts >= 5 then 'failed' else 'queued' end,
           next_attempt_at = now() + attempts * attempts * interval '5 minutes', last_error = $2 where id = $1`,
        [mail.id, String(e.message).slice(0, 500)]);
    }
  }
  return batch.length;
}
