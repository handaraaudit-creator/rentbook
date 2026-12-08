// Dashboard, tenants register, income/expense entries, and an in-app text prompt (window.prompt() does not exist in the desktop app).
const ACC = () => window.me && window.me.role === 'accountant';

// ask(title, label, {value, type, options}) -> Promise<string|null>
window.ask = (title, label, o = {}) => new Promise(resolve => {
  const list = o.options && o.options.length ? `<datalist id="askl">${o.options.map(v => `<option value="${esc(v)}">`).join('')}</datalist>` : '';
  const d = dialog(`<h3>${esc(title)}</h3><form method="dialog" id="af"><label>${esc(label)}</label><input name="v" ${o.type ? `type="${o.type}"` : ''} ${list ? 'list="askl"' : ''} required value="${esc(o.value || '')}">${list}
    <div class="btns"><button class="primary" value="ok">تأكيد</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  let done = false; const finish = v => { if (done) return; done = true; d.removeEventListener('close', onClose); resolve(v); };
  const onClose = () => { if (!d.open) finish(null); };   // ignores a stale close event from the dialog that was open before
  d.querySelector('#af').onsubmit = e => finish(e.submitter.value === 'ok' ? (new FormData(e.target).get('v') || '').trim() || null : null);
  d.addEventListener('close', onClose);
  setTimeout(() => d.querySelector('input[name=v]').focus(), 0);
});

// ---------- dashboard ----------
async function dashDraw() {
  const [sum, rem, un] = await Promise.all([api.summary(), api.reminders(), api.unclassified()]);
  const card = (t, v, c, sub) => `<div class="card ${c}"><small>${t}</small><b>${v}</b><small>${sub || ''}</small></div>`;
  const list = (title, rows, fmtRow, view) => rows.length ? `<h4>${title} <small>(${rows.length})</small>${view ? ` <a class="btn" data-go="${view}">فتح</a>` : ''}</h4><ul class="ulist">${rows.slice(0, 8).map(r => `<li>${fmtRow(r)}</li>`).join('')}${rows.length > 8 ? `<li>… و${rows.length - 8} غيرها</li>` : ''}</ul>` : '';
  const nUn = un.contracts_usage.length + un.contracts_vat.length + un.properties_kind.length + un.properties_owner.length;
  const dt = d => d < 0 ? `متأخر ${-d} يوم` : d === 0 ? 'اليوم' : `بعد ${d} يوم`;
  $('#dbody').innerHTML = `<section id="cards">${card('تحت التحصيل', fmt(sum.under_collection.s), '', sum.under_collection.n + ' شيك')}${card('متأخر', fmt(sum.overdue.s), 'red', sum.overdue.n + ' شيك')}${card('يستحق خلال 7 أيام', fmt(sum.due_7.s), 'amber', sum.due_7.n + ' شيك')}${card('مرتد', fmt(sum.bounced.s), 'dark', sum.bounced.n + ' شيك')}</section>
    ${list('شيكات تستحق خلال 7 أيام أو متأخرة', rem.checks, k => `<span class="${k.days < 0 ? 'neg' : ''}">شيك ${esc(k.check_no)} · ${esc(k.tenant_name || '')} · ${esc(k.property_name || '')} · ${fmt(k.remaining)} د.إ · ${dt(k.days)}</span>`, 'checks')}
    ${list('عقود تنتهي خلال 90 يوماً', rem.contracts, c => `${esc(c.property_name)} · ${esc(c.tenant_name)} · ينتهي ${dateAr(c.end_date)} (${dt(c.days)})`, 'remind')}
    <h4>غير مصنّف: يحتاج قرارك <small>(${nUn})</small></h4>
    ${nUn ? `<p class="hint">البرنامج لا يخمّن هذه البيانات. البنود التالية خارج حسابات الضريبة والملكية لحين استكمالها.</p><ul class="ulist">
      ${un.contracts_usage.map(c => `<li>عقد ${esc(c.contract_no || '')} · ${esc(c.property_name)} · ${esc(c.tenant_name)}: <b>نوع الاستخدام (سكني/تجاري) غير محدد</b> <button data-bill="${c.id}">تحديد</button></li>`).join('')}
      ${un.contracts_vat.map(c => `<li>عقد ${esc(c.contract_no || '')} · ${esc(c.property_name)} · ${esc(c.tenant_name)}: <b>تجاري ولم يُحدد هل الإيجار شامل الضريبة</b> <button data-bill="${c.id}">تحديد</button></li>`).join('')}
      ${un.properties_kind.map(p => `<li>عقار ${esc(p.name)}: <b>النوع غير محدد</b> <button data-go="props">العقارات</button></li>`).join('')}
      ${un.properties_owner.map(p => `<li>عقار ${esc(p.name)}: <b>المالك غير مسجل</b> <button data-go="props">العقارات</button></li>`).join('')}</ul>` : '<p class="hint">لا توجد بنود غير مصنّفة.</p>'}`;
}
$('#dbody').addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) return void showView(g.dataset.go);
  const b = e.target.closest('[data-bill]'); if (b) billingDialog(b.dataset.bill, dashDraw);
});
// set usage type / VAT answer of a contract (only the user decides; never guessed)
async function billingDialog(id, after) {
  const c = (await api.contracts.list()).find(x => x.id === id);
  const d = dialog(`<h3>تصنيف العقد ${esc(c.contract_no || '')} · ${esc(c.property_name)}</h3><form method="dialog" id="f">
    <label>نوع الاستخدام</label><select name="u" required><option value="">— اختر —</option><option value="residential" ${c.usage_type === 'residential' ? 'selected' : ''}>سكني (معفى من الضريبة)</option><option value="commercial" ${c.usage_type === 'commercial' ? 'selected' : ''}>تجاري (5%)</option></select>
    <label>للتجاري: الإيجار المتفق عليه</label><select name="v"><option value="">— غير محدد —</option><option value="exclusive" ${c.vat_mode === 'exclusive' ? 'selected' : ''}>قبل الضريبة (تُضاف 5%)</option><option value="inclusive" ${c.vat_mode === 'inclusive' ? 'selected' : ''}>شامل الضريبة</option></select>
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { await api.setBilling(id, { usage_type: f.u, vat_mode: f.v }); d.close(); after && after(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
}
window.billingDialog = billingDialog;

// ---------- tenants register ----------
const PMT = { checks: 'شيكات آجلة', monthly: 'سداد شهري مباشر' };
async function tenantsDraw() {
  const rows = await api.tenants.list(), q = ($('#tq').value || '').trim();
  const shown = q ? rows.filter(t => [t.name, t.phone, t.national_id, t.trn].some(v => String(v || '').includes(q))) : rows;
  $('#tbody').innerHTML = `<table><thead><tr><th>الاسم</th><th>التليفون</th><th>الهوية</th><th>العنوان</th><th>طريقة السداد</th><th>العقود</th>${ACC() ? '<th>شيكات مفتوحة</th>' : ''}<th></th></tr></thead><tbody>${shown.map(t => `<tr data-id="${t.id}">
    <td>${esc(t.name)}${t.trn ? `<span class="cstate">TRN ${esc(t.trn)}</span>` : ''}${t.notes ? `<span class="cstate">${esc(t.notes)}</span>` : ''}</td><td dir="ltr" style="text-align:right">${esc(t.phone || '')}</td><td>${esc(t.national_id || '')}</td><td>${esc(t.address || '')}</td>
    <td>${pmTag(t.payment_method)}</td><td>${t.contracts}</td>${ACC() ? `<td class="n">${fmt(t.open_checks || 0)}</td>` : ''}
    <td class="act"><button data-t="edit">تعديل</button>${ACC() ? '<button data-t="file">ملف المستأجر</button>' : ''}</td></tr>`).join('') || `<tr><td colspan="8">لا يوجد مستأجرون${q ? ' مطابقون' : ''}</td></tr>`}</tbody></table>`;
  $('#txls').href = '/export/tenants.xlsx'; $('#tpdf').href = '/export/tenants.pdf';
  $('#tbody').querySelectorAll('button[data-t]').forEach(b => b.onclick = () => { const id = b.closest('tr').dataset.id;
    if (b.dataset.t === 'edit') tenantEdit(rows.find(t => t.id === id)); else { L.kind = 'tenant'; L.id = id; showView('ledger'); } });
}
function tenantEdit(t) {
  t = t || { payment_method: 'checks' };
  const d = dialog(`<h3>${t.id ? 'تعديل مستأجر' : 'مستأجر جديد'}</h3><form method="dialog" id="f">
    <label>الاسم</label><input name="name" required value="${esc(t.name || '')}"><label>التليفون</label><input name="phone" dir="ltr" value="${esc(t.phone || '')}">
    <label>رقم الهوية / الرخصة</label><input name="national_id" value="${esc(t.national_id || '')}"><label>العنوان</label><input name="address" value="${esc(t.address || '')}">
    <label>الرقم الضريبي (اختياري، 15 رقماً)</label><input name="trn" pattern="\\d{15}" value="${esc(t.trn || '')}">
    <label>طريقة السداد</label><select name="payment_method">${Object.entries(PMT).map(([k, v]) => `<option value="${k}" ${t.payment_method === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <label>ملاحظات</label><textarea name="notes" rows="2">${esc(t.notes || '')}</textarea>
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault();
    try { await api.tenants.save({ id: t.id, ...Object.fromEntries(new FormData(ev.target)) }); d.close(); tenantsDraw(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
}
window.tenantEdit = tenantEdit;
$('#tadd').onclick = () => tenantEdit(); $('#tq').oninput = () => tenantsDraw();

// ---------- income / expense entries ----------
const TX = { kind: '' };
async function txDraw() {
  const f = { kind: TX.kind || undefined, from: $('#xfrom').value || undefined, to: $('#xto').value || undefined };
  const r = await api.transactions.list(f), t = r.totals, a = encodeURIComponent(JSON.stringify(f));
  $('#xxls').href = `/export/transactions.xlsx?a=${a}`; $('#xpdf').href = `/export/transactions.pdf?a=${a}`;
  $('#xtabs').innerHTML = [['', 'الكل'], ['income', 'الإيرادات'], ['expense', 'المصروفات']].map(([k, v]) => `<button data-k="${k}" class="${TX.kind === k ? 'on' : ''}">${v}</button>`).join('');
  $('#xbody').innerHTML = `<section id="cards">${[['الإيرادات', t.income, 'blue'], ['المصروفات', t.expense, 'amber'], ['ضريبة مدخلات', t.input_vat, ''], ['الصافي', t.net, t.net < 0 ? 'red' : 'blue']].map(([n, v, c]) => `<div class="card ${c}"><small>${n}</small><b>${fmt(v)}</b><small>د.إ</small></div>`).join('')}</section>
    <table><thead><tr><th>التاريخ</th><th>النوع</th><th>الفئة</th><th>البيان</th><th>مرتبط بـ</th><th>المبلغ</th><th>ضريبة مدخلات</th><th></th></tr></thead><tbody>${r.rows.map(x => `<tr data-id="${x.id}">
      <td>${dateAr(x.date)}</td><td>${x.kind === 'income' ? 'إيراد' : 'مصروف'}</td><td>${esc(x.category || '')}</td><td>${esc(x.description || '')}</td>
      <td>${[x.property_name, x.contract_no && 'عقد ' + x.contract_no, x.check_no && 'شيك ' + x.check_no, x.owner_name && 'المالك ' + x.owner_name].filter(Boolean).map(esc).join(' · ')}${x.in_bank ? '<span class="cstate">مطابق مع البنك</span>' : ''}</td>
      <td class="n ${x.kind === 'expense' ? 'neg' : ''}">${fmt(x.amount)}</td><td class="n">${x.vat_amount ? fmt(x.vat_amount) : ''}</td>
      <td class="act">${x.editable ? '<button data-x="edit">تعديل</button><button data-x="rm">حذف</button>' : '<small class="hint">من الشيكات/الدفعات/البنك</small>'}</td></tr>`).join('') || '<tr><td colspan="8">لا قيود</td></tr>'}</tbody></table>`;
  $('#xbody').querySelectorAll('button[data-x]').forEach(b => b.onclick = async () => { const id = b.closest('tr').dataset.id;
    if (b.dataset.x === 'edit') return txEdit(r.rows.find(x => x.id === id));
    if (confirm('حذف هذا القيد؟ (يبقى في سجل النشاط)')) { try { await api.transactions.remove(id); txDraw(); } catch (er) { alert(er.message); } } });
}
async function txEdit(x) {
  x = x || { kind: TX.kind || 'expense', date: state.today };
  const [lk, cats, owners] = await Promise.all([api.lookups(), api.categories(), api.owners.list()]);
  const opt = (arr, sel, lab) => arr.map(o => `<option value="${o.id}" ${o.id === sel ? 'selected' : ''}>${esc(lab(o))}</option>`).join('');
  const d = dialog(`<h3>${x.id ? 'تعديل قيد' : 'قيد جديد'}</h3><form method="dialog" id="f">
    <label>النوع</label><select name="kind" id="xk"><option value="income" ${x.kind === 'income' ? 'selected' : ''}>إيراد</option><option value="expense" ${x.kind === 'expense' ? 'selected' : ''}>مصروف</option></select>
    <label>الفئة</label><input name="category" list="xcats" required value="${esc(x.category || '')}"><datalist id="xcats"></datalist>
    <div id="xown"><label>اسم المالك (لقيد تحويل للمالك)</label><input name="owner_name" list="xowners" value="${esc(x.owner_name || '')}"><datalist id="xowners">${owners.map(o => `<option value="${esc(o)}">`).join('')}</datalist></div>
    <label>المبلغ (د.إ)</label><input name="amount" type="number" step="0.01" min="0.01" required value="${x.amount ? x.amount / 100 : ''}">
    <div id="xvat"><label>ضريبة مدخلات مدفوعة على هذا المصروف (اختياري، د.إ)</label><input name="vat" type="number" step="0.01" min="0" value="${x.vat_amount ? x.vat_amount / 100 : ''}"></div>
    <label>التاريخ</label><input name="date" type="date" required value="${x.date || state.today}"><label>البيان</label><input name="description" value="${esc(x.description || '')}">
    <label>العقار (اختياري)</label><select name="property_id"><option value="">—</option>${opt(lk.properties, x.property_id, p => p.name)}</select>
    <label>العقد (اختياري)</label><select name="contract_id"><option value="">—</option>${opt(lk.contracts, x.contract_id, c => `${c.contract_no || ''} · ${c.property_name} · ${c.tenant_name}`)}</select>
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  const sync = () => { const k = d.querySelector('#xk').value; d.querySelector('#xcats').innerHTML = (cats[k] || []).map(c => `<option value="${esc(c)}">`).join('');
    d.querySelector('#xvat').hidden = k !== 'expense'; d.querySelector('#xown').hidden = d.querySelector('[name=category]').value !== 'تحويل للمالك'; };
  d.querySelector('#xk').onchange = sync; d.querySelector('[name=category]').oninput = sync; sync();
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { await api.transactions.save({ id: x.id, kind: f.kind, category: f.category, owner_name: f.owner_name, amount: Math.round(parseFloat(f.amount) * 100), vat_amount: f.kind === 'expense' && f.vat ? Math.round(parseFloat(f.vat) * 100) : 0,
      date: f.date, description: f.description, property_id: f.property_id || null, contract_id: f.contract_id || null, check_id: x.check_id || null }); d.close(); txDraw(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
}
$('#xadd').onclick = () => txEdit(); $('#xfrom').onchange = txDraw; $('#xto').onchange = txDraw;
$('#xtabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { TX.kind = b.dataset.k; txDraw(); } });

Object.assign(VIEWS, { dash: dashDraw, tenants: tenantsDraw, tx: txDraw });
showView(ACC() ? 'dash' : 'contracts');
