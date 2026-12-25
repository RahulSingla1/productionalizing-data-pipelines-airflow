import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';

export const Session = createContext(null);
export const useSession = () => useContext(Session);
export const isAdmin = (u) => u.role === 'admin';

export async function api(method, url, body) {
  const form = body instanceof FormData;
  let r;
  try {
    r = await fetch(`/api${url}`, {
      method, body: form ? body : body && JSON.stringify(body),
      headers: { 'X-VMS': '1', ...(body && !form && { 'Content-Type': 'application/json' }) },
    });
  } catch { throw new Error('You seem to be offline. Check your connection and try again.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && url !== '/login') window.dispatchEvent(new Event('signed-out'));
    throw new Error(data.error || 'Something went wrong. Please try again.');
  }
  return data;
}
export const query = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();

/** Loads `url` and reloads when it changes. A slow old answer never replaces a newer one. */
export function useLoad(url) {
  const [state, set] = useState({});
  const turn = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    if (!url) return;
    try {
      const data = await api('GET', url);
      if (mine === turn.current) set({ data });
    } catch (e) { if (mine === turn.current) set((s) => ({ ...s, error: e.message })); }
  }, [url]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}

let zone = 'Asia/Kolkata';
export const setZone = (z) => { zone = z; };
export const hoursText = (n) => `${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${Number(n) === 1 ? 'hour' : 'hours'}`;
export const number = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
export const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const when = (d) => new Date(d).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
export const inputDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(d));
export const inputTime = (d) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone }).format(new Date(d));
export const today = () => inputDate(new Date());

const STATUS = {
  approved: ['good', '✓', 'Approved'], active: ['good', '✓', 'Active'], sent: ['good', '✓', 'Sent'], yes: ['good', '✓', 'Coming'],
  pending: ['warn', '•', 'Pending'], revision: ['warn', '↺', 'Change needed'], queued: ['warn', '•', 'Waiting'], sending: ['warn', '•', 'Sending'], maybe: ['warn', '?', 'Maybe'],
  rejected: ['bad', '×', 'Rejected'], failed: ['bad', '×', 'Failed'], revoked: ['bad', '×', 'Withdrawn'], cancelled: ['bad', '×', 'Cancelled'], expired: ['bad', '×', 'Not sent'], no: ['', '×', 'Not coming'], declined: ['', '×', 'Declined'],
  inactive: ['', '–', 'Inactive'], alumni: ['', '–', 'Alumni'],
};
export function Status({ value }) {
  const [tone, icon, label] = STATUS[value];
  return <span className={`status ${tone}`}><span aria-hidden="true">{icon}</span>{label}</span>;
}

const Toast = createContext(() => {});
export const useToast = () => useContext(Toast);
export function ToastArea({ children }) {
  const [message, set] = useState(null);
  const timer = useRef();
  const show = useCallback((m) => { clearTimeout(timer.current); set(m); timer.current = setTimeout(() => set(null), 5000); }, []);
  return <Toast.Provider value={show}>{children}<div role="status">{message && <div className="toast">{message}</div>}</div></Toast.Provider>;
}

export function Head({ title, children, note }) {
  useEffect(() => { document.title = `${title} · BSTI Volunteers`; }, [title]);
  return <div className="head"><div><h1>{title}</h1>{note && <p>{note}</p>}</div>{children && <div className="row">{children}</div>}</div>;
}

export function Loaded({ of, children }) {
  if (of.error && !of.data) return <div className="error">{of.error} <button className="link" onClick={of.reload}>Try again</button></div>;
  if (!of.data) return <p className="empty">Loading…</p>;
  return children(of.data);
}

export function Field({ label, hint, wide, options, area, ...props }) {
  const Tag = options ? 'select' : area ? 'textarea' : 'input';
  return (
    <label className={wide ? 'wide' : undefined}>
      <span>{label}{!props.required && !props.readOnly && !options && props.type !== 'search' && !props['data-plain'] && <small> (optional)</small>}</span>
      <Tag {...props}>{options?.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</Tag>
      {hint && <small>{hint}</small>}
    </label>
  );
}
export const Check = ({ children, ...props }) => <label className="check"><input type="checkbox" {...props} /><span>{children}</span></label>;

/** A form that sends its named fields, blocks double clicks and shows what went wrong. */
export function Form({ onSend, children, submit = 'Save', className = 'form', onCancel, files, tone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const send = async (e) => {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget, data = new FormData(form);
    if (files) { for (const [k, v] of [...data]) if (v instanceof File && !v.size) data.delete(k); }
    setBusy(true); setError(null);
    try { await onSend(files ? data : Object.fromEntries(data), form); } catch (err) { setError(err.message); }
    setBusy(false);
  };
  return (
    <form onSubmit={send}>
      <div className={className}>{children}</div>
      {error && <p className="error" role="alert" style={{ marginTop: 16 }}>{error}</p>}
      <div className="row actions" style={{ marginTop: 20 }}>
        {onCancel && <button type="button" className="quiet" onClick={onCancel}>Cancel</button>}
        <button className={tone} disabled={busy}>{busy ? 'Please wait…' : submit}</button>
      </div>
    </form>
  );
}

export function Dialog({ title, onClose, children }) {
  const ref = useRef();
  const id = useId();
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-labelledby={id}><h2 id={id}>{title}</h2>{children}</dialog>;
}

/** Runs an action from a button, with the result or the error in a toast. */
export function Action({ run, done, confirm, children, className, disabled }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const go = async () => {
    setBusy(true);
    try { const r = await run(); if (done) toast(typeof done === 'function' ? done(r) : done); } catch (e) { toast(e.message); }
    setBusy(false); setAsking(false);
  };
  return <>
    <button type="button" className={className} disabled={disabled || busy} onClick={() => (confirm ? setAsking(true) : go())}>{children}</button>
    {asking && <Dialog title={children} onClose={() => setAsking(false)}>
      <p>{confirm}</p>
      <div className="actions"><button className="quiet" onClick={() => setAsking(false)}>Go back</button><button disabled={busy} onClick={go}>{children}</button></div>
    </Dialog>}
  </>;
}

export function Table({ columns, rows, empty = 'Nothing here yet.', row: rowProps }) {
  if (!rows.length) return <p className="empty">{empty}</p>;
  return (
    <div className="table"><table className="cards">
      <thead><tr>{columns.map((c, i) => <th key={i} scope="col" className={c.num ? 'num' : undefined}>{c.label}</th>)}</tr></thead>
      <tbody>{rows.map((r, n) => <tr key={r.id ?? n} {...rowProps}>{columns.map((c, i) => <td key={i} className={c.num ? 'num' : c.nowrap ? 'nowrap' : undefined} data-label={c.mobile}>{c.cell(r)}</td>)}</tr>)}</tbody>
    </table></div>
  );
}
export function Pager({ page, size, count, onPage }) {
  if (count <= size) return count ? <p className="muted small" style={{ paddingTop: 12 }}>{number(count)} in total</p> : null;
  const last = Math.ceil(count / size);
  return <div className="pager"><span className="muted">Page {page} of {last}, {number(count)} in total</span>
    <div className="row"><button className="quiet" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button><button className="quiet" disabled={page >= last} onClick={() => onPage(page + 1)}>Next</button></div></div>;
}
export function Tabs({ tabs, value, onChange }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, t]) => <button key={k} role="tab" aria-selected={k === value} onClick={() => onChange(k)}>{t}</button>)}</div>;
}
export function Photo({ person, big }) {
  const cls = `photo${big ? ' big' : ''}`;
  if (person.photo_file) return <img className={cls} src={`/api/files/${person.photo_file}`} alt="" />;
  return <span className={cls} aria-hidden="true">{person.name.split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('')}</span>;
}

const monthName = (m, long) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: long ? 'long' : 'short', ...(long && { year: 'numeric' }), timeZone: 'UTC' });
/** Hours per month. Values show on hover, on keyboard focus, and in a table underneath. */
export function MonthChart({ months }) {
  const [tip, setTip] = useState(null);
  const W = 560, H = 210, left = 40, top = 16, bottom = 26;
  const top_ = Math.max(...months.map((m) => m.hours), 1);
  const mag = 10 ** Math.floor(Math.log10(top_ / 2));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s * 3 >= top_ && (s >= 1 || top_ <= 1)) || 1;
  const max = step * Math.ceil(top_ / step);
  const y = (v) => H - bottom - (v / max) * (H - bottom - top);
  const slot = (W - left) / months.length;
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Approved hours in each of the last 12 months">
        {Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step).map((v) => <g key={v} aria-hidden="true"><line x1={left} x2={W} y1={y(v)} y2={y(v)} stroke="var(--line)" /><text x={left - 8} y={y(v) + 4} textAnchor="end">{number(v)}</text></g>)}
        {months.map((m, i) => {
          const x = left + i * slot, w = Math.min(24, slot - 8), bx = x + (slot - w) / 2, by = y(m.hours), h = H - bottom - by, r = Math.min(4, h);
          const show = () => setTip({ x: ((x + slot / 2) / W) * 100, y: ((by - 6) / H) * 100, m });
          return <g key={m.month} tabIndex={0} role="img" aria-label={`${monthName(m.month, true)}: ${hoursText(m.hours)}`} onMouseEnter={show} onFocus={show} onMouseLeave={() => setTip(null)} onBlur={() => setTip(null)}>
            <rect x={x} y={top} width={slot} height={H - top} fill="transparent" />
            {h > 0 && <path className="bar" d={`M${bx},${H - bottom}V${by + r}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}V${H - bottom}z`} />}
            <text x={x + slot / 2} y={H - 8} textAnchor="middle" aria-hidden="true">{monthName(m.month)}</text>
          </g>;
        })}
      </svg>
      {tip && <div className="tip" style={{ left: `${Math.min(88, Math.max(12, tip.x))}%`, top: `${tip.y}%` }}>{monthName(tip.m.month, true)}: {hoursText(tip.m.hours)}</div>}
      <details><summary>Show as a table</summary><table><tbody>{months.map((m) => <tr key={m.month}><th scope="row">{monthName(m.month, true)}</th><td className="num">{hoursText(m.hours)}</td></tr>)}</tbody></table></details>
    </div>
  );
}
export const DepartmentBars = ({ rows }) => {
  const max = Math.max(...rows.map((r) => r.people), 1);
  return <div className="hbars">{rows.map((r) => <div key={r.name}><span>{r.name}</span><span><i style={{ width: `${(r.people / max) * 100}%` }} /></span><span className="small">{number(r.people)} active</span></div>)}</div>;
};
