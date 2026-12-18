/* Shop panel v4: Gold Schemes, Coins, Contact & social links, product photos (up to 5), customer profile documents */

/* ── shared: multi-photo picker (uploads convert to WebP on the server) ── */
const MAX_PHOTOS = 5;
function photoStrip(list, onRemoveFn) {
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">${list.map((u, i) => `<div style="position:relative">
      <div class="thumb" style="background-image:url('${esc(u)}');width:72px;height:72px"></div>
      ${i === 0 ? '<span class="badge gold" style="position:absolute;left:4px;bottom:4px;font-size:9px;padding:1px 5px">Main</span>' : ''}
      <button type="button" class="btn sm" style="position:absolute;top:-8px;right:-8px;width:22px;height:22px;padding:0;border-radius:50%" onclick="${onRemoveFn}(${i})" title="Remove">×</button></div>`).join('')}</div>`;
}
async function uploadPhotos(files, have) {
  const room = MAX_PHOTOS - have;
  const pick = Array.from(files || []).slice(0, Math.max(0, room));
  if (files && files.length > room) toast(`Up to ${MAX_PHOTOS} photos — extra files skipped`, true);
  const out = [];
  for (const f of pick) out.push(await uploadImage(f, 'jeweller_token', '/jeweller/v3/upload'));
  return out;
}

/* ── catalogue: add product with up to 5 photos + edit photos of any product ── */
function addProduct2() {
  S.newPhotos = [];
  openModal(`<div class="modal-h"><div><h3>Add product</h3><p>Appears in the app's Jewellery tab right away · up to ${MAX_PHOTOS} photos</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b grid g2">
      <div class="field" style="grid-column:1/-1"><label>Name</label><input class="input" id="pn" placeholder="Heritage Necklace"></div>
      <div class="field"><label>Category</label><select class="select" id="pc">${CATS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></div>
      <div class="field"><label>Tag (optional)</label><input class="input" id="pt" placeholder="Bestseller"></div>
      <div class="field"><label>Weight (grams)</label><input class="input" id="pg" type="number" step="0.01" min="0.01"></div>
      <div class="field"><label>Purity</label><select class="select" id="pp"><option value="24K">24K Gold · 100%</option><option value="22K" selected>22K Gold · 91.67%</option><option value="18K">18K Gold · 75%</option><option value="999">999 Silver</option></select></div>
      <div class="field"><label>Making %</label><input class="input" id="pm" type="number" min="0" max="40" step="0.5" value="12"></div>
      <div class="field" style="grid-column:1/-1"><label>Photos (any format — saved as fast WebP)</label>
        <input class="input" id="pf" type="file" accept="image/*" multiple style="padding-top:8px" onchange="addNewPhotos(this)">
        <div id="new-photos">${photoStrip(S.newPhotos, 'rmNewPhoto')}</div></div>
      <div class="field" style="grid-column:1/-1"><label>Description (optional)</label><input class="input" id="pd"></div>
    </div><div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="save-product" onclick="saveProduct2()">Add product</button></div>`);
}
async function addNewPhotos(inp) {
  try { S.newPhotos = S.newPhotos.concat(await uploadPhotos(inp.files, S.newPhotos.length)); } catch (e) { toast(e.message, true); }
  inp.value = ''; const box = $('#new-photos'); if (box) box.innerHTML = photoStrip(S.newPhotos, 'rmNewPhoto');
}
function rmNewPhoto(i) { S.newPhotos.splice(i, 1); const box = $('#new-photos'); if (box) box.innerHTML = photoStrip(S.newPhotos, 'rmNewPhoto'); }
async function saveProduct2() {
  const b = $('#save-product'); b.disabled = true; b.textContent = 'Saving…';
  try {
    if (!$('#pn').value.trim() || !(Number($('#pg').value) > 0)) throw new Error('Enter the product name and weight');
    await api('/jeweller/products', { method: 'POST', body: { name: $('#pn').value, category: $('#pc').value, tag: $('#pt').value, grams: Number($('#pg').value), making_pct: Number($('#pm').value), purity: $('#pp').value, images: S.newPhotos, image_url: S.newPhotos[0] || '', description: $('#pd').value } });
    closeModal(); toast('Product added'); loadCat(); if (S.tab === 'coins') loadCat();
  } catch (e) { toast(e.message, true); b.disabled = false; b.textContent = 'Add product'; }
}
function editPhotos(id) {
  const p = (S.cat && S.cat.products || []).find((x) => x.id === id); if (!p) return;
  S.editPhotos = { id, list: (p.images && p.images.length ? p.images : (p.image_url && !p.image_url.includes('/admin/assets/') ? [p.image_url] : [])).slice(0, MAX_PHOTOS) };
  openModal(`<div class="modal-h"><div><h3>Photos · ${esc(p.name)}</h3><p>Up to ${MAX_PHOTOS} photos. The first one is the main photo in the app.</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b"><input class="input" type="file" accept="image/*" multiple style="padding-top:8px" onchange="addEditPhotos(this)">
      <div id="edit-photos">${photoStrip(S.editPhotos.list, 'rmEditPhoto')}</div></div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="save-photos" onclick="saveEditPhotos()">Save photos</button></div>`);
}
async function addEditPhotos(inp) {
  try { S.editPhotos.list = S.editPhotos.list.concat(await uploadPhotos(inp.files, S.editPhotos.list.length)); } catch (e) { toast(e.message, true); }
  inp.value = ''; const box = $('#edit-photos'); if (box) box.innerHTML = photoStrip(S.editPhotos.list, 'rmEditPhoto');
}
function rmEditPhoto(i) { S.editPhotos.list.splice(i, 1); const box = $('#edit-photos'); if (box) box.innerHTML = photoStrip(S.editPhotos.list, 'rmEditPhoto'); }
async function saveEditPhotos() {
  const b = $('#save-photos'); b.disabled = true;
  try { await api(`/jeweller/v3/products/${S.editPhotos.id}/images`, { method: 'PUT', body: { images: S.editPhotos.list } }); closeModal(); toast('Photos saved'); loadCat(); }
  catch (e) { toast(e.message, true); b.disabled = false; }
}

/* ── Coins (shown on the app home in a "Coins" row) ── */
function vCoins() {
  const head = `<div class="page-head"><div><h2>Coins</h2><p>Gold and silver coins shown on the app home screen. Price follows the live rate: weight × live rate + making charge (₹ per coin).</p></div><button class="btn gold" onclick="addCoin()" id="add-coin">${icon('plus')} Add coin</button></div>`;
  const c = S.cat; if (!c) return head + loading;
  const coins = c.products.filter((p) => p.category === 'coins');
  return head + `<div class="card"><div class="table-wrap"><table><thead><tr><th>Photo</th><th>Coin</th><th>Metal</th><th class="r">Weight</th><th class="r">Rate / g</th><th>Making (₹ per coin)</th><th class="r">Price in app</th><th></th></tr></thead><tbody>
    ${coins.length ? coins.map((p) => `<tr><td><div class="thumb" style="background-image:url('${esc(p.image_url)}')"></div><div class="sub">${(p.images || []).length} photo(s)</div></td>
      <td><b>${esc(p.name)}</b>${p.tag ? `<div class="sub">${esc(p.tag)}</div>` : ''}</td>
      <td>${p.metal === 'silver' ? '<span class="badge">Silver 999</span>' : `<span class="badge gold">Gold ${esc(p.purity)}</span>`}</td>
      <td class="r num">${g4(p.grams)}</td><td class="r num">${inr(p.buy_rate)}</td>
      <td><div style="display:flex;gap:6px;align-items:center"><div class="prefix" style="width:110px"><span>₹</span><input class="input num" type="number" min="0" step="1" value="${p.making_charges || 0}" id="mk_${p.id}"></div><button class="btn sm" onclick="setCoinMaking('${p.id}',$('#mk_${p.id}').value)">Set</button></div></td>
      <td class="r num"><b>${inr0(p.total_price)}</b><div class="sub">metal ${inr0(p.metal_value)} + making ${inr0(p.making_amount)}</div></td>
      <td class="r" style="white-space:nowrap"><button class="btn sm" onclick="editPhotos('${p.id}')">Photos</button> <button class="btn sm danger" onclick="delProduct('${p.id}')">Remove</button></td></tr>`).join('')
      : emptyRow(8, 'No coins yet', 'Add 1g, 2g, 5g, 10g gold coins or silver coins — they appear on the app home.')}
    </tbody></table></div></div>`;
}
function addCoin() {
  S.newPhotos = [];
  openModal(`<div class="modal-h"><div><h3>Add coin</h3><p>Shown in the "Coins" row on the app home</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b grid g2">
      <div class="field"><label>Metal & purity</label><select class="select" id="cn_pur" onchange="coinName()"><option value="24K">Gold 24K (999)</option><option value="22K">Gold 22K (916)</option><option value="999">Silver 999</option></select></div>
      <div class="field"><label>Weight (grams)</label><input class="input" id="cn_g" type="number" step="0.001" min="0.1" value="1" oninput="coinName()"></div>
      <div class="field" style="grid-column:1/-1"><label>Name</label><input class="input" id="cn_name" value="1g Gold Coin 24K"></div>
      <div class="field"><label>Making charge (₹ per coin)</label><div class="prefix"><span>₹</span><input class="input" id="cn_mk" type="number" min="0" step="1" value="250"></div><div class="hint">Added to the price: weight × live rate + this amount</div></div>
      <div class="field"><label>Tag (optional)</label><input class="input" id="cn_tag" placeholder="Lakshmi · BIS Hallmarked"></div>
      <div class="field" style="grid-column:1/-1"><label>Photos (up to ${MAX_PHOTOS})</label><input class="input" type="file" accept="image/*" multiple style="padding-top:8px" onchange="addNewPhotos(this)"><div id="new-photos"></div></div>
    </div><div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="save-coin" onclick="saveCoin()">Add coin</button></div>`);
}
function coinName() { const pur = $('#cn_pur').value, g = $('#cn_g').value || 1; $('#cn_name').value = pur === '999' ? `${g}g Silver Coin 999` : `${g}g Gold Coin ${pur}`; }
async function setCoinMaking(id, v) {
  const n = Number(v); if (!(n >= 0)) return toast('Enter the making charge in rupees', true);
  try { await api(`/jeweller/v3/products/${id}/making`, { method: 'PUT', body: { making_charges: n } }); toast(`Making set to ₹${n} per coin`); loadCat(); } catch (e) { toast(e.message, true); }
}
async function saveCoin() {
  const b = $('#save-coin'); b.disabled = true;
  try {
    const g = Number($('#cn_g').value);
    if (!(g > 0) || !$('#cn_name').value.trim()) throw new Error('Enter the coin weight and name');
    await api('/jeweller/products', { method: 'POST', body: { name: $('#cn_name').value.trim(), category: 'coins', tag: $('#cn_tag').value, grams: g, making_pct: 0, making_charges: Number($('#cn_mk').value || 0), purity: $('#cn_pur').value, images: S.newPhotos, image_url: S.newPhotos[0] || '', description: `${$('#cn_name').value.trim()} · BIS Hallmarked` } });
    closeModal(); toast('Coin added — live in the app'); loadCat();
  } catch (e) { toast(e.message, true); b.disabled = false; }
}

/* ── Gold Schemes ── */
async function loadSchemes() {
  try { const [a, b] = await Promise.all([api('/jeweller/v3/schemes'), api('/jeweller/v3/scheme-enrollments')]); S.schemes = a.schemes; S.schemeMembers = b.enrollments; }
  catch (e) { toast(e.message, true); }
  if (S.tab === 'schemes') render();
}
const schemeQuote = (amt, months, pct) => ({ total: amt * months, benefit: amt * pct / 100, worth: amt * months + amt * pct / 100 });
function vSchemes() {
  const head = `<div class="page-head"><div><h2>Gold Schemes</h2><p>Your own monthly instalment plans. Customers see them in the app under Gold SIP → Gold Schemes, join, and pay every month online (or at your counter).</p></div><button class="btn gold" onclick="schemeEditor()" id="add-scheme">${icon('plus')} New scheme</button></div>`;
  if (!S.schemes) return head + loading;
  const mem = S.schemeMembers || [];
  const act = mem.filter((m) => m.status === 'active').length, mat = mem.filter((m) => m.status === 'matured').length;
  const collected = mem.reduce((a, m) => a + (m.paid_total || 0), 0);
  return head + `<div class="grid g4" style="margin-bottom:16px">
      ${kpi('Schemes', S.schemes.filter((s) => s.is_active).length, `${S.schemes.length} total`, 'catalogue')}
      ${kpi('Active members', act, 'paying monthly', 'customers', 'green')}
      ${kpi('Matured', mat, 'ready to redeem at the store', 'check', 'blue')}
      ${kpi('Collected', inr0(collected), 'all instalments', 'wallet')}</div>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px">
      ${S.schemes.length ? S.schemes.map((s) => `<div class="card" style="overflow:hidden">
        ${s.banner_url ? `<div style="height:140px;background:#1A1710 url('${esc(s.banner_url)}') center/cover"></div>` : `<div style="height:140px;background:linear-gradient(135deg,#3A2B12,#8A6E1C);display:grid;place-items:center;color:#F5E6C8;font-weight:700;font-size:20px;text-align:center;padding:12px">${esc(s.name)}</div>`}
        <div style="padding:14px 16px">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start"><div><b style="font-size:15px">${esc(s.name)}</b><div class="sub">${esc(s.tagline || '')}</div></div>${s.is_active ? '<span class="badge green">Live in app</span>' : '<span class="badge">Hidden</span>'}</div>
          <div class="sub" style="margin-top:8px;line-height:1.6">From <b>${inr0(s.min_installment)}</b>/month (multiples of ${inr0(s.installment_step)}) · <b>${s.months}</b> instalments · benefit <b>${s.benefit_pct}%</b> of one instalment<br>
          Example: pay ${inr0(s.example.total_payment)} → buy jewellery worth <b>${inr0(s.example.worth)}</b> · ${s.members} member(s)</div>
          <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap"><button class="btn sm primary" onclick="schemeEditor('${s.id}')">Edit</button><button class="btn sm" onclick="S.schemeFilter='${s.id}';render()">Members</button><button class="btn sm danger" onclick="delScheme('${s.id}')">${s.members ? 'Hide' : 'Delete'}</button></div>
        </div></div>`).join('') : `<div class="card"><div class="empty"><b>No schemes yet</b>Create your first plan, e.g. "Suvarna Samruddhi: pay 11 months, get 1 month free".</div></div>`}
    </div>
    ${schemeMembersCard()}`;
}
function schemeMembersCard() {
  const all = S.schemeMembers || []; const f = S.schemeFilter || '';
  const list = f ? all.filter((m) => m.scheme_id === f) : all;
  const sname = f ? ((S.schemes || []).find((s) => s.id === f) || {}).name : '';
  return `<div class="card section"><div class="card-h"><div><h3>Members ${sname ? '· ' + esc(sname) : ''}</h3><p>Record counter payments, and mark plans redeemed when the customer buys jewellery.</p></div>${f ? `<button class="btn sm" onclick="S.schemeFilter='';render()">Show all</button>` : ''}</div>
    <div class="table-wrap"><table><thead><tr><th>Customer</th><th>Scheme</th><th>Account</th><th class="r">Instalment</th><th>Paid</th><th class="r">Paid total</th><th class="r">Worth at maturity</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.length ? list.map((m) => `<tr><td><b>${esc(m.customer.name)}</b><div class="sub">${phoneFmt(m.customer.phone)}</div></td><td>${esc(m.scheme.name || '')}</td><td><code>${esc(m.account_no)}</code></td>
      <td class="r num">${inr0(m.installment)}</td><td><div style="min-width:90px"><b>${m.paid_count}</b> / ${m.months}<div class="bar-track"><div style="width:${Math.min(100, m.paid_count / m.months * 100)}%"></div></div></div></td>
      <td class="r num">${inr0(m.paid_total)}</td><td class="r num"><b>${inr0(m.worth)}</b><div class="sub">+${inr0(m.benefit)} benefit</div></td>
      <td>${statusBadge(m.status)}</td>
      <td class="r" style="white-space:nowrap">${m.status === 'active' ? `<button class="btn sm primary" onclick="schemeCash('${m.id}',${m.installment})">Record payment</button>` : ''}
        ${m.status === 'matured' ? `<button class="btn sm" onclick="schemeStatus('${m.id}','redeemed')">Mark redeemed</button>` : ''}
        <button class="btn sm" onclick="schemeHistory('${m.id}')">History</button></td></tr>`).join('') : emptyRow(9, 'No members yet', 'Customers who join a scheme in the app appear here.')}
    </tbody></table></div></div>`;
}
function schemeEditor(id) {
  const s = id ? (S.schemes || []).find((x) => x.id === id) : null;
  const v = s || { name: '', tagline: '', banner_url: '', min_installment: 1000, installment_step: 500, months: 11, benefit_pct: 100, redeem_days: 30, benefits: [], steps: [], terms: [], is_active: true };
  S.schemeBanner = v.banner_url || '';
  const lines = (a) => esc((a || []).join('\n'));
  openModal(`<div class="modal-h"><div><h3>${s ? 'Edit scheme' : 'New Gold Scheme'}</h3><p>Write benefits, steps and terms one point per line. Use **double stars** to make words bold in the app.</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b grid g2">
      <div class="field" style="grid-column:1/-1"><label>Scheme name *</label><input class="input" id="sc_name" maxlength="120" value="${esc(v.name)}" placeholder="Shree Suvarna Samruddhi Plan"></div>
      <div class="field" style="grid-column:1/-1"><label>Tagline</label><input class="input" id="sc_tag" maxlength="160" value="${esc(v.tagline)}" placeholder="Start investing — get up to 450% return on your jewellery purchase"></div>
      <div class="field" style="grid-column:1/-1"><label>Banner image (wide, e.g. 1200×600 — any format, saved as WebP)</label>
        <input class="input" type="file" accept="image/*" style="padding-top:8px" onchange="schemeBannerUp(this)">
        <div id="sc_banner_box">${S.schemeBanner ? `<div class="thumb wide" style="background-image:url('${esc(S.schemeBanner)}');width:240px;height:110px;margin-top:6px"></div>` : ''}</div></div>
      <div class="field"><label>Minimum monthly instalment (₹) *</label><input class="input num" id="sc_min" type="number" min="100" step="100" value="${v.min_installment}" oninput="schemeCalc()"></div>
      <div class="field"><label>Instalment in multiples of (₹)</label><input class="input num" id="sc_step" type="number" min="1" step="100" value="${v.installment_step}" oninput="schemeCalc()"></div>
      <div class="field"><label>Number of monthly instalments *</label><input class="input num" id="sc_months" type="number" min="1" max="60" value="${v.months}" oninput="schemeCalc()"></div>
      <div class="field"><label>Special benefit (% of ONE instalment)</label><input class="input num" id="sc_pct" type="number" min="0" max="2000" step="1" value="${v.benefit_pct}" oninput="schemeCalc()"></div>
      <div class="field"><label>Redeem within (days after maturity)</label><input class="input num" id="sc_days" type="number" min="0" max="730" value="${v.redeem_days}"></div>
      <div class="field"><label>Show in app</label><select class="select" id="sc_active"><option value="1" ${v.is_active ? 'selected' : ''}>Yes — live</option><option value="0" ${v.is_active ? '' : 'selected'}>No — hidden</option></select></div>
      <div class="note" id="sc_calc" style="grid-column:1/-1;background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:10px 12px;font-size:12.5px;color:#92400E"></div>
      <div class="field" style="grid-column:1/-1"><label>Benefits (one per line)</label><textarea class="input" id="sc_benefits" rows="4" placeholder="Start your Gold SIP with a **minimum investment of ₹3,000**&#10;Get **benefits up to 450%** of one month's instalment on plan completion">${lines(v.benefits)}</textarea></div>
      <div class="field" style="grid-column:1/-1"><label>How it works (one step per line)</label><textarea class="input" id="sc_steps" rows="4" placeholder="Select **Instalment Amount**&#10;Complete **Profile**&#10;Make regular payment of **Monthly Instalment**&#10;**Special Benefit** credited at the end of plan&#10;**Visit Showroom**, select your jewellery and redeem">${lines(v.steps)}</textarea></div>
      <div class="field" style="grid-column:1/-1"><label>Terms & Conditions (one point per line)</label><textarea class="input" id="sc_terms" rows="6" placeholder="Minimum instalment is ₹3,000 in multiples of ₹500&#10;Benefit valid only on jewellery purchase, not on coins / bullion">${lines(v.terms)}</textarea></div>
    </div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="sc-save" onclick="saveScheme('${s ? s.id : ''}')">${s ? 'Save changes' : 'Create scheme'}</button></div>`, true);
  schemeCalc();
}
function schemeCalc() {
  const el = $('#sc_calc'); if (!el) return;
  const amt = Number($('#sc_min').value) || 0, m = Number($('#sc_months').value) || 0, pct = Number($('#sc_pct').value) || 0;
  const q = schemeQuote(amt, m, pct);
  el.innerHTML = `Customer example: <b>${inr0(amt)}</b> × <b>${m}</b> months = <b>${inr0(q.total)}</b> paid · special benefit <b>${inr0(q.benefit)}</b> (${pct}% of one instalment) → buys jewellery worth <b>${inr0(q.worth)}</b>`;
}
async function schemeBannerUp(inp) {
  const f = inp.files[0]; if (!f) return;
  try { S.schemeBanner = await uploadImage(f, 'jeweller_token', '/jeweller/v3/upload'); $('#sc_banner_box').innerHTML = `<div class="thumb wide" style="background-image:url('${esc(S.schemeBanner)}');width:240px;height:110px;margin-top:6px"></div>`; toast('Banner uploaded'); }
  catch (e) { toast(e.message, true); }
}
async function saveScheme(id) {
  const split = (sel) => $(sel).value.split('\n').map((x) => x.trim()).filter(Boolean);
  const body = { name: $('#sc_name').value.trim(), tagline: $('#sc_tag').value.trim(), banner_url: S.schemeBanner || '',
    min_installment: Number($('#sc_min').value), installment_step: Number($('#sc_step').value) || 1, months: Number($('#sc_months').value),
    benefit_pct: Number($('#sc_pct').value) || 0, redeem_days: Number($('#sc_days').value) || 0, is_active: $('#sc_active').value === '1',
    benefits: split('#sc_benefits'), steps: split('#sc_steps'), terms: split('#sc_terms') };
  if (body.name.length < 3) return toast('Enter the scheme name', true);
  if (!(body.min_installment >= 100) || !(body.months >= 1)) return toast('Enter the minimum instalment (₹100 or more) and number of months', true);
  const b = $('#sc-save'); b.disabled = true;
  try { await api(id ? `/jeweller/v3/schemes/${id}` : '/jeweller/v3/schemes', { method: id ? 'PUT' : 'POST', body }); closeModal(); toast(id ? 'Scheme updated — live in the app' : 'Scheme created — live in the app'); loadSchemes(); }
  catch (e) { toast(e.message, true); b.disabled = false; }
}
async function delScheme(id) {
  const s = (S.schemes || []).find((x) => x.id === id); if (!s) return;
  if (!confirm(`Delete "${s.name}"? It will be removed from this panel and from the app. Records of past members are kept.`)) return;
  try { await api(`/jeweller/v3/schemes/${id}/delete`, { method: 'POST' }); toast('Scheme deleted'); loadSchemes(); } catch (e) { toast(e.message, true); }
}
function schemeCash(eid, amt) {
  openModal(`<div class="modal-h"><div><h3>Record counter payment</h3><p>Instalment of ${inr0(amt)} paid at the shop</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b grid g2">
      <div class="field"><label>Paid by</label><select class="select" id="scp_m"><option value="cash">Cash</option><option value="upi_in_store">UPI at counter</option><option value="card_in_store">Card at counter</option><option value="bank_transfer">Bank transfer</option></select></div>
      <div class="field"><label>Reference (optional)</label><input class="input" id="scp_ref" maxlength="120" placeholder="UPI / receipt no."></div>
      <div class="field" style="grid-column:1/-1"><label>Note (optional)</label><input class="input" id="scp_note" maxlength="200"></div></div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="scp-save" onclick="saveSchemeCash('${eid}')">Save payment</button></div>`);
}
async function saveSchemeCash(eid) {
  const b = $('#scp-save'); b.disabled = true;
  try { await api(`/jeweller/v3/scheme-enrollments/${eid}/payments`, { method: 'POST', body: { method: $('#scp_m').value, reference: $('#scp_ref').value, note: $('#scp_note').value } }); closeModal(); toast('Payment recorded — customer notified'); loadSchemes(); }
  catch (e) { toast(e.message, true); b.disabled = false; }
}
async function schemeStatus(eid, status) {
  if (!confirm(status === 'redeemed' ? 'Mark this plan as redeemed (customer bought jewellery)?' : 'Change status?')) return;
  try { await api(`/jeweller/v3/scheme-enrollments/${eid}/status`, { method: 'PUT', body: { status } }); toast('Updated'); loadSchemes(); } catch (e) { toast(e.message, true); }
}
async function schemeHistory(eid) {
  try {
    const r = await api(`/jeweller/v3/scheme-enrollments/${eid}/payments`);
    openModal(`<div class="modal-h"><div><h3>Instalments paid</h3></div><button class="x" onclick="closeModal()">×</button></div>
      <div class="modal-b"><div class="table-wrap"><table><thead><tr><th>#</th><th>Date</th><th class="r">Amount</th><th>Method</th><th>Reference</th></tr></thead><tbody>
      ${r.payments.length ? r.payments.map((p) => `<tr><td>${p.no}</td><td>${dt(p.paid_at)}</td><td class="r num">${inr0(p.amount)}</td><td>${esc((p.method || '').replace(/_/g, ' '))}</td><td>${esc(p.reference || '')}</td></tr>`).join('') : emptyRow(5, 'No payments yet')}
      </tbody></table></div></div><div class="modal-f"><button class="btn primary" onclick="closeModal()">Done</button></div>`);
  } catch (e) { toast(e.message, true); }
}

/* ── Contact & social links (Contact button in the app) ── */
async function loadLinks() { try { S.links = await api('/jeweller/v3/links'); } catch (e) { toast(e.message, true); } if (S.tab === 'links') render(); }
function vLinks() {
  const head = `<div class="page-head"><div><h2>Contact & Social Links</h2><p>Customers tap <b>Contact</b> in the app and these open with one tap — Call, WhatsApp, Website, Instagram, Facebook, YouTube, X.</p></div></div>`;
  const L = S.links; if (!L) return head + loading;
  const v = L.links, d = L.defaults;
  const row = (k, label, ph, extra = '') => `<div class="field"><label>${label}</label><input class="input" id="ln_${k}" value="${esc(v[k] || '')}" placeholder="${esc(ph)}" ${extra}></div>`;
  return head + `<div class="grid" style="grid-template-columns:minmax(0,1.2fr) minmax(0,1fr)">
    <div class="card pad"><div class="grid g2">
      ${row('phone', 'Call number', d.phone ? `${d.phone} (shop phone)` : '10-digit number', 'maxlength="10" inputmode="numeric"')}
      ${row('whatsapp', 'WhatsApp number', d.whatsapp ? `${d.whatsapp} (shop phone)` : '10-digit number', 'maxlength="10" inputmode="numeric"')}
      ${row('email', 'Email', d.email || 'care@yourshop.com')}
      ${row('website', 'Website', 'https://yourshop.com')}
      ${row('instagram', 'Instagram', 'https://instagram.com/yourshop')}
      ${row('facebook', 'Facebook', 'https://facebook.com/yourshop')}
      ${row('youtube', 'YouTube', 'https://youtube.com/@yourshop')}
      ${row('x', 'X (Twitter)', 'https://x.com/yourshop')}
    </div><button class="btn primary" style="width:100%;height:44px;margin-top:8px" id="ln-save" onclick="saveLinks()">Save links</button>
    <div class="sub" style="margin-top:8px">Leave a box empty to hide that button. Call & WhatsApp use your shop phone if left empty.</div></div>
    <div class="card pad"><b>In the app</b><div class="sub" style="margin-bottom:10px">Contact button → these buttons</div>
      ${[['phone', '📞 Call'], ['whatsapp', '💬 WhatsApp Us'], ['email', '✉️ Email'], ['website', '🌐 Website'], ['x', '𝕏 X'], ['youtube', '▶️ YouTube'], ['facebook', 'ⓕ Facebook'], ['instagram', '📷 Instagram']].map(([k, l]) => (v[k] || d[k]) ? `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid var(--line);border-radius:10px;margin-bottom:6px"><span>${l}</span><span class="sub" style="max-width:55%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(v[k] || d[k])}</span></div>` : '').join('')}
    </div></div>`;
}
async function saveLinks() {
  const body = {}; ['phone', 'whatsapp', 'email', 'website', 'instagram', 'facebook', 'youtube', 'x'].forEach((k) => { body[k] = $('#ln_' + k).value.trim(); });
  const b = $('#ln-save'); b.disabled = true;
  try { S.links = await api('/jeweller/v3/links', { method: 'PUT', body }); toast('Links saved — live in the app'); render(); } catch (e) { toast(e.message, true); b.disabled = false; }
}

/* ── customer drawer: My Profile details + PAN card / cancelled cheque ── */
async function loadCustProfile(cid) {
  const box = document.getElementById('cust-profile-box'); if (!box) return;
  try {
    const p = (await api(`/jeweller/v3/customers/${cid}/profile`)).profile;
    const kv = (k, v) => `<div class="kv"><span>${k}</span><b>${v ? esc(v) : '—'}</b></div>`;
    const acct = p.bank_account ? '•••• ' + String(p.bank_account).slice(-4) : '';
    box.innerHTML = `<div class="card pad"><div style="display:flex;gap:12px;align-items:center;margin-bottom:8px">${p.photo_url ? `<div class="thumb" style="background-image:url('${esc(p.photo_url)}');width:48px;height:48px;border-radius:50%"></div>` : ''}<div><b>Profile</b><div class="sub">${p.complete ? 'Complete' : 'Incomplete — customer can finish it in the app'}</div></div></div>
      ${kv('Address', [p.address, p.city, p.state, p.pincode].filter(Boolean).join(', '))}${kv('PAN', p.pan_number)}
      ${kv('Bank', [p.bank_name, p.bank_branch].filter(Boolean).join(' · '))}${kv('Account', acct)}${kv('IFSC', p.bank_ifsc)}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button class="btn sm" ${p.has_pan_card ? '' : 'disabled'} onclick="jDownload('/jeweller/v3/customers/${cid}/doc/pan','pan.webp',this)">PAN card ${p.has_pan_card ? '' : '(not uploaded)'}</button>
        <button class="btn sm" ${p.has_cheque ? '' : 'disabled'} onclick="jDownload('/jeweller/v3/customers/${cid}/doc/cheque','cheque.webp',this)">Cancelled cheque ${p.has_cheque ? '' : '(not uploaded)'}</button></div></div>`;
  } catch (e) { box.innerHTML = ''; }
}

/* ── Policies (shop): the shop's own Privacy Policy, Terms, Refund policy and Delete-account page for its app ── */
async function loadPolicies() { try { S.pol = await api('/jeweller/v3/policies'); S.polDoc = S.polDoc || 'privacy'; } catch (e) { toast(e.message, true); } if (S.tab === 'policies') render(); }
function polFrame() { const P = S.pol; return P ? `${P.urls[S.polDoc]}?v=${S.polRev || 0}` : 'about:blank'; }
function polShow(doc) { S.polDoc = doc; const f = $('#pol-frame'); if (f) f.src = polFrame(); document.querySelectorAll('[data-pol]').forEach((b) => b.classList.toggle('primary', b.dataset.pol === doc)); }
function polCopy(u) { navigator.clipboard?.writeText(u).then(() => toast('Link copied'), () => toast('Could not copy - select the link and copy it', true)); }
function vPolicies() {
  const head = `<div class="page-head"><div><h2>Policies</h2><p>Your own Privacy Policy, Terms, Refund policy and Delete-account page. Fill in your details once: the pages are written in <b>your brand's name only</b>, shown in your app, and their links are what Google Play and the App Store ask for.</p></div></div>`;
  const P = S.pol; if (!P) return head + loading;
  const d = P.details;
  const f = (k, label, ph, extra = '') => `<div class="field"><label>${label}</label><input class="input" id="pl_${k}" value="${esc(d[k] || '')}" placeholder="${esc(ph)}" ${extra}></div>`;
  const ta = (k, label) => `<div class="field" style="grid-column:1/-1"><label>${label} <span class="sub">(optional - one point per line)</span></label><textarea class="input" id="pl_${k}" rows="3" maxlength="3000" style="height:auto;padding:10px">${esc(d[k] || '')}</textarea></div>`;
  const warn = P.missing.length ? `<div class="feed-alert" style="margin:0 0 14px"><div class="fa-dot"></div><div><b>Add these before you submit the app to the stores:</b> ${P.missing.map(esc).join(', ')}</div></div>`
    : (d.saved ? '' : `<div class="feed-alert" style="margin:0 0 14px"><div class="fa-dot"></div><div><b>Check the details and press Save</b> - until then the pages use your shop profile.</div></div>`);
  return head + warn + `<div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);align-items:start">
    <div class="card pad" data-testid="policy-form">
      <h3 style="font-size:15px;margin:0 0 10px">Your details</h3>
      <div class="grid g2">
        ${f('brand', 'Brand / app name', 'MVZA Jewels', 'maxlength="60"')}
        ${f('legal_name', 'Legal business name', 'MVZA Jewels Private Limited', 'maxlength="120"')}
        <div class="field" style="grid-column:1/-1"><label>Business address</label><input class="input" id="pl_address" value="${esc(d.address || '')}" placeholder="Shop no., street, city, state, pincode" maxlength="300"></div>
        ${f('email', 'Support e-mail', 'support@yourshop.com', 'type="email" maxlength="120"')}
        ${f('phone', 'Support phone', '10-digit number', 'maxlength="20"')}
        ${f('grievance_officer', 'Grievance officer name', 'Name of the person who handles complaints', 'maxlength="80"')}
        ${f('jurisdiction', 'City for legal jurisdiction', 'Ahmedabad', 'maxlength="60"')}
        ${f('effective_date', 'Effective date', '', 'type="date"')}
        ${ta('extra_privacy', 'Extra points for the Privacy Policy')}
        ${ta('extra_terms', 'Extra points for the Terms')}
        ${ta('extra_refund', 'Extra points for the Refund policy')}
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button class="btn primary" id="pl-save" onclick="polSave()">Save &amp; update pages</button></div>
      <div class="sub" style="margin-top:10px">These pages are a general template for a jeweller selling digital gold in India. They are not legal advice - have your CA or lawyer read them once and add anything specific in the boxes above.</div>
      <h3 style="font-size:15px;margin:18px 0 8px">Links for Google Play &amp; App Store</h3>
      ${Object.entries(P.docs).map(([k, label]) => `<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px"><div style="flex:1;min-width:0"><b style="font-size:12.5px">${esc(label)}${k === 'privacy' ? ' <span class="sub">- Privacy policy URL</span>' : k === 'delete-account' ? ' <span class="sub">- Account deletion URL</span>' : ''}</b><div class="sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(P.urls[k])}</div></div><button class="btn sm" onclick="polCopy('${esc(P.urls[k])}')">Copy</button></div>`).join('')}
    </div>
    <div class="card pad" data-testid="policy-preview">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
        <h3 style="font-size:15px;margin:0">Preview - as customers see it</h3>
        <a class="btn sm" href="${esc(P.urls[S.polDoc])}" target="_blank" rel="noopener">Open in new tab ↗</a></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">${Object.entries(P.docs).map(([k, label]) => `<button class="btn sm ${S.polDoc === k ? 'primary' : ''}" data-pol="${k}" onclick="polShow('${k}')">${esc(label)}</button>`).join('')}</div>
      <iframe id="pol-frame" src="${esc(polFrame())}" title="Policy preview" style="width:100%;height:640px;border:1px solid #e2e8f0;border-radius:12px;background:#fff"></iframe>
    </div></div>`;
}
async function polSave() {
  const body = {}; ['brand', 'legal_name', 'address', 'email', 'phone', 'grievance_officer', 'jurisdiction', 'effective_date', 'extra_privacy', 'extra_terms', 'extra_refund'].forEach((k) => { body[k] = ($('#pl_' + k)?.value || '').trim(); });
  if (body.brand.length < 2 || body.legal_name.length < 2) return toast('Enter your brand name and legal business name', true);
  const b = $('#pl-save'); b.disabled = true;
  try { S.pol = await api('/jeweller/v3/policies', { method: 'PUT', body }); S.polRev = Date.now(); toast('Saved - your policy pages are updated'); render(); } catch (e) { toast(e.message, true); b.disabled = false; }
}

/* ── FAQ: the questions on the app's FAQ screen (add, edit, reorder, remove) ── */
ICON.help = '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>';
async function loadFaq() { try { S.faq = await api('/jeweller/v3/faqs'); } catch (e) { toast(e.message, true); } if (S.tab === 'faq') render(); }
function vFaq() {
  const head = `<div class="page-head"><div><h2>FAQ</h2><p>Questions and answers on the <b>FAQ</b> screen of your app. Changes show in the app right away.</p></div></div>`;
  const F = S.faq; if (!F) return head + loading;
  const own = F.faqs, full = own.length >= F.max;
  const shown = own.length ? own : F.standard;
  const missing = F.standard.filter((s) => !own.some((o) => o.question.trim().toLowerCase() === s.question.trim().toLowerCase())).length;
  return head + `<div class="grid" style="grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);align-items:start">
    <div style="display:flex;flex-direction:column;gap:16px">
      <div class="card"><div class="card-h"><div><h3>Add a question</h3><p>Write it the way a customer would ask. Only promise what you can deliver.</p></div><span class="badge plain">${own.length}/${F.max}</span></div>
        <div style="padding:20px;display:flex;flex-direction:column;gap:12px">
          <div class="field"><label>Question</label><input class="input" id="fq_q" maxlength="300" placeholder="Do you charge for making coins?" data-testid="faq-question"></div>
          <div class="field"><label>Answer</label><textarea class="input" id="fq_a" rows="4" maxlength="2000" style="height:auto;padding:10px 12px" placeholder="Coins up to 10 g have no making charge. Above that, the charge is shown before you confirm." data-testid="faq-answer"></textarea></div>
          <div><button class="btn primary" id="fq-add" onclick="faqAdd()" ${full ? 'disabled' : ''} data-testid="faq-add">${icon('plus')} Add question</button>${full ? '<span class="sub" style="margin-left:10px">Limit reached. Remove one first.</span>' : ''}</div>
        </div></div>
      <div class="card"><div class="card-h"><div><h3>Your questions</h3><p>${own.length ? 'Use the arrows to change the order. The first one opens by default in the app.' : 'You have not added any yet.'}</p></div></div>
        <div class="list" data-testid="faq-list">${own.length ? own.map((f, i) => `<div class="item" style="align-items:flex-start">
            <div style="width:22px;color:var(--mute);font-weight:600;padding-top:1px">${i + 1}.</div>
            <div class="grow"><div class="t">${esc(f.question)}</div><div class="s" style="white-space:pre-wrap;margin-top:2px">${esc(f.answer)}</div></div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
              <button class="btn sm" title="Move up" onclick="faqMove('${f.id}',-1)" ${i === 0 ? 'disabled' : ''}>↑</button>
              <button class="btn sm" title="Move down" onclick="faqMove('${f.id}',1)" ${i === own.length - 1 ? 'disabled' : ''}>↓</button>
              <button class="btn sm" onclick="faqEdit('${f.id}')">Edit</button>
              <button class="btn sm danger" onclick="faqRemove('${f.id}')">Remove</button></div></div>`).join('')
          : `<div class="empty"><b>No questions of your own</b>Your app shows the standard questions (see the preview). Add your own above, or copy the standard ones and edit them.</div>`}</div></div>
    </div>
    <div class="card pad" style="position:sticky;top:84px"><div style="font-weight:600">In your app now</div>
      <div class="sub" style="margin:2px 0 12px">${own.length ? 'Customers see <b>only your questions</b>, in this order.' : 'Customers see the <b>standard questions</b> until you add your own.'}</div>
      <div style="display:flex;flex-direction:column;gap:8px;max-height:460px;overflow:auto" data-testid="faq-preview">${shown.map((f, i) => `<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--surface)">
        <div style="font-weight:600;font-size:13px">${esc(f.question)}</div>${i === 0 ? `<div class="sub" style="margin-top:6px;white-space:pre-wrap">${esc(f.answer)}</div>` : ''}</div>`).join('')}</div>
      ${missing && !full ? `<button class="btn" style="width:100%;margin-top:14px" id="fq-std" onclick="faqStandard()" data-testid="faq-standard">${own.length ? `Add the ${missing} standard question${missing === 1 ? '' : 's'} too` : 'Copy the standard questions to edit them'}</button>
      <div class="sub" style="margin-top:6px">${own.length ? 'Once you have your own questions the standard ones are hidden; this adds them back to your list.' : 'They are added to your list, where you can change the wording or remove any.'}</div>` : ''}</div>
  </div>`;
}
async function faqAdd() {
  const q = $('#fq_q').value.trim(), a = $('#fq_a').value.trim();
  if (q.length < 3 || a.length < 3) return toast('Write the question and its answer', true);
  const b = $('#fq-add'); b.disabled = true;
  try { await api('/jeweller/v3/faqs', { method: 'POST', body: { question: q, answer: a } }); toast('Question added to your app'); await loadFaq(); } catch (e) { toast(e.message, true); b.disabled = false; }
}
function faqEdit(id) {
  const f = (S.faq?.faqs || []).find((x) => x.id === id); if (!f) return;
  openModal(`<div class="modal-h"><div><h3>Edit question</h3><p>Shown on the FAQ screen of your app</p></div><button class="x" onclick="closeModal()">×</button></div>
    <div class="modal-b" style="display:flex;flex-direction:column;gap:12px"><div class="field"><label>Question</label><input class="input" id="fe_q" maxlength="300" value="${esc(f.question)}"></div>
      <div class="field"><label>Answer</label><textarea class="input" id="fe_a" rows="6" maxlength="2000" style="height:auto;padding:10px 12px">${esc(f.answer)}</textarea></div></div>
    <div class="modal-f"><button class="btn" onclick="closeModal()">Cancel</button><button class="btn primary" id="fe-save" onclick="faqSave('${f.id}')">Save</button></div>`, true);
}
async function faqSave(id) {
  const q = $('#fe_q').value.trim(), a = $('#fe_a').value.trim();
  if (q.length < 3 || a.length < 3) return toast('Write the question and its answer', true);
  const b = $('#fe-save'); b.disabled = true;
  try { await api('/jeweller/v3/faqs/' + id, { method: 'PUT', body: { question: q, answer: a } }); closeModal(); toast('Saved'); await loadFaq(); } catch (e) { toast(e.message, true); b.disabled = false; }
}
async function faqMove(id, dir) {
  const ids = (S.faq?.faqs || []).map((x) => x.id), i = ids.indexOf(id), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  try { S.faq = await api('/jeweller/v3/faqs/order', { method: 'PUT', body: { ids } }); render(); } catch (e) { toast(e.message, true); }
}
async function faqRemove(id) {
  if (!confirm('Remove this question from your app?')) return;
  try { await api('/jeweller/v3/faqs/' + id, { method: 'DELETE' }); toast('Removed'); await loadFaq(); } catch (e) { toast(e.message, true); }
}
async function faqStandard() {
  const b = $('#fq-std'); b.disabled = true;
  try { const r = await api('/jeweller/v3/faqs/standard', { method: 'POST' }); S.faq = r; toast(r.added ? `${r.added} standard question${r.added === 1 ? '' : 's'} added to your list` : 'You already have all the standard questions'); render(); } catch (e) { toast(e.message, true); b.disabled = false; }
}
