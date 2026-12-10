// Arayüz bileşenleri: buton, alanlar, tablo, modal, onay, bildirim, sekme
import { cloneElement } from 'preact';
import { useState, useEffect, useRef, useId, useMemo } from 'preact/hooks';
import { Icon } from './icons.jsx';
import { fmtMoney, num, SERVICE_STATUS, PAY_STATUS, CHANNEL_SHORT, fmtNum } from '../util.js';

export const cx = (...a) => a.filter(Boolean).join(' ');

// ---------- Bildirim (toast) ----------
let toasts = [];
const toastSubs = new Set();
let toastSeq = 0;
export function toast(text, tone = 'ok', ms = 4200) {
  const id = ++toastSeq;
  toasts = [...toasts, { id, text, tone }];
  toastSubs.forEach((f) => f(toasts));
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); toastSubs.forEach((f) => f(toasts)); }, ms);
}
export function ToastHost() {
  const [list, setList] = useState(toasts);
  useEffect(() => { toastSubs.add(setList); return () => toastSubs.delete(setList); }, []);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} class={'toast toast-' + t.tone}>
          <Icon name={t.tone === 'bad' ? 'alert' : t.tone === 'warn' ? 'info' : 'checkCircle'} />
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

// ---------- Modal ----------
let stack = [];
const modalSubs = new Set();
let mseq = 0;
export function openModal(render, opts = {}) {
  const id = ++mseq;
  const close = () => { stack = stack.filter((m) => m.id !== id); modalSubs.forEach((f) => f(stack)); };
  stack = [...stack, { id, render, opts, close }];
  modalSubs.forEach((f) => f(stack));
  return close;
}
export function closeAllModals() { stack = []; modalSubs.forEach((f) => f(stack)); }
export function ModalHost() {
  const [list, setList] = useState(stack);
  useEffect(() => { modalSubs.add(setList); return () => modalSubs.delete(setList); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && list.length) { const top = list[list.length - 1]; if (!top.opts.sticky) top.close(); } };
    window.addEventListener('keydown', onKey);
    document.body.classList.toggle('has-modal', list.length > 0);
    return () => window.removeEventListener('keydown', onKey);
  }, [list]);
  return (
    <>
      {list.map((m, i) => (
        <div key={m.id} class="modal-backdrop" style={{ zIndex: 100 + i }} onMouseDown={(e) => { if (e.target === e.currentTarget && !m.opts.sticky) m.close(); }}>
          <div class={cx('modal', m.opts.size && 'modal-' + m.opts.size)} role="dialog" aria-modal="true">{m.render(m.close)}</div>
        </div>
      ))}
    </>
  );
}
export function ModalFrame({ title, sub, onClose, children, footer }) {
  return (
    <>
      <div class="modal-head">
        <div>
          <h2>{title}</h2>
          {sub ? <p class="muted small">{sub}</p> : null}
        </div>
        <button class="icon-btn" onClick={onClose} aria-label="Kapat"><Icon name="x" /></button>
      </div>
      <div class="modal-body">{children}</div>
      {footer ? <div class="modal-foot">{footer}</div> : null}
    </>
  );
}
export function confirmDialog({ title, message, confirmLabel = 'Onayla', cancelLabel = 'Vazgeç', danger = false, requireText = null }) {
  return new Promise((resolve) => {
    openModal((close) => <ConfirmBody {...{ title, message, confirmLabel, cancelLabel, danger, requireText }} onDone={(v) => { close(); resolve(v); }} />, { size: 'sm' });
  });
}
function ConfirmBody({ title, message, confirmLabel, cancelLabel, danger, requireText, onDone }) {
  const [t, setT] = useState('');
  return (
    <ModalFrame title={title} onClose={() => onDone(false)} footer={<>
      <Btn variant="ghost" onClick={() => onDone(false)}>{cancelLabel}</Btn>
      <Btn variant={danger ? 'danger' : 'primary'} disabled={requireText && t.trim() !== requireText} onClick={() => onDone(true)}>{confirmLabel}</Btn>
    </>}>
      <div class="prose">{typeof message === 'string' ? <p>{message}</p> : message}</div>
      {requireText ? <Field label={`Onaylamak için "${requireText}" yazın`}><Input value={t} onInput={setT} /></Field> : null}
    </ModalFrame>
  );
}
export function promptDialog({ title, message, label = 'Gerekçe', placeholder = '', confirmLabel = 'Kaydet', required = true, multiline = true }) {
  return new Promise((resolve) => {
    openModal((close) => <PromptBody {...{ title, message, label, placeholder, confirmLabel, required, multiline }} onDone={(v) => { close(); resolve(v); }} />, { size: 'sm' });
  });
}
function PromptBody({ title, message, label, placeholder, confirmLabel, required, multiline, onDone }) {
  const [v, setV] = useState('');
  return (
    <ModalFrame title={title} onClose={() => onDone(null)} footer={<>
      <Btn variant="ghost" onClick={() => onDone(null)}>Vazgeç</Btn>
      <Btn disabled={required && !v.trim()} onClick={() => onDone(v.trim())}>{confirmLabel}</Btn>
    </>}>
      {message ? <p class="muted">{message}</p> : null}
      <Field label={label} required={required}>{multiline ? <Textarea value={v} onInput={setV} placeholder={placeholder} rows={3} /> : <Input value={v} onInput={setV} placeholder={placeholder} />}</Field>
    </ModalFrame>
  );
}

// ---------- Butonlar ----------
export function Btn({ variant = 'primary', size, icon, iconRight, onClick, disabled, type = 'button', children, title, className, busy, href, target }) {
  const cls = cx('btn', 'btn-' + variant, size && 'btn-' + size, className, busy && 'is-busy');
  const inner = <>{icon ? <Icon name={icon} /> : null}{children ? <span>{children}</span> : null}{iconRight ? <Icon name={iconRight} /> : null}</>;
  if (href) return <a class={cls} href={href} target={target || '_blank'} rel="noopener noreferrer" title={title} onClick={onClick}>{inner}</a>;
  return <button type={type} class={cls} onClick={onClick} disabled={disabled || busy} title={title} aria-busy={busy ? 'true' : undefined}>{inner}</button>;
}
export function IconBtn({ icon, onClick, title, className, disabled }) {
  return <button type="button" class={cx('icon-btn', className)} onClick={onClick} title={title} aria-label={title} disabled={disabled}><Icon name={icon} /></button>;
}
// Uzun işlemler için: çalışırken buton kilitli
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    if (busy) return;
    setBusy(true);
    try { return await fn(); }
    catch (e) { toast((e && e.message) || String(e), 'bad', 7000); throw e; }
    finally { setBusy(false); }
  };
  return [busy, run];
}

// ---------- Form alanları ----------
export function Field({ label, hint, error, required, children, className, inline }) {
  const id = useId();
  const child = Array.isArray(children) ? children : [children];
  const withId = child.map((c, i) => (i === 0 && c && c.props && !c.props.id ? cloneElement(c, { id }) : c));
  return (
    <div class={cx('field', error && 'has-error', inline && 'field-inline', className)}>
      {label ? <label for={id}>{label}{required ? <span class="req" aria-hidden="true"> *</span> : null}</label> : null}
      {withId}
      {error ? <div class="field-error">{error}</div> : hint ? <div class="field-hint">{hint}</div> : null}
    </div>
  );
}
export function Input({ value, onInput, type = 'text', placeholder, id, disabled, autoComplete, inputMode, maxLength, list, onBlur, className, readOnly, autoFocus }) {
  return <input id={id} class={cx('inp', className)} type={type} value={value ?? ''} placeholder={placeholder} disabled={disabled} readOnly={readOnly} autoComplete={autoComplete} inputMode={inputMode} maxLength={maxLength} list={list} autoFocus={autoFocus}
    onInput={(e) => onInput && onInput(e.currentTarget.value)} onBlur={onBlur} />;
}
export function NumInput({ value, onChange, id, placeholder, disabled, min, suffix, className }) {
  const [raw, setRaw] = useState(value == null ? '' : String(value).replace('.', ','));
  const last = useRef(value);
  useEffect(() => { if (value !== last.current) { last.current = value; setRaw(value == null || value === '' ? '' : String(value).replace('.', ',')); } }, [value]);
  return (
    <div class={cx('num-wrap', suffix && 'has-suffix', className)}>
      <input id={id} class="inp num" type="text" inputMode="decimal" value={raw} placeholder={placeholder} disabled={disabled}
        onInput={(e) => { const v = e.currentTarget.value; setRaw(v); const n = num(v); last.current = n; onChange && onChange(n == null ? null : min != null && n < min ? min : n); }} />
      {suffix ? <span class="suffix">{suffix}</span> : null}
    </div>
  );
}
export function Select({ value, onChange, options, id, disabled, placeholder, className }) {
  const opts = options.map((o) => (Array.isArray(o) ? { value: o[0], label: o[1] } : typeof o === 'string' ? { value: o, label: o } : o));
  return (
    <select id={id} class={cx('inp sel', className)} value={value ?? ''} disabled={disabled} onChange={(e) => onChange && onChange(e.currentTarget.value === '' ? null : e.currentTarget.value)}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {opts.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  );
}
export function Textarea({ value, onInput, rows = 3, placeholder, id, disabled }) {
  return <textarea id={id} class="inp" rows={rows} value={value ?? ''} placeholder={placeholder} disabled={disabled} onInput={(e) => onInput && onInput(e.currentTarget.value)} />;
}
export function Check({ checked, onChange, label, disabled, hint }) {
  const id = useId();
  return (
    <div class={cx('check', disabled && 'is-disabled')}>
      <input id={id} type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange && onChange(e.currentTarget.checked)} />
      <label for={id}>{label}{hint ? <span class="field-hint block">{hint}</span> : null}</label>
    </div>
  );
}
export function Segmented({ value, onChange, options, disabled, name }) {
  const base = useId();
  return (
    <div class="seg" role="radiogroup" aria-label={name}>
      {options.map(([v, l, extra]) => (
        <label key={v} class={cx('seg-opt', value === v && 'is-on', (disabled || (extra && extra.disabled)) && 'is-disabled')}>
          <input type="radio" name={base} value={v} checked={value === v} disabled={disabled || (extra && extra.disabled)} onChange={() => onChange(v)} />
          <span>{l}</span>
        </label>
      ))}
    </div>
  );
}
export function DateInput({ value, onChange, id, min, max, disabled }) {
  return <input id={id} class="inp" type="date" value={value || ''} min={min} max={max} disabled={disabled} onInput={(e) => onChange && onChange(e.currentTarget.value || null)} />;
}
export function TimeInput({ value, onChange, id, disabled }) {
  return <input id={id} class="inp" type="time" value={value || ''} disabled={disabled} onInput={(e) => onChange && onChange(e.currentTarget.value || null)} />;
}

// ---------- Gösterim ----------
export function Pill({ tone = 'muted', children, icon, title }) {
  return <span class={'pill pill-' + tone} title={title}>{icon ? <Icon name={icon} size={14} /> : null}{children}</span>;
}
const ST_TONE = { draft: 'muted', pending: 'warn', confirmed: 'accent', completed: 'ok', cancelled: 'bad' };
export function StatusPill({ status, draft }) {
  if (draft) return <Pill tone="muted">Taslak</Pill>;
  return <Pill tone={ST_TONE[status] || 'muted'}>{SERVICE_STATUS[status] || status}</Pill>;
}
const PAY_TONE = { unpaid: 'bad', partial: 'warn', paid: 'ok', refund: 'violet', none: 'muted' };
export function PayPill({ status }) {
  if (!status || status === 'none') return <span class="muted small">—</span>;
  return <Pill tone={PAY_TONE[status]}>{PAY_STATUS[status]}</Pill>;
}
export function ChannelPill({ channel }) {
  return <span class={'chan chan-' + String(channel || '').toLowerCase()}>{CHANNEL_SHORT[channel] || channel}</span>;
}
export function Money({ v, cur, className, signed, strong }) {
  const n = Number(v) || 0;
  return <span class={cx('money', signed && n < -0.004 && 'neg', signed && n > 0.004 && 'pos', strong && 'strong', className)}>{fmtMoney(v, cur)}</span>;
}
export function Card({ title, sub, actions, children, className, pad = true, id }) {
  return (
    <section class={cx('card', className)} id={id}>
      {title || actions ? (
        <header class="card-head">
          <div>{title ? <h3>{title}</h3> : null}{sub ? <p class="muted small">{sub}</p> : null}</div>
          {actions ? <div class="card-actions">{actions}</div> : null}
        </header>
      ) : null}
      <div class={pad ? 'card-body' : ''}>{children}</div>
    </section>
  );
}
export function KV({ items, cols = 2 }) {
  return (
    <dl class={'kv kv-' + cols}>
      {items.filter(Boolean).map(([k, v], i) => (
        <div key={i} class="kv-row"><dt>{k}</dt><dd>{v === null || v === undefined || v === '' ? <span class="muted">—</span> : v}</dd></div>
      ))}
    </dl>
  );
}
export function Empty({ icon = 'info', title, text, action }) {
  return (
    <div class="empty">
      <Icon name={icon} size={26} />
      <strong>{title}</strong>
      {text ? <p class="muted">{text}</p> : null}
      {action || null}
    </div>
  );
}
export function Tabs({ tabs, value, onChange }) {
  return (
    <div class="tabs" role="tablist">
      {tabs.filter(Boolean).map(([k, l, count]) => (
        <button key={k} role="tab" aria-selected={value === k} class={cx('tab', value === k && 'is-on')} onClick={() => onChange(k)}>
          {l}{count != null && count !== '' ? <span class="tab-count">{count}</span> : null}
        </button>
      ))}
    </div>
  );
}
export function Notice({ tone = 'info', icon, title, children, action }) {
  return (
    <div class={'notice notice-' + tone}>
      <Icon name={icon || (tone === 'bad' ? 'alert' : tone === 'warn' ? 'alert' : tone === 'ok' ? 'checkCircle' : 'info')} />
      <div class="notice-body">{title ? <strong>{title}</strong> : null}{children ? <div>{children}</div> : null}</div>
      {action || null}
    </div>
  );
}
export function Table({ columns, rows, onRow, empty, keyOf = (r) => r.id, className, rowClass, foot, dense }) {
  if (!rows.length && empty) return empty;
  return (
    <div class={cx('tbl-wrap', className)}>
      <table class={cx('tbl', dense && 'tbl-dense')}>
        <thead><tr>{columns.map((c) => <th key={c.key} class={cx(c.align && 'ta-' + c.align, c.className)} style={c.width ? { width: c.width } : undefined}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={keyOf(r, i)} class={cx(onRow && 'clickable', rowClass && rowClass(r))} onClick={onRow ? (e) => { if (e.target.closest('a,button,input,select,label')) return; onRow(r); } : undefined}
              tabIndex={onRow ? 0 : undefined} onKeyDown={onRow ? (e) => { if (e.key === 'Enter') onRow(r); } : undefined}>
              {columns.map((c) => <td key={c.key} data-label={c.label} class={cx(c.align && 'ta-' + c.align, c.className)}>{c.render ? c.render(r, i) : r[c.key]}</td>)}
            </tr>
          ))}
        </tbody>
        {foot ? <tfoot>{foot}</tfoot> : null}
      </table>
    </div>
  );
}
export function Stat({ label, value, sub, tone, onClick, icon }) {
  const T = onClick ? 'button' : 'div';
  return (
    <T class={cx('stat', tone && 'stat-' + tone, onClick && 'clickable')} onClick={onClick} type={onClick ? 'button' : undefined}>
      <div class="stat-label">{icon ? <Icon name={icon} size={16} /> : null}{label}</div>
      <div class="stat-value">{value}</div>
      {sub ? <div class="stat-sub">{sub}</div> : null}
    </T>
  );
}
export function PageHead({ title, sub, actions, back }) {
  return (
    <div class="page-head">
      <div class="page-title">
        {back ? <a class="back-link" href={'#' + back}><Icon name="chevronRight" className="flip" size={16} />Geri</a> : null}
        <h1>{title}</h1>
        {sub ? <p class="muted">{sub}</p> : null}
      </div>
      {actions ? <div class="page-actions">{actions}</div> : null}
    </div>
  );
}
export function CurrencyAmounts({ map, signed, empty = '—' }) {
  const ent = Object.entries(map || {}).filter(([, v]) => Math.abs(v) > 0.004);
  if (!ent.length) return <span class="muted">{empty}</span>;
  return <span class="cur-stack">{ent.map(([c, v]) => <Money key={c} v={v} cur={c} signed={signed} />)}</span>;
}
export function useDebounced(value, ms = 200) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value]);
  return v;
}
export { fmtNum };
