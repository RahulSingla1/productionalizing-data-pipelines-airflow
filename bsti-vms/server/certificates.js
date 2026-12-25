import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { config } from './config.js';
import { audit, one, q } from './db.js';
import { filePath } from './files.js';
import { queueEmail } from './mailer.js';
import { fail, fill, found, longDate, randomToken, settings } from './util.js';

const font = (f) => fileURLToPath(new URL(`./assets/${f}.ttf`, import.meta.url));
export const FONTS = { regular: font('Mukta-Regular'), bold: font('Mukta-Bold') };
const INK = '#2a1a24', BRAND = '#8a1c50', GOLD = '#e59a13', MUTED = '#6b5a64';

export function pdfBuffer(options, draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument(options);
    doc.registerFont('regular', FONTS.regular).registerFont('bold', FONTS.bold);
    const chunks = [];
    doc.on('data', (c) => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject);
    Promise.resolve(draw(doc)).then(() => doc.end(), reject);
  });
}

export async function certificatePdf(cert) {
  const s = await settings();
  const image = async (id) => (id ? fs.readFile(filePath(id)).catch(() => null) : null);
  const [logo, signature, seal] = await Promise.all([image(s.logo_file), image(s.signature_file), image(s.seal_file)]);
  const url = `${config.appUrl}/verify/${cert.verify_code}`;
  const qr = await QRCode.toBuffer(url, { margin: 0, width: 300, color: { dark: INK } });

  return pdfBuffer({ size: 'A4', layout: 'landscape', margin: 0, info: { Title: `${cert.title}: ${cert.recipient}`, Author: s.org_name } }, (doc) => {
    const W = doc.page.width, H = doc.page.height;
    const centred = (text, y, size, face, colour, width = 600) => {
      doc.font(face).fontSize(size).fillColor(colour).text(text, (W - width) / 2, y, { width, align: 'center', lineGap: 0 });
      return doc.y;
    };
    doc.rect(0, 0, W, 16).fill(BRAND).rect(0, 16, W, 5).fill(GOLD);
    doc.rect(0, H - 16, W, 16).fill(BRAND).rect(0, H - 21, W, 5).fill(GOLD);

    let y = 48;
    if (logo) { doc.image(logo, W / 2 - 60, y, { fit: [120, 58], align: 'center', valign: 'center' }); y += 62; }
    y = centred(s.org_name, y, 16, 'bold', BRAND) + (logo ? 8 : 26);
    y = centred(cert.title, y, 32, 'bold', INK, 720) + 8;
    y = centred('This certifies that', y, 14, 'regular', MUTED) + 2;
    let size = 38;
    doc.font('bold');
    while (size > 18 && doc.fontSize(size).widthOfString(cert.recipient) > 680) size -= 2;
    y = centred(cert.recipient, y, size, 'bold', BRAND, 700) + 4;
    doc.font('regular').fontSize(15).fillColor(INK)
      .text(cert.body, (W - 560) / 2, y, { width: 560, align: 'center', height: Math.max(20, H - 160 - y), ellipsis: true });

    const base = H - 78;
    doc.image(qr, 56, base - 62, { width: 76 });
    doc.font('regular').fontSize(9).fillColor(MUTED)
      .text(`Certificate ${cert.number}`, 142, base - 40, { lineBreak: false })
      .text(`Issued ${longDate(cert.issued_on)}`, 142, base - 26, { lineBreak: false })
      .text('Scan to check this certificate', 142, base - 12, { lineBreak: false });
    if (seal) doc.image(seal, W / 2 - 42, base - 72, { fit: [84, 84], align: 'center', valign: 'center' });
    const x = W - 256;
    if (signature) doc.image(signature, x, base - 66, { fit: [200, 46], align: 'center', valign: 'bottom' });
    if (s.signatory_name) {
      doc.moveTo(x, base - 14).lineTo(x + 200, base - 14).lineWidth(0.8).stroke(MUTED);
      doc.font('bold').fontSize(12).fillColor(INK).text(s.signatory_name, x, base - 10, { width: 200, align: 'center' });
      doc.font('regular').fontSize(10).fillColor(MUTED).text(s.signatory_title || '', x, doc.y - 2, { width: 200, align: 'center' });
    }
  });
}

/**
 * Creates one certificate. The wording is copied onto it, so later template edits never
 * change a certificate somebody already holds. Returns undefined if it was already issued.
 */
export async function issueCertificate(client, actor, userId, type, { title, vars = {}, milestone, meetingId, notify = true } = {}) {
  const user = found(await one('select * from people where id = $1', [userId], client), 'That person');
  if (user.set_status === 'pending') fail(400, 'This person hasn’t been approved yet.');
  const template = found(await one('select * from certificate_templates where type = $1', [type], client), 'That certificate type');
  const { total } = await one(
    `select coalesce(sum(hours), 0) as total from hour_entries where user_id = $1 and status = 'approved'`, [userId], client);
  const all = {
    org: (await settings(client)).org_name, name: user.name, department: user.department, hours: total, milestone, ...vars,
  };
  const body = fill(template.body, all);
  if (!body) fail(400, 'Write the certificate text.');
  const cert = await one(
    `insert into certificates (verify_code, user_id, type, recipient, title, body, hours, milestone, meeting_id, issued_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict do nothing returning *`,
    [randomToken(12), userId, type, user.name, title || template.title, body, total, milestone ?? null, meetingId ?? null, actor?.id ?? null],
    client);
  if (!cert) return undefined;
  await audit(client, actor, 'certificate.issued', 'certificate', cert.id, { number: cert.number, to: user.volunteer_code });
  if (notify) {
    await queueEmail(client, user, 'certificate', { title: cert.title, link: `${config.appUrl}/certificates` }, { certificateId: cert.id });
  }
  return cert;
}

/** Issues every hours certificate the person has now reached and doesn't have yet. */
export async function awardMilestones(client, userId, notify = true) {
  // Locking the person first means two approvals at once can't both miss the threshold. The lock
  // must be the "no key" kind: rows pointing at this person hold a key share, and a full lock would deadlock.
  await q('select id from users where id = $1 for no key update', [userId], client);
  const { total } = await one(
    `select coalesce(sum(hours), 0) as total from hour_entries where user_id = $1 and status = 'approved'`, [userId], client);
  const held = new Set((await q('select milestone from certificates where user_id = $1 and milestone is not null', [userId], client)).map((r) => r.milestone));
  let count = 0;
  for (const milestone of (await settings(client)).milestones) {
    if (milestone > total || held.has(milestone)) continue;
    if (await issueCertificate(client, null, userId, 'hours', { milestone, notify })) count++;
  }
  return count;
}
