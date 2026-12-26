const AUDIT_LABEL = {
  'commission.update': 'Commission changed', 'pricing.update': 'Pricing changed', 'product.making': 'Making % changed',
  'product.add': 'Product added', 'product.delete': 'Product removed', 'banner.add': 'Banner added', 'banner.delete': 'Banner removed',
  'faq.add': 'FAQ added', 'faq.delete': 'FAQ removed', 'kyc.approved': 'KYC approved', 'kyc.rejected': 'KYC rejected',
  'shop.onboard': 'Shop onboarded', 'shop.edit': 'Shop edited', 'shop.status': 'Shop status changed', 'shop.delete': 'Shop deleted',
  'shop.open_panel': 'Opened shop panel', 'shop.password_reset': 'Shop password reset', 'controls.update': 'Controls updated',
  'dip_alerts.update': 'Rate alerts updated', 'dip_alerts.send': 'Rate alert sent', 'mt5.config': 'Bullion cover settings',
  'rates.price_side': 'Rate source changed', 'policies.update': 'Policies updated', 'scheme.status': 'Scheme status changed',
};
/* Master console: extra tabs */
const shopSel = (val, on) => `<select class="select" onchange="${on}"><option value="">All shops</option>${(S.jewellers || []).map((j) => `<option value="${j.id}" ${val === j.id ? 'selected' : ''}>${esc(j.business_name)}</option>`).join('')}</select>`;
const ph = (t, p, right = '') => `<div class="page-head"><div><h2>${t}</h2><p>${p}</p></div>${right}</div>`;
const needJ = async () => { if (!S.jewellers) S.jewellers = await api('/master/jewellers'); };

/* pricing */
const loadPricing = () => safe(async () => { const [p, pr] = await Promise.all([api('/master/v3/pricing'), api('/master/v3/rate-premium').catch(() => null)]); S.pricing = p; S.premium = pr; S.price = {...S.pricing.price, feed: S.feed}; }, 'pricing');
function vPricing() {
  const head = ph('Pricing', 'Each shop\'s commission on top of the live rate. Changes reach that shop\'s app instantly.');
  const p = S.pricing; if (!p) return head + loading;
  return head + premiumCard() + `<div class="grid g2" style="margin-bottom:16px">
    <div class="card rate-card"><div class="coin"></div><div><div class="label"><span class="dot ${p.price.live ? 'live' : ''}"></span> Live gold</div><div class="value num" id="pr_live_gold">${rv(p.price, p.price.base_rate)} <small>/g</small></div></div></div>
    <div class="card rate-card"><div class="coin silver"></div><div><div class="label"><span class="dot ${p.price.live ? 'live' : ''}"></span> Live silver</div><div class="value num" id="pr_live_silver">${rv(p.price, p.price.silver.base_rate)} <small>/g</small></div></div></div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Shop</th><th>24K margin / g</th><th>22K margin / g</th><th>18K margin / g</th><th>Silver margin / g</th><th class="r">Customer rates</th><th></th></tr></thead><tbody>
    ${p.shops.map((s) => { const inp = (id, v, max) => `<div class="prefix" style="width:120px"><span>₹</span><input class="input num" type="number" min="0" max="${max}" step="0.01" id="${id}_${s.id}" value="${Math.max(0, Number(v) || 0)}" oninput="if (Number(this.value) < 0) this.value = 0"></div>`; return `<tr><td><b>${esc(s.shop)}</b><div class="sub">${statusBadge(s.status)}</div></td>
      <td>${inp('pg', s.gold_commission_per_g, 1000)}</td><td>${inp('p22', s.gold22_commission_per_g, 1000)}</td><td>${inp('p18', s.gold18_commission_per_g, 1000)}</td><td>${inp('ps', s.silver_commission_per_g, 100)}</td>
      <td class="r num" style="white-space:nowrap;font-size:12px">24K <b>${rv(p.price, s.karats['24K'])}</b><br>22K <b>${rv(p.price, s.karats['22K'])}</b><br>18K <b>${rv(p.price, s.karats['18K'])}</b><br>Silver <b>${rv(p.price, s.silver_buy)}</b></td>
      <td class="r"><button class="btn sm primary" onclick="savePricing('${s.id}')">Save</button></td></tr>`; }).join('')}</tbody></table></div></div>
    <div class="note gray section">${icon('rate')}<span>22K = live 24K × 22/24 and 18K = live 24K × 18/24, plus each shop's margin. Margins cannot be negative — minimum is ₹0 (customers never get a price below the live rate). 24K and silver margins apply to digital gold/silver purchases.</span></div>`;
}
/* Master price box: fixed ₹/g on top of the live bullion base rate for EVERY shop */
function premiumCard() {
  const pr = S.premium; if (!pr) return '';
  const row = (k, label, max) => { const x = pr[k]; return `<div class="card pad" style="flex:1;min-width:260px">
      <div style="font-weight:700;margin-bottom:8px">${label}</div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-variant-numeric:tabular-nums">
        <div><div class="sub">Bullion base</div><b id="prem_mt5_${k}">${inr(x.mt5)}</b></div><span style="font-size:20px;color:var(--mute)">+</span>
        <div><div class="sub">Your box (₹/g)</div><div class="prefix" style="width:130px"><span>₹</span><input class="input num" type="number" min="0" max="${max}" step="0.01" id="prem_${k}" value="${x.premium}" oninput="premPreview('${k}')"></div></div>
        <span style="font-size:20px;color:var(--mute)">=</span>
        <div><div class="sub">Shop base rate</div><b style="font-size:18px;color:var(--gold)" id="prem_out_${k}">${inr(x.base)}</b></div>
      </div></div>`; };
  return `<div class="card section" style="margin:0 0 16px;padding:16px 18px;border:1px solid var(--goldline);background:var(--goldbg)" data-testid="rate-premium">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div><h3 style="margin:0;font-size:15px">Master price box — applies to every shop</h3>
        <div class="sub" style="margin-top:2px">Live bullion rate + this amount = the live base rate of every jeweller. Each shop's own margin (below) is added on top. Shops pay you this amount in Payments to Master.</div></div>
      <button class="btn primary" onclick="savePremium(this)" id="prem-save">Save price box</button>
    </div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:12px">${row('gold', 'Gold 24K (per gram)', 5000)}${row('silver', 'Silver 999 (per gram)', 500)}</div></div>`;
}
/* live: every rate tick moves the bullion base / shop base numbers and the live cards on the Pricing page */
function premiumLiveTick(data) {
  if (!S.premium || !data) return;
  [['gold', data.base_rate], ['silver', data.silver && data.silver.base_rate]].forEach(([k, base]) => {
    if (base === undefined || base === null || !S.premium[k]) return;
    const x = S.premium[k];
    x.base = Number(base); x.mt5 = Math.round((x.base - Number(x.premium || 0)) * 100) / 100;
    const mt = $('#prem_mt5_' + k); if (mt) mt.textContent = inr(x.mt5);
    premPreview(k);
    const live = $('#pr_live_' + k); if (live) live.innerHTML = `${inr(x.base)} <small>/g</small>`;
  });
}
function premPreview(k) { const x = S.premium && S.premium[k]; const el = $('#prem_out_' + k); if (!x || !el) return; el.textContent = inr(Number(x.mt5) + Math.max(0, Number($('#prem_' + k).value) || 0)); }
async function savePremium(b) {
  const g = Number($('#prem_gold').value || 0), sv = Number($('#prem_silver').value || 0);
  if (g < 0 || sv < 0) return toast('The price box cannot be negative', true);
  if (!confirm(`Set the price box to Gold +₹${g}/g and Silver +₹${sv}/g for ALL shops? Customer prices change immediately.`)) return;
  b.disabled = true;
  try { S.premium = await api('/master/v3/rate-premium', { method: 'PUT', body: { gold: g, silver: sv } }); toast('Price box saved — all shops updated'); loadPricing(); }
  catch (e) { toast(e.message, true); } finally { b.disabled = false; }
}
async function savePricing(id) { const n = (k) => Number($(`#${k}_${id}`).value || 0), w = (k) => Number($(`#${k}_${id}`).defaultValue || 0); if (['pg', 'ps', 'p22', 'p18'].some((k) => n(k) < 0)) return toast('Margins cannot be negative', true); try { await api('/master/v3/pricing/' + id, { method: 'PUT', body: { gold_per_g: n('pg'), silver_per_g: n('ps'), gold22_per_g: n('p22'), gold18_per_g: n('p18'), was: { gold_per_g: w('pg'), silver_per_g: w('ps'), gold22_per_g: w('p22'), gold18_per_g: w('p18') } } }); toast('Pricing updated'); loadPricing(); } catch (e) { toast(e.message, true); if (e.status === 409) loadPricing(); } }

/* catalogue */
S.catJ = '';
const loadMCat = () => safe(async () => { await needJ(); S.mcat = await api('/master/v3/catalogue?jeweller_id=' + S.catJ); }, 'catalogue');
function vMCatalogue() {
  const head = ph('Catalogue', 'Every product across all shops, priced by purity (24K = live rate, 22K = 91.67%, 18K = 75%) + shop commission + making charge set by each shop.', shopSel(S.catJ, "S.catJ=this.value;loadMCat()"));
  const c = S.mcat; if (!c) return head + loading;
  return head + `<div class="card"><div class="table-wrap"><table><thead><tr><th>Image</th><th>Product</th><th>Shop</th><th class="r">Weight</th><th>Purity</th><th class="r">Rate / g</th><th class="r">Price</th><th></th></tr></thead><tbody>
    ${c.products.length ? c.products.map((p) => `<tr><td><div class="thumb" style="background-image:url('${esc(p.image_url)}')"></div></td><td><b>${esc(p.name)}</b><div class="sub"><code>${esc(p.sku)}</code></div></td><td>${esc(p.shop)}</td>
      <td class="r num">${g4(p.grams)}</td><td>${esc(p.purity)} · ${p.purity_pct}%</td><td class="r num">${inr(p.buy_rate)}</td><td class="r num"><b>${inr0(p.total_price)}</b></td>
      <td class="r"><button class="btn sm danger" onclick="mDel('products','${p.id}',loadMCat)">Remove</button></td></tr>`).join('') : emptyRow(8, 'No products')}</tbody></table></div></div>`;
}
async function mDel(kind, id, after) { if (!confirm('Remove this item?')) return; try { await api(`/master/v3/${kind}/${id}`, { method: 'DELETE' }); toast('Removed'); after(); } catch (e) { toast(e.message, true); } }

/* app content (platform defaults) */
const loadMContent = () => safe(async () => { S.mcontent = await api('/master/v3/content'); }, 'content');
function vMContent() {
  const head = ph('App Content', 'Platform default banners and FAQ — shown in any shop\'s app that hasn\'t added its own.');
  const c = S.mcontent; if (!c) return head + loading;
  return head + `<div class="grid" style="grid-template-columns:minmax(0,1fr) 320px;align-items:start"><div style="display:flex;flex-direction:column;gap:16px">
    <div class="card"><div class="card-h"><h3>Default banners</h3><span class="badge plain">${c.banners.length}/8</span></div><div style="padding:20px" class="grid g3">
      <div class="field"><label>Small label</label><input class="input" id="mb_e" maxlength="60"></div><div class="field"><label>Title</label><input class="input" id="mb_t" maxlength="120"></div>
      <div class="field"><label>Subtitle</label><input class="input" id="mb_s" maxlength="200"></div><div class="field" style="grid-column:span 2"><label>Image</label><input class="input" type="file" id="mb_f" accept="image/png,image/jpeg,image/webp" style="padding-top:8px"></div>
      <div style="display:flex;align-items:flex-end"><button class="btn gold" id="m-add-banner" onclick="mAddBanner()">Add banner</button></div></div>
      <div class="list">${c.banners.length ? c.banners.map((b) => `<div class="item"><div class="thumb wide" style="background-image:url('${esc(b.image_url)}')"></div><div class="grow"><div class="t">${esc(b.title || 'Image only')}</div><div class="s">${esc(b.subtitle)}</div></div><button class="btn sm danger" onclick="mDel('banners','${b.id}',loadMContent)">Remove</button></div>`).join('') : '<div class="empty">Apps show the built-in banners.</div>'}</div></div>
    <div class="card"><div class="card-h"><h3>Default FAQ</h3></div><div style="padding:20px;display:flex;flex-direction:column;gap:12px">
      <input class="input" id="mf_q" placeholder="Question"><textarea class="input" id="mf_a" rows="3" style="height:auto;padding:10px 12px" placeholder="Answer"></textarea><div><button class="btn primary" onclick="mAddFaq()">Add question</button></div></div>
      <div class="list">${c.faqs.map((f) => `<div class="item"><div class="grow"><div class="t">${esc(f.question)}</div><div class="s">${esc(f.answer)}</div></div><button class="btn sm danger" onclick="mDel('faqs','${f.id}',loadMContent)">Remove</button></div>`).join('') || '<div class="empty">Apps show the built-in FAQ.</div>'}</div></div></div>
    <div class="card pad" style="position:sticky;top:84px"><div style="font-weight:600;margin-bottom:12px">Preview</div>${phonePreview(c.banners, 0, 'Your Store')}</div></div>`;
}
async function mAddBanner() { const f = $('#mb_f').files[0]; if (!f) return toast('Choose an image first', true); const b = $('#m-add-banner'); b.disabled = true;
  try { const url = await uploadImage(f, 'master_token', '/master/v3/upload'); await api('/master/v3/banners', { method: 'POST', body: { eyebrow: $('#mb_e').value, title: $('#mb_t').value, subtitle: $('#mb_s').value, image_url: url } }); toast('Banner added'); loadMContent(); } catch (e) { toast(e.message, true); b.disabled = false; } }
async function mAddFaq() { try { await api('/master/v3/faqs', { method: 'POST', body: { question: $('#mf_q').value, answer: $('#mf_a').value } }); toast('Added'); loadMContent(); } catch (e) { toast(e.message, true); } }

/* orders */
S.mo = { j: '', side: 'all', q: '' }; let moT;
const loadMOrders = () => safe(async () => { await needJ(); S.morders = await api(`/master/v3/orders?jeweller_id=${S.mo.j}&side=${S.mo.side}&search=${encodeURIComponent(S.mo.q)}`); }, 'orders');
function vMOrders() {
  const head = ph('Orders', 'Purchases and redemptions across every shop.', `<div class="toolbar">${shopSel(S.mo.j, "S.mo.j=this.value;loadMOrders()")}<div class="seg">${[['all', 'All'], ['buy', 'Buy'], ['redeem', 'Redeem']].map(([k, l]) => `<button class="${S.mo.side === k ? 'on' : ''}" onclick="S.mo.side='${k}';loadMOrders()">${l}</button>`).join('')}</div>
    <input class="input search" placeholder="${noCust() ? 'Invoice number' : 'Name, phone, invoice'}" value="${esc(S.mo.q)}" id="m-orders-search" oninput="S.mo.q=this.value;clearTimeout(moT);moT=setTimeout(loadMOrders,300)"></div>`);
  const o = S.morders; if (!o) return head + loading;
  return head + `<div class="card"><div class="table-wrap"><table><thead><tr><th>When</th><th>Customer</th><th>Shop</th><th>Type</th><th>Metal</th><th class="r">Qty</th><th class="r">Total</th><th>Status</th><th></th></tr></thead><tbody>
    ${o.length ? o.map((x) => `<tr><td>${dt(x.created_at)}<div class="sub">${esc(x.invoice_no)}</div></td><td><b>${esc(x.customer_name)}</b><div class="sub">${phoneFmt(x.phone)}</div></td><td>${esc(x.shop)}</td>
      <td>${x.side === 'buy' ? '<span class="badge green plain">Buy</span>' : '<span class="badge amber plain">Redeem</span>'}</td><td>${metalTag(x.metal)}</td><td class="r num">${g4(x.grams)}</td><td class="r num">${orderTotal(x)}</td><td>${statusBadge(x.status)}</td>
      <td class="r">${noCust() ? '' : `<button class="btn sm" onclick="mBill('${x.id}')">${icon('invoice')} Bill</button>`}</td></tr>`).join('') : emptyRow(9, 'No orders')}</tbody></table></div></div>`;
}
async function mBill(id) { try { const b = await api(`/master/v3/orders/${id}/bill`); const o = b.order, c = b.customer, isR = o.side === 'redeem';
  openModal(`<div class="modal-h"><div><h3>${isR ? 'Redemption receipt' : 'Tax invoice'}</h3><p>${esc(o.invoice_no)} · ${dt(o.created_at)}</p></div><button class="x" onclick="closeModal()">×</button></div><div class="modal-b"><div class="bill">
    <div class="bill-top"><div><div class="shop">${esc(b.shop.name)}</div><div class="meta">${esc(b.shop.city || '')}</div></div>${statusBadge(o.status)}</div>
    <div class="bill-sec"><h4>Customer</h4><div class="kv"><span>Name</span><b>${esc(c.name)}</b></div><div class="kv"><span>Phone</span><b>${phoneFmt(c.phone)}</b></div></div>
    <div class="bill-sec"><h4>Details</h4><div class="kv"><span>Item</span><b>${esc(o.item)}</b></div><div class="kv"><span>Quantity</span><b>${g4(o.grams)}</b></div><div class="kv"><span>Rate</span><b>${inr(o.rate)}/g</b></div><div class="kv"><span>Amount</span><b>${inr(o.amount)}</b></div><div class="kv"><span>Charges</span><b>${inr(o.charges)}</b></div><div class="kv"><span>GST</span><b>${inr(isR ? 0 : o.gst)}</b></div></div>
    <div class="bill-total"><span>${isR ? 'Paid at store' : 'Total paid'}</span><span>${inr(isR ? o.charges : o.total)}</span></div></div></div>`); } catch (e) { toast(e.message, true); } }

/* KYC */
S.mk = 'pending';
S.kbMonth = '';
const loadMKyc = () => safe(async () => { const [k, s, b] = await Promise.all([api('/master/v3/kyc?status=' + S.mk), api('/master/v3/kyc-settings').catch(() => null), api('/master/v3/kyc-billing?month=' + encodeURIComponent(S.kbMonth)).catch(() => null)]); S.mkyc = k; S.kycSet = s; S.kbill = b; }, 'kyc');
function vMKyc() {
  const head = ph('KYC', 'Identity checks across all shops.', `<div class="seg">${[['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['all', 'All']].map(([k, l]) => `<button class="${S.mk === k ? 'on' : ''}" onclick="S.mk='${k}';loadMKyc()">${l}</button>`).join('')}</div>`);
  const k = S.mkyc; if (!k) return head + loading;
  return head + kycSettingsCard() + kycBillingCard() + `<div class="card"><div class="table-wrap"><table><thead><tr><th>Customer</th><th>Shop</th><th>PAN</th><th>Instant checks</th><th>Photo</th><th>Status</th><th></th></tr></thead><tbody>
    ${k.length ? k.map((c) => `<tr><td><b>${esc(c.name)}</b><div class="sub">${phoneFmt(c.phone)}</div></td><td>${esc(c.shop)}</td><td><code>${esc((c.kyc || {}).pan || '—')}</code></td><td>${kycAutoBadges(c.kyc || {})}${kycNames(c.kyc || {}, c)}</td><td>${(c.kyc || {}).photo_id ? '<span class="badge green plain">Added</span>' : '<span class="badge plain">None</span>'}</td><td>${statusBadge(c.kyc_status)}</td>
      <td class="r" style="white-space:nowrap"><button class="btn sm" onclick="mKycView('${c.id}')">${icon('eye')} Full details</button> ${c.kyc_status === 'pending' ? `<button class="btn sm danger" onclick="mKyc('${c.id}',false)">Reject</button> <button class="btn sm primary" onclick="mKyc('${c.id}',true)">Approve</button>` : ''}</td></tr>`).join('') : emptyRow(7, 'Nothing here')}</tbody></table></div></div>`;
}
function kycSettingsCard() {
  const s = S.kycSet; if (!s) return '';
  const c = s.config;
  const sw2 = (id, on) => `<label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span></span></label>`;
  const inp = (id, v, ph, t = 'text') => `<input class="input" id="${id}" type="${t}" value="${esc(v ?? '')}" placeholder="${esc(ph)}">`;
  return `<div class="card pad section"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <h3 class="card-t" style="margin:0">Instant KYC — Cashfree Secure ID <span class="badge ${c.mode === 'production' ? 'green' : 'amber'}">${c.mode === 'production' ? 'LIVE' : 'TEST / SANDBOX'}</span> ${c.configured ? '<span class="badge green">Keys added</span>' : '<span class="badge red">Keys missing</span>'}</h3>
      <div style="display:flex;gap:8px"><button class="btn sm" onclick="kycTest()">Test connection</button><button class="btn sm primary" onclick="kycSave()" id="kyc-save">Save KYC settings</button></div></div>
    <div class="grid g3" style="margin-top:12px">
      <div class="field"><label>Mode</label><select class="select" id="ks_mode"><option value="sandbox" ${c.mode !== 'production' ? 'selected' : ''}>Sandbox (test)</option><option value="production" ${c.mode === 'production' ? 'selected' : ''}>Production (live)</option></select></div>
      <div class="field"><label>Client ID</label>${inp('ks_cid', c.client_id, 'from Cashfree → Developers → API keys')}</div>
      <div class="field"><label>Client Secret ${c.client_secret_masked ? `<span class="sub">(saved ${esc(c.client_secret_masked)} — leave empty to keep)</span>` : ''}</label><input class="input" id="ks_sec" type="password" autocomplete="new-password" placeholder="Paste secret"></div>
    </div>
    <div class="field" style="margin-top:12px"><label>Public key <span class="sub">(optional${c.public_key_set ? ' — saved, leave empty to keep' : ''})</span> ${c.public_key_set ? `<button class="btn sm" style="margin-left:8px" onclick="kycSave(true)">Remove key</button>` : ''}</label>
      <textarea class="input" id="ks_pub" rows="3" style="height:auto;font-family:monospace;font-size:12px" placeholder="-----BEGIN PUBLIC KEY-----"></textarea>
      <div class="sub">Cashfree blocks every call until this server is trusted. Either whitelist this server's IP in Cashfree → Developers → Two-Factor Authentication, or generate a Public Key there and paste the file here. "Test connection" shows the IP Cashfree sees.</div></div>
    <div class="ctl-row"><div><b>Instant KYC on</b><div class="sub">Customers see PAN / DigiLocker / Bank buttons in the app</div></div>${sw2('ks_on', c.enabled)}</div>
    <div class="ctl-row"><div><b>Auto-approve when PAN and Aadhaar names match</b><div class="sub">Everything else waits in the shop's KYC queue</div></div>${sw2('ks_auto', c.auto_approve)}</div>
    <div class="ctl-row"><div><b>Require Aadhaar (DigiLocker) before redemption</b><div class="sub">Turn on once DigiLocker is live</div></div>${sw2('ks_req_ad', c.require_aadhaar_redeem)}</div>
    <div class="ctl-row"><div><b>Require verified bank account before redemption</b><div class="sub">Turn on once Reverse Penny Drop is live</div></div>${sw2('ks_req_bank', c.require_bank_redeem)}</div>
    <div class="sub" style="margin-top:8px">Webhook URL for Cashfree → Developers → Webhooks: <code>${location.origin}/api/kyc/cashfree/webhook</code></div>
  </div>`;
}
const KYC_KIND = { pan: 'PAN check', digilocker: 'Aadhaar (DigiLocker)', bank: 'Bank account check' };
const KYC_KINDS = ['pan', 'digilocker', 'bank'];
function kycBillingCard() {
  const b = S.kbill; if (!b) return '';
  const pr = b.pricing, t = b.totals;
  const money = (id, v) => `<input class="input num" id="${id}" type="number" min="0" max="10000" step="0.5" value="${esc(v ?? 0)}" style="max-width:130px">`;
  return `<div class="card pad section" data-testid="kyc-billing"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <h3 class="card-t" style="margin:0">KYC charges &amp; monthly billing ${b.mode === 'production' ? '' : '<span class="badge amber">Sandbox: nothing is billed</span>'}</h3>
      <div style="display:flex;gap:8px;align-items:center"><label class="sub">Month</label><input class="input" type="month" id="kb_month" value="${esc(b.month)}" onchange="S.kbMonth=this.value;loadMKyc()" style="max-width:170px"></div></div>
    <div class="sub" style="margin:6px 0 12px">Every KYC check that <b>succeeds in LIVE mode</b> is billed to the customer's shop at the shop's price and added to that shop's <b>Shop Dues</b> automatically. Failed and test checks are not billed. A new price applies only to checks after it is saved.</div>
    <div class="table-wrap"><table><thead><tr><th>Check</th><th>Cashfree charges us (₹ per check)</th><th>We charge shops (₹ per check)</th><th class="r">Our profit per check</th></tr></thead><tbody>
      ${KYC_KINDS.map((k) => `<tr><td><b>${KYC_KIND[k]}</b></td><td>${money('kp_cost_' + k, pr.cost[k])}</td><td>${money('kp_price_' + k, pr.price[k])}</td><td class="r num">${inr((pr.price[k] || 0) - (pr.cost[k] || 0))}</td></tr>`).join('')}
    </tbody></table></div>
    <div style="display:flex;justify-content:flex-end;margin-top:10px"><button class="btn primary" id="kp-save" onclick="kycPriceSave()">Save KYC prices</button></div>
    <div class="grid g4" style="margin-top:14px">${kpi('Billed to shops', inr(t.amount), `${t.checks} successful checks in ${esc(b.month)}`, 'invoice')}${kpi('Cashfree cost', inr(t.cost), 'as per the cost you entered', 'wallet', 'red')}${kpi('Our KYC profit', inr(t.margin), 'billed − cost', 'check', 'green')}${kpi('Failed attempts', String(t.failed), 'not billed to shops (Cashfree may still charge)', 'shield', 'amber')}</div>
    <div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>Shop</th><th class="r">PAN</th><th class="r">Aadhaar</th><th class="r">Bank</th><th class="r">Failed</th><th class="r">Billed</th><th class="r">Cost</th><th class="r">Profit</th><th>Shop's price (PAN / Aadhaar / Bank)</th><th></th></tr></thead><tbody>
      ${b.shops.map((x) => `<tr><td><b>${esc(x.shop)}</b>${x.status !== 'active' ? ' <span class="badge plain">' + esc(x.status) + '</span>' : ''}</td><td class="r num">${x.counts.pan}</td><td class="r num">${x.counts.digilocker}</td><td class="r num">${x.counts.bank}</td><td class="r num">${x.failed}</td>
        <td class="r num"><b>${inr(x.amount)}</b></td><td class="r num">${inr(x.cost)}</td><td class="r num">${inr(x.margin)}</td>
        <td>${KYC_KINDS.map((k) => inr(x.prices[k])).join(' / ')} ${x.custom_price ? '<span class="badge blue plain">Own price</span>' : '<span class="sub">default</span>'}</td>
        <td class="r" style="white-space:nowrap"><button class="btn sm" onclick="kycShopPrice('${x.jeweller_id}')" data-kyc-price="${x.jeweller_id}">Set price</button> <button class="btn sm" onclick="kycShopBill('${x.jeweller_id}')" data-kyc-bill="${x.jeweller_id}" ${x.checks ? '' : 'disabled'}>${icon('eye')} Customers</button></td></tr>`).join('') || emptyRow(10, 'No shops yet')}
    </tbody></table></div></div>`;
}
function kycPriceBody(shops) {
  const n = (id) => { const v = $('#' + id); return v ? Number(v.value || 0) : 0; };
  const pr = S.kbill.pricing;
  return { cost: Object.fromEntries(KYC_KINDS.map((k) => [k, $('#kp_cost_' + k) ? n('kp_cost_' + k) : pr.cost[k]])),
    price: Object.fromEntries(KYC_KINDS.map((k) => [k, $('#kp_price_' + k) ? n('kp_price_' + k) : pr.price[k]])), shops: shops || pr.shops };
}
async function kycPriceSave() {
  const body = kycPriceBody();
  if ([...Object.values(body.cost), ...Object.values(body.price)].some((v) => !(v >= 0))) return toast('Prices cannot be negative', true);
  const b = $('#kp-save'); if (b) b.disabled = true;
  try { await api('/master/v3/kyc-pricing', { method: 'PUT', body }); toast('KYC prices saved'); loadMKyc(); } catch (e) { toast(e.message, true); if (b) b.disabled = false; }
}
function kycShopPrice(jid) {
  const x = S.kbill.shops.find((s) => s.jeweller_id === jid); const own = S.kbill.pricing.shops[jid] || {};
  openModal(`<div class="modal-h"><div><h3>KYC price for ${esc(x.shop)}</h3><p>Leave a box empty to use the default price.</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b" data-testid="kyc-shop-price"><div class="grid g3">${KYC_KINDS.map((k) => `<div class="field"><label>${KYC_KIND[k]} (₹)</label><input class="input num" id="ksp_${k}" type="number" min="0" max="10000" step="0.5" value="${own[k] ?? ''}" placeholder="default ${esc(S.kbill.pricing.price[k])}"></div>`).join('')}</div></div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="ksp-save" onclick="kycShopPriceSave('${jid}')">Save price</button></div>`);
}
async function kycShopPriceSave(jid) {
  const own = {}; KYC_KINDS.forEach((k) => { const v = $('#ksp_' + k).value.trim(); if (v !== '') own[k] = Number(v); });
  if (Object.values(own).some((v) => !(v >= 0))) return toast('Prices cannot be negative', true);
  const shops = { ...S.kbill.pricing.shops }; if (Object.keys(own).length) shops[jid] = own; else delete shops[jid];
  $('#ksp-save').disabled = true;
  try { await api('/master/v3/kyc-pricing', { method: 'PUT', body: { cost: S.kbill.pricing.cost, price: S.kbill.pricing.price, shops } }); closeModal(); toast('Shop price saved'); loadMKyc(); } catch (e) { toast(e.message, true); $('#ksp-save').disabled = false; }
}
async function kycShopBill(jid) {
  openDrawer('<div class="drawer-b"><div class="skeleton"></div></div>');
  try {
    const d = await api(`/master/v3/kyc-billing/${jid}?month=${encodeURIComponent(S.kbill.month)}`);
    const total = d.checks.reduce((a, x) => a + x.charge, 0);
    openDrawer(`<div class="drawer-h"><div style="flex:1"><h3 style="font-size:18px">${esc(d.shop)} · KYC ${esc(d.month)}</h3><div style="font-size:13px;color:var(--mute)">${d.checks.length} checks · billed ${inr(total)}</div></div><button class="btn ghost sm" onclick="closeDrawer()">×</button></div>
      <div class="drawer-b" data-testid="kyc-bill-drawer"><div class="table-wrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Check</th><th class="r">Billed</th><th class="r">Cost</th></tr></thead><tbody>
      ${d.checks.map((x) => `<tr><td>${dt(x.created_at)}</td><td>${esc(x.customer)}<div class="sub">${phoneFmt(x.phone)}</div></td><td>${KYC_KIND[x.kind] || esc(x.kind)}</td><td class="r num"><b>${inr(x.charge)}</b></td><td class="r num">${inr(x.cost)}</td></tr>`).join('') || emptyRow(5, 'No billed checks')}</tbody></table></div></div>`);
  } catch (e) { closeDrawer(); toast(e.message, true); }
}
async function kycSave(removeKey) {
  const v = (id) => ($('#' + id)?.value || '').trim(); const on = (id) => !!$('#' + id)?.checked;
  const body = { enabled: on('ks_on'), mode: v('ks_mode'), client_id: v('ks_cid'), client_secret: v('ks_sec'), auto_approve: on('ks_auto'),
    require_aadhaar_redeem: on('ks_req_ad'), require_bank_redeem: on('ks_req_bank'),
    public_key: removeKey === true ? '' : v('ks_pub'), remove_public_key: removeKey === true };
  try { await api('/master/v3/kyc-settings', { method: 'PUT', body }); toast('KYC settings saved'); loadMKyc(); } catch (e) { toast(e.message, true); }
}
async function kycTest() { try { const r = await api('/master/v3/kyc-settings/test', { method: 'POST' }); toast(r.message, !r.ok); } catch (e) { toast(e.message, true); } }
async function mKyc(id, ok) { try { await api(`/master/v3/kyc/${id}/decide?approve=${ok}`, { method: 'POST' }); toast(ok ? 'Approved' : 'Rejected'); loadMKyc(); } catch (e) { toast(e.message, true); } }

/* settlement */
S.sr = { range: '30d' };
const loadSettle = () => safe(async () => { S.settle = await api('/master/v3/settlement?' + rq(S.sr)); }, 'settlement');
function onSettleRange(k, apply) { if (k === 'custom' && apply) { S.sr.from = $('#r_from').value; S.sr.to = $('#r_to').value; } S.sr.range = k; if (k !== 'custom' || apply) loadSettle(); else render(); }
function vSettlement() {
  const head = ph('Settlement', 'Money collected per shop, split into metal cost, GST and the shop\'s commission.', rangeBar(S.sr, onSettleRange));
  const s = S.settle; if (!s) return head + loading; const t = s.totals;
  return head + `<div class="grid g4">${kpi('Collected', inr0(t.collected), 'from customers', 'wallet', 'green')}${kpi('Metal cost', inr0(t.metal_cost), 'paid for bullion', 'coin')}${kpi('GST', inr0(t.gst), 'to be filed', 'invoice', 'blue')}${kpi('Shop commission', inr0(t.commission), 'payable to shops', 'commission')}</div>
    <div class="card section"><div class="table-wrap"><table><thead><tr><th>Shop</th><th class="r">Orders</th><th class="r">Gold</th><th class="r">Silver</th><th class="r">Collected</th><th class="r">Metal cost</th><th class="r">GST</th><th class="r">Payable to shop</th></tr></thead><tbody>
    ${s.shops.map((x) => `<tr><td><b>${esc(x.shop)}</b></td><td class="r num">${x.orders}</td><td class="r num">${g4(x.gold_g)}</td><td class="r num">${g4(x.silver_g)}</td><td class="r num"><b>${inr(x.collected)}</b></td><td class="r num">${inr(x.metal_cost)}</td><td class="r num">${inr(x.gst)}</td><td class="r num"><b style="color:var(--gold)">${inr(x.payable)}</b></td></tr>`).join('')}</tbody></table></div></div>`;
}

/* referrals, gifts, redemptions, goals, sips, audit */
const simpleLoad = (key, path, tab) => () => safe(async () => { S[key] = await api(path); }, tab);
const loadMRefs = simpleLoad('mrefs', '/master/v3/referrals', 'referrals');
const loadMGifts = simpleLoad('mgifts', '/master/v3/gifts', 'gifts');
const loadMRed = simpleLoad('mred', '/master/v3/redemptions', 'redemptions');
const loadMGoals = simpleLoad('mgoals', '/master/v3/goals', 'goals');
function tableView(title, sub, data, cols, row) {
  const head = ph(title, sub); if (!data) return head + loading;
  return head + `<div class="card"><div class="table-wrap"><table><thead><tr>${cols.map((c) => `<th${c.startsWith('>') ? ' class="r"' : ''}>${c.replace('>', '')}</th>`).join('')}</tr></thead><tbody>${data.length ? data.map(row).join('') : emptyRow(cols.length, 'Nothing yet')}</tbody></table></div></div>`;
}
const vMRefs = () => tableView('Referrals', 'Customers who invited friends, across all shops.', S.mrefs, ['Referred by', 'New customer', 'Shop', 'Joined', 'Status'],
  (x) => `<tr><td><b>${esc(x.referrer)}</b><div class="sub">${esc(x.code)}</div></td><td>${esc(x.referred)}<div class="sub">${phoneFmt(x.referred_phone)}</div></td><td>${esc(x.shop)}</td><td>${dOnly(x.joined)}</td><td>${x.has_gold ? '<span class="badge green">Bought gold</span>' : '<span class="badge plain">Signed up</span>'}</td></tr>`);
const vMGifts = () => tableView('Gifts', 'Gold gifted between customers.', S.mgifts, ['When', 'From', 'To', 'Shop', '>Gold', '>Value', 'Status'],
  (g) => `<tr><td>${dt(g.created_at)}</td><td>${esc(g.sender)}</td><td>${esc(g.recipient)}</td><td>${esc(g.shop)}</td><td class="r num">${g4(g.grams)}</td><td class="r num">${inr(g.amount)}</td><td>${g.seen ? '<span class="badge green">Opened</span>' : '<span class="badge plain">Delivered</span>'}</td></tr>`);
const vMRed = () => tableView('Redemptions', 'Physical coins and jewellery handed over at shops.', S.mred, ['Requested', 'Customer', 'Shop', 'Item', '>Grams', '>Making', 'Status'],
  (p) => `<tr><td>${dt(p.created_at)}</td><td><b>${esc(p.customer)}</b><div class="sub">${phoneFmt(p.phone)}</div></td><td>${esc(p.shop)}</td><td>${esc(p.item)}</td><td class="r num">${g4(p.grams)}</td><td class="r num">${inr(p.making_charges)}</td><td>${statusBadge(p.status)}</td></tr>`);
const vMGoals = () => ph('Gold & Silver Goals', 'What customers are saving towards.') + (S.mgoals ? goalsTable(S.mgoals, true) : loading);
const loadAudit = () => safe(async () => { await needJ(); S.audit = await api('/master/v3/audit?limit=500'); }, 'audit');
function fmtAuditDetail(d) {
  if (!d || typeof d !== 'object') return '—';
  const parts = [];
  for (const [k, v] of Object.entries(d)) {
    if (k === 'ip' || k === 'device' || v === '' || v === null || v === undefined) continue;
    let val = v;
    if (typeof v === 'boolean') val = v ? 'ON' : 'OFF';
    else if (typeof v === 'object') {
      if (k === 'global' && v && typeof v === 'object') {
        val = `rates=${v.rates ? 'ON' : 'OFF'}, booking=${v.booking ? 'ON' : 'OFF'}, min=₹${v.min_investment}`;
      } else if (k === 'shops' && v && typeof v === 'object') {
        val = `${Object.keys(v).length} shop rules`;
      } else {
        val = JSON.stringify(v);
      }
    }
    const str = String(val);
    parts.push(`${k}: ${str.length > 60 ? str.slice(0, 57) + '…' : str}`);
  }
  return parts.length ? parts.join(' · ') : '—';
}
async function clearMasterAudit() {
  const shop = S.audf?.shop || '';
  const scope = shop ? `audit logs for "${jname(shop)}"` : 'ALL audit logs across Master and Shops';
  if (!confirm(`Clear ${scope}?\n\nThis removes the saved log history permanently.`)) return;
  try {
    const r = await api('/master/v3/audit' + (shop ? '?jeweller_id=' + encodeURIComponent(shop) : ''), { method: 'DELETE' });
    toast(`Cleared ${r.deleted || 0} audit log entr${r.deleted === 1 ? 'y' : 'ies'}`);
    loadAudit();
  } catch (e) { toast(e.message, true); }
}
function resetAuditFilter() { S.audf = { q: '', actor: 'all', shop: '', action: 'all' }; render(); }
function vAudit() {
  const f = S.audf || (S.audf = { q: '', actor: 'all', shop: '', action: 'all' });
  const head = ph('Audit Log', 'Every important change made by shops and admins — with IP address and desktop/device details.',
    `<div class="toolbar"><button class="btn sm" onclick="loadAudit()">↻ Refresh</button><button class="btn sm danger" id="audit-clear-btn" onclick="clearMasterAudit()">Clear Audit Log</button></div>`);
  if (!S.audit) return head + loading;
  const actions = [...new Set(S.audit.map((a) => a.action).filter(Boolean))].sort();
  const q = (f.q || '').trim().toLowerCase();
  const rows = S.audit.filter((a) => {
    if (f.actor !== 'all' && a.actor_type !== f.actor) return false;
    if (f.shop && a.jeweller_id !== f.shop) return false;
    if (f.action !== 'all' && a.action !== f.action) return false;
    if (q) {
      const hay = `${a.actor || ''} ${a.action || ''} ${AUDIT_LABEL[a.action] || ''} ${a.target || ''} ${a.ip || ''} ${a.device || ''} ${fmtAuditDetail(a.detail)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const filtActive = !!(q || f.actor !== 'all' || f.shop || f.action !== 'all');
  const bar = `<div class="card pad" style="margin-bottom:16px"><div class="toolbar" style="flex-wrap:wrap;gap:8px">
    <input class="input search" id="aud-q" placeholder="Search actor, target, IP, device…" value="${esc(f.q)}" oninput="S.audf.q=this.value;render()" style="min-width:220px">
    <select class="select" onchange="S.audf.actor=this.value;render()" style="width:auto">
      <option value="all" ${f.actor === 'all' ? 'selected' : ''}>All actors</option>
      <option value="master" ${f.actor === 'master' ? 'selected' : ''}>Master admin</option>
      <option value="jeweller" ${f.actor === 'jeweller' ? 'selected' : ''}>Shop owners</option>
    </select>
    ${shopSel(f.shop, "S.audf.shop=this.value;render()")}
    <select class="select" onchange="S.audf.action=this.value;render()" style="width:auto">
      <option value="all" ${f.action === 'all' ? 'selected' : ''}>All actions</option>
      ${actions.map((ac) => `<option value="${esc(ac)}" ${f.action === ac ? 'selected' : ''}>${esc(AUDIT_LABEL[ac] || ac)}</option>`).join('')}
    </select>
    ${filtActive ? `<button class="btn sm" onclick="resetAuditFilter()">Reset</button>` : ''}
    <span class="sub" style="margin-left:auto">${rows.length} of ${S.audit.length} entries</span>
  </div></div>`;
  return head + bar + `<div class="card"><div class="table-wrap"><table><thead><tr><th>When</th><th>By</th><th>Action</th><th>Target</th><th>IP &amp; Device</th><th>Details</th></tr></thead><tbody>
    ${rows.length ? rows.map((a) => `<tr><td style="white-space:nowrap">${dt(a.created_at)}</td>
      <td><b>${esc(a.actor)}</b><div class="sub" style="text-transform:capitalize">${esc(a.actor_type)}${a.jeweller_id ? ' · ' + esc(jname(a.jeweller_id)) : ''}</div></td>
      <td><span class="badge gold plain">${esc(AUDIT_LABEL[a.action] || a.action.replace('.', ' · '))}</span></td>
      <td><b>${esc(a.target || '—')}</b></td>
      <td style="white-space:nowrap"><code>${esc(a.ip || '—')}</code><div class="sub">${esc(a.device || 'Legacy log')}</div></td>
      <td class="sub" style="max-width:280px;word-break:break-word">${esc(fmtAuditDetail(a.detail))}</td></tr>`).join('') : emptyRow(6, filtActive ? 'No audit entries match these filters' : 'No audit logs yet')}
  </tbody></table></div></div>`;
}
S.msf = { status: 'all', search: '' }; let msT;
const loadMSips = () => safe(async () => { S.msips = await api(`/master/v3/sips?status=${S.msf.status}&search=${encodeURIComponent(S.msf.search)}`); }, 'sips');
function mSipStatus(k) { S.msf.status = k; loadMSips(); }
function mSipSearch(v) { S.msf.search = v; clearTimeout(msT); msT = setTimeout(loadMSips, 300); }
const vMSips = () => ph('SIP', 'Gold and silver SIPs across every shop.') + (S.msips ? sipView(S.msips, S.msf, 'mSipStatus', 'mSipSearch', true) : loading);

/* shop catalogue drawer, customer details, KYC details */
async function shopCatalogue(jid) {
  openDrawer('<div class="drawer-b"><div class="skeleton"></div></div>');
  try {
    const c = await api('/master/v3/catalogue?jeweller_id=' + jid); const name = jname(jid);
    openDrawer(`<div class="drawer-h"><div style="flex:1"><h3 style="font-size:18px">${esc(name)} · Catalogue</h3><div style="font-size:13px;color:var(--mute)">${c.products.length} products · live prices</div></div><button class="x" onclick="closeDrawer()">×</button></div>
      <div class="drawer-b" data-testid="shop-catalogue-drawer">${c.products.length ? c.products.map((p) => `<div class="card" style="display:flex;gap:14px;padding:14px;align-items:flex-start">
        <div class="thumb" style="width:84px;height:84px;flex-shrink:0;background-image:url('${esc(p.image_url)}')"></div>
        <div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(p.name)}</b><b class="num">${inr0(p.total_price)}</b></div>
          <div class="sub"><code>${esc(p.sku)}</code> · <span style="text-transform:capitalize">${esc(p.category.replace('-', ' '))}</span>${p.tag ? ' · ' + esc(p.tag) : ''}</div>
          <div class="kv"><span>Weight</span><b>${g4(p.grams)}</b></div><div class="kv"><span>Purity</span><b>${esc(p.purity)} (${p.purity_pct}%)</b></div>
          <div class="kv"><span>Rate</span><b>${inr(p.buy_rate)}/g</b></div><div class="kv"><span>Metal value</span><b>${inr0(p.metal_value)}</b></div><div class="kv"><span>Making ${p.making_pct}%</span><b>${inr0(p.making_amount)}</b></div>
          ${p.description ? `<div class="sub" style="margin-top:6px">${esc(p.description)}</div>` : ''}</div></div>`).join('') : '<div class="empty"><b>No products</b>This shop has not added any products yet.</div>'}</div>`);
  } catch (e) { closeDrawer(); toast(e.message, true); }
}
async function mCustomer(id) {
  openDrawer('<div class="drawer-b"><div class="skeleton"></div></div>');
  try { const d = await api('/master/v3/customers/' + id); customerDrawer(d, true);
    const c = d.customer; S.mcust = c; if (c.kyc_status !== 'not_submitted') $('#drawer .drawer-b').insertAdjacentHTML('afterbegin', `<button class="btn" onclick="mKycOpen()">${icon('kyc')} View KYC details</button>`);
  } catch (e) { closeDrawer(); toast(e.message, true); }
}
function mKycOpen() { const c = S.mcust; kycDetails(c, `/master/v3/kyc/${c.id}/photo`, 'master_token'); }
function mKycView(id) {
  const c = S.mkyc.find((x) => x.id === id);
  kycDetails(c, `/master/v3/kyc/${id}/photo`, 'master_token', c.kyc_status === 'pending' ? `<button class="btn danger" onclick="closeModal();mKyc('${id}',false)">Reject</button><button class="btn primary" onclick="closeModal();mKyc('${id}',true)">Approve</button>` : '');
}

/* Bullion cover bookings */
const loadMt5 = () => safe(async () => { S.mt5 = await api('/master/v3/mt5-bookings'); }, 'mt5');
function vMt5() {
  const head = ph('Bullion Cover', 'Every customer purchase is accumulated automatically. When the total reaches the minimum lot, a BUY cover order is placed on your bullion account.', `<button class="btn" onclick="mt5Positions()">${icon('eye')} Open positions</button> <button class="btn" onclick="mt5DryRun('gold')" id="mt5-dry-gold">Dry run: Gold (no order)</button> <button class="btn" onclick="mt5DryRun('silver')">Dry run: Silver (no order)</button> <button class="btn primary" onclick="mt5Retry()" id="mt5-retry">${icon('refresh')} Book now / retry</button>`);
  const m = S.mt5; if (!m) return head + loading; const c = m.config;
  const ok = m.bookings.filter((b) => b.status === 'booked'), bad = m.bookings.filter((b) => b.status === 'failed');
  return head + `${m.trading_locked ? '<div class="card pad section" style="border-color:#FDA29B;background:#FEF3F2"><b>🔒 Real-account cover trading is LOCKED by the owner.</b><div class="sub">No live cover order is sent automatically. Use "Dry run" to check account, contract and volume with the broker without placing an order.</div></div>' : ''}${!m.configured ? '<div class="note">Bullion desk link is not configured, so cover orders cannot be placed.</div>' : ''}
    <div class="grid g4">${kpi('Gold waiting', g4(m.pending.gold), `books ${c.min_volume} lot at ${g4(c.gold_lot_g * c.min_volume)} (${(m.book_symbols || m.symbols).gold})`, 'coin')}${kpi('Silver waiting', g4(m.pending.silver), `books ${c.min_volume} lot at ${g4(c.silver_lot_g * c.min_volume)} (${(m.book_symbols || m.symbols).silver})`, 'coin', 'gray')}
      ${kpi('Orders booked', ok.length, g4(ok.reduce((a, b) => a + b.grams, 0)) + ' covered', 'orders', 'green')}${kpi('Failed attempts', bad.length, bad[0] ? esc(bad[0].error.slice(0, 60)) : 'none', 'shield', bad.length ? 'red' : '')}</div>
    <div class="card pad section"><div style="font-weight:600;margin-bottom:12px">Cover booking settings</div><div class="grid g4" style="align-items:end">
      <div class="field"><label>Gold order contract</label><input class="input" id="m5gs" value="${esc(c.gold_symbol || '')}" placeholder="${esc(m.symbols.gold)}"></div>
      <div class="field"><label>Silver order contract</label><input class="input" id="m5ss" value="${esc(c.silver_symbol || '')}" placeholder="${esc(m.symbols.silver)}"></div>
      <div class="field"><label>Gold: grams in 1 lot</label><input class="input num" id="m5g" type="number" step="0.01" min="0.01" value="${c.gold_lot_g}"></div>
      <div class="field"><label>Silver: grams in 1 lot</label><input class="input num" id="m5s" type="number" step="1" min="1" value="${c.silver_lot_g}"></div>
      <div class="field"><label>Smallest volume</label><input class="input num" id="m5v" type="number" step="0.01" min="0.01" value="${c.min_volume}"></div>
      <div class="field"><label>Volume step</label><input class="input num" id="m5t" type="number" step="0.01" min="0.01" value="${c.step}"></div>
      <div class="field"><label>Largest volume per order</label><input class="input num" id="m5x" type="number" step="0.01" min="0.01" value="${c.max_volume}"></div>
      <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="m5e" ${c.enabled ? 'checked' : ''}> Auto-cover on</label>
      <div><button class="btn primary" onclick="mt5Save()" id="mt5-save">Save settings</button></div></div></div>
    <div class="card section"><div class="table-wrap"><table><thead><tr><th>When</th><th>Metal</th><th>Contract</th><th class="r">Volume</th><th class="r">Grams</th><th>Ticket</th><th>Status</th><th>Details</th></tr></thead><tbody>
    ${m.bookings.length ? m.bookings.map((b) => `<tr><td>${dt(b.created_at)}<div class="sub">${esc(b.trigger)}</div></td><td>${metalTag(b.metal)}</td><td><code>${esc(b.symbol)}</code></td><td class="r num">${b.volume}</td><td class="r num">${g4(b.grams)}</td><td><code>${esc(b.ticket || '—')}</code></td>
      <td>${b.status === 'booked' ? '<span class="badge green">Booked</span>' : '<span class="badge red">Failed</span>'}</td><td class="sub" style="max-width:320px">${esc((b.error || (b.price ? 'at ' + b.price : '')).replace(/MT5/gi, 'Bullion'))}</td></tr>`).join('') : emptyRow(8, 'No cover orders yet')}</tbody></table></div></div>`;
}
async function mt5Save() { try { await api('/master/v3/mt5-bookings/config', { method: 'PUT', body: { enabled: $('#m5e').checked, gold_lot_g: Number($('#m5g').value), silver_lot_g: Number($('#m5s').value), gold_symbol: ($('#m5gs').value || '').trim().toUpperCase(), silver_symbol: ($('#m5ss').value || '').trim().toUpperCase(), min_volume: Number($('#m5v').value), step: Number($('#m5t').value), max_volume: Number($('#m5x').value) } }); toast('Saved'); loadMt5(); } catch (e) { toast(e.message, true); } }
async function mt5Retry() { const b = $('#mt5-retry'); b.disabled = true; try { const r = await api('/master/v3/mt5-bookings/retry', { method: 'POST' }); const v = Object.values(r.result); toast(v.includes(true) ? 'Cover order booked' : v.includes(false) ? 'Broker refused the cover order — see details' : 'Not enough grams waiting for a full lot yet', v.includes(false)); loadMt5(); } catch (e) { toast(e.message, true); b.disabled = false; } }
async function mt5DryRun(metal) {
  try {
    const r = await api('/master/v3/mt5-bookings/dry-run?metal=' + metal, { method: 'POST' });
    const c = r.check || {}, a = c.account || {}, sp = c.spec || {};
    const row = (l, v) => `<div class="kv"><span>${l}</span><b>${v}</b></div>`;
    const yes = (v) => v ? '<span class="badge green">Yes</span>' : '<span class="badge red">No</span>';
    openModal(`<div class="modal-h"><div><h3>Dry run - ${metal === 'silver' ? 'Silver' : 'Gold'} (no order placed)</h3><p>${c.ok ? '<span class="badge green">Broker would ACCEPT this order</span>' : '<span class="badge red">Broker would REJECT this order</span>'} ${esc(c.message || c.error || '')}</p></div><button class="x" onclick="closeModal()">×</button></div>
      <div class="modal-b">
        <div style="font-weight:700;margin-bottom:6px">Account the order would go to</div>
        ${row('Login / Server', `${esc(a.login || '—')} · ${esc(a.server || '—')}`)}
        ${row('Name / Broker', `${esc(a.name || '')} · ${esc(a.company || '')}`)}
        ${row('Account type', a.account_type === 'REAL' ? '<span class="badge red">REAL</span>' : `<span class="badge amber">${esc(a.account_type || '—')}</span>`)}
        ${row('Balance / Free margin', `${a.balance ?? '—'} / ${a.margin_free ?? '—'} ${esc(a.currency || '')}`)}
        ${row('Trading allowed (not investor login)', yes(a.trade_allowed_by_broker))}
        ${row('Algo Trading button ON', yes(a.algo_trading_button_on))}
        ${row('Orders locked on RDP script', a.orders_locked_on_this_server ? '<span class="badge green">Locked</span>' : '<span class="badge red">Unlocked</span>')}
        ${row('Orders locked on app server', r.trading_locked ? '<span class="badge green">Locked</span>' : '<span class="badge red">Unlocked</span>')}
        <div style="font-weight:700;margin:12px 0 6px">The order that would be sent</div>
        ${row('Symbol', `<code>${esc(r.symbol)}</code> ${esc(sp.description || '')}`)}
        ${row('Side / Volume', `BUY · ${r.volume} lot (app counts 1 lot = ${r.lot_g} g → ${r.grams_covered} g)`)}
        ${row('Broker contract size (1 lot)', `${sp.contract_size ?? '—'} · min ${sp.volume_min ?? '—'} · step ${sp.volume_step ?? '—'}`)}
        ${row('Live bid / ask', `${sp.bid ?? '—'} / ${sp.ask ?? '—'}`)}
        ${row('Margin needed', c.margin_required ?? '—')}
        ${row('Free margin after', c.margin_free_after ?? '—')}
        ${row('Pending in app', `${r.pending_grams} g`)}
        <div class="note" style="margin-top:10px">Check that "1 lot" in the app (${r.lot_g} g) matches the broker contract size before unlocking. Nothing was sent to the market.</div>
      </div>`);
  } catch (e) { toast(e.message, true); }
}
async function mt5Positions() { try { const p = await api('/master/v3/mt5-positions'); openModal(`<div class="modal-h"><h3>Open cover positions</h3><button class="x" onclick="closeModal()">×</button></div><div class="modal-b">${Array.isArray(p) && p.length ? `<table><thead><tr><th>Ticket</th><th>Contract</th><th>Type</th><th class="r">Volume</th><th class="r">Open price</th><th class="r">P/L</th></tr></thead><tbody>${p.map((x) => `<tr><td>${esc(x.ticket)}</td><td>${esc(x.symbol)}</td><td>${esc(x.type)}</td><td class="r">${x.volume}</td><td class="r">${x.price_open}</td><td class="r">${inr(x.profit)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No open positions</div>'}</div>`, true); } catch (e) { toast(e.message, true); } }

/* Shop dues (what each shop owes Master) */
const loadDues = () => safe(async () => { S.dues = await api('/master/v3/dues'); }, 'dues');
function vDues() {
  const head = ph('Shop Dues', 'Each shop pays Master the metal value + GST of every customer purchase (keeping its commission), plus its KYC charges. Record payments here, also advance payments: the balance updates on the shop panel too.');
  const d = S.dues; if (!d) return head + loading; const t = d.totals;
  return head + `<div class="grid g4">${kpi('Total payable by shops', inr0(t.payable), `collected ${inr0(t.collected)} − commission ${inr0(t.commission)} + KYC ${inr0(t.kyc_charges || 0)}`, 'wallet')}${kpi('Received', inr0(t.paid), 'all payments entered', 'check', 'green')}${kpi('Remaining to receive', inr0(t.remaining), t.advance > 0 ? `shops also hold ${inr0(t.advance)} in advance` : 'across all shops', 'invoice', t.remaining > 0 ? 'red' : 'green')}${kpi('GST inside dues', inr0(t.gst), 'payable by Master', 'commission', 'blue')}</div>
    <div class="card section"><div class="table-wrap"><table><thead><tr><th>Shop</th><th class="r">Orders</th><th class="r">Collected</th><th class="r">Commission</th><th class="r">KYC charges</th><th class="r">Payable</th><th class="r">Paid</th><th class="r">Remaining</th><th>Last paid</th><th></th></tr></thead><tbody>
    ${d.shops.map((x) => `<tr class="click" onclick="openDues('${x.id}')" data-dues="${x.id}"><td><b>${esc(x.shop)}</b></td><td class="r num">${x.orders}</td><td class="r num">${inr0(x.collected)}</td><td class="r num">${inr0(x.commission)}</td><td class="r num">${inr0(x.kyc_charges || 0)}</td><td class="r num">${inr0(x.payable)}</td><td class="r num">${inr0(x.paid)}</td>
      <td class="r num">${x.remaining < 0 ? `<b style="color:#067647">${inr0(-x.remaining)}</b><div class="sub">advance</div>` : `<b style="color:${x.remaining > 0 ? '#B42318' : 'inherit'}">${inr0(x.remaining)}</b>`}</td><td>${esc(x.last_paid_on || '—')}</td><td class="r" onclick="event.stopPropagation()"><button class="btn sm primary" onclick="duesPayForm('${x.id}')" data-dues-pay="${x.id}">+ Record payment</button></td></tr>`).join('')}</tbody></table></div></div>`;
}
async function openDues(jid) {
  openDrawer('<div class="drawer-b"><div class="skeleton"></div></div>');
  try {
    const d = await api('/master/v3/dues/' + jid); S.duesOpen = jid;
    openDrawer(`<div class="drawer-h"><div style="flex:1"><h3 style="font-size:18px">${esc(d.summary.shop)} · Dues</h3><div style="font-size:13px;color:var(--mute)">Remaining ${inr(d.summary.remaining)}</div></div><button class="btn sm primary" onclick="duesPayForm('${jid}')">+ Record payment</button><button class="x" onclick="closeDrawer()">×</button></div>
      <div class="drawer-b" data-testid="dues-drawer">${duesDetail(d, true)}</div>`);
  } catch (e) { closeDrawer(); toast(e.message, true); }
}
function duesPayForm(jid) {
  const x = (S.dues?.shops || []).find((s) => s.id === jid) || {};
  openModal(`<div class="modal-h"><div><h3>Record payment</h3><p>${esc(x.shop || '')} · remaining ${inr(x.remaining || 0)}</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b" data-testid="dues-pay-modal"><div class="grid g2">
      <div class="field"><label>Amount received (₹)</label><input class="input num" id="dpa" type="number" min="1" step="0.01" value="${x.remaining > 0 ? x.remaining : ''}"></div>
      <div class="field"><label>Date</label><input class="input" id="dpd" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div class="field"><label>Reference / UTR</label><input class="input" id="dpr" maxlength="120" placeholder="e.g. UTR 4521…"></div>
      <div class="field"><label>Note</label><input class="input" id="dpn" maxlength="500" placeholder="optional"></div></div></div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="dp-save" onclick="duesPay('${jid}')">Save payment</button></div>`);
}
async function duesPay(jid) {
  const amount = Number($('#dpa').value); if (!(amount > 0)) return toast('Enter the amount received', true);
  $('#dp-save').disabled = true;
  try {
    const r = await api(`/master/v3/dues/${jid}/payments`, { method: 'POST', body: { amount, paid_on: $('#dpd').value, reference: $('#dpr').value, note: $('#dpn').value } });
    closeModal(); toast(r.remaining < 0 ? `Saved. Advance balance ${inr(-r.remaining)}` : `Saved. Remaining ${inr(r.remaining)}`); await loadDues(); if (S.duesOpen === jid) openDues(jid);
  } catch (e) { toast(e.message, true); $('#dp-save').disabled = false; }
}
async function duesDelPay(pid) { if (!confirm('Remove this payment entry?')) return; try { await api('/master/v3/dues/payments/' + pid, { method: 'DELETE' }); toast('Payment removed'); await loadDues(); if (S.duesOpen) openDues(S.duesOpen); } catch (e) { toast(e.message, true); } }

/* ── Messages (master): to customers' app inbox, or as an update inside shop panels ── */
const loadMMsg = () => safe(async () => { S.mmsg = await api('/master/v3/messages'); }, 'messages');
function vMMsg() {
  const head = ph('Messages', 'Write to customers\' app inbox, or post an update that shop owners see in their panel.');
  const d = S.mmsg; if (!d) return head + loading;
  const to = (x) => x.audience === 'shops' ? (x.shop ? `Shop: ${esc(x.shop)}` : 'All shops') : (x.sender === 'shop' ? `${esc(x.sender_name)} → ${esc(x.target || 'its customers')}` : `Customers of ${esc(x.shop || 'all shops')}`);
  return head + `<div class="card"><div class="card-h"><h3>New message</h3></div><div style="padding:20px" class="grid g3">
      <div class="field"><label>Send to</label><select class="select" id="mm_aud"><option value="shops">Shop owners (update in the shop panel)</option><option value="customers">Customers (app inbox)</option></select></div>
      <div class="field"><label>Shop</label><select class="select" id="mm_shop"><option value="">All shops</option>${d.shops.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Title</label><input class="input" id="mm_title" maxlength="120" placeholder="e.g. New feature: invoices"></div>
      <div class="field" style="grid-column:1/-1"><label>Message</label><textarea class="input" id="mm_body" rows="3" maxlength="1000"></textarea></div>
      <div><button class="btn primary" id="mm-send" onclick="mMsgSend()">Send</button></div>
    </div></div>
  <div class="card section"><div class="card-h"><h3>Sent messages</h3><span class="badge plain">${d.messages.length}</span></div><div class="table-wrap"><table><thead><tr><th>When</th><th>From</th><th>To</th><th>Message</th><th class="r">Reach</th><th>Read by</th><th></th></tr></thead><tbody>
    ${d.messages.length ? d.messages.map((x) => `<tr><td style="white-space:nowrap">${dt(x.created_at)}</td><td>${x.sender === 'master' ? '<span class="badge plain">Master</span>' : '<span class="badge plain">Shop</span>'}</td><td>${to(x)}</td>
      <td><b>${esc(x.title)}</b><div class="sub" style="white-space:pre-wrap">${esc(x.message)}</div></td><td class="r num">${x.recipients}</td>
      <td>${x.audience === 'shops' ? ((x.read_by || []).length ? x.read_by.map((r) => `<div class="sub">✓ ${esc(r.shop)}</div>`).join('') : '<span class="sub">Nobody yet</span>') : '<span class="sub">—</span>'}</td>
      <td class="r">${x.audience === 'shops' ? `<button class="btn sm danger" onclick="mMsgWithdraw('${esc(x.id)}')">Withdraw</button>` : ''}</td></tr>`).join('') : emptyRow(7, 'Nothing sent yet')}</tbody></table></div></div>`;
}
async function mMsgSend() {
  const body = { audience: $('#mm_aud').value, jeweller_id: $('#mm_shop').value, title: $('#mm_title').value.trim(), message: $('#mm_body').value.trim() };
  if (body.title.length < 3 || body.message.length < 3) return toast('Write a title and a message', true);
  const who = body.audience === 'shops' ? (body.jeweller_id ? 'this shop' : 'ALL shops') : (body.jeweller_id ? 'ALL customers of this shop' : 'ALL customers of ALL shops');
  if (!confirm(`Send this message to ${who}?`)) return;
  const b = $('#mm-send'); b.disabled = true;
  try { const r = await api('/master/v3/messages', { method: 'POST', body }); toast(`Sent to ${r.recipients} ${body.audience === 'shops' ? 'shop' : 'customer'}${r.recipients === 1 ? '' : 's'}`); loadMMsg(); } catch (e) { toast(e.message, true); b.disabled = false; }
}
async function mMsgWithdraw(id) {
  if (!confirm('Remove this update from the shop panels?')) return;
  try { await api(`/master/v3/messages/${id}/withdraw`, { method: 'POST' }); toast('Update withdrawn'); loadMMsg(); } catch (e) { toast(e.message, true); }
}

/* ── Platform E-mail (master SMTP for Shop Panel password resets) ── */
S.mmail = null;
const loadMmail = () => safe(async () => { S.mmail = await api('/master/mail'); }, 'mail');
function vMmail() {
  const head = ph('Platform Email', 'Connect a Vaultra sender mailbox to e-mail Shop Panel password reset codes to shop owners.');
  const d = S.mmail; if (!d) return head + loading;
  const m = d.email, p = d.presets[m.preset] || d.presets.gmail, custom = m.preset === 'custom';
  const inp = (id, val, phTxt = '', extra = '') => `<input class="input" id="${id}" value="${esc(val ?? '')}" placeholder="${esc(phTxt)}" ${extra}>`;
  const sw = (id, on) => `<label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span></span></label>`;
  return head + `<div class="note gray section">${icon('mail')}<span><b>How Shop Panel Forgot Password sends codes:</b> Reset e-mails go from this Platform Email mailbox first. If Platform Email is not set yet, it falls back to the shop's own SMTP (Invoices & E-mail) or sends a Mobile OTP via Hanu OTP.</span></div>
  <div class="card pad section"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <h3 class="card-t" style="margin:0">Sender mailbox ${m.connected ? (m.verified_at ? '<span class="badge green">Connected & tested</span>' : '<span class="badge amber">Saved — send a test</span>') : '<span class="badge red">Not connected</span>'}</h3>
      <button class="btn sm primary" id="mm_save" onclick="mmailSave()">Save e-mail settings</button></div>
    <div class="grid g3" style="margin-top:12px">
      <div class="field"><label>E-mail provider</label><select class="select" id="mm_preset" onchange="mmailPreset(this.value)">${Object.entries(d.presets).map(([k, x]) => `<option value="${k}" ${k === m.preset ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>
      <div class="field"><label>Your e-mail address</label>${inp('mm_user', m.username, 'noreply@vaultragold.com', 'type="email" maxlength="200" autocomplete="off"')}</div>
      <div class="field"><label>App password ${m.password_saved ? '<span class="sub">(saved — leave empty to keep)</span>' : ''}</label><input class="input" id="mm_pass" type="password" autocomplete="new-password" placeholder="Paste the app password"></div>
      ${custom ? `<div class="field"><label>Mail server (SMTP)</label>${inp('mm_host', m.host, 'smtp.yourprovider.com', 'maxlength="253"')}</div>
      <div class="field"><label>Port</label><select class="select" id="mm_port"><option value="587" ${m.port !== 465 ? 'selected' : ''}>587 (STARTTLS)</option><option value="465" ${m.port === 465 ? 'selected' : ''}>465 (SSL)</option></select></div><div></div>` : ''}
      <div class="field"><label>Sender name owners see</label>${inp('mm_from', m.from_name, 'Vaultra Gold', 'maxlength="120"')}</div>
      <div class="field"><label>Replies go to <span class="sub">(optional)</span></label>${inp('mm_reply', m.reply_to, 'support@vaultragold.com', 'type="email" maxlength="200"')}</div>
    </div>
    <div class="sub" style="margin-top:10px;padding:10px 12px;border:1px solid var(--line2);border-radius:9px"><b>How to get the app password:</b> ${esc(p.help)}</div>
    <div class="ctl-row" style="margin-top:12px"><div><b>Platform e-mail is on</b><div class="sub">Used for Shop Panel Forgot Password OTP e-mails</div></div>${sw('mm_on', m.enabled)}</div>
    <div class="ctl-row"><div><b>Send a test e-mail</b><div class="sub">Save first, then send a test to confirm SMTP delivery works.</div></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end"><input class="input" id="mm_test" type="email" placeholder="you@vaultragold.com" value="${esc(m.username)}" style="max-width:240px"><button class="btn" id="mm-test-btn" onclick="mmailTest()" ${m.connected ? '' : 'disabled'}>Send test</button></div></div>
  </div>`;
}
const mmVal = (id) => ($('#' + id)?.value || '').trim();
function mmailBody() {
  return { preset: mmVal('mm_preset'), host: mmVal('mm_host'), port: Number(mmVal('mm_port') || 587), security: mmVal('mm_port') === '465' ? 'ssl' : 'starttls',
    username: mmVal('mm_user'), password: $('#mm_pass')?.value || '', from_name: mmVal('mm_from'), reply_to: mmVal('mm_reply'), enabled: !!$('#mm_on')?.checked, auto_invoice: false };
}
function mmailPreset(k) { const b = mmailBody(); Object.assign(S.mmail.email, { preset: k, username: b.username, from_name: b.from_name, reply_to: b.reply_to, enabled: b.enabled }); render(); }
async function mmailSave() {
  const b = $('#mm_save'); if (b) b.disabled = true;
  try { S.mmail = await api('/master/mail', { method: 'PUT', body: mmailBody() }); toast('Platform e-mail saved. Send a test to confirm.'); render(); }
  catch (e) { toast(e.message, true); if (b) b.disabled = false; }
}
async function mmailTest() {
  const to = mmVal('mm_test'); if (!isEmail(to)) return toast('Enter a valid e-mail address for the test', true);
  const b = $('#mm-test-btn'); if (b) { b.disabled = true; b.textContent = 'Sending…'; }
  try { const r = await api('/master/mail/test', { method: 'POST', body: { to } }); S.mmail.email = r.email; toast(r.message); render(); }
  catch (e) { toast(e.message, true); if (b) { b.disabled = false; b.textContent = 'Send test'; } }
}

/* ── Admin Users: extra logins for this console (main admin only) ─────────────────────────────────────────────
   "Customer details hidden" = the same console, but the server never sends that login a customer's name, phone,
   wallet ID, KYC or invoice (*** in lists), and it cannot open a shop's panel. */
const ADMIN_ROLE = { owner: ['Everything', 'green'], no_customers: ['Customer details hidden', 'amber'] };
const loadAdmins = () => safe(async () => { S.admins = await api('/master/admins'); }, 'admins');
function vAdmins() {
  const head = ph('Admin Users', 'Extra logins for this Master Console. A login with customer details hidden can do the same work here, but never sees a customer’s name, phone, wallet ID, KYC or invoice, and cannot open a shop’s panel.',
    `<button class="btn primary" onclick="adminAdd()" id="admin-add-btn">+ Add user</button>`);
  const a = S.admins; if (!a) return head + loading;
  return head + `<div class="card"><div class="table-wrap"><table><thead><tr><th>Name</th><th>User ID</th><th>Can see</th><th>Added</th><th></th></tr></thead><tbody>
    ${a.length ? a.map((x) => { const r = ADMIN_ROLE[x.role] || ADMIN_ROLE.no_customers; return `<tr><td><b>${esc(x.name)}</b>${x.you ? ' <span class="badge plain">You</span>' : ''}</td><td><code>${esc(x.username)}</code></td>
      <td><span class="badge ${r[1]} plain">${r[0]}</span></td><td>${dOnly(x.created_at)}</td>
      <td class="r">${x.you ? '<span class="sub">Use the 🔑 button below to change your password</span>' : `<div style="display:flex;gap:6px;justify-content:flex-end"><button class="btn sm" onclick="adminPw('${x.id}')">Password</button><button class="btn sm danger" onclick="adminDel('${x.id}')">Remove</button></div>`}</td></tr>`; }).join('') : emptyRow(5, 'No logins yet')}
    </tbody></table></div></div>`;
}
function adminGenPw(id) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const rnd = new Uint32Array(14); crypto.getRandomValues(rnd);
  let out = ''; for (let i = 0; i < 14; i++) out += chars[rnd[i] % chars.length];
  const el = $('#' + id); if (el) el.value = out.slice(0, 6) + '7' + out.slice(6) + 'k';
}
function adminAdd() {
  openModal(`<div class="modal-h"><div><h3>Add a login</h3><p>You choose the user ID and the password, then give them to that person.</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b">
      <div class="field"><label>Name</label><input class="input" id="au_name" placeholder="e.g. Support desk" maxlength="120"></div>
      <div class="field"><label>User ID <span class="sub">(small letters and numbers)</span></label><input class="input" id="au_user" placeholder="e.g. support1" maxlength="60" autocomplete="off"></div>
      <div class="field"><label>Password <span class="sub">(min 10 chars, letters + numbers)</span></label>
        <div style="display:flex;gap:8px"><input class="input" id="au_pw" type="text" autocomplete="new-password"><button class="btn" type="button" onclick="adminGenPw('au_pw')">Generate</button></div></div>
      <div class="field"><label>What this login can see</label><select class="select" id="au_role"><option value="no_customers" selected>Everything except customer details (hidden)</option><option value="owner">Everything, like you</option></select></div>
      <div class="sub">Write the password down now: it is never shown again. You can set a new one any time from this page.</div>
    </div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="au-save" onclick="adminSave()">Create login</button></div>`);
}
async function adminSave() {
  const body = { name: $('#au_name').value.trim(), username: $('#au_user').value.trim().toLowerCase(), password: $('#au_pw').value, role: $('#au_role').value };
  if (body.username.length < 3) return toast('Enter a user ID of at least 3 characters', true);
  if (body.password.length < 10) return toast('Use at least 10 characters with letters and numbers', true);
  const b = $('#au-save'); b.disabled = true;
  try { await api('/master/admins', { method: 'POST', body }); closeModal(); toast(`Login "${body.username}" created`); loadAdmins(); }
  catch (e) { toast(e.message, true); b.disabled = false; }
}
function adminPw(id) {
  const a = (S.admins || []).find((x) => x.id === id); if (!a) return;
  openModal(`<div class="modal-h"><div><h3>New password</h3><p>${esc(a.name)} · user ID: <code>${esc(a.username)}</code></p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b"><div class="field"><label>New password <span class="sub">(min 10 chars, letters + numbers)</span></label>
      <div style="display:flex;gap:8px"><input class="input" id="ap_pw" type="text" autocomplete="new-password"><button class="btn" type="button" onclick="adminGenPw('ap_pw')">Generate</button></div></div></div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="ap-save" onclick="adminPwSave('${id}')">Update password</button></div>`);
}
async function adminPwSave(id) {
  const pw = $('#ap_pw').value; if (pw.length < 10) return toast('Use at least 10 characters with letters and numbers', true);
  const b = $('#ap-save'); b.disabled = true;
  try { await api(`/master/admins/${id}/password`, { method: 'POST', body: { new_password: pw } }); closeModal(); toast('Password updated'); }
  catch (e) { toast(e.message, true); b.disabled = false; }
}
async function adminDel(id) {
  const a = (S.admins || []).find((x) => x.id === id); if (!a) return;
  if (!confirm(`Remove the login "${a.username}"? It is signed out at once and cannot sign in again.`)) return;
  try { await api(`/master/admins/${id}`, { method: 'DELETE' }); toast('Login removed'); loadAdmins(); } catch (e) { toast(e.message, true); }
}
