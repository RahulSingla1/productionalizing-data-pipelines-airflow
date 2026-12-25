import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Action, api, Dialog, Field, Form, Head, inputDate, inputTime, isAdmin, Loaded, Pager, Status, Table, Tabs, today, useLoad, useSession, useToast, when } from '../ui.jsx';

const TYPES = { monthly: 'Monthly meeting', quarterly: 'Quarterly meeting', departmental: 'Department meeting', event: 'Event' };

const Basics = ({ m }) => <>
  <Field wide label="Title" name="title" defaultValue={m?.title} required maxLength={150} />
  <Field label="Date" name="date" type="date" min={today()} defaultValue={m && inputDate(m.starts_at)} required />
  <div className="form" style={{ gap: 12 }}><Field label="Starts" name="start" type="time" defaultValue={m && inputTime(m.starts_at)} required /><Field label="Ends" name="end" type="time" defaultValue={m && inputTime(m.ends_at)} required /></div>
  <Field wide label="Place or video link" name="location" defaultValue={m?.location || ''} maxLength={300} /><Field wide label="Agenda" name="agenda" area defaultValue={m?.agenda || ''} />
</>;

function NewMeeting({ onClose }) {
  const { user, org } = useSession();
  const go = useNavigate(), toast = useToast(), admin = isAdmin(user);
  const [type, setType] = useState(admin ? 'monthly' : 'departmental');
  return <Dialog title="New meeting or event" onClose={onClose}><Form onCancel={onClose} submit="Create" onSend={async (b) => { const { id, ids } = await api('POST', '/meetings', { ...b, type }); toast(ids.length > 1 ? `${ids.length} meetings created.` : 'Meeting created.'); go(`/meetings/${id}`); }}>
    {admin && <Field label="Type" value={type} onChange={(e) => setType(e.target.value)} options={Object.entries(TYPES)} />}
    {admin && type === 'departmental' && <Field label="Department" name="department_id" required options={[['', 'Choose one'], ...org.departments.map((d) => [d.id, d.name])]} />}
    <Basics />
    {type !== 'event' && <Field wide label="Repeat" name="repeat" options={[['1', 'Just once'], ...[3, 4, 6, 12].map((n) => [n, `${n} times, every ${type === 'quarterly' ? 'quarter' : 'month'}`])]} hint="Keeps the same weekday, for example the second Sunday." />}
    <p className="wide hint">Invitations go out 14 days before, or now if it’s sooner. Reminders follow 3 days and 1 day before.</p>
  </Form></Dialog>;
}

export function Meetings() {
  const { user } = useSession();
  const [tab, setTab] = useState('next');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const r = useLoad(`/meetings?when=${tab}&page=${page}&size=30`);
  return <><Head title="Meetings and events">{user.role !== 'volunteer' && <button onClick={() => setAdding(true)}>New meeting or event</button>}</Head>
    <Tabs tabs={[['next', 'Coming up'], ['past', 'Past']]} value={tab} onChange={(t) => { setTab(t); setPage(1); }} />
    <Loaded of={r}>{(d) => <><Table rows={d.rows} empty={tab === 'next' ? 'No meetings are planned.' : 'No past meetings yet.'} columns={[
      { label: 'Title', cell: (m) => <><Link to={`/meetings/${m.id}`}><strong>{m.title}</strong></Link><div className="small muted">{TYPES[m.type]}{m.department && `, ${m.department}`}</div></> }, { label: 'When', nowrap: true, cell: (m) => when(m.starts_at) }, { label: 'Where', cell: (m) => m.location },
      { label: tab === 'next' ? 'Your reply' : '', cell: (m) => (m.cancelled_at ? <Status value="cancelled" /> : tab === 'past' ? (m.attended ? 'You attended' : null) : m.rsvp ? <Status value={m.rsvp} /> : 'Not yet') }]} />
      {(d.more || page > 1) && <Pager page={page} size={30} count={(page + (d.more ? 1 : 0)) * 30} onPage={setPage} />}</>}</Loaded>
    {adding && <NewMeeting onClose={() => setAdding(false)} />}</>;
}

function Record({ m, reload }) {
  const { user } = useSession();
  const toast = useToast();
  const [here, setHere] = useState(new Set());
  const [q, setQ] = useState('');
  useEffect(() => setHere(new Set(m.people.filter((p) => p.attended).map((p) => p.id))), [m]);
  const toggle = (id) => { const n = new Set(here); if (!n.delete(id)) n.add(id); setHere(n); };
  const shown = m.people.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()));
  return <section><div className="title-row"><h2>Attendance and minutes</h2>{isAdmin(user) && m.type === 'event' && <Action className="quiet" confirm="Everyone marked as attended who doesn’t have one yet will be sent a participation certificate." run={() => api('POST', `/meetings/${m.id}/certificates`)} done={(r) => `${r.issued} certificates issued.`}>Issue certificates</Action>}</div>
    <Form className="stack" onSend={async (b) => { await api('POST', `/meetings/${m.id}/record`, { minutes: b.minutes, recording_url: b.recording_url, attended: [...here] }); reload(); toast('Saved.'); }}>
      <div className="row"><strong>{here.size} of {m.people.length} attended</strong><button type="button" className="link" onClick={() => setHere(new Set(m.people.filter((p) => p.rsvp === 'yes').map((p) => p.id)))}>Tick everyone who said yes</button></div>
      <Field label="Find a person" type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      <div style={{ maxHeight: 320, overflowY: 'auto', columns: '220px', padding: 4 }}>{shown.map((p) => <div key={p.id} style={{ breakInside: 'avoid', padding: '4px 0' }}><label className="check"><input type="checkbox" checked={here.has(p.id)} onChange={() => toggle(p.id)} /><span>{p.name}</span></label></div>)}</div>
      <Field label="Minutes" name="minutes" area rows={8} defaultValue={m.minutes || ''} /><Field label="Recording link" name="recording_url" type="url" defaultValue={m.recording_url || ''} placeholder="https://" />
    </Form></section>;
}

export function MeetingPage() {
  const { id } = useParams();
  const toast = useToast();
  const r = useLoad(`/meetings/${id}`);
  const [editing, setEditing] = useState(false);
  return <Loaded of={r}>{(m) => {
    const started = new Date(m.starts_at) < new Date(), open = !started && !m.cancelled_at;
    const count = (v) => m.people.filter((p) => p.rsvp === v).length;
    const link = /^https?:\/\/\S+$/.test(m.location || '');
    return <><Head title={m.title} note={`${TYPES[m.type]}${m.department ? `, ${m.department}` : ''}`}>{m.cancelled_at && <Status value="cancelled" />}{m.can_manage && open && <><button className="quiet" onClick={() => setEditing(true)}>Edit</button><Action className="danger" confirm="Everyone who was invited will get an email and the event will leave their calendar." run={async () => { await api('POST', `/meetings/${m.id}/cancel`); r.reload(); }} done="Meeting cancelled.">Cancel meeting</Action></>}</Head>
      <div className="cols"><section><dl className="facts"><dt>When</dt><dd>{when(m.starts_at)} to {inputTime(m.ends_at)}</dd><dt>Where</dt><dd>{link ? <a href={m.location} target="_blank" rel="noreferrer">{m.location}</a> : m.location || 'To be confirmed'}</dd>{m.agenda && <><dt>Agenda</dt><dd className="pre">{m.agenda}</dd></>}{m.recording_url && <><dt>Recording</dt><dd><a href={m.recording_url} target="_blank" rel="noreferrer">Watch</a></dd></>}</dl>
        {open && <p style={{ marginTop: 16 }}><a href={m.google_link} target="_blank" rel="noreferrer">Add to Google Calendar</a></p>}</section>
        {open && <section><h2>Are you coming?</h2><div className="row" role="group" aria-label="Your reply">{[['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']].map(([v, t]) => <button key={v} className={m.rsvp === v ? '' : 'quiet'} aria-pressed={m.rsvp === v} onClick={async () => { try { await api('POST', `/meetings/${m.id}/rsvp`, { rsvp: v }); r.reload(); } catch (e) { toast(e.message); } }}>{t}</button>)}</div>
          {m.can_manage && <><p style={{ margin: '20px 0 0' }}>{count('yes')} coming, {count('maybe')} maybe, {count('no')} not coming, {m.people.filter((p) => !p.rsvp).length} no reply yet</p><details><summary>See replies</summary><ul className="list">{m.people.filter((p) => p.rsvp).map((p) => <li key={p.id}><span>{p.name}</span><Status value={p.rsvp} /></li>)}</ul></details></>}</section>}
        {!m.can_manage && m.minutes && <section><h2>Minutes</h2><p className="pre">{m.minutes}</p></section>}</div>
      {m.can_manage && started && !m.cancelled_at && <Record m={m} reload={r.reload} />}
      {editing && <Dialog title="Edit meeting" onClose={() => setEditing(false)}><Form onCancel={() => setEditing(false)} onSend={async (b) => { await api('PATCH', `/meetings/${m.id}`, b); setEditing(false); r.reload(); toast('Saved.'); }}><Basics m={m} /><p className="wide hint">A new time or place sends everyone an updated invitation.</p></Form></Dialog>}
    </>;
  }}</Loaded>;
}
