import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Action, api, day, Dialog, Field, Form, Head, isAdmin, Loaded, Pager, query, Status, Table, Tabs, useLoad, useSession, useToast } from '../ui.jsx';

function Issued({ mine }) {
  const { user } = useSession();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [revoking, setRevoking] = useState(null);
  const r = useLoad(`/certificates?${query({ mine: mine && 1, page, q })}`);
  const admin = isAdmin(user) && !mine;
  return <>
    {!mine && <div className="filters"><div className="grow"><Field label="Search" type="search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Name or certificate number" /></div></div>}
    <Loaded of={r}>{(d) => <><Table rows={d.rows} empty={mine ? 'No certificates yet. They appear here by themselves as your hours are approved.' : 'No certificates match.'} columns={[
      ...(mine ? [] : [{ label: 'Name', cell: (c) => <strong>{c.recipient}</strong> }]), { label: 'Certificate', cell: (c) => c.title }, { label: 'Number', nowrap: true, cell: (c) => c.number }, { label: 'Issued', nowrap: true, cell: (c) => day(c.issued_on) },
      { label: '', cell: (c) => <div className="row">{c.revoked_at ? <Status value="revoked" /> : <a href={`/api/certificates/${c.id}/pdf`}>Download PDF</a>}
        {admin && (c.revoked_at ? <Action className="link" run={async () => { await api('POST', `/certificates/${c.id}/restore`, {}); r.reload(); }} done="Certificate restored.">Restore</Action> : <button className="link" onClick={() => setRevoking(c)}>Withdraw</button>)}</div> },
    ]} /><Pager {...d} page={page} onPage={setPage} /></>}</Loaded>
    {revoking && <Dialog title={`Withdraw ${revoking.number}?`} onClose={() => setRevoking(null)}><p style={{ marginBottom: 16 }}>Anyone who scans its QR code will see that it’s no longer valid.</p><Form className="stack" submit="Withdraw" onCancel={() => setRevoking(null)} onSend={async (b) => { await api('POST', `/certificates/${revoking.id}/revoke`, b); setRevoking(null); r.reload(); }}><Field label="Reason, for your records" name="reason" required /></Form></Dialog>}
  </>;
}

function Recommended() {
  const { user } = useSession();
  const r = useLoad('/nominations');
  const decide = (n, approve) => async () => { await api('POST', `/nominations/${n.id}/decide`, { approve }); r.reload(); };
  return <Loaded of={r}>{(rows) => <Table rows={rows} empty="No recommendations yet. Open someone’s profile to recommend them." columns={[
    { label: 'Name', cell: (n) => <><strong>{n.name}</strong><div className="small muted">{n.department}</div></> }, { label: 'For', cell: (n) => <>{n.title}<div className="small muted">{n.reason || 'New coordinator'}</div></> }, { label: 'Recommended by', cell: (n) => n.nominated_by_name },
    { label: '', cell: (n) => (n.status === 'pending' && isAdmin(user) ? <div className="row"><Action run={decide(n, true)} done="Certificate issued.">Issue</Action><Action className="quiet" run={decide(n, false)}>Decline</Action></div> : <Status value={n.status} />) }]} />}</Loaded>;
}

function Wording() {
  const toast = useToast();
  const r = useLoad('/certificate-templates');
  const [t, setT] = useState(null);
  return <><p className="muted" style={{ marginBottom: 12 }}>Changes apply to new certificates. Ones already issued keep their wording.</p>
    <Loaded of={r}>{(rows) => <ul className="list">{rows.map((x) => <li key={x.type}><span><strong>{x.title}</strong><br /><span className="small muted">{x.body}</span></span><span className="row"><a href={`/api/certificate-templates/${x.type}/preview`}>Preview</a><button className="link" onClick={() => setT(x)}>Edit</button></span></li>)}</ul>}</Loaded>
    {t && <Dialog title="Edit certificate" onClose={() => setT(null)}><Form className="stack" onCancel={() => setT(null)} onSend={async (b) => { await api('PUT', `/certificate-templates/${t.type}`, b); setT(null); r.reload(); toast('Saved.'); }}><Field label="Title" name="title" defaultValue={t.title} required maxLength={80} /><Field label="Text under the name" name="body" area defaultValue={t.body} required maxLength={500} hint="You can use {{org}}, {{department}}, {{hours}}, {{milestone}}, {{event}} and {{reason}}." /></Form></Dialog>}</>;
}

export function Certificates() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const lead = user.role !== 'volunteer', tab = params.get('tab') || (isAdmin(user) ? 'all' : 'mine');
  const tabs = [...(isAdmin(user) ? [] : [['mine', 'Mine']]), ['all', isAdmin(user) ? 'Issued' : 'Department'], ['recommended', 'Recommended'], ...(isAdmin(user) ? [['wording', 'Wording']] : [])];
  return <><Head title="Certificates" note="Each certificate has a QR code that anyone can scan to check it." />
    {lead && <Tabs tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t }, { replace: true })} />}
    {!lead || tab === 'mine' ? <Issued mine /> : tab === 'recommended' ? <Recommended /> : tab === 'wording' && isAdmin(user) ? <Wording /> : <Issued />}</>;
}
