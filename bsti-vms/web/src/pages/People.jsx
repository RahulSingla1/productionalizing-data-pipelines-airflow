import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Action, api, Check, day, Dialog, Field, Form, Head, hoursText, isAdmin, Loaded, number, Pager, Photo, query, Status, Table, today, useLoad, useSession, useToast } from '../ui.jsx';

const ROLES = [['volunteer', 'Volunteer'], ['coordinator', 'Coordinator'], ['admin', 'Admin']];
const role = Object.fromEntries(ROLES);

export const PersonFields = ({ p = {} }) => <>
  <Field label="Full name" name="name" autoComplete="name" defaultValue={p.name} required hint="As it should appear on certificates" />
  <Field label="Mobile" name="mobile" type="tel" autoComplete="tel" defaultValue={p.mobile || ''} />
  <Field label="Date of birth" name="dob" type="date" max={today()} defaultValue={p.dob || ''} />
  <Field label="City" name="city" defaultValue={p.city || ''} />
  <Field label="Gender" name="gender" defaultValue={p.gender || ''} /><Field label="Pronouns" name="pronouns" defaultValue={p.pronouns || ''} />
  <Field wide label="College or profession" name="occupation" defaultValue={p.occupation || ''} />
  <Field label="Emergency contact" name="emergency_name" defaultValue={p.emergency_name || ''} /><Field label="Emergency phone" name="emergency_phone" type="tel" defaultValue={p.emergency_phone || ''} />
  <Field wide label="Skills" name="skills" defaultValue={p.skills || ''} /><Field wide label="Availability" name="availability" defaultValue={p.availability || ''} placeholder="e.g. Weekends, 4 hours a week" />
</>;

const AdminFields = ({ p, self }) => {
  const { data } = useLoad('/departments');
  if (!data) return null;
  return <>
    <Field label="Email" name="email" type="email" defaultValue={p?.email} required />
    <Field label="Department" name="department_id" defaultValue={p?.department_id || ''} options={[['', 'None'], ...data.filter((d) => d.active || d.id === p?.department_id).map((d) => [d.id, d.name])]} />
    {!self && <Field label="Role" name="role" defaultValue={p?.role || 'volunteer'} options={ROLES} hint="Coordinators approve hours for their department." />}
    <Field label="Current position" name="position" defaultValue={p?.position || 'Volunteer'} required />
    <Field label="Joining date" name="joined_on" type="date" defaultValue={p?.joined_on || today()} required />
    {p && !self && <Field label="Status" name="status" defaultValue={p.set_status} options={[['active', 'Active'], ['inactive', 'Inactive'], ['alumni', 'Alumni']]} hint="Alumni can only sign in to see their records." />}
  </>;
};

export function People() {
  const { user, org, refresh } = useSession();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState(params.get('q') || '');
  const admin = isAdmin(user), f = Object.fromEntries(params), page = Number(f.page) || 1;
  const set = (k) => (e) => { const n = new URLSearchParams(params); n.delete('page'); if (e.target.value) n.set(k, e.target.value); else n.delete(k); setParams(n, { replace: true }); };
  useEffect(() => { const t = setTimeout(() => { if (text !== (params.get('q') || '')) set('q')({ target: { value: text } }); }, 250); return () => clearTimeout(t); });
  const r = useLoad(`/people?${query(f)}`);
  const pending = f.status === 'pending';
  const decide = (p, action) => async () => { await api('POST', `/people/${p.id}/${action}`); await r.reload(); refresh(); };
  const more = ['city', 'min_hours', 'joined_from', 'joined_to'].some((k) => f[k]);
  return <>
    <Head title="People" note={admin ? 'Everyone in the organisation' : user.department}>{admin && <button onClick={() => setAdding(true)}>Add a person</button>}</Head>
    <div className="filters">
      <div className="grow"><Field label="Search" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Name, volunteer ID, email or phone" /></div>
      <Field label="Status" value={f.status || ''} onChange={set('status')} options={[['', 'All'], ['active', 'Active'], ['inactive', 'Inactive'], ['quiet', 'Gone quiet'], ['alumni', 'Alumni'], ...(admin ? [['pending', 'Waiting to join']] : [])]} />
      {admin && <Field label="Department" value={f.department_id || ''} onChange={set('department_id')} options={[['', 'All'], ...org.departments.map((d) => [d.id, d.name])]} />}
      <Field label="Role" value={f.role || ''} onChange={set('role')} options={[['', 'All'], ...ROLES]} />
      <Field label="Sort by" value={f.sort || 'name'} onChange={set('sort')} options={[['name', 'Name'], ['hours', 'Most hours'], ['joined', 'Newest']]} />
    </div>
    <details open={more || undefined}><summary>More filters</summary><div className="filters" style={{ marginTop: 8 }}>
      <Field label="City" data-plain value={f.city || ''} onChange={set('city')} /><Field label="At least (hours)" data-plain type="number" min="0" value={f.min_hours || ''} onChange={set('min_hours')} />
      <Field label="Joined from" data-plain type="date" value={f.joined_from || ''} onChange={set('joined_from')} /><Field label="Joined to" data-plain type="date" value={f.joined_to || ''} onChange={set('joined_to')} /></div></details>
    {f.status === 'quiet' && <p className="muted" style={{ marginBottom: 12 }}>Active people who haven’t logged any hours for a while.</p>}
    <Loaded of={r}>{(d) => <>
      <Table rows={d.rows} empty={pending ? 'No registrations are waiting.' : 'Nobody matches.'} columns={[
        { label: 'Name', cell: (p) => <div className="person"><Photo person={p} /><div>{pending ? <strong>{p.name}</strong> : <Link to={`/people/${p.id}`}>{p.name}</Link>}<div className="small muted">{pending ? p.email : p.volunteer_code}</div></div></div> },
        ...(admin ? [{ label: 'Department', cell: (p) => p.department }] : []),
        ...(pending ? [{ label: 'City', cell: (p) => p.city }, { label: 'Mobile', cell: (p) => p.mobile }, { label: '', cell: (p) => <div className="row">
          <Action run={decide(p, 'approve')} done={`${p.name} is approved.`}>Approve</Action><Action className="danger" confirm={`${p.name}’s registration and details will be deleted.`} run={decide(p, 'decline')} done="Registration declined.">Decline</Action></div> }]
          : [{ label: 'Position', cell: (p) => p.position }, { label: 'Joined', nowrap: true, mobile: 'Joined', cell: (p) => day(p.joined_on) }, { label: 'Hours', num: true, mobile: 'Hours', cell: (p) => number(p.hours) },
            { label: 'Last activity', nowrap: true, mobile: 'Last activity', cell: (p) => (p.last_activity ? day(p.last_activity) : 'None yet') }, { label: 'Status', cell: (p) => <Status value={p.status} /> }]),
      ]} />
      <Pager {...d} page={page} onPage={(n) => { const x = new URLSearchParams(params); x.set('page', n); setParams(x); }} /></>}</Loaded>
    {adding && <Dialog title="Add a person" onClose={() => setAdding(false)}><Form onCancel={() => setAdding(false)} submit="Add and send welcome email" onSend={async (b) => { await api('POST', '/people', b); setAdding(false); r.reload(); toast(`${b.name} is added.`); }}><AdminFields /><PersonFields /></Form></Dialog>}
  </>;
}

function Breaks({ p, reload }) {
  const [adding, setAdding] = useState(false);
  return <section><div className="title-row"><h2>Breaks</h2>{p.set_status === 'active' && <button className="quiet" onClick={() => setAdding(true)}>Add a break</button>}</div>
    {p.breaks.length ? <ul className="list">{p.breaks.map((b) => <li key={b.id}><span>{day(b.starts_on)} to {day(b.ends_on)}{b.reason && <><br /><span className="small muted">{b.reason}</span></>}</span>
      {b.ends_on >= today() && <Action className="link" run={async () => { await api('POST', `/people/${p.id}/breaks/${b.id}/end`); reload(); }} done="Break ended.">{b.starts_on > today() ? 'Cancel' : 'End now'}</Action>}</li>)}</ul> : <p className="empty">No breaks. Add one for exams, travel or time off.</p>}
    {adding && <Dialog title="Add a break" onClose={() => setAdding(false)}><Form onCancel={() => setAdding(false)} submit="Add break" onSend={async (b) => { await api('POST', `/people/${p.id}/breaks`, b); setAdding(false); reload(); }}>
      <Field label="From" name="starts_on" type="date" defaultValue={today()} required /><Field label="To" name="ends_on" type="date" min={today()} required /><Field wide label="Reason" name="reason" /></Form></Dialog>}
  </section>;
}

export function PersonPage({ self }) {
  const { user, refresh } = useSession();
  const { id } = useParams();
  const toast = useToast();
  const r = useLoad(`/people/${self ? user.id : id}`);
  const [open, setOpen] = useState(null);
  const [link, setLink] = useState(null);
  const admin = isAdmin(user), close = () => setOpen(null);
  return <Loaded of={r}>{(p) => {
    const me = p.id === user.id, saved = (m) => { close(); r.reload(); if (me) refresh(); toast(m); };
    const facts = [['Volunteer ID', p.volunteer_code], ['Department', p.department], ['Position', p.position], ['Access', role[p.role]], ['Joined', day(p.joined_on)], ['Email', p.email], ['Mobile', p.mobile], ['Date of birth', p.dob && day(p.dob)], ['City', p.city], ['Gender', p.gender], ['Pronouns', p.pronouns],
      ['College or profession', p.occupation], ['Emergency contact', [p.emergency_name, p.emergency_phone].filter(Boolean).join(', ')], ['Skills', p.skills], ['Availability', p.availability], ['Last sign-in', p.last_login ? new Date(p.last_login).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : 'Not yet']];
    return <>
      <Head title={me && self ? 'My profile' : p.name}>
        <Status value={p.status} />{(me || admin) && <button onClick={() => setOpen('edit')}>Edit</button>}
        {!me && <button className="quiet" onClick={() => setOpen('recommend')}>{admin ? 'Give a certificate' : 'Recommend for a certificate'}</button>}
      </Head>
      <dl className="figures"><div><dt>Approved hours</dt><dd>{number(p.hours)}</dd></div><div><dt>Activities</dt><dd>{number(p.activities)}</dd></div><div><dt>Meetings attended</dt><dd>{number(p.meetings_attended)}</dd></div><div><dt>Certificates</dt><dd>{p.certificates.filter((c) => !c.revoked_at).length}</dd></div></dl>
      <div className="cols">
        <section><div className="person" style={{ marginBottom: 20 }}><Photo person={p} big />{(me || admin) && <button className="quiet" onClick={() => setOpen('photo')}>{p.photo_file ? 'Change photo' : 'Add a photo'}</button>}</div>
          <dl className="facts">{facts.filter(([, v]) => v).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>
        <div className="stack" style={{ gap: 32 }}>
          <Breaks p={p} reload={() => { r.reload(); if (me) refresh(); }} />
          <section><h2>Recent hours</h2>{p.recent.length ? <ul className="list">{p.recent.map((h) => <li key={h.id}><span>{h.activity}<br /><span className="small muted">{day(h.worked_on)}, {hoursText(h.hours)}</span></span><Status value={h.status} /></li>)}</ul> : <p className="empty">No hours yet.</p>}</section>
          <section><h2>Certificates</h2>{p.certificates.length ? <ul className="list">{p.certificates.map((c) => <li key={c.id}><span>{c.title}<br /><span className="small muted">{c.number}, {day(c.issued_on)}</span></span>{c.revoked_at ? <Status value="revoked" /> : <a href={`/api/certificates/${c.id}/pdf`} aria-label={`Download ${c.title}`}>Download</a>}</li>)}</ul> : <p className="empty">None yet.</p>}</section>
        </div>
      </div>
      {(me || admin) && <section><h2>Account and privacy</h2><div className="row">
        {me && <button className="quiet" onClick={() => setOpen('password')}>Change password</button>}
        {admin && !me && <button className="quiet" onClick={async () => { try { setLink((await api('POST', `/people/${p.id}/password-link`)).link); } catch (e) { toast(e.message); } }}>Create a password link</button>}
        <a className="button quiet" href={`/api/people/${p.id}/export`}>Download {me ? 'my' : 'their'} data</a>
        {admin && !me && <button className="danger" onClick={() => setOpen('erase')}>Erase this person</button>}</div></section>}

      {open === 'edit' && <Dialog title={me ? 'Edit my profile' : `Edit ${p.name}`} onClose={close}><Form onCancel={close} onSend={async (b) => { if (me) b.wants_news = b.wants_news === 'on'; await api('PATCH', `/people/${p.id}`, b); saved('Saved.'); }}>
        {admin && <AdminFields p={p} self={me} />}<PersonFields p={p} />{me && <div className="wide"><Check name="wants_news" defaultChecked={p.wants_news}>Send me announcements, newsletters and birthday wishes</Check></div>}</Form></Dialog>}
      {open === 'photo' && <Dialog title="Profile photo" onClose={close}><Form files onCancel={close} onSend={async (b) => { await api('POST', `/people/${p.id}/photo`, b); saved('Photo saved.'); }}><Field wide label="Photo" name="file" type="file" accept=".jpg,.jpeg,.png,.webp" required hint="JPG, PNG or WebP, up to 5 MB" /></Form></Dialog>}
      {open === 'password' && <Dialog title="Change password" onClose={close}><Form className="stack" onCancel={close} onSend={async (b) => { await api('POST', '/change-password', b); saved('Password changed. Other devices are signed out.'); }}><Field label="Current password" name="current" type="password" autoComplete="current-password" required /><Field label="New password" name="password" type="password" minLength={10} autoComplete="new-password" required hint="At least 10 characters" /></Form></Dialog>}
      {open === 'recommend' && <Dialog title={admin ? `Certificate for ${p.name}` : `Recommend ${p.name}`} onClose={close}><Form className="stack" onCancel={close} submit={admin ? 'Issue certificate' : 'Send to admins'} onSend={async (b) => { await api('POST', admin ? '/certificates' : '/nominations', { ...b, user_id: p.id }); saved(admin ? 'Certificate issued.' : 'Sent to the admins.'); }}>
        <Field label="Certificate" name="type" options={[['appreciation', 'Appreciation'], ['coordinator', 'Coordinator recognition'], ['training', 'Training completion'], ...(admin ? [['custom', 'Custom']] : [])]} />
        {admin && <Field label="Title, for custom certificates" name="title" maxLength={80} />}<Field label="What it’s for" name="reason" area maxLength={300} required hint="Printed on the certificate, so write a full sentence." /></Form></Dialog>}
      {open === 'erase' && <Dialog title={`Erase ${p.name}?`} onClose={close}><p style={{ marginBottom: 16 }}>Their name, contact details, photo, proofs and emails are deleted and their certificates stop working. Their hours stay in the totals without a name. This can’t be undone.</p>
        <Form className="stack" tone="danger" onCancel={close} submit="Erase for good" onSend={async (b) => { await api('POST', `/people/${p.id}/erase`, b); toast('Erased.'); window.history.back(); }}><Field label={`Type ${p.volunteer_code} to confirm`} name="confirm" autoComplete="off" required /></Form></Dialog>}
      {link && <Dialog title="Password link" onClose={() => setLink(null)}><p>Send this to {p.name} privately. It works once, for 24 hours, and lets whoever opens it into this account.</p><input readOnly value={link} aria-label="Password link" onFocus={(e) => e.target.select()} style={{ marginTop: 12 }} /><div className="actions"><button onClick={() => setLink(null)}>Done</button></div></Dialog>}
    </>;
  }}</Loaded>;
}
