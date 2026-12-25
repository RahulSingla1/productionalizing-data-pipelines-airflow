# BSTI Volunteer Management System

Volunteer profiles, hours and approvals, automatic certificates, meetings, reports and emails for Bachpan Save The Innocence. Built with Node.js, PostgreSQL and React, to run on BSTI's own server.

## Try it with made-up data

You need Node.js 22 and PostgreSQL 14 or newer, with an empty database.

```bash
npm ci && npm run build
export DATABASE_URL=postgres://USER:PASSWORD@localhost/vms_demo
npm run cli demo
npm start
```

Open http://localhost:8080. Sign in as `admin@demo.invalid`, `coordinator@demo.invalid` or `volunteer@demo.invalid` with `demo-password`. Never load the demo on the live server: its passwords are public.

## Put it live

You need a Linux server with Docker, and a domain name pointing to it.

1. Copy `.env.example` to `.env` and fill it in.
2. Start it with `docker compose --profile https up -d --build`. If the server already runs nginx or Apache, leave out `--profile https` and forward your domain to `127.0.0.1:8080`. Your proxy must set `X-Forwarded-For` and allow uploads of 50 MB.
3. Create the first admin with `docker compose exec app node server/cli.js create-admin "Full Name" name@example.org`, then open the link it prints.
4. In **Settings**, add departments, who signs certificates, and the logo, signature and seal.
5. In **Import from Sheets**, bring in people, then past hours.

To update: `git pull`, then run step 2 again. Database changes apply by themselves.

## Backups

A backup of the database and files is made every day in `backups/` and kept for 14 days. **Copy that folder to another machine too**, because a backup on the same server is lost with it.

To restore a backup (this replaces everything now in the system):

```bash
docker compose stop app
docker compose exec -T db pg_restore -U vms -d vms --clean --if-exists --no-owner < backups/STAMP/database.dump
docker compose run --rm --no-deps -T -u root app sh -c 'tar -xzf - -C /data && chown -R node:node /data' < backups/STAMP/files.tar.gz
docker compose start app
```

## Who can do what

| | Volunteer | Coordinator | Admin |
|---|---|---|---|
| Submit hours | Yes | Yes, including coordination hours | Yes |
| Approve hours | No | Their department, never their own | All, never their own |
| See people and download reports | Themselves | Their department | All |
| Certificates | Download their own | Recommend people | Issue, withdraw, edit wording |
| Send announcements | No | Their department | All |
| Meetings | Reply | Run their department's | Run all |
| Add people, import, settings, activity log | No | No | Yes |

## How some things work

- **Joining:** people register, an admin approves, and the welcome email has a link for choosing a password. This also proves the email address is theirs.
- **Milestone certificates** (100, 250 and 500 hours by default) are issued the moment approved hours reach them. If hours are later reduced, the certificate stays until an admin withdraws it.
- **New coordinators** get a recommendation for a recognition certificate, which an admin issues or declines.
- **Breaks** make someone inactive for those dates only. They get no meeting invitations during a break.
- **Gone quiet** means active, but no hours logged for 60 days (change this in Settings).
- **Staying with us** is the share of people with approved hours 3 to 6 months ago who also have some in the last 3 months.
- **Emails** wait in an outbox and are retried. Check your provider's daily limit: one message to everyone is about 330 emails.
- **Meetings** arrive as calendar invitations that Google Calendar understands. Replies are counted in this system, not from Google's own Yes button.

## Not built yet

WhatsApp, SMS and push messages, QR attendance, performance scores, donations, mentors, training courses, feedback forms and AI analytics (all "future scope" in the requirements). Files are stored on the server, not S3.

## For developers

`npm run dev:server` and `npm run dev:web` run with live reload. Tests wipe the database they use, so its name must end in `test`:

```bash
TEST_DATABASE_URL=postgres://USER:PASSWORD@localhost/vms_test npm test
```

`server/routes` holds the API, `server/jobs.js` the daily emails, `server/migrations` the database, `web/src/pages` the screens. The Mukta font in `server/assets` covers English and Hindi and is under the SIL Open Font License.
