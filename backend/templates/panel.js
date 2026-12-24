/* Shared helpers for Vaultra web panels */
const API = '/api';
/* When the Master opens a shop ("Open Shop Admin") the address is /api/admin/jeweller/s/<shop id>. That tab keeps its own
   sign-in in sessionStorage under the shop's id, so several shops can be open side by side and never swap, and a shop
   owner's own sign-in in this browser (localStorage) is left untouched. */
const SHOP_VIEW = (location.pathname.match(/\/admin\/jeweller\/s\/([0-9a-fA-F-]{8,64})\/?$/) || [])[1] || '';
const _tokStore = (k) => (SHOP_VIEW && k === 'jeweller_token' ? [sessionStorage, 'jeweller_token:' + SHOP_VIEW] : [localStorage, k]);
function tokGet(k) { try { const [s, key] = _tokStore(k); return s.getItem(key); } catch (e) { return null; } }
function tokSet(k, v) { try { const [s, key] = _tokStore(k); s.setItem(key, v); } catch (e) {} }
function tokDel(k) { try { const [s, key] = _tokStore(k); s.removeItem(key); } catch (e) {} }
const $ = (s, r = document) => r.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n, d = 2) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: d ? 2 : 0, maximumFractionDigits: d });
const inr0 = (n) => inr(n, 0);
const g4 = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 4 }) + 'g';
const initials = (s) => String(s || '?').split(' ').filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '?';
const phoneFmt = (p) => { p = String(p || ''); return p.length === 10 ? `+91 ${p.slice(0, 5)} ${p.slice(5)}` : p; };
const dt = (iso) => iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }) : '—';
const dOnly = (iso) => iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const todayISO = () => new Date().toISOString().slice(0, 10);

/* ── Basic form rules (same as the customer app & server) ─────────────────
   Date of birth: DD/MM/YYYY (slashes added automatically while typing; old records like 28042002 are shown with slashes)
   Mobile: exactly 10 digits · Email: must look like name@domain.com */
const dobFmt = (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[3].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[1]}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}`;
  const d = s.replace(/\D/g, '');
  return d.length === 8 ? `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}` : s;
};
const dobType = (v) => { const d = String(v || '').replace(/\D/g, '').slice(0, 8); return d.length > 4 ? `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}` : d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d; };
const isEmail = (v) => /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/.test(String(v || '').trim());
const phone10 = (v) => { let d = String(v || '').replace(/\D/g, ''); if (d.length === 12 && d.startsWith('91')) d = d.slice(2); else if (d.length === 11 && d.startsWith('0')) d = d.slice(1); return d; };
const isPhone10 = (v) => phone10(v).length === 10;
const isDob = (v) => { const m = dobFmt(v).match(/^(\d{2})\/(\d{2})\/(\d{4})$/); if (!m) return false; const d = new Date(+m[3], +m[2] - 1, +m[1]); return d.getDate() === +m[1] && d.getMonth() === +m[2] - 1 && d <= new Date() && +m[3] >= 1900; };
const PHONE_KEYS = ['phone', 'mobile', 'review_phone', 'support_phone', 'owner_phone'];
const EMAIL_KEYS = ['email', 'support_email', 'owner_email'];
const isPincode = (v) => /^\d{6}$/.test(String(v || '').trim());
const isPan = (v) => /^[A-Z]{5}\d{4}[A-Z]$/.test(String(v || '').trim().toUpperCase());
const isAadhaar = (v) => /^\d{12}$/.test(String(v || '').replace(/\D/g, ''));
// Checks every form before it is sent, so no panel can save a 9-digit mobile, an email without @ or a DOB without slashes.
function checkBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const out = { ...body };
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (typeof v !== 'string' || !v.trim()) continue;
    const label = k.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
    if (PHONE_KEYS.includes(k)) { if (!isPhone10(v)) throw new Error(`${label} must be exactly 10 digits`); out[k] = phone10(v); }
    else if (EMAIL_KEYS.includes(k)) { if (!isEmail(v)) throw new Error(`Enter a valid ${label.toLowerCase()} (e.g. name@gmail.com)`); out[k] = v.trim(); }
    else if (k === 'dob') { if (!isDob(v)) throw new Error('Date of birth must be a valid date in DD/MM/YYYY'); out[k] = dobFmt(v); }
    else if (k === 'pincode') { if (!isPincode(v)) throw new Error('Pincode must be exactly 6 digits'); out[k] = v.trim(); }
    else if (k === 'pan') { if (!isPan(v)) throw new Error('PAN format must be ABCDE1234F (10 characters)'); out[k] = v.trim().toUpperCase(); }
    else if (k === 'aadhaar') { if (!isAadhaar(v)) throw new Error('Aadhaar number must be exactly 12 digits'); out[k] = v.replace(/\D/g, ''); }
  }
  return out;
}
// Live formatting while typing, for every panel input (also inputs added later)
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el || el.tagName !== 'INPUT') return;
  const hint = `${el.id} ${el.name || ''} ${el.placeholder || ''} ${el.dataset.fmt || ''}`.toLowerCase();
  if (el.dataset.fmt === 'dob' || /\bdob\b|dd\/mm\/yyyy|date of birth/.test(hint)) {
    const nv = dobType(el.value); if (nv !== el.value) el.value = nv;
  } else if (el.type === 'tel' || el.dataset.fmt === 'phone' || /mobile|phone/.test(hint)) {
    if (/search|name|invoice/.test(hint)) return; // search boxes accept names too
    let d = el.value.replace(/\D/g, '');
    if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
    else if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
    const nv = d.slice(0, 10);
    if (nv !== el.value) el.value = nv;
  } else if (el.dataset.fmt === 'pincode' || /\bpincode\b|\bsl_pin\b/.test(hint)) {
    const nv = el.value.replace(/\D/g, '').slice(0, 6); if (nv !== el.value) el.value = nv;
  }
}, true);
document.addEventListener('blur', (e) => {
  const el = e.target;
  if (!el || el.tagName !== 'INPUT') return;
  const hint = `${el.id} ${el.name || ''} ${el.placeholder || ''} ${el.dataset.fmt || ''}`.toLowerCase();
  if (el.type === 'email' || el.dataset.fmt === 'email' || /\bemail\b/.test(hint)) {
    const bad = el.value.trim() && !isEmail(el.value);
    el.style.borderColor = bad ? '#DC2626' : '';
    el.title = bad ? 'Email must contain @ and a domain, e.g. name@gmail.com' : '';
  }
}, true);

/* A 401 ends the sign-in on this screen. The server marks it "X-Session: replaced" when the Master Console was opened on
   another desktop; that reason is kept next to the token, so the login page of every tab can show it. */
function noteGet(k) { try { const [s, key] = _tokStore(k); return s.getItem(key + ':note') || ''; } catch (e) { return ''; } }
function noteSet(k, v) { try { const [s, key] = _tokStore(k); if (v) s.setItem(key + ':note', v); else s.removeItem(key + ':note'); } catch (e) {} }
function loginNote(k) { const n = noteGet(k); return n ? `<div data-testid="login-note" role="alert" style="margin:0 0 16px;padding:12px 14px;border-radius:12px;background:#FFF7E6;border:1px solid #F2D9A2;color:#7A4E08;font-weight:600;line-height:1.45">${esc(n)}</div>` : ''; }
const SESSION_REPLACED = SHOP_VIEW ? 'Master Panel doosre desktop par khul gaya hai, isliye yeh shop panel band ho gaya. Ise Master Panel se dobara kholein.'
  : 'Aapka panel doosre desktop par khul gaya hai. Yahan chalane ke liye dobara login karein.';
function endSession(tokenKey, r) {
  const replaced = !!(r && r.headers.get('X-Session') === 'replaced');
  if (replaced) noteSet(tokenKey, SESSION_REPLACED);
  tokDel(tokenKey);
  closeModal(); closeDrawer(); document.querySelectorAll('.overlay').forEach((o) => o.remove());
  if (typeof logout === 'function') logout();
  return replaced ? SESSION_REPLACED : 'Session expired — please sign in again';
}

function makeApi(tokenKey) {
  return async function api(path, opts = {}) {
    const h = { 'Content-Type': 'application/json' };
    const t = tokGet(tokenKey);
    if (t) h.Authorization = 'Bearer ' + t;
    if (opts.body && (opts.method || 'GET') !== 'GET' && !path.includes('/login')) opts = { ...opts, body: checkBody(opts.body) };
    const r = await fetch(API + path, { method: opts.method || 'GET', headers: h, body: opts.body ? JSON.stringify(opts.body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      let msg = d.detail;
      if (Array.isArray(msg)) msg = msg.map((e) => { const f = (e.loc || []).slice(-1)[0]; const n = String(f || '').replace(/_/g, ' '); return (n ? n[0].toUpperCase() + n.slice(1) + ': ' : '') + String(e.msg || '').replace(/^Value error, /, ''); }).join(' · ');
      if (r.status === 401 && !path.includes('/login') && !path.includes('/forgot-password') && !path.includes('/reset-password')) {
        const now = tokGet(tokenKey);  // another tab of this browser may have signed in again while this call was on its way
        if (t && now && now !== t && !opts.again) return api(path, { ...opts, again: true });
        msg = endSession(tokenKey, r);
      }
      const err = new Error(msg || 'Something went wrong');
      err.status = r.status;
      throw err;
    }
    return d;
  };
}

// A redemption's "total" is only what the customer pays at the counter (making charges), so ₹0.00 is normal there and
// reads like a mistake. For a redemption show what the metal was worth, and say what was paid.
function orderTotal(x) {
  if (!(x.side === 'redeem' || x.type === 'redemption')) return `<b>${inr(x.total)}</b>`;
  const worth = Number(x.amount) || 0, paid = Number(x.total) || 0;
  const making = paid > 0 && Math.abs(paid - worth) > 0.01;  // an old counter redemption stored the metal value as its total
  return `<b>${inr(worth)}</b><div class="sub">metal value${making ? ` · ${inr(paid)} making paid` : ' · nothing to pay'}</div>`;
}

function toast(msg, isErr) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const el = document.createElement('div');
  el.className = 'toast' + (isErr ? ' err' : '');
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

const ICON = {
  dashboard: '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
  commission: '<path d="M19 5 5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
  orders: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18M16 10a4 4 0 0 1-8 0"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  wallet: '<path d="M20 12V8H6a2 2 0 0 1 0-4h12v4"/><path d="M4 6v12a2 2 0 0 0 2 2h14v-4"/><path d="M18 12a2 2 0 0 0 0 4h4v-4z"/>',
  customers: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  kyc: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M15 8h2M15 12h2M7 16h10"/>',
  redeem: '<path d="M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
  catalogue: '<path d="M6 3h12l4 6-10 13L2 9z"/><path d="M11 3 8 9l4 13 4-13-3-6M2 9h20"/>',
  gifts: '<path d="M20 12v10H4V12M2 7h20v5H2zM12 22V7"/>',
  referral: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  users: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  usersOff: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0M3 3l18 18"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M14.5 9a2.5 2.5 0 0 0-2.5-1.5c-1.4 0-2.5.8-2.5 2s1.1 1.7 2.5 2 2.5.8 2.5 2-1.1 2-2.5 2A2.5 2.5 0 0 1 9.5 15M12 6v1.5M12 16.5V18"/>',
  trend: '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>',
  store: '<path d="M3 9 4.5 4h15L21 9M3 9v11h18V9M3 9h18M9 20v-6h6v6"/>',
  pool: '<path d="M12 2 3 7v6c0 5 3.8 8.5 9 9 5.2-.5 9-4 9-9V7z"/>',
  invoice: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  rate: '<path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 5-6"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  log: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20"/>',
};
const icon = (k) => `<svg viewBox="0 0 24 24">${ICON[k] || ''}</svg>`;

const statusBadge = (s) => {
  const m = { completed: 'green', collected: 'green', approved: 'green', active: 'green', pending: 'amber', processing: 'amber', cancelling: 'amber', failed: 'red', rejected: 'red', reversed: 'red', suspended: 'red', not_submitted: 'plain' };
  const label = s === 'not_submitted' ? 'Not submitted' : s;
  return `<span class="badge ${m[s] || ''}">${esc(label)}</span>`;
};
const metalTag = (m) => `<span class="metal ${m === 'silver' ? 'silver' : ''}"><i></i>${m === 'silver' ? 'Silver' : 'Gold'}</span>`;

function rateChip(price) {
  if (!price) return '';
  const live = price.live;
  const nodata = price.has_live === false;
  return `<div class="ratechip" id="ratechip"><span class="dot ${live ? 'live' : ''}"></span>
    <span>Gold <b class="num" id="ratechip-gold-val" style="transition:color 0.25s ease-out">${nodata ? '—' : inr(price.base_rate)}</b>/g</span><span class="sep"></span>
    <span>Silver <b class="num" id="ratechip-silver-val" style="transition:color 0.25s ease-out">${nodata ? '—' : inr(price.silver?.base_rate)}</b>/g</span>
    <span class="sep"></span><span style="color:${price.offline ? 'var(--red)' : 'var(--mute)'}">${live ? 'Live' : price.offline ? 'Feed down' : 'Indicative'}</span></div>`;
}

function barChart(series, valueKey, fmt) {
  if (!series || !series.length) return '<div class="chart-empty">No bookings in this period</div>';
  const max = Math.max(...series.map((s) => s[valueKey] || 0), 1);
  const show = series.slice(-31);
  return `<div class="chart">${show.map((s) => {
    const h = Math.max(2, Math.round(((s[valueKey] || 0) / max) * 140));
    const d = new Date(s.day + 'T00:00:00');
    return `<div class="bar"><i style="height:${h}px" data-t="${esc(fmt(s[valueKey]))}"></i><span>${d.getDate()} ${d.toLocaleString('en-IN', { month: 'short' })}</span></div>`;
  }).join('')}</div>`;
}

function rangeBar(state, onChange) {
  const opts = [['1d', 'Today'], ['3d', '3 Days'], ['7d', '7 Days'], ['30d', '30 Days'], ['custom', 'Custom']];
  window.__rangeChange = onChange;
  return `<div class="toolbar">
    <div class="seg">${opts.map(([k, l]) => `<button class="${state.range === k ? 'on' : ''}" onclick="__rangeChange('${k}')">${l}</button>`).join('')}</div>
    ${state.range === 'custom' ? `<input type="date" class="input" id="r_from" value="${state.from || ''}" max="${todayISO()}">
      <span style="color:var(--mute)">to</span><input type="date" class="input" id="r_to" value="${state.to || todayISO()}" max="${todayISO()}">
      <button class="btn primary" onclick="__rangeChange('custom', true)">Apply</button>` : ''}
  </div>`;
}

function openModal(html, wide) {
  closeModal();
  const o = document.createElement('div');
  o.className = 'overlay';
  o.id = 'modal';
  o.innerHTML = `<div class="modal" style="${wide ? 'max-width:640px' : ''}">${html}</div>`;
  o.addEventListener('click', (e) => { if (e.target === o) closeModal(); });
  document.body.appendChild(o);
}
function closeModal() { $('#modal')?.remove(); }
function openDrawer(html) {
  closeDrawer();
  const o = document.createElement('div');
  o.className = 'drawer-wrap';
  o.id = 'drawer';
  o.innerHTML = `<div class="drawer">${html}</div>`;
  o.addEventListener('click', (e) => { if (e.target === o) closeDrawer(); });
  document.body.appendChild(o);
}
function closeDrawer() { $('#drawer')?.remove(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeDrawer(); } });

function copyText(t) {
  navigator.clipboard?.writeText(t).then(() => toast('Copied'), () => toast('Copy failed', true));
}
// Rate value or "—" when no real live rate exists (feed down since start)
function rv(price, v) { return price && price.has_live === false ? '—' : inr(v); }
