import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Action, api, day, Dialog, Field, Form, Head, hoursText, isAdmin, Loaded, number, Pager, query, Status, Table, today, useLoad, useSession, useToast } from '../ui.jsx';

const Work = ({ h }) => <><strong>{h.activity}</strong>{h.kind === 'coordination' && <span className="muted"> (coordination)</span>}{h.description && <div className="small muted pre">{h.description}</div>}
  {h.proof_file && <div><a className="small" href={`/api/files/${h.proof_file}`} target="_blank" rel="noreferrer">Open proof</a></div>}
  {h.review_note && <div className="small">{h.status === 'approved' ? 'Note' : h.reviewer || 'Reviewer'}: {h.review_note}</div>}</>;

export function HoursDialog({ entry, onClose, onSaved }) {
  const { user, org } = useSession();
  const departments = org.departments.map((d) => [d.id, d.name]);
  return (
    <Dialog title={entry ? 'Edit hours' : 'Add hours'} onClose={onClose}>
      <Form files onCancel={onClose} submit={entry ? 'Save' : 'Send for approval'} onSend={async (data) => { await api(entry ? 'PATCH' : 'POST', entry ? `/hours/${entry.id}` : '/hours', data); onSaved(); }}>
        <Field label="Date" name="worked_on" type="date" max={today()} defaultValue={entry?.worked_on || today()} required />
        <Field label="Hours" name="hours" type="number" min="0.25" max="24" step="0.25" inputMode="decimal" defaultValue={entry?.hours} required hint="Use quarters, e.g. 1.5" />
        <Field label="Department" name="department_id" required options={[['', 'Choose one'], ...departments]} defaultValue={entry?.department_id || user.department_id || ''} />
        {user.role !== 'volunteer' && <Field label="Type" name="kind" options={[['volunteering', 'Volunteering'], ['coordination', 'Coordination']]} defaultValue={entry?.kind} />}
        <Field wide label="Activity" name="activity" maxLength={200} defaultValue={entry?.activity} required placeholder="e.g. School safety workshop" />
        <Field wide label="Description" name="description" area defaultValue={entry?.description || ''} />
        <Field wide label={entry?.proof_file ? 'Replace proof' : 'Proof'} name="file" type="file" accept=".jpg,.jpeg,.png,.webp,.pdf" hint="A photo or PDF, up to 10 MB" />
      </Form>
    </Dialog>
  );
}

export function MyHours() {
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [f, setF] = useState({ status: '', from: '', to: '' });
  const [editing, setEditing] = useState(params.has('new') ? {} : null);
  const toast = useToast();
  const { user } = useSession();
  const r = useLoad(`/hours?${query({ mine: 1, page, ...f })}`);
  const close = () => { setEditing(null); setParams({}, { replace: true }); };
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); };
  return <>
    <Head title="My hours" note="Your coordinator reviews new entries. You will get an email when they do.">{user.set_status !== 'alumni' && <button onClick={() => setEditing({})}>Add hours</button>}</Head>
    <div className="filters">
      <Field label="Status" value={f.status} onChange={set('status')} options={[['', 'All'], ['pending', 'Pending'], ['revision', 'Change needed'], ['approved', 'Approved'], ['rejected', 'Rejected']]} />
      <Field label="From" type="date" data-plain value={f.from} onChange={set('from')} /><Field label="To" type="date" data-plain value={f.to} onChange={set('to')} />
    </div>
    <Loaded of={r}>{(d) => <>
      <Table rows={d.rows} empty="No entries here yet." columns={[
        { label: 'Date', nowrap: true, cell: (h) => day(h.worked_on) }, { label: 'Activity', cell: (h) => <Work h={h} /> }, { label: 'Department', cell: (h) => h.department },
        { label: 'Hours', num: true, mobile: 'Hours', cell: (h) => number(h.hours) }, { label: 'Status', cell: (h) => <Status value={h.status} /> },
        { label: '', cell: (h) => ['pending', 'revision'].includes(h.status) ? <div className="row"><button className="link" onClick={() => setEditing(h)}>Edit</button><Action className="link" confirm={`Delete ${hoursText(h.hours)} for “${h.activity}”?`} run={async () => { await api('DELETE', `/hours/${h.id}`); r.reload(); }} done="Entry deleted.">Delete</Action></div> : null },
      ]} /><Pager {...d} page={page} onPage={setPage} /></>}</Loaded>
    {editing && <HoursDialog entry={editing.id ? editing : null} onClose={close} onSaved={() => { close(); r.reload(); toast(editing.id ? 'Your changes are saved.' : 'Sent for approval.'); }} />}
  </>;
}

const WORDS = { approved: ['Approve', 'approved'], revision: ['Ask for a change', 'sent back'], rejected: ['Reject', 'rejected'] };

export function Approvals() {
  const { user, org, refresh } = useSession();
  const toast = useToast();
  const [f, setF] = useState({ status: 'pending', department_id: '', q: '' });
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState(new Set());
  const [ask, setAsk] = useState(null);
  const [editing, setEditing] = useState(null);
  const r = useLoad(`/hours?${query({ ...f, page })}`);
  const admin = isAdmin(user);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); setPicked(new Set()); };
  const can = (h) => h.user_id !== user.id && (h.status === 'pending' || admin);
  const send = async (ids, status, note) => {
    const { certificates } = await api('POST', '/hours/review', { ids, status, note });
    setAsk(null); setPicked(new Set()); await r.reload(); refresh();
    toast(`${ids.length} ${ids.length === 1 ? 'entry' : 'entries'} ${WORDS[status][1]}.${certificates ? ` ${certificates} new ${certificates === 1 ? 'certificate' : 'certificates'} issued.` : ''}`);
  };
  const toggle = (id) => { const n = new Set(picked); if (!n.delete(id)) n.add(id); setPicked(n); };
  return <>
    <Head title="Approvals" note={admin ? 'Hours from every department' : `Hours in ${user.department}`} />
    <div className="filters">
      <div className="grow"><Field label="Search" type="search" value={f.q} onChange={set('q')} placeholder="Name, volunteer ID or activity" /></div>
      <Field label="Status" value={f.status} onChange={set('status')} options={[['pending', 'Pending'], ['revision', 'Change needed'], ['approved', 'Approved'], ['rejected', 'Rejected']]} />
      {admin && <Field label="Department" value={f.department_id} onChange={set('department_id')} options={[['', 'All'], ...org.departments.map((d) => [d.id, d.name])]} />}
    </div>
    <Loaded of={r}>{(d) => {
      const open = d.rows.filter(can), all = open.length > 0 && open.every((h) => picked.has(h.id));
      const sum = d.rows.filter((h) => picked.has(h.id)).reduce((a, h) => a + h.hours, 0);
      return <>
        <Table row={{ className: 'pick' }} rows={d.rows} empty={f.status === 'pending' ? 'All caught up. No hours are waiting.' : 'No entries match.'} columns={[
          { label: <input type="checkbox" aria-label="Select all" checked={all} onChange={() => setPicked(all ? new Set() : new Set(open.map((h) => h.id)))} />, cell: (h) => can(h) && <input type="checkbox" aria-label={`Select ${h.name}, ${h.activity}`} checked={picked.has(h.id)} onChange={() => toggle(h.id)} /> },
          { label: 'Person', cell: (h) => <><strong>{h.name}</strong><div className="small muted">{h.volunteer_code}</div></> }, { label: 'Date', nowrap: true, cell: (h) => day(h.worked_on) },
          { label: 'Activity', cell: (h) => <Work h={h} /> }, ...(admin ? [{ label: 'Department', cell: (h) => h.department }] : []), { label: 'Hours', num: true, mobile: 'Hours', cell: (h) => number(h.hours) },
          { label: '', cell: (h) => (!can(h) ? <span className="small muted">{h.user_id === user.id ? 'Your own: someone else reviews it' : ''}</span> : <div className="row">
            {h.status !== 'approved' && <Action run={() => send([h.id], 'approved')}>Approve</Action>}
            <button className="quiet" onClick={() => setAsk({ ids: [h.id], h })}>{h.status === 'pending' ? 'Not yet' : 'Change'}</button>{admin && <button className="link" onClick={() => setEditing(h)}>Edit</button>}</div>) },
        ]} />
        <Pager {...d} page={page} onPage={(p) => { setPage(p); setPicked(new Set()); }} />
        {picked.size > 0 && <div className="bulk"><span><strong>{picked.size} selected</strong>, {hoursText(sum)}</span><button className="quiet" onClick={() => setAsk({ ids: [...picked] })}>Send back or reject</button>{f.status !== 'approved' && <Action run={() => send([...picked], 'approved')}>Approve selected</Action>}</div>}
      </>;
    }}</Loaded>
    {ask && <Dialog title={ask.h ? `${ask.h.name}: ${ask.h.activity}` : `${ask.ids.length} entries`} onClose={() => setAsk(null)}>
      <Form onCancel={() => setAsk(null)} submit="Send" onSend={(b) => send(ask.ids, b.status, b.note)}>
        <Field wide label="Decision" name="status" options={[['revision', 'Ask for a change'], ['rejected', 'Reject']]} />
        <Field wide label="Reason" name="note" area required hint="The volunteer sees this in their email." />
      </Form></Dialog>}
    {editing && <HoursDialog entry={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); r.reload(); toast('Saved.'); }} />}
  </>;
}
