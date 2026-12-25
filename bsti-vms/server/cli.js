import { hashPassword, passwordLink } from './auth.js';
import { audit, migrate, one, pool, q, tx } from './db.js';
import { awardMilestones } from './certificates.js';

const [command, ...args] = process.argv.slice(2);

const commands = {
  /** create-admin "Name" email : prints a link for choosing the password, so none passes through the shell. */
  async 'create-admin'() {
    const [name, email] = args;
    if (!name || !/^\S+@\S+\.\S+$/.test(email || '')) throw new Error('Usage: npm run cli create-admin "Full Name" name@example.org');
    const link = await tx(async (c) => {
      const { id } = await one(`insert into users (name, email, role, status, position) values ($1, lower($2), 'admin', 'active', 'Admin')
        on conflict (lower(email)) do update set role = 'admin', status = 'active' returning id`, [name, email], c);
      await audit(c, null, 'admin.created_from_server', 'person', id);
      return passwordLink(c, id, 24);
    });
    console.log(`Open this link within 24 hours to choose a password:\n${link}`);
  },

  /** demo : fills an EMPTY database with made-up people, for trying things out. */
  async demo() {
    if ((await one('select count(*) from users')).count) throw new Error('The database already has people in it. Demo data only goes into an empty one.');
    const people = Number(args[0]) || 300, leaders = Math.max(1, Math.round(people / 10));
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const first = ['Aarav', 'Diya', 'Kabir', 'Meera', 'Rohan', 'Ananya', 'Ishaan', 'Priya', 'Arjun', 'Sana', 'Vikram', 'Nisha', 'Farhan', 'Leela', 'Dev', 'Tara', 'Joseph', 'Kavya', 'Nikhil', 'Zoya'];
    const last = ['Sharma', 'Iyer', 'Khan', 'Das', 'Patel', 'Nair', 'Reddy', 'Gupta', 'Fernandes', 'Joshi', 'Bose', 'Kulkarni', 'Singh', 'Menon', 'Rao'];
    const names = ['Awareness Workshops', 'Content and Design', 'Events', 'Outreach', 'Research', 'Social Media'];
    const activities = {
      'Awareness Workshops': ['School safety workshop', 'Parent session', 'Workshop planning'], 'Content and Design': ['Poster design', 'Story illustration', 'Handout editing'],
      Events: ['Venue setup', 'Registration desk', 'Event planning'], Outreach: ['School visits', 'Partner calls', 'Community drive'],
      Research: ['Survey analysis', 'Reading review'], 'Social Media': ['Reel editing', 'Campaign posts', 'Comment replies'],
    };
    const password = await hashPassword('demo-password');
    await tx(async (c) => {
      const deps = [];
      for (const n of names) deps.push(await one('insert into departments (name) values ($1) returning *', [n], c));
      const add = (name, email, role, dep, position, daysAgo) => one(
        `insert into users (name, email, role, status, department_id, position, joined_on, password_hash, city, mobile, occupation)
         values ($1,$2,$3,'active',$4,$5,current_date - $6::int,$7,$8,'+91 90000 00000','Student') returning *`,
        [name, email, role, dep, position, daysAgo, password, pick(['Mumbai', 'Delhi', 'Pune', 'Bengaluru', 'Kolkata'])], c);
      await add('Demo Admin', 'admin@demo.invalid', 'admin', null, 'Founder', 900);
      const team = [];
      for (let i = 0; i < people + leaders; i++) {
        const leader = i < leaders, dep = deps[leader ? i % deps.length : Math.floor(rnd() ** 1.4 * deps.length)];
        const email = i === 0 ? 'coordinator@demo.invalid' : i === leaders ? 'volunteer@demo.invalid' : `person${i}@demo.invalid`;
        team.push({ ...(await add(`${pick(first)} ${pick(last)}`, email, leader ? 'coordinator' : 'volunteer', dep.id, leader ? 'Coordinator' : 'Volunteer', Math.floor(rnd() * 700))), dep });
      }
      for (const p of team) {
        const keen = rnd();
        for (let n = Math.floor(keen * 38); n > 0; n--) {
          const ago = Math.floor(rnd() ** 1.3 * 380), waiting = ago < 9 && rnd() < 0.6;
          await q(`insert into hour_entries (user_id, department_id, kind, worked_on, activity, hours, status, created_at, reviewed_at)
            values ($1,$2,$3,current_date - $4::int,$5,$6,$7, now() - $4 * interval '1 day', case when $7 = 'approved' then now() end)`,
          [p.id, p.dep.id, p.role === 'coordinator' && rnd() < 0.5 ? 'coordination' : 'volunteering', ago, pick(activities[p.dep.name]), 1 + Math.floor(rnd() * 20) / 4, waiting ? 'pending' : 'approved'], c);
        }
        await awardMilestones(c, p.id, false);
      }
      for (const [type, title, days] of [['monthly', 'Monthly team meet', 9], ['event', 'Child Safety Day', 21], ['quarterly', 'Quarterly review', 33]]) {
        await q(`insert into meetings (type, title, starts_at, ends_at, location) values ($1,$2, current_date + $3::int + time '18:00', current_date + $3::int + time '19:00', 'Online')`, [type, title, days], c);
      }
      for (let i = 0; i < 4; i++) {
        await q(`insert into users (name, email, department_id, city, consent_at) values ($1,$2,$3,'Pune',now())`, [`${pick(first)} ${pick(last)}`, `new${i}@demo.invalid`, pick(deps).id], c);
      }
    });
    console.log('Demo data is ready. Sign in as admin@demo.invalid, coordinator@demo.invalid or volunteer@demo.invalid with the password: demo-password');
  },
};

try {
  if (!commands[command]) throw new Error('Commands: create-admin, demo');
  await migrate();
  await commands[command]();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
