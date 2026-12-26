/* Shop panel: Catalogue (making %), App Content, SIP, Gold Goals */
async function uploadImage(file, tokenKey, path) {
  const tok = tokGet(tokenKey);
  if (!tok) {
    if (typeof logout === 'function') logout();
    const err = new Error('Session expired — please sign in again');
    err.status = 401;
    throw err;
  }
  const fd = new FormData();
  fd.append('file', file);
  const r = await fetch(API + path, { method: 'POST', headers: { Authorization: 'Bearer ' + tok }, body: fd });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(r.status === 401 ? endSession(tokenKey, r) : (d.detail || 'Upload failed'));
    err.status = r.status;
    throw err;
  }
  return d.url;
}

const DEFAULT_BANNERS = [
  { id: 'd1', image_url: '/api/admin/assets/img-banner-1.jpg', eyebrow: '24K 99.9% PURE', title: 'Buy 24K Gold at the Live Rate', subtitle: 'Save in gold, a little at a time' },
  { id: 'd2', image_url: '/api/admin/assets/img-banner-2.jpg', eyebrow: 'COINS & JEWELLERY', title: 'Redeem at Our Store', subtitle: 'Turn your gold balance into coins or jewellery' },
];
const LINKS = [['', 'Nothing (image only)'], ['buy', 'Buy gold'], ['sip', 'Start SIP'], ['jewellery', 'Jewellery catalogue'], ['refer', 'Refer & earn']];

function phonePreview(banners, idx, shopName) {
  const list = banners.length ? banners : DEFAULT_BANNERS;
  const b = list[idx % list.length];
  return `<div class="phone"><div class="phone-notch"></div><div class="phone-screen">
    <div class="ph-head"><div class="ph-logo">${esc(initials(shopName).slice(0, 1))}</div><b>${esc(shopName)}</b></div>
    <div class="ph-banner" style="background-image:linear-gradient(180deg,transparent 30%,rgba(17,24,39,.88)),url('${esc(b.image_url)}')">
      <div class="ph-body">${b.eyebrow ? `<span class="ph-eyebrow">${esc(b.eyebrow)}</span>` : ''}${b.title ? `<div class="ph-title">${esc(b.title)}</div>` : ''}${b.subtitle ? `<div class="ph-sub">${esc(b.subtitle)}</div>` : ''}</div></div>
    <div class="ph-dots">${list.map((_, i) => `<i class="${i === idx % list.length ? 'on' : ''}"></i>`).join('')}</div>
    <div class="ph-skel"></div><div class="ph-skel short"></div><div class="ph-row"><div class="ph-skel"></div><div class="ph-skel"></div></div>
  </div></div>
  <div style="text-align:center;font-size:12px;color:var(--mute);margin-top:10px">${banners.length ? `Live in app · ${banners.length} banner${banners.length > 1 ? 's' : ''}` : 'App is showing the 2 default banners'}</div>`;
}

/* ── catalogue ── */
async function loadCat() { try { S.cat = await api('/jeweller/v3/catalogue'); } catch (e) { toast(e.message, true); } if (S.tab === 'catalogue' || S.tab === 'coins') render(); }
function vCatalogue2() {
  const head = `<div class="page-head"><div><h2>Catalogue</h2><p>Price = metal value at the product's purity (24K = 100% live rate, 22K = 91.67%, 18K = 75%) + the making % you enter. Prices follow the live rate automatically.</p></div><button class="btn gold" onclick="addProduct2()" id="add-product">${icon('plus')} Add product</button></div>`;
  const c = S.cat; if (!c) return head + loading;
  const pur = (p) => ['24K', '22K', '18K'].map((k) => `<option value="${k}" ${p.purity === k ? 'selected' : ''}>${k} · ${({ '24K': '100', '22K': '91.67', '18K': '75' })[k]}%</option>`).join('');
  const p0 = c.products[0];
  const byP = (k) => c.products.find((p) => p.purity === k);
  const comm = ['24K', '22K', '18K'].filter(byP).map((k) => `${k} ${inr(byP(k).commission_per_g)}`).join(' · ');
  return head + (p0 ? `<div class="grid g3" style="margin-bottom:16px">
      ${kpi('Live gold rate', inr(p0.live_rate) + '<small>/g</small>', '24K live bullion rate', 'rate')}
      ${kpi('Your commission', `<span style="font-size:18px">${comm}</span><small>/g</small>`, 'per purity · edit in Commission', 'commission')}
      ${kpi('Products', c.products.length, 'shown in the app', 'catalogue', 'blue')}</div>` : '') + `
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Image</th><th>Product</th><th>Category</th><th class="r">Weight</th><th>Purity</th><th class="r">Rate / g</th><th>Making %</th><th class="r">Total price</th><th></th></tr></thead><tbody>
    ${c.products.length ? c.products.map((p) => `<tr><td><div class="thumb" style="background-image:url('${esc(p.image_url)}')"></div></td>
      <td><b>${esc(p.name)}</b><div class="sub"><code>${esc(p.sku)}</code>${p.tag ? ' · ' + esc(p.tag) : ''}</div></td>
      <td style="text-transform:capitalize">${esc(p.category.replace('-', ' '))}</td><td class="r num">${g4(p.grams)}</td>
      <td><select class="select" style="width:128px" onchange="setPurity('${p.id}',this.value)" data-purity="${p.id}">${pur(p)}</select></td>
      <td class="r num" style="white-space:nowrap">${inr(p.buy_rate)}<div class="sub">${p.purity} of live ${inr(p.live_rate)}</div></td>
      <td><div style="display:flex;gap:6px;align-items:center"><input class="input num" type="number" min="0" max="40" step="0.5" style="width:76px" value="${p.making_pct}" id="mk_${p.id}" data-making="${p.id}"><button class="btn sm" onclick="setMaking('${p.id}',$('#mk_${p.id}').value)">Set</button></div></td>
      <td class="r num"><b>${inr0(p.total_price)}</b><div class="sub">metal ${inr0(p.metal_value)} + making ${inr0(p.making_amount)}</div></td>
      <td class="r" style="white-space:nowrap">${typeof editPhotos === 'function' ? `<button class="btn sm" onclick="editPhotos('${p.id}')">Photos (${(p.images || []).length})</button> ` : ''}<button class="btn sm danger" onclick="delProduct('${p.id}')">Remove</button></td></tr>`).join('') : emptyRow(9, 'No products yet', 'Add your first product to show it in the app.')}
    </tbody></table></div></div>`;
}
async function setPurity(id, v) { const p = S.cat.products.find((x) => x.id === id); try { await api(`/jeweller/v3/products/${id}/making`, { method: 'PUT', body: { making_pct: p.making_pct, purity: v } }); toast(`Purity set to ${v}`); loadCat(); } catch (e) { toast(e.message, true); } }
async function setMaking(id, v) { try { await api(`/jeweller/v3/products/${id}/making`, { method: 'PUT', body: { making_pct: Number(v) } }); toast(`Making set to ${v}%`); loadCat(); } catch (e) { toast(e.message, true); } }
function addProduct2() {
  openModal(`<div class="modal-h"><div><h3>Add product</h3><p>Appears in the app's Jewellery tab right away</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b grid g2">
      <div class="field" style="grid-column:1/-1"><label>Name</label><input class="input" id="pn" placeholder="Heritage Necklace"></div>
      <div class="field"><label>Category</label><select class="select" id="pc">${CATS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
      <div class="field"><label>Tag (optional)</label><input class="input" id="pt" placeholder="Bestseller"></div>
      <div class="field"><label>Weight (grams)</label><input class="input" id="pg" type="number" step="0.01" min="0.01"></div>
      <div class="field"><label>Purity</label><select class="select" id="pp"><option value="24K">24K · 100%</option><option value="22K" selected>22K · 91.67%</option><option value="18K">18K · 75%</option></select></div>
      <div class="field"><label>Making %</label><input class="input" id="pm" type="number" min="0" max="40" step="0.5" value="12"></div>
      <div class="field" style="grid-column:1/-1"><label>Photo</label><input class="input" id="pf" type="file" accept="image/png,image/jpeg,image/webp" style="padding-top:8px"></div>
      <div class="field" style="grid-column:1/-1"><label>Description (optional)</label><input class="input" id="pd"></div>
    </div><div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="save-product" onclick="saveProduct2()">Add product</button></div>`);
}
async function saveProduct2() {
  const b = $('#save-product'); b.disabled = true; b.textContent = 'Saving…';
  try {
    const f = $('#pf').files[0];
    const image_url = f ? await uploadImage(f, 'jeweller_token', '/jeweller/v3/upload') : '';
    await api('/jeweller/products', { method: 'POST', body: { name: $('#pn').value, category: $('#pc').value, tag: $('#pt').value, grams: Number($('#pg').value), making_pct: Number($('#pm').value), purity: $('#pp').value, image_url, description: $('#pd').value } });
    closeModal(); toast('Product added'); loadCat();
  } catch (e) { toast(e.message, true); b.disabled = false; b.textContent = 'Add product'; }
}

/* ── app content ── */
async function loadContent() { try { S.content = await api('/jeweller/v3/content'); } catch (e) { toast(e.message, true); } if (S.tab === 'content') render(); }
let pvTimer;
function vContent() {
  const head = `<div class="page-head"><div><h2>App Content</h2><p>Banners and questions shown inside your customer app. Changes go live instantly — no app update needed.</p></div></div>`;
  const c = S.content; if (!c) return head + loading;
  clearInterval(pvTimer); S.pv = S.pv || 0;
  pvTimer = setInterval(() => { if (S.tab !== 'content' || !$('#preview')) return clearInterval(pvTimer); S.pv++; $('#preview').innerHTML = phonePreview(S.content.banners.length ? S.content.banners : S.content.platform_banners, S.pv, S.me.business_name); }, 3500);
  return head + `<div class="grid" style="grid-template-columns:minmax(0,1fr) 320px;align-items:start">
    <div style="display:flex;flex-direction:column;gap:16px">
    <div class="card"><div class="card-h"><div><h3>Banners</h3><p>Shown at the top of the home screen. Wide images work best (about 1200×600).</p></div><span class="badge plain">${c.banners.length}/8</span></div>
      <div style="padding:20px" class="grid g3">
        <div class="field"><label>Small label</label><input class="input" id="bn_e" placeholder="FESTIVE OFFER" maxlength="60" oninput="bnPreview()"></div>
        <div class="field"><label>Title</label><input class="input" id="bn_t" placeholder="Diwali offer" maxlength="120" oninput="bnPreview()"></div>
        <div class="field"><label>Subtitle</label><input class="input" id="bn_s" placeholder="Reduced making this week" maxlength="200" oninput="bnPreview()"></div>
        <div class="field"><label>Links to</label><select class="select" id="bn_l">${LINKS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
        <div class="field" style="grid-column:span 2"><label>Image</label><input class="input" type="file" id="bn_f" accept="image/png,image/jpeg,image/webp" style="padding-top:8px" onchange="bnPreview()"></div>
        <div style="grid-column:1/-1"><button class="btn gold" id="add-banner" onclick="addBanner()">${icon('plus')} Add banner</button></div>
      </div>
      <div class="list">${c.banners.length ? c.banners.map((b) => `<div class="item"><div class="thumb wide" style="background-image:url('${esc(b.image_url)}')"></div><div class="grow"><div class="t">${esc(b.title || 'Image only')}</div><div class="s">${esc(b.subtitle || '')}${b.link ? ' · opens ' + esc(b.link) : ''}</div></div><button class="btn sm danger" onclick="delContent('banners','${b.id}')">Remove</button></div>`).join('')
        : '<div class="empty"><b>No banners yet</b>Your app shows the platform default banners until you add one.</div>'}</div></div>
    <div class="card pad" style="display:flex;align-items:center;gap:12px;justify-content:space-between"><div><b>Questions & answers</b><div class="sub">The app's FAQ screen now has its own page: add, edit and reorder your questions there.</div></div><button class="btn" onclick="go('faq')">Open FAQ →</button></div>
    </div>
    <div class="card pad" style="position:sticky;top:84px"><div style="font-weight:600;margin-bottom:12px">Live preview</div><div id="preview">${phonePreview(c.banners.length ? c.banners : (c.platform_banners || []), S.pv, S.me.business_name)}</div></div>
  </div>`;
}
function bnPreview() {
  const f = $('#bn_f').files[0];
  const draft = { id: 'draft', eyebrow: $('#bn_e').value, title: $('#bn_t').value, subtitle: $('#bn_s').value, image_url: f ? URL.createObjectURL(f) : (S.content.banners[0]?.image_url || DEFAULT_BANNERS[0].image_url) };
  clearInterval(pvTimer);
  $('#preview').innerHTML = phonePreview([draft], 0, S.me.business_name).replace('Live in app · 1 banner', 'Preview of your new banner');
}
async function addBanner() {
  const f = $('#bn_f').files[0]; if (!f) return toast('Choose an image first', true);
  const b = $('#add-banner'); b.disabled = true; b.textContent = 'Uploading…';
  try { const url = await uploadImage(f, 'jeweller_token', '/jeweller/v3/upload');
    await api('/jeweller/v3/banners', { method: 'POST', body: { eyebrow: $('#bn_e').value, title: $('#bn_t').value, subtitle: $('#bn_s').value, link: $('#bn_l').value, image_url: url } });
    toast('Banner is live in the app'); loadContent();
  } catch (e) { toast(e.message, true); b.disabled = false; b.textContent = 'Add banner'; }
}
async function delContent(kind, id) { if (!confirm('Remove from the app?')) return; try { await api(`/jeweller/v3/${kind}/${id}`, { method: 'DELETE' }); toast('Removed'); loadContent(); } catch (e) { toast(e.message, true); } }

/* ── SIP ── */
function sipView(data, filters, onStatus, onSearch, showShop) {
  const s = data.summary;
  const freq = s.by_frequency; const tot = Math.max(1, freq.daily + freq.weekly + freq.monthly);
  return `<div class="grid g4">
      ${kpi('Active SIPs', s.active, `${s.paused} paused · ${s.cancelled || 0} cancelled`, 'refresh', 'green')}
      ${kpi('Monthly SIP value', inr0(s.monthly_value), 'expected every month', 'trend')}
      ${kpi('Gold saved via SIP', g4(s.gold_grams), `${s.gold_active} active gold SIP${s.gold_active === 1 ? '' : 's'}`, 'coin')}
      ${kpi('Silver saved via SIP', g4(s.silver_grams), `${s.silver_active} active silver SIP${s.silver_active === 1 ? '' : 's'}`, 'coin', 'gray')}
</div><div class="grid g2 section">${kpi('Total invested', inr0(s.invested), `through SIP · ${s.installments} instalments paid`, 'wallet', 'blue')}${kpi('Monthly by metal', `${s.gold_active} gold · ${s.silver_active} silver`, 'active plans', 'refresh')}</div>
    <div class="grid section" style="grid-template-columns:minmax(0,1fr) minmax(0,2.4fr);align-items:start">
      <div style="display:flex;flex-direction:column;gap:16px"><div class="card pad"><div style="font-weight:600;margin-bottom:14px">Active plans by frequency</div>
        ${['daily', 'weekly', 'monthly'].map((f) => `<div style="margin-bottom:14px"><div style="display:flex;justify-content:space-between;font-size:13px"><span style="text-transform:capitalize">${f}</span><b>${freq[f]}</b></div>
          <div class="bar-track"><div style="width:${(freq[f] / tot) * 100}%"></div></div></div>`).join('')}
        <div class="note gray" style="margin-top:6px">${icon('rate')}<span>Each instalment buys gold or silver at your live buy rate.</span></div></div>
      ${sipMonthsCard(data.months || [], showShop)}</div>
      <div class="card"><div class="card-h"><div class="seg">${[['all', 'All'], ['active', 'Active'], ['paused', 'Paused'], ['cancelled', 'Cancelled']].map(([k, l]) => `<button class="${filters.status === k ? 'on' : ''}" onclick="${onStatus}('${k}')">${l}</button>`).join('')}</div>
        <input class="input search" placeholder="Name or phone" value="${esc(filters.search)}" oninput="${onSearch}(this.value)"></div>
        <div class="table-wrap"><table><thead><tr><th>Customer</th>${showShop ? '<th>Shop</th>' : ''}<th>Metal</th><th class="r">Amount</th><th>Frequency</th><th class="r">Paid</th><th>Last paid</th><th class="r">Saved</th><th class="r">Invested</th><th>Next debit</th><th>Status</th></tr></thead><tbody>
        ${data.sips.length ? data.sips.map((x) => `<tr><td><b>${esc(x.customer)}</b><div class="sub">${phoneFmt(x.phone)} · since ${dOnly(x.created_at)}</div></td>${showShop ? `<td>${esc(x.shop)}</td>` : ''}
          <td>${metalTag(x.metal)}</td><td class="r num"><b>${inr0(x.amount)}</b></td><td style="text-transform:capitalize">${esc(x.frequency)}</td>
          <td class="r num">${x.installments ? `<a href="#" onclick="sipHistory('${x.id}',${showShop ? 1 : 0});return false" title="See every instalment, month by month" style="font-weight:600;text-decoration:underline">${x.installments}</a>` : '0'}</td>
          <td>${x.last_paid ? dOnly(x.last_paid) : '—'}</td>
          <td class="r num">${g4(x.grams)}</td><td class="r num">${inr0(x.invested)}</td><td>${x.status === 'active' ? dOnly(x.next_run) : '—'}</td><td>${x.status === 'paused' ? '<span class="badge amber">Paused</span>' : x.status === 'cancelled' ? '<span class="badge red">Cancelled</span>' : statusBadge(x.status)}</td></tr>`).join('') : emptyRow(showShop ? 11 : 10, 'No SIPs yet', 'Customers start a SIP from the SIP tab in the app.')}
        </tbody></table></div></div></div>`;
}
/* SIP month by month: what was collected in Nov, Dec, ... Click a month for every instalment of that month. */
function sipMonthsCard(months, showShop) {
  const top = Math.max(1, ...months.map((m) => m.amount));
  return `<div class="card pad" data-testid="sip-months"><div style="font-weight:600">Collected month by month</div>
    <div class="sub" style="margin:2px 0 12px">SIP instalments received in each month. Click a month to see them.</div>
    ${months.length ? months.map((m) => `<a href="#" onclick="sipMonth('${m.month}',${showShop ? 1 : 0});return false" style="display:block;margin-bottom:14px;color:inherit;text-decoration:none" data-testid="sip-month-${m.month}">
      <div style="display:flex;justify-content:space-between;font-size:13px"><b>${esc(m.label)}</b><b>${inr0(m.amount)}</b></div>
      <div class="bar-track"><div style="width:${(m.amount / top) * 100}%"></div></div>
      <div class="sub" style="margin-top:4px">${m.installments} instalment${m.installments === 1 ? '' : 's'} · ${m.customers} customer${m.customers === 1 ? '' : 's'}${m.gold_grams ? ' · ' + g4(m.gold_grams) + ' gold' : ''}${m.silver_grams ? ' · ' + g4(m.silver_grams) + ' silver' : ''}</div></a>`).join('')
    : '<div class="empty" style="padding:18px 0"><b>No instalments yet</b>Months appear here after the first SIP debit.</div>'}</div>`;
}
const sipBase = (isMaster) => (isMaster ? '/master/v3' : '/jeweller/v3');
const monthFull = (ym) => new Date(ym + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const istMonth = (iso) => new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 7);
let sipDrawerRows = [];
function sipRow(x, withCustomer, isMaster) {
  return `<div class="item"><div class="grow"><div class="t">${withCustomer ? esc(x.customer) : dt(x.created_at)}${x.test ? ' <span class="badge plain">Test</span>' : ''}</div>
    <div class="s">${withCustomer ? dt(x.created_at) + ' · ' + phoneFmt(x.phone) : (x.rate ? 'Rate ' + inr(x.rate) + '/g' : '')}${isMaster && x.shop ? ' · ' + esc(x.shop) : ''}${x.invoice_no ? ' · ' + esc(x.invoice_no) : ''}</div></div>
    <div style="text-align:right"><div class="t num">${inr0(x.amount)}</div><div class="s">${g4(x.grams)} ${x.metal === 'silver' ? 'silver' : 'gold'}</div></div>
    ${x.invoice_url ? `<a class="btn sm" href="${esc(x.invoice_url)}" target="_blank" rel="noopener">Invoice</a>` : ''}</div>`;
}
function sipDrawer(title, sub, body, canExport) {
  openDrawer(`<div class="drawer-h"><div style="flex:1;min-width:0"><h3 style="font-size:18px">${esc(title)}</h3><div style="font-size:13px;color:var(--mute)">${sub}</div></div>
    ${canExport ? '<button class="btn sm" onclick="sipCsv()">Download CSV</button>' : ''}<button class="x" onclick="closeDrawer()">×</button></div><div class="drawer-b">${body}</div>`);
}
async function sipMonth(month, isMaster) {
  sipDrawer('SIP · ' + monthFull(month), 'Loading…', '<div class="skeleton"></div>');
  try {
    const d = await api(`${sipBase(isMaster)}/sips/instalments?month=${month}`); const s = d.summary; sipDrawerRows = d.instalments;
    sipDrawer('SIP · ' + monthFull(month), `${s.count} instalment${s.count === 1 ? '' : 's'} from ${s.customers} customer${s.customers === 1 ? '' : 's'}`,
      `<div class="grid g3">${kpi('Collected', inr0(s.amount), 'in ' + esc(d.label), 'wallet', 'blue')}${kpi('Gold', g4(s.gold_grams), 'bought for customers', 'coin')}${kpi('Silver', g4(s.silver_grams), 'bought for customers', 'coin', 'gray')}</div>
       <div class="card"><div class="list">${d.instalments.length ? d.instalments.map((x) => sipRow(x, true, isMaster)).join('') : '<div class="empty"><b>No instalments</b>Nothing was collected in this month.</div>'}</div></div>`, d.instalments.length > 0);
  } catch (e) { closeDrawer(); toast(e.message, true); }
}
async function sipHistory(sipId, isMaster) {
  const all = (isMaster ? S.msips : S.sips)?.sips || []; const sp = all.find((x) => x.id === sipId) || {};
  const title = `${sp.customer || 'SIP'} · ${inr0(sp.amount)} ${sp.frequency || ''}`;
  sipDrawer(title, 'Loading…', '<div class="skeleton"></div>');
  try {
    const d = await api(`${sipBase(isMaster)}/sips/instalments?sip_id=${encodeURIComponent(sipId)}`); sipDrawerRows = d.instalments;
    const groups = {}; d.instalments.forEach((x) => { (groups[istMonth(x.created_at)] ||= []).push(x); });
    const body = Object.keys(groups).sort().reverse().map((m) => { const g = groups[m];
      return `<div class="card"><div class="card-h"><div><h3>${monthFull(m)}</h3><p>${g.length} instalment${g.length === 1 ? '' : 's'}</p></div><b>${inr0(g.reduce((a, x) => a + x.amount, 0))}</b></div>
        <div class="list">${g.map((x) => sipRow(x, false, isMaster)).join('')}</div></div>`; }).join('');
    sipDrawer(title, `${d.summary.count} instalment${d.summary.count === 1 ? '' : 's'} paid · ${inr0(d.summary.amount)} · ${sp.metal === 'silver' ? g4(d.summary.silver_grams) + ' silver' : g4(d.summary.gold_grams) + ' gold'}`,
      body || '<div class="empty"><b>No instalments paid yet</b></div>', d.instalments.length > 0);
  } catch (e) { closeDrawer(); toast(e.message, true); }
}
function sipCsv() {
  const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };  // never let a name run as a spreadsheet formula
  const rows = [['Date', 'Customer', 'Phone', 'Metal', 'Amount', 'Grams', 'Rate', 'Invoice']].concat(sipDrawerRows.map((x) => [
    new Date(x.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }), x.customer, x.phone, x.metal, x.amount, x.grams, x.rate, x.invoice_no]));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = 'sip-instalments.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const SF = { status: 'all', search: '' };
let sTimer;
async function loadSips() { try { S.sips = await api(`/jeweller/v3/sips?status=${SF.status}&search=${encodeURIComponent(SF.search)}`); } catch (e) { toast(e.message, true); } if (S.tab === 'sips') render(); }
function sipStatus(k) { SF.status = k; loadSips(); }
function sipSearch(v) { SF.search = v; clearTimeout(sTimer); sTimer = setTimeout(loadSips, 300); }
function vSips() {
  const head = `<div class="page-head"><div><h2>SIP</h2><p>Customers saving in gold and silver automatically — daily, weekly or monthly.</p></div></div>`;
  return head + (S.sips ? sipView(S.sips, SF, 'sipStatus', 'sipSearch', false) : loading);
}

/* ── goals ── */
function goalsTable(list, showShop) {
  return `<div class="card"><div class="table-wrap"><table><thead><tr><th>Customer</th>${showShop ? '<th>Shop</th>' : ''}<th>Goal</th><th>Metal</th><th class="r">Target</th><th class="r">Saved</th><th style="width:200px">Progress</th><th>Deadline</th></tr></thead><tbody>
    ${list.length ? list.map((g) => `<tr><td><b>${esc(g.customer)}</b><div class="sub">${phoneFmt(g.phone)}</div></td>${showShop ? `<td>${esc(g.shop || '')}</td>` : ''}<td>${esc(g.name)}<div class="sub" style="text-transform:capitalize">${esc(g.occasion || '')}</div></td>
      <td>${metalTag(g.metal)}</td><td class="r num">${g4(g.target_grams)}</td><td class="r num">${g4(g.saved_grams)}</td><td><div class="bar-track"><div style="width:${g.progress}%"></div></div><div class="sub">${g.progress}%</div></td><td>${dOnly(g.deadline)}</td></tr>`).join('') : emptyRow(showShop ? 8 : 7, 'No goals yet')}
    </tbody></table></div></div>`;
}
async function loadGoals() { try { S.goals = await api('/jeweller/v3/goals'); } catch (e) { toast(e.message, true); } if (S.tab === 'goals') render(); }
function vGoals() {
  const head = `<div class="page-head"><div><h2>Gold & Silver Goals</h2><p>What your customers are saving towards — weddings, festivals and more.</p></div></div>`;
  return head + (S.goals ? goalsTable(S.goals, false) : loading);
}

/* ── shared: info pop-up, customer drawer, KYC details ── */
function infoModal(title, text, rows = []) {
  openModal(`<div class="modal-h"><div><h3>${esc(title)}</h3><p>${esc(text)}</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b" data-testid="info-modal">${rows.length ? rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><b class="num">${v}</b></div>`).join('') : ''}</div>`);
}
async function photoInto(elId, path, tokenKey) {
  try {
    const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + tokGet(tokenKey) } });
    const el = document.getElementById(elId); if (!el) return;
    if (!r.ok) { el.innerHTML = '<span>No photo submitted</span>'; return; }
    el.innerHTML = `<img src="${URL.createObjectURL(await r.blob())}" alt="KYC photo" style="width:100%;height:100%;object-fit:cover;border-radius:12px">`;
  } catch { const el = document.getElementById(elId); if (el) el.innerHTML = '<span>Photo unavailable</span>'; }
}
/* Instant KYC (Cashfree) badges + detail rows */
function kycAutoBadges(k) {
  const a = (k && k.auto) || {};
  const b = (ok, label) => `<span class="badge ${ok ? 'green' : 'plain'}" style="margin:0 4px 4px 0">${ok ? '✓' : '·'} ${label}</span>`;
  if (!a.pan && !a.aadhaar && !a.bank) return '<span class="sub">Manual</span>';
  return b(a.pan && a.pan.verified, 'PAN') + b(a.aadhaar && a.aadhaar.verified, 'Aadhaar') + b(a.bank && a.bank.verified, 'Bank');
}
/* The names KYC compares, one under the other, so a spelling difference is seen at a glance */
function kycNames(k, c, withNote) {
  const a = (k && k.auto) || {}, p = a.pan || {}, ad = a.aadhaar || {};
  if (!p.verified) return '';
  const line = (l, v) => `<div style="display:flex;gap:8px;line-height:1.5"><span class="sub" style="min-width:58px">${l}</span><b>${esc(v)}</b></div>`;
  const res = !ad.verified ? '<span class="badge amber">Waiting for Aadhaar</span>'
    : a.name_score >= 0.6 ? `<span class="badge green">PAN and Aadhaar match ${Math.round(a.name_score * 100)}%</span>` : '<span class="badge red">PAN and Aadhaar do not match</span>';
  return `<div data-testid="kyc-names" style="margin:4px 0">${line('PAN', p.name || '—')}${line('Aadhaar', ad.verified ? ad.name || '—' : 'not verified yet')}${line('In app', [c.first_name, c.last_name].filter(Boolean).join(' ') || 'not added')}<div style="margin-top:4px">${res}</div>${withNote && ad.verified && a.name_score >= 0.6 && k.note ? `<div class="sub" style="color:#B54708">${esc(k.note)}</div>` : ''}</div>`;
}
function kycAutoRows(k) {
  const a = (k && k.auto) || {};
  if (!a.pan && !a.aadhaar && !a.bank) return '';
  const row = (l, v) => `<div class="kv"><span>${l}</span><b>${v}</b></div>`;
  const p = a.pan || {}, ad = a.aadhaar || {}, bk = a.bank || {};
  return `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line2)"><div style="font-weight:700;margin-bottom:6px">Instant verification (Cashfree)</div>
    ${row('PAN', p.verified ? `✅ ${esc(p.name || '')} · <code>${esc(p.pan_masked || '')}</code>` : '—')}
    ${row('Aadhaar (DigiLocker)', ad.verified ? `✅ ${esc(ad.name || '')} · XXXX ${esc(ad.aadhaar_last4 || '')}${ad.city ? ' · ' + esc(ad.city) : ''}` : '—')}
    ${row('Bank account', bk.verified ? `✅ ${esc(bk.name || '')} · ${esc(bk.bank || bk.ifsc || '')} ${esc(bk.account_masked || '')}` : '—')}
    ${k.note ? `<div class="note" style="margin-top:8px">${esc(k.note)}</div>` : ''}</div>`;
}
function kycDetails(c, photoPath, tokenKey, actions = '') {
  const k = c.kyc || {};
  openModal(`<div class="modal-h"><div><h3>KYC details</h3><p>${esc(c.name)} · ${statusBadge(c.kyc_status)}</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b" data-testid="kyc-detail-modal"><div style="display:grid;grid-template-columns:150px 1fr;gap:18px;align-items:start">
      <div id="kyc-photo" style="width:150px;height:180px;border-radius:12px;background:#F4F1EA;display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--mute);text-align:center">Loading photo…</div>
      <div>
        <div class="kv"><span>Name on PAN</span><b>${esc(k.full_name || k.name || c.name)}</b></div>
        <div class="kv"><span>PAN</span><b><code>${esc(k.pan || '—')}</code></b></div>
        <div class="kv"><span>Aadhaar</span><b><code>${esc(k.aadhaar ? 'XXXX XXXX ' + String(k.aadhaar).slice(-4) : '—')}</code></b></div>
        <div class="kv"><span>Date of birth</span><b>${(k.dob || c.dob) ? (isDob(k.dob || c.dob) ? esc(dobFmt(k.dob || c.dob)) : `<span style="color:#B42318">${esc(k.dob || c.dob)} (invalid)</span>`) : '—'}</b></div>
        <div class="kv"><span>Gender</span><b style="text-transform:capitalize">${esc(c.gender || '—')}</b></div>
        <div class="kv"><span>Mobile</span><b>${phoneFmt(c.phone)}</b></div>
        <div class="kv"><span>Email</span><b>${esc(c.email || '—')}</b></div>
        <div class="kv"><span>Wallet ID</span><b><code>${esc(c.wallet_id)}</code></b></div>
        <div class="kv"><span>Submitted</span><b>${k.submitted_at ? dt(k.submitted_at) : '—'}</b></div>
        ${k.reviewed_by ? `<div class="kv"><span>${c.kyc_status === 'rejected' ? 'Rejected by' : 'Approved by'}</span><b>${esc(k.reviewed_by)}${k.reviewed_at ? `<div class="sub">${dt(k.reviewed_at)}</div>` : ''}</b></div>` : ''}
        ${kycNames(k, c)}
        ${kycAutoRows(k)}
        <div class="kv"><span>Customer since</span><b>${dOnly(c.created_at)}</b></div>
      </div></div></div>${actions ? `<div class="modal-f">${actions}</div>` : ''}`, true);
  photoInto('kyc-photo', photoPath, tokenKey);
}
async function resetMpin(cid, master) {
  if (!confirm('Reset this customer\'s app MPIN? They will be asked to create a new 4-digit MPIN when they next open the app.')) return;
  try { await api((master ? '/master/customers/' : '/jeweller/customers/') + cid + '/reset-mpin', { method: 'POST' }); toast('MPIN reset - customer will set a new one on next app open'); }
  catch (e) { toast(e.message, true); }
}
function customerDrawer(d, showShop) {
  const c = d.customer;
  const evIc = (o) => o.side === 'redeem' ? '<div class="ic out">↗</div>' : '<div class="ic">+</div>';
  const lbl = { buy: 'Bought', buy_silver: 'Bought', sip: 'SIP purchase', redemption: 'Redeemed', referral_bonus: 'Referral bonus' };
  const big = (v, l, gold) => `<div><div style="font-size:24px;font-weight:700;${gold ? 'color:var(--gold2)' : ''}" class="num">${v}</div><div style="font-size:12px;color:#CDBF98">${l}</div></div>`;
  openDrawer(`<div class="drawer-h"><div class="avatar" style="width:46px;height:46px;font-size:16px">${esc(initials(c.name))}</div><div style="flex:1;min-width:0"><h3 style="font-size:18px">${esc(c.name)}</h3><div style="font-size:13px;color:var(--mute)">${phoneFmt(c.phone)} · ${esc(c.wallet_id)}${showShop ? ' · ' + esc(d.shop) : ''}</div></div><button class="x" onclick="closeDrawer()">×</button></div>
    <div class="drawer-b" data-testid="customer-drawer">
      <div class="card" style="background:linear-gradient(135deg,#1A1710,#2E2614);color:#fff;border:0;padding:20px">
        <div style="font-size:12px;color:#CDBF98">Current holdings</div>
        <div style="display:flex;gap:24px;margin-top:8px;flex-wrap:wrap">${big(g4(c.gold_grams), 'Gold 24K')}${big(inr0(d.gold_value), 'Gold value', 1)}${big(g4(c.silver_grams), 'Silver 999')}${big(inr0(d.silver_value), 'Silver value', 1)}</div></div>
      <div class="grid g2"><div class="card pad"><div style="font-size:12px;color:var(--mute)">Average buy price</div><div style="font-size:16px;font-weight:700;margin-top:4px" class="num">Gold ${inr(c.avg_buy_price)}/g</div><div style="font-size:13px;color:var(--mute)" class="num">Silver ${inr(d.avg_silver)}/g</div></div>
        <div class="card pad"><div style="font-size:12px;color:var(--mute)">Purchased · Redeemed</div><div style="font-size:16px;font-weight:700;margin-top:4px" class="num">${g4(d.purchased.gold_g)} gold · ${g4(d.purchased.silver_g)} silver</div><div style="font-size:13px;color:var(--mute)" class="num">${inr0(d.purchased.amount)} · ${d.purchased.count} orders · ${g4(d.redeemed.gold_g)} redeemed</div></div></div>
      <div class="card pad"><div class="kv"><span>KYC</span><b>${statusBadge(c.kyc_status)}</b></div><div class="kv"><span>Email</span><b>${esc(c.email || '—')}</b></div><div class="kv"><span>Date of birth</span><b>${c.dob ? (isDob(c.dob) ? esc(dobFmt(c.dob)) : `<span style="color:#B42318">${esc(c.dob)} (invalid)</span>`) : '—'}</b></div><div class="kv"><span>Gender</span><b style="text-transform:capitalize">${esc(c.gender || '—')}</b></div><div class="kv"><span>Referral code</span><b><code>${esc(c.referral_code)}</code></b></div><div class="kv"><span>Customer since</span><b>${dOnly(c.created_at)}</b></div>
        <div class="kv"><span>App MPIN</span><b>${c.mpin_reset_at ? '<span class="badge amber">Reset requested ' + dOnly(c.mpin_reset_at) + '</span> ' : ''}<button class="btn sm" onclick="resetMpin('${c.id}', ${showShop ? 'true' : 'false'})">Reset MPIN</button></b></div>
        <div class="sub" style="margin-top:4px">For security the MPIN is never shown to anyone. "Reset MPIN" makes the customer set a new one the next time they open the app.</div></div>
      ${!showShop && typeof customerInvoiceCard === 'function' && tokGet('jeweller_token') ? customerInvoiceCard(c) + '<div id="cust-profile-box"></div>' : ''}
      ${d.sips.length ? `<div class="card"><div class="card-h"><h3>SIPs</h3></div><div class="list">${d.sips.map((x) => `<div class="item"><div class="grow"><div class="t">${inr0(x.amount)} / ${esc(x.frequency)} · ${metalTag(x.metal)}</div><div class="s">${x.installments} paid</div></div>${statusBadge(x.status)}</div>`).join('')}</div></div>` : ''}
      ${d.pickups.length ? `<div class="card"><div class="card-h"><h3>Store pickups</h3></div><div class="list">${d.pickups.map((p) => `<div class="item"><div class="grow"><div class="t">${esc(p.item)}</div><div class="s">${g4(p.grams)} · ${dt(p.created_at)}</div></div>${statusBadge(p.status)}</div>`).join('')}</div></div>` : ''}
      <div class="card"><div class="card-h"><h3>Activity</h3><span style="font-size:12px;color:var(--mute)">${d.timeline.length} entries</span></div><div class="timeline">
        ${d.timeline.length ? d.timeline.map((o) => `<div class="ev">${evIc(o)}<div class="grow"><div style="font-weight:600">${lbl[o.type] || o.type} · ${metalTag(o.metal)}</div><div style="font-size:12px;color:var(--mute)">${dt(o.created_at)} · ${esc(o.invoice_no)}</div></div>
          <div style="text-align:right"><div class="num" style="font-weight:600">${o.side === 'redeem' ? '−' : '+'}${g4(o.grams)}</div><div style="font-size:12px;color:var(--mute)" class="num">${inr(o.total)}</div></div></div>`).join('') : '<div class="empty">No activity yet</div>'}
      </div></div></div>`);
  if (!showShop && typeof loadCustProfile === 'function' && tokGet('jeweller_token')) loadCustProfile(c.id);
}

/* ── dues: shop → Master (metal value + GST; shop keeps commission) ── */
function duesSummary(x, narrow) {
  return `<div class="grid ${narrow ? 'g2' : 'g4'}">
    ${kpi('Total payable to Master', inr0(x.payable), `${x.orders} orders · metal ${inr0(x.metal_value)} + GST ${inr0(x.gst)}${x.kyc_charges ? ` + KYC ${inr0(x.kyc_charges)} (${x.kyc_checks} checks)` : ''}`, 'wallet')}
    ${kpi('Paid so far', inr0(x.paid), x.last_paid_on ? 'last payment ' + esc(x.last_paid_on) : 'no payment yet', 'check', 'green')}
    ${x.remaining < 0 ? kpi('Advance balance', inr0(-x.remaining), 'paid in advance: new charges are taken from this', 'invoice', 'green')
      : kpi('Remaining', `<span style="color:${x.remaining > 0 ? '#B42318' : 'inherit'}">${inr0(x.remaining)}</span>`, x.remaining > 0 ? 'still to pay' : 'all settled', 'invoice', x.remaining > 0 ? 'red' : 'green')}
    ${kpi('Shop commission (kept)', inr0(x.commission), `from ${inr0(x.collected)} collected`, 'commission', 'blue')}</div>`;
}
const KYC_KIND_NAME = { pan: 'PAN check', digilocker: 'Aadhaar (DigiLocker)', bank: 'Bank account check' };
function duesKyc(k) {
  if (!k || !k.length) return '';
  const total = k.reduce((a, x) => a + x.charge, 0);
  return `<div class="card section" data-testid="dues-kyc"><div class="card-h"><h3>KYC charges</h3><span style="font-size:12px;color:var(--mute)">${k.length} checks · ${inr(total)}</span></div>
    <div class="table-wrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Check</th><th class="r">Charge</th></tr></thead><tbody>
    ${k.map((x) => `<tr><td>${dt(x.created_at)}</td><td>${esc(x.customer)}<div class="sub">${phoneFmt(x.phone)}</div></td><td>${KYC_KIND_NAME[x.kind] || esc(x.kind)}</td><td class="r num"><b>${inr(x.charge)}</b></td></tr>`).join('')}</tbody></table></div></div>`;
}
function duesDetail(d, master) {
  const t = d.transactions, p = d.payments;
  return `${duesSummary(d.summary, master)}${duesKyc(d.kyc)}
    <div class="card section"><div class="card-h"><h3>Payments ${master ? 'received from this shop' : 'made to Master'}</h3><span style="font-size:12px;color:var(--mute)">${p.length} ${p.length === 1 ? 'entry' : 'entries'}</span></div>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th class="r">Amount</th><th>Reference / UTR</th><th>Note</th><th>Entered by</th>${master ? '<th></th>' : ''}</tr></thead><tbody>
      ${p.length ? p.map((x) => `<tr><td>${esc(x.paid_on)}</td><td class="r num"><b>${inr(x.amount)}</b></td><td><code>${esc(x.reference || '—')}</code></td><td>${esc(x.note || '')}</td><td>${esc(x.created_by)}</td>${master ? `<td class="r"><button class="btn sm danger" onclick="duesDelPay('${x.id}')">Remove</button></td>` : ''}</tr>`).join('') : emptyRow(master ? 6 : 5, 'No payments yet')}</tbody></table></div></div>
    <div class="card section"><div class="card-h"><h3>Customer transactions in this account</h3><span style="font-size:12px;color:var(--mute)">${t.length} latest</span></div>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Invoice</th><th>Customer</th><th>Wallet ID</th><th>Type</th><th>Metal</th><th class="r">Grams</th><th class="r">Customer paid</th><th class="r">GST</th><th class="r">Commission</th><th class="r">To Master</th></tr></thead><tbody>
      ${t.length ? t.map((x) => `<tr><td>${dt(x.created_at)}</td><td><code>${esc(x.invoice_no)}</code></td><td>${esc(x.customer)}<div class="sub">${phoneFmt(x.phone)}</div></td><td><code>${esc(x.wallet_id)}</code></td><td>${x.type === 'sip' ? 'SIP' : 'Buy'}</td><td>${metalTag(x.metal)}</td>
        <td class="r num">${g4(x.grams)}</td><td class="r num">${inr(x.total)}</td><td class="r num">${inr(x.gst)}</td><td class="r num">${inr(x.commission)}</td><td class="r num"><b>${inr(x.payable)}</b></td></tr>`).join('') : emptyRow(11, 'No transactions yet')}</tbody></table></div></div>`;
}


/* ── Panel language (English / Hindi / Gujarati / Marathi) ─────────────
   Uses Google's website translator so every page, table and popup is translated.
   The choice is remembered per browser. */
(function () {
  const LANGS = [['en', 'English'], ['hi', 'हिन्दी'], ['gu', 'ગુજરાતી'], ['mr', 'मराठी']];
  const VALID = LANGS.map((l) => l[0]);
  const isIp = (h) => /^(\d{1,3}\.){3}\d{1,3}$/.test(h) || h.includes(':');
  // Every googtrans cookie the browser sends (Google may write several: host, .parent-domain, ...)
  const cookieLangs = () => (document.cookie.match(/(?:^|;\s*)googtrans=[^;]*/g) || []).map((c) => {
    const m = c.match(/googtrans=\/[\w-]+\/([\w-]+)/);
    return m ? m[1] : 'en';
  });
  const stored = () => { try { const v = localStorage.getItem('panel_lang'); return VALID.includes(v) ? v : null; } catch (e) { return null; } };
  // The user's own choice (localStorage) is the source of truth; cookies only drive Google's translator.
  const cur = () => stored() || (cookieLangs().find((l) => l !== 'en') || 'en');
  // Google's translator writes its cookie on the host AND on parent domains (.vaultragold.com) and sometimes
  // on subpaths (/master, /admin) - clear every combination, otherwise switching back to English does nothing.
  const domains = () => {
    const h = location.hostname;
    const out = [''];
    if (!h) return out;
    out.push(h);
    if (!isIp(h) && h.includes('.')) {
      const parts = h.split('.');
      for (let i = 0; i < parts.length - 1; i++) {
        const d = parts.slice(i).join('.');
        out.push('.' + d, d);
      }
    }
    return [...new Set(out)];
  };
  const paths = () => {
    const out = ['/', '/master', '/master/', '/admin', '/admin/'];
    const p = location.pathname || '/';
    out.push(p, p.replace(/\/+$/, '') || '/');
    const segs = p.split('/').filter(Boolean);
    let acc = '';
    for (const s of segs) { acc += '/' + s; out.push(acc, acc + '/'); }
    return [...new Set(out)];
  };
  const clearAllCookies = () => {
    const past = 'expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0';
    const sec = location.protocol === 'https:' ? '; Secure' : '';
    domains().forEach((d) => {
      const dom = d ? `; domain=${d}` : '';
      paths().forEach((p) => {
        document.cookie = `googtrans=; ${past}; path=${p}${dom}`;
        document.cookie = `googtrans=; ${past}; path=${p}${dom}; SameSite=Lax`;
        if (sec) document.cookie = `googtrans=; ${past}; path=${p}${dom}; SameSite=None${sec}`;
      });
    });
  };
  const writeCookies = (code) => {
    clearAllCookies();
    if (code === 'en') {
      // Only if a stale non-English cookie survived (e.g. parent-domain/HttpOnly edge case), override with /en/en
      if (cookieLangs().some((l) => l !== 'en')) {
        domains().forEach((d) => {
          document.cookie = `googtrans=/en/en; path=/${d ? '; domain=' + d : ''}`;
        });
      }
      return;
    }
    domains().forEach((d) => {
      document.cookie = `googtrans=/en/${code}; path=/${d ? '; domain=' + d : ''}`;
    });
  };
  const cleanUrl = () => {
    const h = location.hash || '';
    return /googtrans/i.test(h) ? (location.pathname + location.search) : (location.pathname + location.search + h);
  };
  const clearCookieStore = async () => {
    try {
      if (window.cookieStore && typeof window.cookieStore.getAll === 'function') {
        const list = await window.cookieStore.getAll('googtrans');
        for (const ck of (list || [])) {
          try {
            await window.cookieStore.delete({ name: 'googtrans', domain: ck.domain || undefined, path: ck.path || '/' });
          } catch (e) {}
        }
      }
    } catch (e) {}
  };
  window.setPanelLang = async function (code) {
    if (!VALID.includes(code)) code = 'en';
    try { localStorage.setItem('panel_lang', code); } catch (e) {}
    writeCookies(code);
    if (code === 'en') {
      await clearCookieStore();
      // Re-clear via document.cookie right before navigation so Google Translate cannot re-apply on reload
      writeCookies('en');
    }
    const target = cleanUrl();
    if (target !== location.pathname + location.search + location.hash) location.replace(target);
    else location.reload();
  };
  // Cookies / URL hash out of sync with saved choice: fix immediately on load
  (function sync() {
    const want = stored();
    if (!want) return;
    if (want === 'en' && /googtrans/i.test(location.hash || '')) {
      writeCookies('en');
      clearCookieStore();
      location.replace(location.pathname + location.search);
      return;
    }
    const have = cookieLangs();
    const bad = want === 'en' ? have.some((l) => l !== 'en') : !have.length || have.some((l) => l !== want);
    if (!bad) return;
    writeCookies(want);
    if (want === 'en') clearCookieStore();
    if (document.documentElement.className.match(/translated-/)) location.reload();
  })();
  // Handle back/forward cache (bfcache) restoring a translated page after user switched back to English
  window.addEventListener('pageshow', (ev) => {
    if (ev.persisted && cur() === 'en' && document.documentElement.className.match(/translated-/)) {
      writeCookies('en');
      clearCookieStore();
      location.reload();
    }
  });
  const css = document.createElement('style');
  css.textContent = `.goog-te-banner-frame,.skiptranslate iframe,#goog-gt-tt,.goog-te-balloon-frame{display:none!important}body{top:0!important}
    .lang-pick{height:30px;border:1px solid var(--line,#E7E2D6);border-radius:8px;padding:0 6px;font-size:12px;background:#fff;margin-right:10px;cursor:pointer}
    font{background:transparent!important;box-shadow:none!important}`;
  document.head.appendChild(css);
  const boot = () => {
    const c = cur();
    if (c === 'en') {
      // Never load Google Translate in English; wipe any leftover cookies
      if (cookieLangs().some((l) => l !== 'en')) { writeCookies('en'); clearCookieStore(); }
      return;
    }
    if (document.getElementById('google_translate_element')) return;
    const holder = document.createElement('div'); holder.id = 'google_translate_element'; holder.style.display = 'none'; document.body.appendChild(holder);
    window.gtInit = function () { try { new google.translate.TranslateElement({ pageLanguage: 'en', autoDisplay: false }, 'google_translate_element'); } catch (e) {} };
    const s = document.createElement('script'); s.src = 'https://translate.google.com/translate_a/element.js?cb=gtInit'; document.body.appendChild(s);
  };
  if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);
  const makePicker = () => {
    const sel = document.createElement('select');
    sel.className = 'lang-pick notranslate';
    sel.setAttribute('translate', 'no');
    sel.title = 'Language';
    const active = cur();
    LANGS.forEach(([c, l]) => {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = l;
      opt.className = 'notranslate';
      opt.setAttribute('translate', 'no');
      if (c === active) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.addEventListener('change', () => window.setPanelLang(sel.value));
    return sel;
  };
  const ensurePicker = () => {
    const active = cur();
    const top = document.querySelector('.top');
    if (top) {
      let existing = top.querySelector('.lang-pick');
      if (!existing) {
        const sp = top.querySelector('.spacer');
        const el = makePicker();
        if (sp && sp.parentNode) sp.parentNode.insertBefore(el, sp.nextSibling);
        else top.appendChild(el);
      } else if (document.activeElement !== existing && existing.value !== active) {
        existing.value = active;
      }
    }
    const auth = document.querySelector('.auth-box');
    if (auth && !auth.querySelector('.lang-pick')) {
      const wrap = document.createElement('div');
      wrap.style.textAlign = 'right';
      wrap.style.marginBottom = '8px';
      wrap.appendChild(makePicker());
      auth.insertBefore(wrap, auth.firstChild);
    }
  };
  ensurePicker();
  setInterval(ensurePicker, 500);
})();

/* ── Messages (shop): write to customers' app inbox, read updates sent to this shop ── */
async function loadMsgs(silent) {
  const prevUnread = S.msgs?.unread;
  try {
    const [m, c] = await Promise.all([api('/jeweller/v3/messages'), S.msgCust || api('/jeweller/customers?search=')]);
    S.msgs = m; S.msgCust = c;
  } catch (e) { if (!silent) toast(e.message, true); return; }
  if (S.tab === 'messages') return render();
  // Re-render dashboard if unread count changed so the home-page Master alert card appears/disappears live
  if (S.tab === 'dashboard' && prevUnread !== S.msgs?.unread) return render();
  // On other tabs update sidebar count AND top-header notification bell without disturbing open forms
  const btn = $('.nav button[data-tab="messages"]');
  if (btn) {
    btn.querySelector('.count')?.remove();
    if (S.msgs?.unread) btn.insertAdjacentHTML('beforeend', `<span class="count">${S.msgs.unread}</span>`);
  }
  const bell = $('#shop-bell-btn');
  const cnt = $('#shop-bell-count');
  if (bell && cnt) {
    const u = Number(S.msgs?.unread || 0);
    bell.title = u ? `${u} unread notification(s) from Master` : 'Notifications & Messages';
    if (u > 0) {
      bell.style.background = '#FEF3C7'; bell.style.borderColor = '#F59E0B'; bell.style.color = '#92400E'; bell.style.fontWeight = '700';
      bell.style.boxShadow = '0 0 0 2px rgba(245,158,11,0.18)';
      cnt.style.display = 'inline-block'; cnt.style.background = '#DC2626'; cnt.style.color = '#fff';
      cnt.style.fontSize = '11px'; cnt.style.fontWeight = '700'; cnt.style.minWidth = '18px'; cnt.style.height = '18px';
      cnt.style.lineHeight = '18px'; cnt.style.borderRadius = '99px'; cnt.style.padding = '0 5px'; cnt.style.textAlign = 'center';
      cnt.textContent = String(u);
    } else {
      bell.style.background = ''; bell.style.borderColor = ''; bell.style.color = ''; bell.style.fontWeight = ''; bell.style.boxShadow = '';
      cnt.style.display = 'none'; cnt.textContent = '';
    }
  }
}
function vMsgs() {
  const head = `<div class="page-head"><div><h2>Messages</h2><p>Write to your customers' app inbox and read updates sent to your shop.</p></div></div>`;
  const m = S.msgs; if (!m) return head + loading;
  const custs = (S.msgCust || []).filter((c) => c.status !== 'deleted');
  const left = m.daily_limit - m.sent_today;
  return head + `<div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start">
    <div class="card"><div class="card-h"><h3>Send a message</h3><span class="badge plain">${left} of ${m.daily_limit} left today</span></div>
      <div style="padding:20px;display:flex;flex-direction:column;gap:14px">
        <div class="field"><label>Send to</label><select class="select" id="msg_to"><option value="">All my customers</option>${custs.map((c) => `<option value="${esc(c.id)}">${esc(c.name || 'Customer')} · ${phoneFmt(c.phone)}</option>`).join('')}</select></div>
        <div class="field"><label>Title</label><input class="input" id="msg_title" maxlength="120" placeholder="e.g. Diwali offer"></div>
        <div class="field"><label>Message</label><textarea class="input" id="msg_body" rows="4" maxlength="1000" placeholder="This appears in the customer's app under Notifications."></textarea></div>
        <div><button class="btn primary" id="msg-send" onclick="msgSend()">Send message</button></div>
      </div></div>
    <div class="card"><div class="card-h"><h3>Updates for your shop</h3>${m.unread ? `<span class="badge amber">${m.unread} new</span>` : '<span class="badge plain">All read</span>'}</div>
      <div style="padding:8px 20px 16px">${m.updates.length ? m.updates.map((u) => `<div style="padding:12px 0;border-bottom:1px solid var(--line2)" data-update="${esc(u.id)}">
          <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start"><b>${u.read ? '' : '<span class="badge amber" style="margin-right:6px">New</span>'}${esc(u.title)}</b><span class="sub" style="white-space:nowrap">${dt(u.created_at)}</span></div>
          <div class="sub" style="margin-top:4px;white-space:pre-wrap;color:var(--ink2)">${esc(u.message)}</div>
          ${u.read ? '' : `<button class="btn sm" style="margin-top:8px" onclick="msgRead('${esc(u.id)}')">Mark as read</button>`}</div>`).join('') : '<div class="empty"><b>No updates yet</b>Announcements for your shop will appear here.</div>'}</div></div>
  </div>
  <div class="card section"><div class="card-h"><h3>Sent to customers</h3><span class="badge plain">${m.sent.length}</span></div><div class="table-wrap"><table><thead><tr><th>When</th><th>Sent to</th><th>Message</th><th class="r">Customers</th></tr></thead><tbody>
    ${m.sent.length ? m.sent.map((x) => `<tr><td style="white-space:nowrap">${dt(x.created_at)}</td><td>${esc(x.target || 'All customers')}</td><td><b>${esc(x.title)}</b><div class="sub" style="white-space:pre-wrap">${esc(x.message)}</div></td><td class="r num">${x.recipients}</td></tr>`).join('') : emptyRow(4, 'Nothing sent yet')}</tbody></table></div></div>`;
}
async function msgSend() {
  const title = $('#msg_title').value.trim(), message = $('#msg_body').value.trim(), to = $('#msg_to').value;
  if (title.length < 3 || message.length < 3) return toast('Write a title and a message', true);
  if (!to && !confirm('Send this message to ALL your customers?')) return;
  const b = $('#msg-send'); b.disabled = true;
  try { const r = await api('/jeweller/v3/messages', { method: 'POST', body: { title, message, customer_id: to } }); toast(`Sent to ${r.recipients} customer${r.recipients === 1 ? '' : 's'}`); loadMsgs(); }
  catch (e) { toast(e.message, true); b.disabled = false; }
}
async function msgRead(id) { try { await api(`/jeweller/v3/updates/${id}/read`, { method: 'POST' }); loadMsgs(); } catch (e) { toast(e.message, true); } }

/* ── Invoices & E-mail (shop): invoice details in the shop's name + the shop's own mailbox ── */
async function loadInvoicing() { try { S.inv = await api('/jeweller/v3/invoicing'); } catch (e) { toast(e.message, true); } if (S.tab === 'invoicing') render(); }
function vInvoicing() {
  const head = `<div class="page-head"><div><h2>Invoices & E-mail</h2><p>Invoices carry your business name and GSTIN, and are e-mailed to customers from your own e-mail address.</p></div></div>`;
  const v = S.inv; if (!v) return head + loading;
  const d = v.details, m = v.email, p = v.presets[m.preset] || v.presets.gmail, custom = m.preset === 'custom';
  const inp = (id, val, ph = '', extra = '') => `<input class="input" id="${id}" value="${esc(val ?? '')}" placeholder="${esc(ph)}" ${extra}>`;
  const sw = (id, on) => `<label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span></span></label>`;
  return head + `<div class="card pad section"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <h3 class="card-t" style="margin:0">1. Invoice details ${d.gstin ? '<span class="badge green">GSTIN added</span>' : '<span class="badge amber">GSTIN missing</span>'}</h3>
      <button class="btn sm primary" id="iv-save" onclick="invSave()">Save invoice details</button></div>
    <div class="grid g3" style="margin-top:12px">
      <div class="field"><label>Legal business name</label>${inp('iv_legal', d.legal_name, 'As on your GST certificate', 'maxlength="200"')}</div>
      <div class="field"><label>GSTIN * <span class="sub">(mandatory)</span></label>${inp('iv_gstin', d.gstin, '27ABCDE1234F1Z5', 'maxlength="15" style="text-transform:uppercase"')}</div>
      <div class="field"><label>PAN</label>${inp('iv_pan', d.pan, 'ABCDE1234F', 'maxlength="10" style="text-transform:uppercase"')}</div>
      <div class="field" style="grid-column:span 2"><label>Address on invoice</label>${inp('iv_addr', d.address, 'Shop no., street, city, state, pincode', 'maxlength="400"')}</div>
      <div class="field"><label>State <span class="sub">(taken from GSTIN when added)</span></label>${inp('iv_state', d.state, 'e.g. Maharashtra', 'maxlength="60"')}</div>
      <div class="field"><label>Contact number on invoice</label>${inp('iv_phone', d.phone, '10-digit number', 'maxlength="10" data-fmt="phone"')}</div>
      <div class="field"><label>E-mail on invoice</label>${inp('iv_mail', d.email, 'accounts@yourshop.com', 'type="email" maxlength="200"')}</div>
      <div class="field"><label>Invoice number prefix</label>${inp('iv_prefix', d.prefix, '2-4 letters, e.g. MVZ', 'maxlength="4" style="text-transform:uppercase"')}
        <div class="hint">${v.next_number ? `Next invoice: <b>${esc(v.next_number)}</b>` : 'Add a prefix to number invoices in your own series (PREFIX/year/00001).'}</div></div>
      <div class="field"><label>HSN code — gold</label>${inp('iv_hsn_g', d.hsn_gold, '7108', 'maxlength="8"')}</div>
      <div class="field"><label>HSN code — silver</label>${inp('iv_hsn_s', d.hsn_silver, '7106', 'maxlength="8"')}</div>
      <div class="field"><label>Signature line</label>${inp('iv_sign', d.signatory, 'Authorised Signatory', 'maxlength="80"')}</div>
      <div class="field" style="grid-column:1/-1"><label>Terms printed at the bottom <span class="sub">(optional)</span></label><textarea class="input" id="iv_terms" rows="2" maxlength="600" placeholder="e.g. Gold is held in your digital vault and can be redeemed at our store.">${esc(d.terms)}</textarea></div>
    </div></div>
  <div class="card pad section"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <h3 class="card-t" style="margin:0">2. Your e-mail ${m.connected ? (m.verified_at ? '<span class="badge green">Connected & tested</span>' : '<span class="badge amber">Saved — send a test</span>') : '<span class="badge red">Not connected</span>'}</h3>
      <button class="btn sm primary" id="em-save" onclick="mailSave()">Save e-mail settings</button></div>
    <div class="grid g3" style="margin-top:12px">
      <div class="field"><label>E-mail provider</label><select class="select" id="em_preset" onchange="mailPreset(this.value)">${Object.entries(v.presets).map(([k, x]) => `<option value="${k}" ${k === m.preset ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>
      <div class="field"><label>Your e-mail address</label>${inp('em_user', m.username, 'billing@yourshop.com', 'type="email" maxlength="200" autocomplete="off"')}</div>
      <div class="field"><label>App password ${m.password_saved ? '<span class="sub">(saved — leave empty to keep)</span>' : ''}</label><input class="input" id="em_pass" type="password" autocomplete="new-password" placeholder="Paste the app password"></div>
      ${custom ? `<div class="field"><label>Mail server (SMTP)</label>${inp('em_host', m.host, 'smtp.yourprovider.com', 'maxlength="253"')}</div>
      <div class="field"><label>Port</label><select class="select" id="em_port"><option value="587" ${m.port !== 465 ? 'selected' : ''}>587 (STARTTLS)</option><option value="465" ${m.port === 465 ? 'selected' : ''}>465 (SSL)</option></select></div><div></div>` : ''}
      <div class="field"><label>Sender name customers see</label>${inp('em_from', m.from_name, 'Your shop name', 'maxlength="120"')}</div>
      <div class="field"><label>Replies go to <span class="sub">(optional)</span></label>${inp('em_reply', m.reply_to, 'care@yourshop.com', 'type="email" maxlength="200"')}</div>
    </div>
    <div class="sub" style="margin-top:10px;padding:10px 12px;border:1px solid var(--line2);border-radius:9px"><b>How to get the app password:</b> ${esc(p.help)}</div>
    <div class="ctl-row" style="margin-top:12px"><div><b>E-mail is on</b><div class="sub">Turn off to stop all e-mails from this panel</div></div>${sw('em_on', m.enabled)}</div>
    <div class="ctl-row"><div><b>E-mail the invoice automatically after every purchase</b><div class="sub">Sent to the customer's e-mail address with the PDF attached. Customers without an e-mail address can still open the invoice in the app.</div></div>${sw('em_auto', m.auto_invoice)}</div>
    <div class="ctl-row"><div><b>Send a test e-mail</b><div class="sub">Save first, then send a test to yourself to confirm it works.</div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end"><input class="input" id="em_test" type="email" placeholder="you@yourshop.com" value="${esc(m.username)}" style="max-width:240px"><button class="btn" id="em-test" onclick="mailTest()" ${m.connected ? '' : 'disabled'}>Send test</button></div></div>
  </div>`;
}
const ivVal = (id) => ($('#' + id)?.value || '').trim();
async function invSave() {
  const body = { legal_name: ivVal('iv_legal'), address: ivVal('iv_addr'), gstin: ivVal('iv_gstin').toUpperCase(), pan: ivVal('iv_pan').toUpperCase(), state: ivVal('iv_state'),
    phone: ivVal('iv_phone'), email: ivVal('iv_mail'), prefix: ivVal('iv_prefix').toUpperCase(), hsn_gold: ivVal('iv_hsn_g'), hsn_silver: ivVal('iv_hsn_s'), terms: ivVal('iv_terms'), signatory: ivVal('iv_sign') };
  const b = $('#iv-save'); b.disabled = true;
  try { S.inv = await api('/jeweller/v3/invoicing/details', { method: 'PUT', body }); if (S.me) S.me.gstin = (S.inv.details || {}).gstin || body.gstin; toast('Invoice details saved'); render(); } catch (e) { toast(e.message, true); b.disabled = false; }
}
function mailBody() {
  return { preset: ivVal('em_preset'), host: ivVal('em_host'), port: Number(ivVal('em_port') || 587), security: ivVal('em_port') === '465' ? 'ssl' : 'starttls',
    username: ivVal('em_user'), password: $('#em_pass')?.value || '', from_name: ivVal('em_from'), reply_to: ivVal('em_reply'), enabled: !!$('#em_on')?.checked, auto_invoice: !!$('#em_auto')?.checked };
}
function mailPreset(k) { const b = mailBody(); Object.assign(S.inv.email, { preset: k, username: b.username, from_name: b.from_name, reply_to: b.reply_to, enabled: b.enabled, auto_invoice: b.auto_invoice }); render(); }
async function mailSave() {
  const b = $('#em-save'); b.disabled = true;
  try { S.inv.email = await api('/jeweller/v3/invoicing/email', { method: 'PUT', body: mailBody() }); toast('E-mail settings saved. Now send a test.'); render(); } catch (e) { toast(e.message, true); b.disabled = false; }
}
async function mailTest() {
  const to = ivVal('em_test'); if (!isEmail(to)) return toast('Enter the e-mail address to send the test to', true);
  const b = $('#em-test'); b.disabled = true; b.textContent = 'Sending…';
  try { const r = await api('/jeweller/v3/invoicing/email/test', { method: 'POST', body: { to } }); S.inv.email = r.email; toast(r.message); render(); } catch (e) { toast(e.message, true); b.disabled = false; b.textContent = 'Send test'; }
}
/* invoice actions inside the bill pop-up */
function billInvoiceBar(id, b) {
  const iv = b.invoice; if (!iv || !iv.available) return '';
  const e = iv.email;
  const state = !e ? (iv.mail_ready ? 'Not e-mailed yet' : 'E-mail is not connected (Invoices & E-mail)') : e.status === 'sent' ? `E-mailed to ${esc(e.to)} · ${dt(e.at)}` : `Not e-mailed: ${esc(e.error || e.status)}`;
  return `<div class="bill-sec" data-testid="bill-invoice"><h4>Invoice</h4><div class="sub" id="bill-mail-state" style="margin-bottom:8px">${state}</div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn sm" href="${esc(iv.url)}" target="_blank" rel="noopener">${icon('invoice')} Open PDF invoice</a>
    <button class="btn sm" onclick="jDownload('/jeweller/v3/orders/${esc(id)}/invoice.pdf','Invoice.pdf',this)">⬇ Download PDF</button>
    <button class="btn sm" onclick="billEmail('${esc(id)}','${esc(b.customer.email || '')}')" ${iv.mail_ready ? '' : 'disabled title="Connect your e-mail in Invoices & E-mail first"'}>E-mail to customer</button></div></div>`;
}

/* ── Invoice downloads (shop): one order, one customer, or a whole month — ZIP of PDFs / GST register PDF / Excel / CSV ── */
async function jDownload(path, fallback, btn) {
  const tok = tokGet('jeweller_token') || '';
  if (!tok) { if (typeof logout === 'function') logout(); return toast('Session expired — please sign in again', true); }
  const old = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = 'Preparing…'; }
  try {
    const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + tok } });
    if (!r.ok) {
      if (r.status === 401) throw new Error(endSession('jeweller_token', r));
      const d = await r.json().catch(() => ({}));
      throw new Error(d.detail || 'Download failed');
    }
    const blob = await r.blob();
    const cd = r.headers.get('Content-Disposition') || '';
    const fn = (cd.match(/filename="([^"]+)"/) || [])[1] || fallback;
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = u; a.download = fn; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
    toast('Downloaded ' + fn);
  } catch (e) { toast(e.message, true); } finally { if (btn) { btn.disabled = false; btn.innerHTML = old; } }
}
function invExportPath(fmt, opts) {
  const q = new URLSearchParams({ format: fmt });
  Object.entries(opts || {}).forEach(([k, v]) => { if (v) q.set(k, v); });
  return '/jeweller/v3/invoices/export?' + q.toString();
}
function invDl(fmt, btn) {
  const x = S.invx || {};
  jDownload(invExportPath(fmt, { month: x.month || '', search: (x.search || '').trim() }), 'invoices.' + fmt, btn);
}
function invoiceExportCard() {
  const m = (S.invMonths && S.invMonths.months) || [];
  const x = S.invx || { month: '', search: '' };
  const opts = `<option value="" ${!x.month ? 'selected' : ''}>All months · ${(S.invMonths && S.invMonths.count) || 0} invoices</option>` +
    m.map((r) => `<option value="${esc(r.month)}" ${x.month === r.month ? 'selected' : ''}>${esc(r.label)} · ${r.count} invoices · ${inr0(r.total)}</option>`).join('');
  return `<div class="card section pad" data-testid="invoice-export">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div><h3 style="font-size:15px;margin:0">🧾 GST invoices — bulk download</h3>
        <div class="sub" style="margin-top:2px">Every completed purchase has a GST invoice (the customer can also download it in the app). Pick a month, and optionally one customer.</div></div>
    </div>
    <div class="toolbar" style="margin-top:12px">
      <select class="select" id="inv-month" onchange="S.invx.month=this.value" data-testid="inv-month">${opts}</select>
      <input class="input" id="inv-cust" placeholder="Customer name or phone (optional)" value="${esc(x.search || '')}" oninput="S.invx.search=this.value" style="width:250px">
      <button class="btn sm primary" onclick="invDl('zip',this)" data-testid="inv-zip">📦 All invoice PDFs (ZIP)</button>
      <button class="btn sm" onclick="invDl('pdf',this)" data-testid="inv-pdf">🧾 GST register PDF</button>
      <button class="btn sm" onclick="invDl('xlsx',this)" data-testid="inv-xlsx">📊 Excel</button>
      <button class="btn sm" onclick="invDl('csv',this)" data-testid="inv-csv">CSV</button>
    </div>
    <div class="sub" style="margin-top:8px">ZIP: one folder per customer with each invoice PDF + the register in Excel & CSV. Excel: all invoices with CGST / SGST / IGST, plus a customer-wise sheet.</div>
  </div>`;
}
function customerInvoiceCard(c) {
  const p = (fmt) => invExportPath(fmt, { customer_id: c.id });
  return `<div class="card pad" data-testid="customer-invoices"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
    <div><b>GST invoices</b><div class="sub">All purchase invoices of ${esc(c.name)}</div></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      <button class="btn sm primary" onclick="jDownload('${p('zip')}','invoices.zip',this)">📦 All PDFs (ZIP)</button>
      <button class="btn sm" onclick="jDownload('${p('pdf')}','statement.pdf',this)">🧾 Statement PDF</button>
      <button class="btn sm" onclick="jDownload('${p('xlsx')}','invoices.xlsx',this)">📊 Excel</button>
      <button class="btn sm" onclick="jDownload('${p('csv')}','invoices.csv',this)">CSV</button>
    </div></div></div>`;
}
async function billEmail(id, current) {
  const to = prompt('Send the invoice to this e-mail address:', current || ''); if (to === null) return;
  if (!isEmail(to)) return toast('Enter a valid e-mail address', true);
  try { const r = await api(`/jeweller/v3/orders/${id}/invoice/email`, { method: 'POST', body: { to: to.trim() } }); toast(r.message); const el = $('#bill-mail-state'); if (el) el.textContent = `E-mailed to ${r.invoice_email.to} · ${dt(r.invoice_email.at)}`; } catch (e) { toast(e.message, true); }
}

/* ── Push Notifications (shop): Android through the shop's own Firebase project, iPhone through the shop's own Apple key ── */
async function loadPush() { try { S.push = await api('/jeweller/v3/push'); } catch (e) { toast(e.message, true); } if (S.tab === 'push') render(); }
function vPush() {
  const head = `<div class="page-head"><div><h2>Push Notifications</h2><p>Messages and alerts pop up on your customers' phones under your app's name. Android phones use your own Firebase project; iPhones use your own Apple key (set up further down this page).</p></div></div>`;
  const p = S.push; if (!p) return head + loading;
  const step = (n, t, body) => `<div class="card pad section"><div style="display:flex;gap:12px;align-items:flex-start"><div style="min-width:28px;height:28px;border-radius:14px;background:var(--ink,#111);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700">${n}</div><div style="flex:1;min-width:0"><h3 style="margin:2px 0 8px">${t}</h3>${body}</div></div></div>`;
  const pkg = `<code style="user-select:all">${esc(p.package_name)}</code> <button class="btn sm" onclick="copyText('${esc(p.package_name)}')">${icon('copy')} Copy</button>`;
  const status = p.connected
    ? `<div class="card pad section" data-testid="push-status"><div style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap">
        <div><h3 class="card-t" style="margin:0">${p.enabled ? '<span class="badge green">Connected</span>' : '<span class="badge amber">Connected · switched off</span>'} Firebase project <code>${esc(p.project_id)}</code></h3>
          <div class="sub" style="margin-top:6px">${p.devices} Android phone${p.devices === 1 ? '' : 's'} ready to receive notifications${p.devices ? '' : ' — phones appear here after customers install an app version built after connecting'}</div>
          ${p.last_error ? `<div class="sub" style="margin-top:6px;color:#B91C1C">Last problem: ${esc(p.last_error)}</div>` : ''}</div>
        <div style="display:flex;gap:8px"><button class="btn sm" onclick="pushToggle(${p.enabled ? 'false' : 'true'})">${p.enabled ? 'Switch off' : 'Switch on'}</button><button class="btn sm danger" onclick="pushDisconnect()">Disconnect</button></div></div></div>`
    : `<div class="card pad section" data-testid="push-status"><h3 class="card-t" style="margin:0"><span class="badge red">Android not connected</span> Android customers see messages only when they open the app</h3>
        <div class="sub" style="margin-top:6px">Connect your own free Firebase project below (about 10 minutes, one time) to send notifications to their phones.</div></div>`;
  return head + status
    + step(1, 'Create your Firebase project', `<p class="sub" style="margin-top:0">Sign in with your shop's Google account and create a project (it is free). Google Analytics is not needed.</p><a class="btn primary" href="https://console.firebase.google.com/" target="_blank" rel="noopener">Open Firebase Console ↗</a>`)
    + step(2, 'Add your Android app and download google-services.json', `<p class="sub" style="margin-top:0">In the project click <b>Add app → Android</b> and enter this package name exactly: ${pkg}</p><p class="sub">Then download <b>google-services.json</b>. You can skip the remaining steps Firebase shows.</p>`)
    + step(3, 'Download the private key', `<p class="sub" style="margin-top:0">In Firebase open <b>Project settings → Service accounts</b> and click <b>Generate new private key</b>. A .json file is downloaded. Keep it private: it lets anyone send notifications to your customers.</p>`)
    + step(4, 'Upload both files', `<div class="grid g2">
        <div class="field"><label>google-services.json ${p.has_google_services ? '<span class="sub">(saved — choose a file only to replace it)</span>' : ''}</label><input class="input" type="file" id="push_gs" accept=".json,application/json" style="padding-top:8px"></div>
        <div class="field"><label>Private key file ${p.connected ? '<span class="sub">(saved — choose a file only to replace it)</span>' : ''}</label><input class="input" type="file" id="push_sa" accept=".json,application/json" style="padding-top:8px"></div></div>
      <button class="btn primary" id="push-save" style="margin-top:12px" onclick="pushSave()">${p.connected ? 'Save changes' : 'Connect Firebase'}</button>
      <div class="sub" style="margin-top:8px">We check the key with Google before saving it.</div>`)
    + step(5, 'Get a new app build', `<p class="sub" style="margin-top:0">Notifications work in app versions built <b>after</b> you connect. Ask the platform team for a new build of your app and publish it. Customers who update the app and allow notifications will then receive them.</p>`)
    + step(6, 'Send a test', `<div style="display:flex;gap:8px;flex-wrap:wrap"><input class="input" id="push_test" placeholder="10-digit mobile number logged in on the phone" maxlength="10" data-fmt="phone" style="max-width:320px"><button class="btn" onclick="pushTest()" ${(p.connected && p.enabled) || (p.ios && p.ios.connected && p.ios.enabled) ? '' : 'disabled'}>Send test notification</button></div>
      <div class="sub" style="margin-top:6px">Use a number that is logged in to the new app version on a phone with notifications allowed. The test goes to that customer's Android phones and iPhones.</div>`)
    + vPushIos(p, step);
}
/* iPhone: the shop's own APNs Auth Key (.p8). No Firebase is needed for iPhones. */
function vPushIos(p, step) {
  const i = p.ios || {};
  const bid = `<code style="user-select:all">${esc(i.bundle_id || p.package_name)}</code>`;
  const status = i.connected
    ? `<div class="card pad section" data-testid="push-ios-status"><div style="display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap">
        <div><h3 class="card-t" style="margin:0">${i.enabled ? '<span class="badge green">iPhone connected</span>' : '<span class="badge amber">iPhone connected · switched off</span>'} Apple key <code>${esc(i.key_id)}</code> · team <code>${esc(i.team_id)}</code></h3>
          <div class="sub" style="margin-top:6px">${i.devices} iPhone${i.devices === 1 ? '' : 's'} ready to receive notifications${i.devices ? '' : ' — iPhones appear here after customers install an iOS app version built after connecting'}</div>
          ${i.last_error ? `<div class="sub" style="margin-top:6px;color:#B91C1C">Last problem: ${esc(i.last_error)}</div>` : ''}</div>
        <div style="display:flex;gap:8px"><button class="btn sm" onclick="pushIosToggle(${i.enabled ? 'false' : 'true'})">${i.enabled ? 'Switch off' : 'Switch on'}</button><button class="btn sm danger" onclick="pushIosDisconnect()">Disconnect</button></div></div></div>`
    : `<div class="card pad section" data-testid="push-ios-status"><h3 class="card-t" style="margin:0"><span class="badge red">iPhone not connected</span> iPhone customers see messages only when they open the app</h3>
        <div class="sub" style="margin-top:6px">Needed only if you publish an iPhone app. Connect your Apple key below (about 5 minutes, one time). Firebase is not used for iPhones.</div></div>`;
  return `<div class="page-head" style="margin-top:28px"><div><h2>iPhone notifications</h2><p>Sent straight to Apple with your own Apple Developer account's key, for the app <b>${esc(i.bundle_id || p.package_name)}</b>.</p></div></div>` + status
    + step('A', 'Create an APNs key in your Apple Developer account', `<ol class="sub" style="margin:0;padding-left:18px;line-height:1.8"><li>Open <b>developer.apple.com → Account → Certificates, Identifiers &amp; Profiles → Keys</b> and click <b>+</b></li><li>Give it a name, tick <b>Apple Push Notifications service (APNs)</b> and continue (if Apple asks: environment <b>Sandbox &amp; Production</b>, key restriction <b>Team Scoped</b>)</li><li>Click <b>Register</b>, then <b>Download</b>. You get a file named <code>AuthKey_XXXXXXXXXX.p8</code>. Apple lets you download it <b>only once</b>, so keep it safe and private</li><li>Note the <b>Key ID</b> shown on that page (10 characters)</li></ol>
        <a class="btn primary" style="margin-top:10px" href="https://developer.apple.com/account/resources/authkeys/list" target="_blank" rel="noopener">Open Apple Developer Keys ↗</a>
        <div class="sub" style="margin-top:8px">One key works for every app in your Apple Developer account. Your app's Bundle ID is ${bid}.</div>`)
    + step('B', 'Find your Team ID', `<p class="sub" style="margin:0">In <b>developer.apple.com → Account → Membership details</b> copy the <b>Team ID</b> (10 characters).</p>`)
    + step('C', 'Upload the key', `<div class="grid g2">
        <div class="field"><label>APNs key file (.p8) ${i.connected ? '<span class="sub">(saved — choose a file only to replace it)</span>' : ''}</label><input class="input" type="file" id="push_p8" accept=".p8,.txt,text/plain,application/x-pem-file" style="padding-top:8px"></div>
        <div class="field"><label>Key ID</label><input class="input" id="push_kid" maxlength="10" placeholder="ABC123DEFG" value="${esc(i.key_id || '')}" autocomplete="off" style="text-transform:uppercase"></div>
        <div class="field"><label>Team ID</label><input class="input" id="push_tid" maxlength="10" placeholder="1A2B3C4D5E" value="${esc(i.team_id || '')}" autocomplete="off" style="text-transform:uppercase"></div></div>
      <button class="btn primary" id="push-ios-save" style="margin-top:12px" onclick="pushIosSave()">${i.connected ? 'Replace key' : 'Connect Apple key'}</button>
      <div class="sub" style="margin-top:8px">We check the key with Apple before saving it. It is stored encrypted.</div>`)
    + step('D', 'Get a new iPhone app build', `<p class="sub" style="margin-top:0">iPhone notifications work in iOS app versions built <b>after</b> you connect. Ask the platform team for a new iOS build and publish it (TestFlight or App Store). Customers who update and tap <b>Allow</b> will then receive notifications. Use <b>Send a test</b> above to try it.</p>`);
}
async function pushIosSave() {
  const p8 = await readFileText('push_p8');
  const key_id = ($('#push_kid').value || '').trim().toUpperCase(), team_id = ($('#push_tid').value || '').trim().toUpperCase();
  if (!p8) return toast('Choose the .p8 key file first', true);
  if (!/^[A-Z0-9]{10}$/.test(key_id) || !/^[A-Z0-9]{10}$/.test(team_id)) return toast('Key ID and Team ID are 10 letters / digits each', true);
  const b = $('#push-ios-save'); b.disabled = true; b.textContent = 'Checking with Apple…';
  try { S.push = await api('/jeweller/v3/push/ios', { method: 'PUT', body: { p8, key_id, team_id, enabled: true } }); toast('Apple key connected'); render(); }
  catch (e) { toast(e.message, true); b.disabled = false; b.textContent = S.push?.ios?.connected ? 'Replace key' : 'Connect Apple key'; }
}
async function pushIosToggle(on) { try { S.push = await api('/jeweller/v3/push/ios', { method: 'PUT', body: { enabled: on } }); toast(on ? 'iPhone push switched on' : 'iPhone push switched off'); render(); } catch (e) { toast(e.message, true); } }
async function pushIosDisconnect() {
  if (!confirm('Disconnect the Apple key? iPhone customers will stop getting notifications.')) return;
  try { S.push = await api('/jeweller/v3/push/ios/disconnect', { method: 'POST' }); toast('Apple key disconnected'); render(); } catch (e) { toast(e.message, true); }
}
const readFileText = (id) => new Promise((res) => { const f = $('#' + id)?.files?.[0]; if (!f) return res(''); const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = () => res(''); r.readAsText(f); });
async function pushSave() {
  const [gs, sa] = await Promise.all([readFileText('push_gs'), readFileText('push_sa')]);
  if (!S.push.connected && (!gs || !sa)) return toast('Choose both files first', true);
  if (S.push.connected && !gs && !sa) return toast('Choose a file to replace', true);
  const b = $('#push-save'); b.disabled = true; b.textContent = 'Checking with Google…';
  try { S.push = await api('/jeweller/v3/push', { method: 'PUT', body: { google_services_json: gs, service_account_json: sa, enabled: true } }); toast('Firebase connected'); render(); }
  catch (e) { toast(e.message, true); b.disabled = false; b.textContent = S.push.connected ? 'Save changes' : 'Connect Firebase'; }
}
async function pushToggle(on) { try { S.push = await api('/jeweller/v3/push', { method: 'PUT', body: { enabled: on } }); toast(on ? 'Push switched on' : 'Push switched off'); render(); } catch (e) { toast(e.message, true); } }
async function pushDisconnect() {
  if (!confirm('Disconnect Firebase? Customers will stop getting notifications on their phones.')) return;
  try { S.push = await api('/jeweller/v3/push/disconnect', { method: 'POST' }); toast('Firebase disconnected'); render(); } catch (e) { toast(e.message, true); }
}
async function pushTest() {
  const phone = ($('#push_test').value || '').trim(); if (!isPhone10(phone)) return toast('Enter the 10-digit mobile number', true);
  try { const r = await api('/jeweller/v3/push/test', { method: 'POST', body: { phone } }); toast(r.message); loadPush(); } catch (e) { toast(e.message, true); }
}

/* Change password (Master and Shop panels) */
function changePassword(path) {
  openModal(`<div class="modal-h"><div><h3>Change password</h3><p>At least 10 characters, with letters and numbers</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b"><div class="field"><label>Current password</label><input class="input" type="password" id="pw_cur" autocomplete="current-password"></div>
    <div class="field"><label>New password</label><input class="input" type="password" id="pw_new" autocomplete="new-password" minlength="10"></div>
    <div class="field"><label>New password again</label><input class="input" type="password" id="pw_new2" autocomplete="new-password"></div></div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="pw_save" onclick="savePassword('${path}')">Change password</button></div>`);
}
async function savePassword(path) {
  const cur = $('#pw_cur').value, nw = $('#pw_new').value;
  if (nw !== $('#pw_new2').value) return toast('The two new passwords do not match', true);
  if (nw.length < 10) return toast('Use at least 10 characters', true);
  const b = $('#pw_save'); b.disabled = true;
  try { const r = await api(path, { method: 'POST', body: { current: cur, new: nw } }); if (r && r.access_token) tokSet(path.startsWith('/master') ? 'master_token' : 'jeweller_token', r.access_token); closeModal(); toast('Password changed. Other devices are signed out.'); } catch (e) { toast(e.message, true); b.disabled = false; }
}

// ─── Redeem pass: the customer shows a one-time QR / code from the app; scan or type it, check, hand over ───
// Nothing leaves the customer's vault until "Hand over" is pressed here; the pass works once.
const rpS = () => (S.rp = S.rp || { code: '', found: null, done: null, busy: false, list: null, loading: false });
const rpCanScan = () => 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
function rpCard() {
  const r = rpS();
  if (!r.list && !r.loading) rpLoad();
  let body;
  if (r.done) {
    const p = r.done;
    body = `<div style="padding:20px"><div class="note" style="background:var(--greenbg);border-color:#ABEFC6;color:var(--green)" data-testid="rp-done"><span><b>Handed over.</b> ${g4(p.grams)} ${esc(p.metal)} was deducted from ${esc(p.customer.name)}'s vault. The customer has been notified.</span></div>
      <div class="kv" style="margin-top:12px"><span>Item</span><b>${esc(p.item)}</b></div><div class="kv"><span>Invoice</span><b class="num">${esc(p.invoice_no || '—')}</b></div>
      <div class="kv"><span>Pass</span><b class="num">${esc(p.ref)}</b></div><div class="kv"><span>${p.metal === 'silver' ? 'Silver' : 'Gold'} left in vault</span><b class="num">${g4(p.balance)}</b></div>
      ${p.making_charges ? `<div class="kv"><span>Making charges to collect</span><b class="num">${inr(p.making_charges)}</b></div>` : ''}
      <button class="btn primary" style="width:100%;margin-top:16px;height:44px" onclick="rpReset()">Next customer</button></div>`;
  } else if (r.found) {
    const p = r.found, c = p.customer, mins = Math.max(1, Math.ceil(p.code_seconds_left / 60));
    body = `<div style="padding:20px" data-testid="rp-found"><div style="display:flex;gap:14px;align-items:center">
        ${c.photo_url ? `<img src="${esc(c.photo_url)}" alt="" style="width:56px;height:56px;border-radius:50%;object-fit:cover;border:1px solid var(--line)">` : `<div class="avatar" style="width:56px;height:56px;font-size:18px">${esc(initials(c.name))}</div>`}
        <div class="grow"><div style="font-weight:700;font-size:16px">${esc(c.name)}</div><div style="font-size:12px;color:var(--mute)">${phoneFmt(c.phone)} · ${esc(c.wallet_id)} · KYC ${esc(c.kyc_status)}</div></div>
        <span class="badge amber">Code valid ~${mins} min</span></div>
      <div class="kv" style="margin-top:14px"><span>Customer wants</span><b>${esc(p.item)}</b></div>
      <div class="kv"><span>${p.metal === 'silver' ? 'Silver' : 'Gold'} to deduct</span><b class="num" style="font-size:20px">${g4(p.grams)}</b></div>
      <div class="kv"><span>In vault now</span><b class="num">${g4(p.balance)}</b></div><div class="kv"><span>In vault after</span><b class="num">${g4(p.balance_after)}</b></div>
      ${p.making_charges ? `<div class="kv"><span>Making charges to collect</span><b class="num">${inr(p.making_charges)}</b></div>` : ''}
      <div class="kv"><span>Pass</span><b class="num">${esc(p.ref)}</b></div>
      ${p.enough ? `<div class="note gray" style="margin-top:12px"><span>Check that the person at the counter is this customer (photo / ID). Press the button only when you hand over the item: the vault is debited immediately and this cannot be undone here.</span></div>`
        : `<div class="note" style="margin-top:12px;background:var(--redbg);border-color:#FECDCA;color:var(--red)"><span>The customer no longer has enough ${esc(p.metal)} in the vault for this pass. Do not hand over.</span></div>`}
      <div style="display:flex;gap:10px;margin-top:16px"><button class="btn" style="flex:1;height:44px" onclick="rpReset()">Cancel</button>
        <button class="btn gold" style="flex:2;height:44px" id="rp_ok" ${p.enough && !r.busy ? '' : 'disabled'} onclick="rpConfirm()">Hand over &amp; deduct ${g4(p.grams)}</button></div></div>`;
  } else {
    body = `<div style="padding:20px"><div class="field"><label>Scan the customer's QR or type the 10-character code</label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><input class="input" style="flex:1;min-width:180px;font-size:18px;letter-spacing:2px;text-transform:uppercase" id="rp_code" maxlength="40" autocomplete="off" spellcheck="false"
          placeholder="ABCDE-23456" value="${esc(r.code)}" oninput="S.rp.code=this.value" onkeydown="if(event.key==='Enter')rpCheck()" data-testid="rp-code">
          <button class="btn primary" id="rp_check" ${r.busy ? 'disabled' : ''} onclick="rpCheck()">Check code</button>
          ${rpCanScan() ? `<button class="btn" onclick="rpScan()">Scan with camera</button>` : ''}</div></div>
      <div class="note gray" style="margin-top:12px"><span>In the app the customer chooses what to redeem and enters their MPIN. The app then shows a QR and a code that work once and change every 10 minutes. A USB / Bluetooth QR scanner can scan straight into the box above. Nothing is deducted until you press Hand over.</span></div></div>`;
  }
  const L = r.list, row = (x, done) => `<div class="item"><div class="avatar">${esc(initials(x.name))}</div><div class="grow"><div class="t">${esc(x.item)} · ${g4(x.grams)}</div>
    <div class="s">${esc(x.name)} · ${esc(x.wallet_id)} · ${esc(x.ref)} · ${dt(done ? x.used_at : x.created_at)}${done && x.used_by ? ' · by ' + esc(x.used_by) : ''}</div></div><span class="badge ${done ? 'green' : 'amber'}">${done ? 'Handed over' : 'Pass open'}</span></div>`;
  const lists = L && (L.open.length || L.done.length) ? `<div class="list" style="border-top:1px solid var(--line)">${L.open.map((x) => row(x, false)).join('')}${L.done.map((x) => row(x, true)).join('')}</div>` : '';
  return `<div class="card" style="margin-bottom:16px" data-testid="redeem-pass-card"><div class="card-h"><div><h3>Redeem with the customer's QR pass</h3><p>MPIN-protected, one-time code from the customer's app</p></div>
    ${L ? `<span class="badge amber">${L.open.length} open</span>` : ''}</div>${body}${lists}</div>`;
}
async function rpLoad() {
  S.rp.loading = true;
  try { S.rp.list = await api('/jeweller/v3/redeem-passes'); } catch { S.rp.list = S.rp.list || { open: [], done: [] }; }
  S.rp.loading = false;
  if (S.tab === 'redemptions' && document.activeElement?.id !== 'rp_code') render();
}
function rpReset() { S.rp.code = ''; S.rp.found = null; S.rp.done = null; S.rp.busy = false; render(); rpLoad(); setTimeout(() => $('#rp_code')?.focus(), 50); }
async function rpCheck() {
  const code = ($('#rp_code')?.value || S.rp.code || '').trim();
  if (code.replace(/[^a-z0-9]/gi, '').length < 10) return toast('Enter the full 10-character code', true);
  S.rp.code = code; S.rp.busy = true; const b = $('#rp_check'); if (b) b.disabled = true;
  try { S.rp.found = await api('/jeweller/v3/redeem-pass/lookup', { method: 'POST', body: { code } }); }
  catch (e) { toast(e.message, true); }
  S.rp.busy = false; render();
}
async function rpConfirm() {
  const p = S.rp.found; if (!p || S.rp.busy) return;
  S.rp.busy = true; const b = $('#rp_ok'); if (b) { b.disabled = true; b.textContent = 'Deducting…'; }
  try {
    const res = await api(`/jeweller/v3/redeem-pass/${p.id}/confirm`, { method: 'POST', body: { code: S.rp.code } });
    S.rp.done = res.pass; S.rp.found = null; S.rp.code = '';
    toast(res.already ? 'This pass was already handed over' : 'Handed over · vault debited');
    if (typeof loadDash === 'function') loadDash();
  } catch (e) { toast(e.message, true); }
  S.rp.busy = false; render(); rpLoad();
}
// Camera scanning where the browser can read QR codes itself (Chrome on Android / ChromeOS / macOS). Elsewhere: scanner or typing.
async function rpScan() {
  let stream, timer;
  const stop = () => { clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); $('#rp-scan')?.remove(); };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const m = document.createElement('div'); m.id = 'rp-scan'; m.className = 'overlay';
    m.innerHTML = `<div class="modal" style="max-width:420px"><div class="modal-h"><h3>Scan the customer's QR</h3><button class="btn ghost sm" id="rp-scan-x" aria-label="Close">✕</button></div>
      <div style="padding:0 20px 20px"><video id="rp-video" autoplay playsinline muted style="width:100%;border-radius:12px;background:#000"></video></div></div>`;
    document.body.appendChild(m);
    $('#rp-scan-x').onclick = stop;
    const v = $('#rp-video'); v.srcObject = stream;
    const det = new BarcodeDetector({ formats: ['qr_code'] });
    timer = setInterval(async () => {
      try {
        const hit = (await det.detect(v)).find((x) => x.rawValue);
        if (hit) { stop(); S.rp.code = hit.rawValue; render(); rpCheck(); }
      } catch {}
    }, 300);
  } catch (e) { stop(); toast('Could not open the camera. Type the code instead.', true); }
}
