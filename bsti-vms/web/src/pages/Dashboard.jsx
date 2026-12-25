import { Link } from 'react-router-dom';
import { day, DepartmentBars, Head, hoursText, isAdmin, Loaded, MonthChart, number, Status, useLoad, useSession, when } from '../ui.jsx';
import { TopList } from './Insights.jsx';

const Figures = ({ items }) => <dl className="figures">{items.map(([label, value, small]) => <div key={label}><dt>{label}</dt><dd>{value}{small && <small> {small}</small>}</dd></div>)}</dl>;

const Upcoming = ({ rows }) => (
  <section><h2>Coming up</h2>{rows.length ? <ul className="list">{rows.map((m) => <li key={m.id}><span><Link to={`/meetings/${m.id}`}>{m.title}</Link><br /><span className="small muted">{when(m.starts_at)}</span></span>{m.rsvp ? <Status value={m.rsvp} /> : <Link className="small" to={`/meetings/${m.id}`}>Reply</Link>}</li>)}</ul> : <p className="empty">No meetings are planned.</p>}</section>
);

function Mine({ d }) {
  const total = d.mine.total, next = d.milestones.find((m) => m > total);
  return <>
    <div className="goal">
      <div><strong>{number(total)}</strong>approved hours</div>
      <div>{next ? <><span>{hoursText(next - total)} to your {next}-hour certificate</span><div className="track"><i style={{ width: `${(total / next) * 100}%` }} /></div></> : <span>You have reached every certificate milestone. Thank you!</span>}</div>
      <Link className="button" to="/hours?new=1">Add hours</Link>
    </div>
    <Figures items={[['This month', number(d.mine.month)], ['This quarter', number(d.mine.quarter)], ['This year', number(d.mine.year)]]} />
    <div className="cols">
      <section><h2>Your hours by month</h2><MonthChart months={d.months} /></section>
      <Upcoming rows={d.upcoming} />
      <section><h2>Recent entries</h2>{d.recent.length ? <ul className="list">{d.recent.map((h) => <li key={h.id}><span>{h.activity}<br /><span className="small muted">{day(h.worked_on)}, {hoursText(h.hours)}</span></span><Status value={h.status} /></li>)}</ul> : <p className="empty">Add your first hours to see them here.</p>}</section>
      <section><h2>Badges</h2><ul className="badges">{d.badges.map((b) => <li key={b.at} className={b.earned ? '' : 'todo'}>{b.name}{b.earned && <span aria-label="earned"> ✓</span>}</li>)}</ul>
        <h2 style={{ margin: '28px 0 12px' }}>Certificates</h2>{d.certificates.length ? <ul className="list">{d.certificates.map((c) => <li key={c.id}><span>{c.title}<br /><span className="small muted">{day(c.issued_on)}</span></span><a href={`/api/certificates/${c.id}/pdf`} aria-label={`Download ${c.title}`}>Download</a></li>)}</ul> : <p className="empty">Your first comes at {d.milestones[0]} hours.</p>}
        {d.coordinators.length > 0 && <p style={{ marginTop: 20 }}>Need help? Write to {d.coordinators.map((c, i) => <span key={c.email}>{i > 0 && ', '}<a href={`mailto:${c.email}`}>{c.name}</a></span>)}.</p>}
      </section>
    </div>
  </>;
}

function Team({ d, admin }) {
  const t = d.team;
  const jobs = [
    t.pending > 0 && ['/approvals', `${number(t.pending)} hour ${t.pending === 1 ? 'entry is' : 'entries are'} waiting for review${t.stale ? `, ${number(t.stale)} for over a week` : ''}`, 'Review hours'],
    t.registrations > 0 && ['/people?status=pending', `${t.registrations} new ${t.registrations === 1 ? 'person wants' : 'people want'} to join`, 'See registrations'],
    t.nominations > 0 && ['/certificates?tab=recommended', `${t.nominations} certificate ${t.nominations === 1 ? 'recommendation needs' : 'recommendations need'} a decision`, 'Decide'],
  ].filter(Boolean);
  return <>
    {jobs.length > 0 && <section><h2>Waiting for you</h2><ul className="list">{jobs.map(([to, text, label]) => <li key={to}><span>{text}</span><Link className="button quiet" to={to}>{label}</Link></li>)}</ul></section>}
    <Figures items={[
      ['Volunteers', number(t.volunteers), `${number(t.active_volunteers)} active`], ['Coordinators', number(t.coordinators), `${number(t.active_coordinators)} active`],
      ['New this month', number(t.new_volunteers + t.new_coordinators)], ['Hours this month', number(t.hours.month)], ['This quarter', number(t.hours.quarter)], ['This year', number(t.hours.year)],
    ]} />
    <div className="cols">
      <section><h2>{admin ? 'Hours by month' : 'Department hours by month'}</h2><MonthChart months={t.months} /></section>
      {admin ? <section><h2>People by department</h2><DepartmentBars rows={t.departments} /></section> : <Upcoming rows={d.upcoming} />}
      <section><div className="title-row"><h2>Top contributors this month</h2><Link to="/leaderboard">Full leaderboard</Link></div><TopList /></section>
      <div>
        <section><h2>Staying with us</h2>{t.retention.base ? <p><strong>{Math.round((t.retention.kept / t.retention.base) * 100)}%</strong> of the {number(t.retention.base)} people who gave time 3 to 6 months ago also did in the last 3 months. <Link to="/people?status=quiet">See who has gone quiet</Link></p> : <p className="empty">This needs 6 months of hours to work out.</p>}</section>
        {admin && <Upcoming rows={d.upcoming} />}
      </div>
    </div>
  </>;
}

export function Dashboard() {
  const { user } = useSession();
  const r = useLoad('/dashboard');
  const lead = user.role !== 'volunteer';
  return <><Head title={`Hello, ${user.name.split(' ')[0]}`} note={lead ? (isAdmin(user) ? 'Everyone at a glance' : user.department) : `${user.department || ''} · ${user.volunteer_code}`} >{user.status !== 'active' && <Status value={user.status} />}</Head>
    <Loaded of={r}>{(d) => (lead ? <Team d={d} admin={isAdmin(user)} /> : <Mine d={d} />)}</Loaded></>;
}
