import { useState } from 'react';
import { Action, api, Check, day, Dialog, Field, Form, Head, isAdmin, Loaded, number, Pager, query, Status, Table, Tabs, useLoad, useSession, useToast } from '../ui.jsx';

const stamp = (d) => new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export function Announce() {
  const { user, org } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ department_id: '', role: '' });
  const [draft, setDraft] = useState(null);
  const [round, setRound] = useState(0);
  const { data } = useLoad(`/broadcast/count?${query(f)}`);
  const people = data ? `${number(data.count)} ${data.count === 1 ? 'person' : 'people'}` : '…';
  return <><Head title="Announcements" note={isAdmin(user) ? 'Email the whole team or one group' : `Email people in ${user.department}`} />
    <Form key={round} submit="Review" onSend={async (b) => setDraft(b)}>
      {isAdmin(user) && <Field label="Department" value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })} options={[['', 'All'], ...org.departments.map((d) => [d.id, d.name])]} />}
      <Field label="People" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} options={[['', 'Everyone'], ['volunteer', 'Volunteers'], ['coordinator', 'Coordinators']]} />
      <p className="wide">This goes to <strong>{people}</strong>: active members who accept announcements.</p>
      <Field wide label="Subject" name="subject" required maxLength={200} /><Field wide label="Message" name="body" area rows={10} required defaultValue={'Dear {{name}},\n\n'} hint="{{name}} becomes each person’s name." />
    </Form>
    {draft && <Dialog title={`Send to ${people}?`} onClose={() => setDraft(null)}><strong>{draft.subject}</strong><p className="pre" style={{ margin: '8px 0 0' }}>{draft.body.replaceAll('{{name}}', user.name)}</p>
      <Form className="stack" submit="Send now" onCancel={() => setDraft(null)} onSend={async () => { const { queued } = await api('POST', '/broadcast', { ...f, ...draft }); setDraft(null); setRound(round + 1); toast(`On its way to ${number(queued)} people.`); }} /></Dialog>}</>;
}

export function Emails() {
  const toast = useToast();
  const [tab, setTab] = useState('sent');
  const [page, setPage] = useState(1);
  const [t, setT] = useState(null);
  const box = useLoad(`/outbox?page=${page}`), templates = useLoad('/email-templates');
  return <><Head title="Emails" />
    {box.data && !box.data.ready && <div className="notice"><span><strong>Email isn’t connected yet.</strong> Add your mail server to the .env file. Waiting emails are dropped after 3 days.</span></div>}
    <Tabs tabs={[['sent', 'Outbox'], ['templates', 'Templates']]} value={tab} onChange={setTab} />
    {tab === 'sent' ? <Loaded of={box}>{(d) => <><Table rows={d.rows} empty="No emails yet." columns={[{ label: 'To', cell: (m) => m.recipient }, { label: 'Subject', cell: (m) => <>{m.subject}{m.last_error && <div className="small muted">{m.last_error}</div>}</> }, { label: 'Created', nowrap: true, cell: (m) => stamp(m.created_at) }, { label: 'Status', cell: (m) => <Status value={m.status} /> },
      { label: '', cell: (m) => ['failed', 'expired'].includes(m.status) && <Action className="link" run={async () => { await api('POST', `/outbox/${m.id}/retry`); box.reload(); }} done="It will be tried again.">Try again</Action> }]} /><Pager {...d} page={page} onPage={setPage} /></>}</Loaded>
      : <Loaded of={templates}>{(rows) => <ul className="list">{rows.map((x) => <li key={x.key}><span><strong>{x.subject}</strong><br /><span className="small muted">{x.description}</span></span><button className="link" onClick={() => setT(x)}>Edit</button></li>)}</ul>}</Loaded>}
    {t && <Dialog title="Edit email" onClose={() => setT(null)}><p className="muted" style={{ marginBottom: 12 }}>{t.description}. Words in {'{{ }}'} are filled in for each person.</p><Form className="stack" onCancel={() => setT(null)} onSend={async (b) => { await api('PUT', `/email-templates/${t.key}`, b); setT(null); templates.reload(); toast('Saved.'); }}><Field label="Subject" name="subject" defaultValue={t.subject} required /><Field label="Message" name="body" area rows={12} defaultValue={t.body} required /></Form></Dialog>}</>;
}

function Departments() {
  const { refresh } = useSession();
  const r = useLoad('/departments');
  const [d, setD] = useState(null);
  const done = () => { setD(null); r.reload(); refresh(); };
  return <section><div className="title-row"><h2>Departments</h2><button className="quiet" onClick={() => setD({ name: '', active: true })}>Add a department</button></div>
    <Loaded of={r}>{(rows) => <Table rows={rows} empty="Add your departments first. People and hours belong to one." columns={[{ label: 'Name', cell: (x) => <strong>{x.name}</strong> }, { label: 'People', num: true, mobile: 'People', cell: (x) => number(x.people) }, { label: '', cell: (x) => !x.active && 'Closed' }, { label: '', cell: (x) => <button className="link" onClick={() => setD(x)}>Edit</button> }]} />}</Loaded>
    {d && <Dialog title={d.id ? 'Edit department' : 'Add a department'} onClose={() => setD(null)}><Form className="stack" onCancel={() => setD(null)} onSend={async (b) => { await api(d.id ? 'PATCH' : 'POST', d.id ? `/departments/${d.id}` : '/departments', { name: b.name, active: b.active === 'on' }); done(); }}><Field label="Name" name="name" defaultValue={d.name} required maxLength={80} />{d.id && <Check name="active" defaultChecked={d.active}>Open for new people and hours</Check>}</Form></Dialog>}</section>;
}

const Picture = ({ label, hint, name, id, reload }) => <section><h3>{label}</h3><p className="hint">{hint}</p>{id && <img src={`/api/files/${id}`} alt={`Current ${label.toLowerCase()}`} style={{ maxHeight: 72, display: 'block', margin: '8px 0' }} />}
  <Form files className="stack" submit={id ? 'Replace' : 'Upload'} onSend={async (b, form) => { await api('POST', `/settings/${name}`, b); form.reset(); reload(); }}><input type="file" name="file" accept=".png,.jpg,.jpeg" required aria-label={label} /></Form></section>;

export function Settings() {
  const { refresh } = useSession();
  const toast = useToast();
  const r = useLoad('/settings');
  const reload = () => { r.reload(); refresh(); toast('Saved.'); };
  return <><Head title="Settings" /><Departments />
    <Loaded of={r}>{(s) => <><section><h2>Organisation</h2><Form onSend={async (b) => { await api('PUT', '/settings', { ...b, quiet_after_days: Number(b.quiet_after_days), milestones: b.milestones.split(',').map((x) => Number(x.trim())) }); reload(); }}>
      <Field wide label="Name" name="org_name" defaultValue={s.org_name} required /><Field label="Certificate milestones (hours)" name="milestones" defaultValue={s.milestones.join(', ')} required hint="Each one is issued automatically." /><Field label="“Gone quiet” after (days)" name="quiet_after_days" type="number" min="7" max="365" defaultValue={s.quiet_after_days} required />
      <Field label="Who signs certificates" name="signatory_name" defaultValue={s.signatory_name} data-plain /><Field label="Their title" name="signatory_title" defaultValue={s.signatory_title} data-plain /></Form></section>
      <section><h2>Images for certificates</h2><p className="muted" style={{ marginBottom: 16 }}>PNG or JPG, up to 2 MB. A PNG with a see-through background looks best.</p><div className="cols"><Picture label="Logo" hint="Also shown in the menu and on the sign-in page" name="logo_file" id={s.logo_file} reload={reload} /><Picture label="Signature" hint="A scan of the signatory’s signature" name="signature_file" id={s.signature_file} reload={reload} /><Picture label="Organisation seal" hint="Printed at the bottom centre" name="seal_file" id={s.seal_file} reload={reload} /></div></section></>}</Loaded></>;
}

export function Audit() {
  const [f, setF] = useState({ action: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const r = useLoad(`/audit?${query({ ...f, page })}`);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  return <><Head title="Activity log" note="Every change, who made it and when" />
    <div className="filters"><Field label="About" value={f.action} onChange={set('action')} options={[['', 'Everything'], ['hours', 'Hours'], ['person', 'People'], ['break', 'Breaks'], ['certificate', 'Certificates'], ['meeting', 'Meetings'], ['password', 'Passwords'], ['report', 'Report downloads'], ['email', 'Announcements'], ['import', 'Imports'], ['settings', 'Settings']]} /><Field label="From" type="date" data-plain value={f.from} onChange={set('from')} /><Field label="To" type="date" data-plain value={f.to} onChange={set('to')} /></div>
    <Loaded of={r}>{(d) => <><Table rows={d.rows} empty="Nothing matches." columns={[{ label: 'When', nowrap: true, cell: (a) => stamp(a.at) }, { label: 'Who', cell: (a) => a.actor || 'System' }, { label: 'What', cell: (a) => { const t = a.action.replaceAll('_', ' ').replace('.', ' '); return t[0].toUpperCase() + t.slice(1); } }, { label: 'Record', cell: (a) => a.entity_id && `#${a.entity_id}` },
      { label: 'Details', cell: (a) => <span className="small muted" style={{ overflowWrap: 'anywhere' }}>{Object.entries(a.detail).filter(([, v]) => v != null).map(([k, v]) => `${k.replaceAll('_', ' ')}: ${Array.isArray(v) ? v.map((x) => x ?? 'none').join(k === 'fields' ? ', ' : ' → ') : v}`).join('; ')}</span> }]} /><Pager {...d} page={page} onPage={setPage} /></>}</Loaded></>;
}

export function Import() {
  const [kind, setKind] = useState('people');
  const [result, setResult] = useState(null);
  const [file, setFile] = useState(null);
  const pick = (k) => { setKind(k); setResult(null); setFile(null); };
  const send = async (commit, extra) => {
    const b = new FormData();
    b.set('kind', kind); b.set('commit', commit); b.set('file', extra?.get('file') || file.get('file')); b.set('dates', (extra || file).get('dates')); b.set('invite', (extra || file).get('invite') ? 'true' : 'false');
    setResult(await api('POST', '/import', b));
  };
  return <><Head title="Import from Google Sheets" note="In Google Sheets choose File, Download, Comma-separated values (.csv). Import people first, then their hours." />
    <Tabs tabs={[['people', 'People'], ['hours', 'Past hours']]} value={kind} onChange={pick} />
    <p style={{ marginBottom: 20 }}>{kind === 'people' ? <>Columns needed: <strong>Name, Email, Department</strong>. Also read if present: Mobile, Date of birth, City, Gender, Pronouns, Occupation, Joining date, Skills, Availability. Anyone already here is skipped.</> : <>Columns needed: <strong>Email, Date, Activity, Hours</strong>. Also read if present: Department, Description. These count as approved, and milestone certificates are created without sending emails.</>}</p>
    <Form key={kind} files className="form" submit="Check the file" onSend={async (b) => { setFile(b); await send('false', b); }}>
      <Field label="CSV file" name="file" type="file" accept=".csv,text/csv" required onChange={() => setResult(null)} /><Field label="Dates look like" name="dates" onChange={() => setResult(null)} options={[['dmy', '31/12/2025 (day first)'], ['mdy', '12/31/2025 (month first)']]} />
      {kind === 'people' && <div className="wide"><Check name="invite" onChange={() => setResult(null)}>Send everyone a welcome email with a link to choose a password</Check></div>}
    </Form>
    {result && <section style={{ marginTop: 28 }} aria-live="polite">{result.committed ? <div className="notice"><span><strong>{number(result.ready)} rows imported.</strong> {result.skipped > 0 && `${number(result.skipped)} were already here. `}{result.certificates > 0 && `${number(result.certificates)} certificates created.`}</span></div>
      : result.error_count ? <><h2>{number(result.error_count)} {result.error_count === 1 ? 'row needs' : 'rows need'} fixing</h2><p style={{ marginBottom: 12 }}>Nothing has been saved. Fix these in your sheet and check the file again.</p><Table rows={result.errors.map((e, id) => ({ id, ...e }))} columns={[{ label: 'Row', cell: (e) => <strong>{e.row}</strong> }, { label: 'Problem', cell: (e) => e.message }]} /></>
        : <><h2>{result.ready ? 'The file looks good' : 'Nothing new to import'}</h2><p style={{ marginBottom: 12 }}>{number(result.ready)} new rows, {number(result.skipped)} already here.</p>{result.ready > 0 && <Action run={() => send('true')}>{`Import ${number(result.ready)} rows`}</Action>}</>}</section>}</>;
}
