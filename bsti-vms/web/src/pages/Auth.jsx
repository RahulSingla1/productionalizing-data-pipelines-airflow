import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, Check, day, Field, Form, Head, Loaded, useLoad, useSession } from '../ui.jsx';
import { PersonFields } from './People.jsx';

function Frame({ children }) {
  const { org } = useSession();
  return (
    <div className="auth">
      <aside><img src={org.logo_file ? `/api/files/${org.logo_file}` : '/icon.svg'} alt="" /><h1>{org.org_name}</h1><p>Log your volunteering hours, see your meetings and download your certificates.</p></aside>
      <main>{children}</main>
    </div>
  );
}

export function Login() {
  const { refresh } = useSession();
  return (
    <Frame><Head title="Sign in" />
      <Form className="narrow" submit="Sign in" onSend={async (d) => { await api('POST', '/login', d); await refresh(); }}>
        <Field label="Email" name="email" type="email" autoComplete="username" required />
        <Field label="Password" name="password" type="password" autoComplete="current-password" required />
      </Form>
      <p style={{ marginTop: 20 }}><Link to="/forgot">Forgot password</Link></p>
      <p style={{ marginTop: 8 }}>New here? <Link to="/register">Register as a volunteer</Link></p>
    </Frame>
  );
}

export function Forgot() {
  const [sent, setSent] = useState(false);
  return (
    <Frame><Head title="Reset your password" />
      {sent ? <p>If that email has an account, a link is on its way. It works for 1 hour.</p>
        : <Form className="narrow" submit="Email me a link" onSend={async (d) => { await api('POST', '/forgot-password', d); setSent(true); }}><Field label="Email" name="email" type="email" autoComplete="username" required /></Form>}
      <p style={{ marginTop: 20 }}><Link to="/">Back to sign in</Link></p>
    </Frame>
  );
}

export function Register() {
  const { org } = useSession();
  const [sent, setSent] = useState(false);
  if (sent) return <Frame><Head title="Thank you" /><p>Your registration is with our team. When it is approved, you will get an email with a link to choose your password.</p></Frame>;
  return (
    <Frame><Head title="Register as a volunteer" note={<>Already registered? <Link to="/">Sign in</Link></>} />
      <Form submit="Send registration" onSend={async (d) => { await api('POST', '/register', { ...d, consent: d.consent === 'on' }); setSent(true); window.scrollTo(0, 0); }}>
        <Field label="Email" name="email" type="email" autoComplete="email" required />
        <Field label="Department" name="department_id" required options={[['', 'Choose one'], ...org.departments.map((d) => [d.id, d.name])]} />
        <PersonFields />
        <div className="wide"><Check name="consent" required>I agree that {org.org_name} may store these details to manage my volunteering. I can ask for a copy or for them to be erased at any time.</Check></div>
      </Form>
    </Frame>
  );
}

export function SetPassword() {
  const { token } = useParams();
  const { refresh } = useSession();
  const go = useNavigate();
  return (
    <Frame><Head title="Choose a password" />
      <Form className="narrow" submit="Save and sign in" onSend={async (d) => {
        if (d.password !== d.again) throw new Error('The two passwords don’t match.');
        await api('POST', '/set-password', { token, password: d.password }); await refresh(); go('/', { replace: true });
      }}>
        <Field label="New password" name="password" type="password" minLength={10} autoComplete="new-password" required hint="At least 10 characters" />
        <Field label="Type it again" name="again" type="password" autoComplete="new-password" required />
      </Form>
    </Frame>
  );
}

export function Verify() {
  const { code } = useParams();
  const r = useLoad(`/verify/${encodeURIComponent(code)}`);
  return (
    <Frame><Loaded of={r}>{({ certificate: c, org_name }) => {
      if (!c) return <><Head title="Certificate not found" /><p>This code doesn’t match any certificate issued by {org_name}.</p></>;
      return <><Head title={c.revoked ? 'This certificate has been withdrawn' : 'This certificate is genuine'} note={c.revoked ? `${org_name} no longer stands behind this certificate.` : `Issued by ${org_name}.`} />
        {!c.revoked && <dl className="facts"><dt>Name</dt><dd><strong>{c.recipient}</strong></dd><dt>Certificate</dt><dd>{c.title}</dd><dt>Details</dt><dd>{c.body}</dd><dt>Number</dt><dd>{c.number}</dd><dt>Issued</dt><dd>{day(c.issued_on)}</dd></dl>}</>;
    }}</Loaded></Frame>
  );
}
