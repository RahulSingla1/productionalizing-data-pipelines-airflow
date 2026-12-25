import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { config } from './config.js';
import { one, q } from './db.js';
import { fail } from './util.js';

const MB = 1024 * 1024;
const starts = (...bytes) => (b) => bytes.every((v, i) => b[i] === v);
const zip = starts(0x50, 0x4b, 3, 4);
const ole = starts(0xd0, 0xcf, 0x11, 0xe0);
const office = 'application/vnd.openxmlformats-officedocument.';
const TYPES = {
  png: ['image/png', starts(0x89, 0x50, 0x4e, 0x47)],
  jpg: ['image/jpeg', starts(0xff, 0xd8, 0xff)],
  jpeg: ['image/jpeg', starts(0xff, 0xd8, 0xff)],
  webp: ['image/webp', (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'],
  pdf: ['application/pdf', (b) => b.toString('latin1', 0, 5) === '%PDF-'],
  pptx: [`${office}presentationml.presentation`, zip],
  docx: [`${office}wordprocessingml.document`, zip],
  xlsx: [`${office}spreadsheetml.sheet`, zip],
  ppt: ['application/vnd.ms-powerpoint', ole],
  doc: ['application/msword', ole],
};
const RULES = {
  photo: [['png', 'jpg', 'jpeg', 'webp'], 5],
  proof: [['png', 'jpg', 'jpeg', 'webp', 'pdf'], 10],
  branding: [['png', 'jpg', 'jpeg'], 2],
  document: [['pdf', 'pptx', 'ppt', 'docx', 'doc', 'xlsx', 'png', 'jpg', 'jpeg'], 50],
};

export const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * MB, files: 1 } }).single('file');
export const filePath = (id) => path.join(config.dataDir, 'files', id);

export async function saveFile(file, kind, ownerId) {
  if (!file) fail(400, 'Choose a file first.');
  const [allowed, maxMb] = RULES[kind];
  // Multer decodes names as latin1; browsers send UTF-8.
  const name = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\r\n"/\\]/g, '_').slice(-150);
  const ext = path.extname(name).slice(1).toLowerCase();
  if (!allowed.includes(ext) || !TYPES[ext][1](file.buffer)) fail(400, `Use one of these file types: ${allowed.join(', ')}.`);
  if (file.size > maxMb * MB) fail(400, `The file is too large. The limit is ${maxMb} MB.`);
  const row = await one('insert into files (owner_id, kind, name, mime, size) values ($1,$2,$3,$4,$5) returning *',
    [ownerId, kind, name, TYPES[ext][0], file.size]);
  await fs.mkdir(path.dirname(filePath(row.id)), { recursive: true });
  await fs.writeFile(filePath(row.id), file.buffer);
  return row;
}

export async function removeFile(id) {
  if (!id) return;
  await q('delete from files where id = $1', [id]);
  await fs.rm(filePath(id), { force: true });
}
