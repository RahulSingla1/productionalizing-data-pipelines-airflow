import { useState } from 'react';
import { Action, api, Check, day, Dialog, Field, Form, Head, hoursText, isAdmin, Loaded, number, query, Table, today, useLoad, useSession, useToast } from '../ui.jsx';

export function TopList() {
  const { user } = useSession();
  const r = useLoad(`/leaderboard?${query({ department_id: isAdmin(user) ? '' : user.department_id })}`);
  return <Loaded of={r}>{(rows) => (rows.length ? <ul className="list">{rows.slice(0, 5).map((p) => <li key={p.id}><span>{p.rank}. <strong>{p.name}</strong> <span className="small muted">{p.department}</span></span><span className="nowrap">{hoursText(p.hours)}</span></li>)}</ul> : <p className="empty">No approved hours yet this month.</p>)}</Loaded>;
}

export function Leaderboard() {
  const { user, org } = useSession();
  const [f, setF] = useState({ period: 'month', date: today(), department_id: '', role: '' });
  const r = useLoad(`/leaderboard?${query(f)}`);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const step = { month: 1, quarter: 3, year: 12 }[f.period];
  const move = (n) => { const d = new Date(`${f.date.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n * step); setF({ ...f, date: d.toISOString().slice(0, 10) }); };
  const [y, m] = f.date.split('-').map(Number);
  const label = f.period === 'year' ? y : f.period === 'quarter' ? `Quarter ${Math.ceil(m / 3)}, ${y}` : new Date(Date.UTC(y, m - 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const next = new Date(Date.UTC(f.period === 'year' ? y + 1 : y, f.period === 'year' ? 0 : f.period === 'quarter' ? Math.ceil(m / 3) * 3 : m, 1)).toISOString().slice(0, 10);
  return <>
    <Head title="Leaderboard" note="Ranked by approved hours. Thank you to everyone who gives their time." />
    <div className="filters"><Field label="Period" value={f.period} onChange={set('period')} options={[['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year']]} />
      <Field label="Department" value={f.department_id} onChange={set('department_id')} options={[['', 'All'], ...org.departments.map((d) => [d.id, d.name])]} /><Field label="People" value={f.role} onChange={set('role')} options={[['', 'Everyone'], ['volunteer', 'Volunteers'], ['coordinator', 'Coordinators']]} /></div>
    <div className="title-row"><h2>{label}</h2><div className="row"><button className="quiet" onClick={() => move(-1)}>Earlier</button><button className="quiet" disabled={next > today()} onClick={() => move(1)}>Later</button></div></div>
    <Loaded of={r}>{(rows) => <Table rows={rows} empty="No approved hours in this period." columns={[{ label: 'Rank', cell: (p) => <strong>{p.rank}</strong> }, { label: 'Name', cell: (p) => <><strong>{p.name}</strong>{p.id === user.id && ' (you)'}</> }, { label: 'Department', cell: (p) => p.department }, { label: 'Hours', num: true, mobile: 'Hours', cell: (p) => number(p.hours) }]} />}</Loaded>
  </>;
}

const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
const RANGES = {
  month: ['This month', (y, m) => [`${y}-${String(m).padStart(2, '0')}-01`, monthEnd(y, m)]],
  last: ['Last month', (y, m) => { const e = monthEnd(y, m - 1); return [`${e.slice(0, 7)}-01`, e]; }],
  quarter: ['This quarter', (y, m) => { const q = Math.ceil(m / 3) * 3; return [`${y}-${String(q - 2).padStart(2, '0')}-01`, monthEnd(y, q)]; }],
  year: ['This year', (y) => [`${y}-01-01`, `${y}-12-31`]], all: ['All time', () => ['', '']], custom: ['Custom dates'],
};
const rangeOf = (k) => RANGES[k][1](...today().split('-').map(Number));

export function Reports() {
  const { user, org } = useSession();
  const volunteer = user.role === 'volunteer', admin = isAdmin(user);
  const [group, setGroup] = useState(volunteer ? 'entry' : 'volunteer');
  const [range, setRange] = useState('month');
  const [[from, to], setDates] = useState(rangeOf('month'));
  const [department_id, setDepartment] = useState('');
  const args = query({ group, from, to, department_id });
  const r = useLoad(`/reports?${args}`);
  const groups = [['volunteer', 'By volunteer'], ['department', 'By department'], ['month', 'By month'], ['quarter', 'By quarter'], ['year', 'By year'], ['entry', 'Every entry'], ['attendance', 'Meeting attendance']];
  const text = (k, v) => (v == null ? '' : typeof v === 'number' ? number(v) : k === 'worked_on' ? day(v) : v);
  return <>
    <Head title="Reports" note={volunteer ? 'Your approved hours' : 'Approved hours and attendance'}>{['pdf', 'xlsx', 'csv'].map((x) => <a key={x} className="button quiet" href={`/api/reports?${args}&format=${x}`}>{{ pdf: 'PDF', xlsx: 'Excel', csv: 'CSV' }[x]}</a>)}</Head>
    <div className="filters"><Field label="Show" value={group} onChange={(e) => setGroup(e.target.value)} options={groups.filter(([k]) => !volunteer || !['volunteer', 'department'].includes(k))} />
      <Field label="Period" value={range} onChange={(e) => { setRange(e.target.value); if (e.target.value !== 'custom') setDates(rangeOf(e.target.value)); }} options={Object.entries(RANGES).map(([k, v]) => [k, v[0]])} />
      {range === 'custom' && <><Field label="From" type="date" data-plain value={from} onChange={(e) => setDates([e.target.value, to])} /><Field label="To" type="date" data-plain value={to} onChange={(e) => setDates([from, e.target.value])} /></>}
      {admin && <Field label="Department" value={department_id} onChange={(e) => setDepartment(e.target.value)} options={[['', 'All'], ...org.departments.map((d) => [d.id, d.name])]} />}</div>
    {r.error && r.data && <p className="error">{r.error}</p>}
    <Loaded of={r}>{(d) => <>{d.hours > 0 && <p style={{ marginBottom: 12 }}><strong>{hoursText(d.hours)}</strong> in total</p>}
      <Table rows={d.rows} empty="No records in this period." columns={d.columns.map(([k, label]) => ({ label, num: typeof d.rows[0]?.[k] === 'number', mobile: label, cell: (x) => text(k, x[k]) }))} />
      {d.count > d.rows.length && <p className="muted small" style={{ paddingTop: 12 }}>Showing the first {number(d.rows.length)} of {number(d.count)} rows. Downloads include them all.</p>}</>}</Loaded>
  </>;
}

export function Library() {
  const { user } = useSession();
  const toast = useToast();
  const r = useLoad('/documents');
  const [adding, setAdding] = useState(false);
  return <>
    <Head title="Library" note="Policies, training and newsletters">{isAdmin(user) && <button onClick={() => setAdding(true)}>Add a document</button>}</Head>
    <Loaded of={r}>{(d) => { const used = d.categories.filter((c) => d.rows.some((x) => x.category === c)); return <>
      {!used.length && <p className="empty">Nothing has been added yet.</p>}
      {used.map((c) => <section key={c}><h2>{c}</h2><ul className="list">{d.rows.filter((x) => x.category === c).map((x) => <li key={x.id}><span><a href={`/api/files/${x.file_id}`}>{x.title}</a><br /><span className="small muted">{x.name.split('.').pop().toUpperCase()}, {x.size > 1e6 ? `${(x.size / 1e6).toFixed(1)} MB` : `${Math.ceil(x.size / 1e3)} KB`}</span></span>
        {isAdmin(user) && <Action className="link" confirm={`Delete “${x.title}” for everyone?`} run={async () => { await api('DELETE', `/documents/${x.id}`); r.reload(); }} done="Document deleted.">Delete</Action>}</li>)}</ul></section>)}
      {adding && <Dialog title="Add a document" onClose={() => setAdding(false)}><Form files className="stack" submit="Add" onCancel={() => setAdding(false)} onSend={async (b) => { if (b.get('notify')) b.set('notify', 'true'); await api('POST', '/documents', b); setAdding(false); r.reload(); toast('Document added.'); }}>
        <Field label="Title" name="title" required /><Field label="Category" name="category" options={d.categories.map((c) => [c, c])} /><Field label="File" name="file" type="file" required accept=".pdf,.ppt,.pptx,.doc,.docx,.xlsx,.png,.jpg,.jpeg" hint="PDF, PowerPoint, Word, Excel or image, up to 50 MB" /><Check name="notify">Email active volunteers (newsletters only)</Check></Form></Dialog>}
    </>; }}</Loaded>
  </>;
}
