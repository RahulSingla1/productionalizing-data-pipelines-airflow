import { createApp } from './app.js';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { startJobs } from './jobs.js';

await migrate();
const stopJobs = startJobs();
const server = createApp().listen(config.port, () => console.log(`BSTI VMS is running on port ${config.port}`));
if (!config.smtp) console.warn('SMTP_HOST is not set: emails will wait in the outbox and expire after 3 days.');

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { stopJobs(); server.close(() => pool.end().then(() => process.exit(0))); });
}
