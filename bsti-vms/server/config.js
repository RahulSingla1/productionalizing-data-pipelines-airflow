import path from 'node:path';

const env = process.env;

export const config = {
  port: Number(env.PORT || 8080),
  databaseUrl: env.DATABASE_URL || 'postgres://localhost/bsti_vms',
  appUrl: (env.APP_URL || 'http://localhost:8080').replace(/\/$/, ''),
  dataDir: path.resolve(env.DATA_DIR || './data'),
  timezone: env.ORG_TIMEZONE || 'Asia/Kolkata',
  trustProxy: Number(env.TRUST_PROXY || 0),
  smtp: env.SMTP_HOST
    ? {
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT || 587),
        secure: Number(env.SMTP_PORT) === 465,
        auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
      }
    : null,
  mailFrom: env.MAIL_FROM || 'BSTI Volunteers <volunteers@example.org>',
};
