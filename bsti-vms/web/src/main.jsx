import '@fontsource/mukta/400.css';
import '@fontsource/mukta/700.css';
import '@fontsource/baloo-2/600.css';
import './styles.css';
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api, isAdmin, Session, setZone, ToastArea } from './ui.jsx';
import { Forgot, Login, Register, SetPassword, Verify } from './pages/Auth.jsx';
import { Certificates } from './pages/Certificates.jsx';
import { Dashboard } from './pages/Dashboard.jsx';
import { Approvals, MyHours } from './pages/Hours.jsx';
import { Leaderboard, Library, Reports } from './pages/Insights.jsx';
import { MeetingPage, Meetings } from './pages/Meetings.jsx';
import { People, PersonPage } from './pages/People.jsx';
import { Announce, Audit, Emails, Import, Settings } from './pages/Admin.jsx';

export const Brand = ({ org }) => <Link to="/" className="brand">{org.logo_file ? <img src={`/api/files/${org.logo_file}`} alt="" /> : <img src="/icon.svg" alt="" />}<span>{org.org_name}</span></Link>;

function Shell({ session, children }) {
  const { user, org, waiting } = session;
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { setOpen(false); window.scrollTo(0, 0); }, [pathname]);
  const lead = user.role !== 'volunteer';
  const item = (to, text, n) => <NavLink to={to} end={to === '/'}>{text}{n > 0 && <b aria-label={`${n} waiting`}>{n}</b>}</NavLink>;
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <div className="topbar"><Brand org={org} /><button className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Menu'}</button></div>
      <div className={`side${open ? ' open' : ''}`}>
        <Brand org={org} />
        <nav className="nav" aria-label="Main">
          {item('/', 'Home')}
          {lead && item('/approvals', 'Approvals', waiting)}
          {lead && item('/people', 'People')}
          {item('/hours', 'My hours')}
          {item('/meetings', 'Meetings and events')}
          {item('/certificates', 'Certificates')}
          {item('/leaderboard', 'Leaderboard')}
          {item('/reports', 'Reports')}
          {item('/library', 'Library')}
          {lead && item('/announce', 'Announcements')}
          {isAdmin(user) && <><p>Admin</p>{item('/import', 'Import from Sheets')}{item('/emails', 'Emails')}{item('/settings', 'Settings')}{item('/audit', 'Activity log')}</>}
        </nav>
        <div className="me"><Link to="/profile"><strong>{user.name}</strong></Link><span className="small muted">{user.position}</span>
          <button className="link" style={{ justifySelf: 'start', padding: '4px 0' }} onClick={async () => { await api('POST', '/logout').catch(() => {}); session.refresh(); }}>Sign out</button></div>
      </div>
      <main id="main" tabIndex={-1}>{children}</main>
    </div>
  );
}

function App() {
  const [state, set] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useCallback(async () => {
    try {
      const [org, user] = await Promise.all([api('GET', '/public'), api('GET', '/me')]);
      setZone(org.timezone);
      const waiting = user && user.role !== 'volunteer' ? (await api('GET', '/dashboard')).team.pending : 0;
      set({ org, user, waiting }); setError(null);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => {
    refresh();
    const out = () => set((s) => (s ? { ...s, user: null } : s));
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, [refresh]);
  if (error && !state) return <main><p className="error">{error} <button className="link" onClick={refresh}>Try again</button></p></main>;
  if (!state) return null;
  const session = { ...state, refresh };
  const { user } = state;
  const lead = user && user.role !== 'volunteer';
  const verify = <Route path="/verify/:code" element={<Verify />} />;
  const password = <Route path="/set-password/:token" element={<SetPassword />} />;
  return (
    <Session.Provider value={session}>
      <Routes>
        {verify}{password}
        {!user && <><Route path="/register" element={<Register />} /><Route path="/forgot" element={<Forgot />} /><Route path="*" element={<Login />} /></>}
        {user && <Route path="*" element={<Shell session={session}><Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/hours" element={<MyHours />} />
          <Route path="/meetings" element={<Meetings />} />
          <Route path="/meetings/:id" element={<MeetingPage />} />
          <Route path="/certificates" element={<Certificates />} />
          <Route path="/leaderboard" element={<Leaderboard />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/library" element={<Library />} />
          <Route path="/profile" element={<PersonPage self />} />
          {lead && <><Route path="/approvals" element={<Approvals />} /><Route path="/people" element={<People />} /><Route path="/people/:id" element={<PersonPage />} /><Route path="/announce" element={<Announce />} /></>}
          {isAdmin(user) && <><Route path="/import" element={<Import />} /><Route path="/emails" element={<Emails />} /><Route path="/settings" element={<Settings />} /><Route path="/audit" element={<Audit />} /></>}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes></Shell>} />}
      </Routes>
    </Session.Provider>
  );
}

createRoot(document.getElementById('root')).render(<BrowserRouter><ToastArea><App /></ToastArea></BrowserRouter>);
