const ST = { under_collection: 'تحت التحصيل', partial: 'محصّل جزئياً', cashed: 'تم الصرف', bounced: 'مرتد', postponed: 'مؤجل' };
const $ = s => document.querySelector(s);
const state = { status: 'all', q: '', today: '' };
const fmt = f => (f / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateAr = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('ar-AE-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const daysTo = d => Math.round((new Date(d) - new Date(state.today)) / 864e5);

async function refresh() {
  const [rows, sum] = await Promise.all([api.checks.list({ status: state.status, q: state.q }), api.summary()]);
  $('#cards').innerHTML = [
    ['تحت التحصيل', sum.under_collection, ''], ['متأخرة (تجاوزت الاستحقاق)', sum.overdue, 'red'],
    ['تستحق خلال 7 أيام', sum.due_7, 'amber'], ['مرتدة', sum.bounced, 'dark'],
  ].map(([t, v, c]) => `<div class="card ${c}"><small>${t}</small><b>${v.n} شيك</b><small>${fmt(v.s)} د.إ</small></div>`).join('');
  $('#tabs').innerHTML = [['all', 'الكل'], ...Object.entries(ST)]
    .map(([k, v]) => `<button data-s="${k}" class="${state.status === k ? 'on' : ''}">${v}</button>`).join('');
  $('#rows').innerHTML = rows.map(r => {
    const d = daysTo(r.due_date); const open = r.status === 'under_collection' || r.status === 'partial';
    const cls = open && d < 0 ? 'late' : open && d <= 7 ? 'soon' : '';
    const hint = open ? (d < 0 ? ` (متأخر ${-d} يوم)` : d === 0 ? ' (اليوم)' : d <= 7 ? ` (بعد ${d} أيام)` : '') : '';
    return `<tr class="${cls}"><td class="n">${esc(r.check_no)}</td><td>${esc(r.tenant_name)} ${pmTag(r.tenant_method)}${r.contract_state && r.contract_state !== 'registered' ? `<span class="cstate">العقد: ${WF[r.contract_state]}</span>` : ''}</td><td>${esc(r.property_name)}</td><td>${esc(r.bank)}</td>
      <td class="n">${fmt(r.amount)}${r.collected ? `<div class="rem">محصّل ${fmt(r.collected)} · متبقي ${fmt(r.amount - r.collected)}</div>` : ''}</td><td>${dateAr(r.due_date)}${hint}</td>
      <td><span class="pill s-${r.status}">${ST[r.status]}</span></td>
      <td class="act" data-id="${r.id}">${open || r.status === 'postponed' || r.status === 'bounced' ? '<button data-a="collect">تحصيل</button><button data-a="bounced">ارتد</button><button data-a="postponed">تأجيل</button>' : ''}<button data-a="files">المرفقات</button><button data-a="history">السجل</button><button data-a="edit">تعديل</button></td></tr>`;
  }).join('');
  $('#empty').hidden = rows.length > 0;
}

function dialog(html) { const d = $('#dlg'); if (d.open) d.close(); d.onclose = null; d.innerHTML = html; d.showModal(); return d; }

async function editDialog(id) {
  const lk = await api.lookups();
  const cur = id ? (await api.checks.list({})).find(c => c.id === id) : { due_date: state.today };
  const opt = (arr, sel, lab) => arr.map(o => `<option value="${o.id}" ${o.id === sel ? 'selected' : ''}>${esc(lab(o))}</option>`).join('');
  const d = dialog(`<h3>${id ? 'تعديل شيك' : 'شيك جديد'}</h3><form method="dialog" id="f">
    <label>العقد</label><select name="contract_id"><option value="">— بدون عقد —</option>${opt(lk.contracts, cur.contract_id, c => `${c.contract_no} · ${c.property_name} · ${c.tenant_name} (${WF[c.workflow_status]})`)}</select>
    <label>رقم الشيك</label><input name="check_no" required value="${esc(cur.check_no)}">
    <label>البنك</label><input name="bank" value="${esc(cur.bank)}">
    <label>الساحب</label><input name="drawer_name" value="${esc(cur.drawer_name)}">
    <label>تاريخ الإصدار</label><input name="issue_date" type="date" value="${cur.issue_date || ''}">
    <label>المبلغ (د.إ)</label><input name="amount" type="number" step="0.01" min="0.01" required value="${cur.amount ? cur.amount / 100 : ''}">
    <label>تاريخ الاستحقاق</label><input name="due_date" type="date" required value="${cur.due_date || ''}">
    <label>القسط المرتبط</label><select name="installment_id" id="kinst"><option value="">— تلقائي (أول قسط له رصيد) —</option></select>
    <div class="err" id="err"></div>
    <div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  const loadInst = async () => { const cid = d.querySelector('[name=contract_id]').value; const sel = d.querySelector('#kinst');
    const list = cid ? await api.invoices.installments(cid) : [];
    sel.innerHTML = '<option value="">— تلقائي (أول قسط له رصيد) —</option>' + list.map(i => `<option value="${i.id}" ${i.id === cur.installment_id ? 'selected' : ''}>الدفعة ${i.seq} · ${dateAr(i.due_date)} · ${fmt(i.amount)}</option>`).join(''); };
  d.querySelector('[name=contract_id]').onchange = loadInst; loadInst();
  d.querySelector('#f').onsubmit = async e => {
    if (e.submitter.value !== 'ok') return; e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const con = lk.contracts.find(c => c.id === f.contract_id);
    try {
      await api.checks.save({ ...(id ? cur : {}), check_no: f.check_no.trim(), bank: f.bank.trim(), drawer_name: f.drawer_name.trim() || null, issue_date: f.issue_date || null, amount: Math.round(parseFloat(f.amount) * 100),
        due_date: f.due_date, contract_id: con?.id ?? null, tenant_id: con?.tenant_id ?? cur.tenant_id ?? null, property_id: con?.property_id ?? cur.property_id ?? null,
        installment_id: f.installment_id || (con && con.id === cur.contract_id ? cur.installment_id : null) || null, status: cur.status || 'under_collection' });
      d.close(); refresh();
    } catch (er) { d.querySelector('#err').textContent = er.message; }
  };
}

async function collectDialog(id) {
  const c = (await api.checks.list({})).find(x => x.id === id); const rem = c.amount - c.collected;
  const d = dialog(`<h3>تحصيل شيك رقم ${esc(c.check_no)}</h3><p>المبلغ ${fmt(c.amount)} · محصّل ${fmt(c.collected)} · <b>المتبقي ${fmt(rem)}</b></p><form method="dialog" id="f">
    <label>المبلغ المحصّل الآن (د.إ) — اتركه كاملاً للصرف الكلي أو قلّله لتحصيل جزئي</label><input name="amt" type="number" step="0.01" min="0.01" max="${rem / 100}" value="${rem / 100}" required>
    <label>التاريخ</label><input name="date" type="date" value="${state.today}" required><label>ملاحظة</label><input name="note">
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">تأكيد</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async e => {
    if (e.submitter.value !== 'ok') return;
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await api.checks.collect(id, Math.round(parseFloat(f.amt) * 100), { date: f.date, note: f.note }); d.close(); refresh(); }
    catch (er) { d.querySelector('#err').textContent = er.message; }
  };
}

// reusable for checks and (soon) contracts
async function filesDialog(entity, id, title) {
  const d = $('#dlg'); d.onclose = () => { if (!$('#v-bank').hidden) bankDraw(); else if (!$('#v-ledger').hidden) ledgerDraw(); };
  const draw = async () => {
    const list = await api.attachments.list(entity, id);
    d.innerHTML = `<h3>${title}</h3><div class="thumbs">${list.map(a => `<a href="/files/${a.id}" target="_blank" title="${esc(a.filename)}">${a.mime.startsWith('image/') ? `<img src="/files/${a.id}">` : '<div class="pdf">PDF</div>'}<button data-del="${a.id}">✕</button></a>`).join('') || '<p>لا توجد مرفقات.</p>'}</div>
      <label>رفع صورة أو ملف PDF</label><input type="file" id="fi" accept="image/*,application/pdf" multiple><div class="err" id="err"></div>
      <div class="btns"><button id="fx">إغلاق</button></div>`;
    d.querySelector('#fx').onclick = () => d.close();
    d.querySelectorAll('[data-del]').forEach(b => b.onclick = async e => { e.preventDefault(); e.stopPropagation(); await api.attachments.remove(b.dataset.del); draw(); });
    d.querySelector('#fi').onchange = async e => {
      try { for (const f of e.target.files) await api.attachments.upload(entity, id, f); draw(); }
      catch (er) { d.querySelector('#err').textContent = er.message; }
    };
  };
  await draw(); d.showModal();
}

function statusDialog(id, to) {
  const title = { cashed: 'تأكيد صرف الشيك', bounced: 'تسجيل شيك مرتد', postponed: 'تأجيل الشيك' }[to];
  const d = dialog(`<h3>${title}</h3><form method="dialog" id="f">
    <label>التاريخ</label><input name="date" type="date" value="${state.today}" required>
    ${to === 'postponed' ? '<label>تاريخ الاستحقاق الجديد</label><input name="nd" type="date" required>' : ''}
    ${to === 'bounced' ? '<label>سبب الارتداد</label><input name="reason" placeholder="رصيد غير كافٍ / توقيع ...">' : ''}
    <label>ملاحظة</label><input name="note">
    <div class="btns"><button class="primary" value="ok">تأكيد</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async e => {
    if (e.submitter.value !== 'ok') return;
    const f = Object.fromEntries(new FormData(e.target));
    await api.checks.setStatus(id, to, { date: f.date, newDueDate: f.nd, reason: f.reason, note: f.note });
    refresh();
  };
}

async function historyDialog(id) {
  const h = await api.checks.history(id);
  dialog(`<h3>سجل الشيك</h3>${h.length ? h.map(x => `<p>${dateAr(x.at)}: ${ST[x.from_status]} ← <b>${ST[x.to_status]}</b> ${esc(x.note || '')}</p>`).join('') : '<p>لا توجد تغييرات حالة بعد.</p>'}
    <form method="dialog"><div class="btns"><button>إغلاق</button></div></form>`);
}

document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.s) { state.status = b.dataset.s; refresh(); }
  if (b.id === 'add') editDialog();
  const id = b.closest('.act')?.dataset.id, a = b.dataset.a;
  if (id && a === 'edit') editDialog(id);
  if (id && a === 'history') historyDialog(id);
  if (id && a === 'files') filesDialog('check', id, 'مرفقات الشيك (صور / PDF)');
  if (id && a === 'collect') collectDialog(id);
  if (id && ['bounced', 'postponed'].includes(a)) statusDialog(id, a);
});
$('#q').addEventListener('input', e => { state.q = e.target.value; refresh(); });
api.today().then(t => { state.today = t; refresh(); });

// ---------- account statements (per apartment / per tenant) ----------
const PS = { paid: ['مسدّدة', 's-cashed'], partial: ['مسدّدة جزئياً', 's-partial'], partial_overdue: ['جزئي ومتأخر', 's-bounced'], overdue: ['متأخرة', 's-bounced'], upcoming: ['قادمة', 's-under_collection'] };
const WF = { draft: 'مسودة', pending_owner: 'بانتظار موافقة المالك', approved: 'موافق عليه (غير مسجّل)', registered: 'مسجّل' };
const wfTag = w => `<span class="pill w-${w}">${WF[w]}</span>`;
const PM = { checks: ['شيكات', 'pm-checks'], monthly: ['سداد شهري', 'pm-monthly'] };
const pmTag = m => `<span class="pill ${PM[m || 'checks'][1]}">${PM[m || 'checks'][0]}</span>`;
const L = { kind: 'property', id: null };
window.VIEWS = { checks: refresh, props: () => propsDraw(), revenue: () => revDraw(), vat: () => vatDraw(), remind: () => remDraw(), owners: () => ownersInit(), contracts: () => contractsDraw(), bank: () => bankDraw(), ledger: () => ledgerInit() };
function showView(v) {
  document.querySelectorAll('nav a').forEach(x => x.classList.toggle('on', x.dataset.v === v));
  document.querySelectorAll('main > div[id^="v-"]').forEach(d => { d.hidden = d.id !== 'v-' + v; });
  if (VIEWS[v]) VIEWS[v]();
}
window.showView = showView;
document.querySelectorAll('nav a[data-v]').forEach(a => a.addEventListener('click', () => showView(a.dataset.v)));
if (0) document.querySelectorAll('nav a[data-v]').forEach(a => a.onclick = () => {
  document.querySelectorAll('nav a').forEach(x => x.classList.toggle('on', x === a));
  $('#v-checks').hidden = a.dataset.v !== 'checks'; $('#v-ledger').hidden = a.dataset.v !== 'ledger'; $('#v-bank').hidden = a.dataset.v !== 'bank'; $('#v-owners').hidden = a.dataset.v !== 'owners'; $('#v-props').hidden = a.dataset.v !== 'props'; if (a.dataset.v === 'props') propsDraw(); $('#v-revenue').hidden = a.dataset.v !== 'revenue'; if (a.dataset.v === 'revenue') revDraw(); $('#v-vat').hidden = a.dataset.v !== 'vat'; if (a.dataset.v === 'vat') vatDraw(); $('#v-remind').hidden = a.dataset.v !== 'remind'; if (a.dataset.v === 'remind') remDraw();
  if (a.dataset.v === 'owners') ownersInit(); $('#v-contracts').hidden = a.dataset.v !== 'contracts';
  if (a.dataset.v === 'contracts') contractsDraw();
  if (a.dataset.v === 'bank') bankDraw();
  if (a.dataset.v === 'ledger') ledgerInit();
});
async function ledgerInit() {
  $('#ltabs').innerHTML = [['property', 'حساب شقة'], ['tenant', 'حساب مستأجر']].map(([k, v]) => `<button data-k="${k}" class="${L.kind === k ? 'on' : ''}">${v}</button>`).join('');
  const lk = await api.lookups(); const list = L.kind === 'property' ? lk.properties : lk.tenants;
  if (!list.some(x => x.id === L.id)) L.id = list[0]?.id;
  $('#lsel').innerHTML = list.map(x => `<option value="${x.id}" ${x.id === L.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  ledgerDraw();
}
$('#ltabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { L.kind = b.dataset.k; ledgerInit(); } });
$('#lbody').addEventListener('change', async e => { if (e.target.id === 'pmsel') { await api.tenantMethod(L.id, e.target.value); ledgerInit(); } });
$('#lbody').addEventListener('click', e => {
  const r0 = e.target.closest('button[data-rcpt]'); if (r0) return void filesDialog('transaction', r0.dataset.rcpt, 'إيصال دفعة (إيصال إيداع / تحويل)');
  if (e.target.closest('button[data-tfile]')) return void filesDialog('tenant', L.id, 'مستندات المستأجر (هوية، عقد، ...)');
  const b = e.target.closest('button[data-pay]'); if (!b) return; const rem = +b.dataset.rem;
  const d = dialog(`<h3>تسجيل دفعة إيجار (تحويل / نقداً)</h3><p>المتبقي على هذه الدفعة: <b>${fmt(rem)}</b></p><form method="dialog" id="f">
    <label>المبلغ (د.إ)</label><input name="amt" type="number" step="0.01" min="0.01" max="${rem / 100}" value="${rem / 100}" required>
    <label>طريقة الدفع</label><select name="m"><option>تحويل بنكي</option><option>نقداً</option><option>بطاقة</option></select>
    <label>التاريخ</label><input name="date" type="date" value="${state.today}" required><div class="err" id="err"></div>
    <div class="btns"><button class="primary" value="ok">تسجيل</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { await api.recordPayment(b.dataset.pay, Math.round(parseFloat(f.amt) * 100), { date: f.date, method: f.m }); d.close(); ledgerDraw(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
});
$('#lsel').addEventListener('change', e => { L.id = e.target.value; ledgerDraw(); });
async function ledgerDraw() {
  if (!L.id) { $('#lbody').innerHTML = '<p>لا توجد بيانات.</p>'; return; }
  const r = L.kind === 'tenant' ? await api.tenantProfile(L.id) : await api.statement(L.kind, L.id), t = r.totals;
  const cards = [['إجمالي قيمة العقود', t.contract_value, ''], ['محصّل', t.collected, 'blue'], ['المتبقي على الشيكات', t.outstanding, 'amber'], ['متأخر', t.overdue, 'red'],
    ['شيكات مرتدة (متبقي)', t.bounced, 'dark'], ['لم تُغطَّ بشيكات بعد', t.not_yet_covered_by_checks, '']];
  if (L.kind === 'property') cards.push(['المصروفات', t.expenses, ''], ['صافي الحساب', t.net, 'blue']);
  if (L.kind === 'tenant') cards.push(['التأمين المحتفظ به', t.deposit_balance || 0, '']);
  const tbl = (head, rows) => `<table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`;
  const xa = encodeURIComponent(JSON.stringify({ kind: L.kind, id: L.id }));
  $('#lbody').innerHTML = `<p><a class="btn" target="_blank" href="/export/statement.xlsx?a=${xa}">Excel</a> <a class="btn" target="_blank" href="/export/statement.pdf?a=${xa}">PDF</a></p><h3 style="margin:0 0 10px">${L.kind === 'tenant' ? 'ملف المستأجر: ' : 'حساب: '}${esc(r.entity.name)} ${L.kind === 'tenant' ? `${pmTag(r.entity.payment_method)}${r.entity.trn ? ` <small>TRN ${esc(r.entity.trn)}</small>` : ''}${r.entity.address ? ` <small>${esc(r.entity.address)}</small>` : ''} <select id="pmsel" style="font:inherit;margin-inline-start:8px"><option value="checks" ${r.entity.payment_method === 'checks' ? 'selected' : ''}>يسدّد بإيداع شيكات</option><option value="monthly" ${r.entity.payment_method === 'monthly' ? 'selected' : ''}>يسدّد شهرياً</option></select>` : ''}</h3>
    <section id="cards" style="grid-template-columns:repeat(4,1fr)">${cards.map(([n, v, c]) => `<div class="card ${c}"><small>${n}</small><b>${fmt(v)}</b><small>د.إ</small></div>`).join('')}</section>
    <h4>العقود</h4>${tbl(['رقم العقد', 'العقار', 'المستأجر', 'البداية', 'النهاية', 'الإيجار السنوي', 'الدفعات'],
      r.contracts.map(c => `<tr><td>${esc(c.contract_no)}</td><td>${esc(c.property_name)}</td><td>${esc(c.tenant_name)}</td><td>${dateAr(c.start_date)}</td><td>${dateAr(c.end_date)}</td><td class="n">${fmt(c.annual_rent)}</td><td>${c.payments_count}</td></tr>`).join(''))}
    <h4>جدول دفعات الإيجار (الدفعات المستحقة والمسدّدة)</h4>
    <p>إجمالي الدفعات ${fmt(t.plan_total)} · مسدّد ${fmt(t.plan_paid)} · <b>المتبقي ${fmt(t.plan_remaining)}</b></p>${tbl(['العقد', 'الدفعة', 'الاستحقاق', 'المبلغ', 'مسدّد', 'المتبقي', 'الحالة', ''],
      r.plan.map(i => `<tr><td>${esc(i.contract_no)}${L.kind === 'property' ? '' : ' · ' + esc(i.property_name)}</td><td>${i.seq}</td><td>${dateAr(i.due_date)}</td><td class="n">${fmt(i.amount)}</td><td class="n">${fmt(i.paid)}</td><td class="n">${fmt(i.remaining)}</td><td><span class="pill ${PS[i.status][1]}">${PS[i.status][0]}</span></td><td class="act">${i.remaining ? `<button data-pay="${i.id}" data-rem="${i.remaining}">تسجيل دفعة</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8">لا توجد دفعات</td></tr>')}
    <h4>الشيكات</h4>${tbl(['رقم الشيك', 'الاستحقاق', 'المبلغ', 'محصّل', 'المتبقي', 'الحالة'],
      r.checks.map(c => `<tr><td>${esc(c.check_no)}</td><td>${dateAr(c.due_date)}</td><td class="n">${fmt(c.amount)}</td><td class="n">${fmt(c.collected)}</td><td class="n">${fmt(c.amount - c.collected)}</td><td><span class="pill s-${c.status}">${ST[c.status]}</span></td></tr>`).join(''))}
    ${L.kind === 'tenant' ? `<h4>الدفعات المستلمة وإيصالات الإيداع</h4>${tbl(['التاريخ', 'البيان', 'المبلغ', 'إيصال الإيداع'],
      r.payments.map(x => `<tr><td>${dateAr(x.date)}</td><td>${esc(x.description || x.category)}</td><td class="n">${fmt(x.amount)}</td><td class="act"><button data-rcpt="${x.id}">${x.receipts ? `إيصالات (${x.receipts})` : 'رفع إيصال'}</button></td></tr>`).join('') || '<tr><td colspan="4">لا توجد دفعات</td></tr>')}
    <h4>مستندات المستأجر (كل الملفات المرتبطة به) <button data-tfile="1">+ رفع مستند للمستأجر</button></h4>
    <div class="thumbs">${r.documents.map(f => `<a href="/files/${f.id}" target="_blank" title="${esc(f.filename)}">${f.mime.startsWith('image/') ? `<img src="/files/${f.id}">` : '<div class="pdf">PDF</div>'}<div class="rem">${esc(f.label)}</div></a>`).join('') || '<p>لا توجد مستندات بعد.</p>'}</div>` : ''}
    <h4>الحركات (دفتر الحساب)</h4>${tbl(['التاريخ', 'البيان', 'وارد', 'صادر', 'الرصيد'],
      r.ledger.map(x => `<tr><td>${dateAr(x.date)}</td><td>${esc(x.description || x.category)}</td><td class="n">${x.kind === 'income' ? fmt(x.amount) : ''}</td><td class="n">${x.kind === 'expense' ? fmt(x.amount) : ''}</td><td class="n bal ${x.balance < 0 ? 'neg' : ''}">${fmt(x.balance)}</td></tr>`).join('') || '<tr><td colspan="5">لا توجد حركات بعد</td></tr>')}`;
}

// ---------- monthly bank reconciliation ----------
const B = { month: '' };
function parseCsv(text) {
  return text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => l.split(',').map(c => c.trim().replace(/^"|"$/g, '')))
    .filter(c => /^\d{4}-\d{2}-\d{2}$/.test(c[0])).map(c => ({ date: c[0], description: c[1] || '', amount: Math.round(parseFloat(c[2]) * 100), reference: c[3] || '' }));
}
$('#bfile').onchange = async e => {
  const f0 = e.target.files[0];
  if (f0 && /\.pdf$/i.test(f0.name)) { try { const r = await api.bank.importPdf(f0); B.month = r.month; $('#bmonth').value = B.month; $('#berr').textContent = `تم استيراد ${r.imported} بند (${r.skipped} مكرر تم تخطيه)، مطابقة تلقائية: ${r.matched}`; bankDraw(); } catch (er) { $('#berr').textContent = er.message; } e.target.value = ''; return; }
  try { const rows = parseCsv(await f0.text()); if (!rows.length) throw new Error('لم أجد صفوفاً صالحة (التاريخ بصيغة YYYY-MM-DD)');
    await api.bank.import(rows); B.month = rows[0].date.slice(0, 7); $('#bmonth').value = B.month; $('#berr').textContent = ''; bankDraw(); }
  catch (er) { $('#berr').textContent = er.message; } e.target.value = '';
};
$('#bacc').onclick = async () => { if (!confirm('قبول كل الإيداعات التي لها اقتراح واحد فقط (شيك أو دفعة)؟ سيُسجَّل لكل منها قيد في الدفتر.')) return; const n = await api.bank.acceptUnique(B.month); $('#berr').textContent = `تم قبول ${n} إيداع مطابق لاقتراح واحد فقط`; bankDraw(); };
$('#bigd').onclick = async () => { const n = await api.bank.ignoreDebits(B.month); $('#berr').textContent = `تم تجاهل ${n} مسحوب`; bankDraw(); };
$('#bmonth').onchange = e => { B.month = e.target.value; bankDraw(); };
async function bankDraw() {
  B.month = B.month || state.today.slice(0, 7); $('#bmonth').value = B.month;
  const r = await api.bank.recon(B.month), t = r.totals; window._owners = r.owners;
  const xa = encodeURIComponent(JSON.stringify({ month: B.month })); $('#bxls').href = `/export/recon.xlsx?a=${xa}`; $('#bpdf').href = `/export/recon.pdf?a=${xa}`;
  const cards = [['تحويلات للملاك (الشهر)', t.owner_payouts, 'blue'], ['رسوم المكتب (الشهر)', t.office_fees, 'blue'], ['حركة البنك (صافي)', t.bank_net, 'blue'], ['حركة الدفتر (صافي)', t.book_net, 'blue'], ['الفرق', t.difference, t.difference ? 'red' : ''], ['بنود بنك غير مطابقة', t.unmatched_bank_sum, 'amber']];
  const sign = v => `<td class="n ${v < 0 ? 'neg' : ''}">${fmt(v)}</td>`;
  const opts = r.book_only.map(x => `<option value="${x.id}">${dateAr(x.date)} · ${esc(x.description || x.category)} · ${x.kind === 'income' ? '+' : '-'}${fmt(x.amount)}</option>`).join('');
  $('#bbody').innerHTML = `<p class="${r.reconciled ? '' : 'err'}" style="font-size:15px">${r.lines.length === 0 ? 'لم يُستورد كشف لهذا الشهر بعد.' : r.reconciled ? '✔ الشهر مُسوّى بالكامل' : `✖ غير مُسوّى: ${t.unmatched_bank} بند بنك و ${t.book_only_count} بند دفتر بلا مطابقة`}</p>
    <section id="cards">${cards.map(([n, v, c]) => `<div class="card ${c}"><small>${n}</small><b>${fmt(v)}</b><small>د.إ</small></div>`).join('')}</section>
    <h4>بنود كشف البنك</h4><table><thead><tr><th>التاريخ</th><th>البيان</th><th>المرجع</th><th>المبلغ</th><th>الحالة</th><th>إجراء</th></tr></thead><tbody>${r.lines.map(l => `<tr data-l="${l.id}">
      <td>${dateAr(l.date)}</td><td>${esc(l.description)}</td><td>${esc(l.reference)}</td>${sign(l.amount)}
      <td>${l.status === 'matched' ? '<span class="pill s-cashed">مطابق</span>' : l.status === 'ignored' ? '<span class="pill s-postponed">متجاهَل</span>' : '<span class="pill s-bounced">غير مطابق</span>'}${l.flag ? `<div class="rem">⚠ ${esc(l.note)}</div>` : ''}</td>
      <td class="act">${l.status === 'unmatched' ? `${(l.check_suggestions || []).map(k => `<button class="sug" data-b="acheck" data-k="${k.check_id}" title="يُسجَّل تحصيل الشيك ويُطابق مع هذا البند">تحصيل شيك ${esc(k.check_no)} · ${esc(k.tenant_name || '')}</button>`).join('')}${(l.suggestions || []).map(g => `<button class="sug" data-b="accept" data-i="${g.installment_id}" title="يسجَّل كدفعة ويُقيَّد في الدفتر">تسجيل كدفعة: ${esc(g.tenant_name)} · دفعة ${g.seq} (${dateAr(g.due_date)})</button>`).join('')}<button class="sug" data-b="deposit">${l.amount < 0 ? 'استرداد تأمين لمستأجر' : 'تأمين مستلم من مستأجر'}</button>${l.amount < 0 ? `<button class="sug" data-b="owner">${l.payout_hint ? '✔ ' : ''}تحويل للمالك</button><button class="sug" data-b="fee" data-c="management">رسوم إدارة</button><button class="sug" data-b="fee" data-c="accounting">رسوم حسابات</button><button class="sug" data-b="fee" data-c="legal">رسوم محاماة</button><button class="sug" data-b="vatpay">سداد ضريبة</button>` : ''}<select class="msel"><option value="">مطابقة مع…</option>${opts}</select><button data-b="match">مطابقة</button><button data-b="ignore">تجاهل</button>` : `<button data-b="unmatch">إلغاء</button>`}<button data-b="receipt">إيصال الإيداع${l.att_count ? ` (${l.att_count})` : ''}</button></td></tr>`).join('')}</tbody></table>
    <h4>بنود في الدفتر لم تظهر في كشف البنك (الشهر)</h4><table><thead><tr><th>التاريخ</th><th>البيان</th><th>المبلغ</th></tr></thead><tbody>${r.book_only.map(x => `<tr><td>${dateAr(x.date)}</td><td>${esc(x.description || x.category)}</td>${sign(x.kind === 'income' ? x.amount : -x.amount)}</tr>`).join('') || '<tr><td colspan="3">لا يوجد</td></tr>'}</tbody></table>`;
}
$('#bbody').addEventListener('click', async e => {
  const b = e.target.closest('button[data-b]'); if (!b) return; const tr = b.closest('tr'), id = tr.dataset.l;
  try { if (b.dataset.b === 'match') { const v = tr.querySelector('.msel').value; if (!v) return; await api.bank.match(id, v); }
    if (b.dataset.b === 'receipt') { filesDialog('bank_line', id, 'إيصال الإيداع / مستند العملية (صورة أو PDF)').then(() => {}); return; }
    if (b.dataset.b === 'accept') await api.bank.acceptInstallment(id, b.dataset.i);
    if (b.dataset.b === 'acheck') await api.bank.acceptCheck(id, b.dataset.k);
    if (b.dataset.b === 'deposit') { const lk = await api.lookups(); const t = await pickTenant(lk.tenants, b.textContent.includes('استرداد') ? 'استرداد تأمين: اختار المستأجر' : 'تأمين مستلم: اختار المستأجر'); if (!t) return; await api.bank.deposit(id, t); }
    if (b.dataset.b === 'owner') { const owners = (window._owners || []); const o = await ask('تحويل للمالك', 'اسم المالك', { value: owners[0] || '', options: owners }); if (!o) return; await api.bank.ownerPayout(id, o); }
    if (b.dataset.b === 'vatpay') await api.bank.vatPayment(id);
    if (b.dataset.b === 'fee') await api.bank.officeExpense(id, b.dataset.c);
    if (b.dataset.b === 'unmatch') await api.bank.match(id, null); if (b.dataset.b === 'ignore') await api.bank.ignore(id, 'تم تجاهله يدوياً'); bankDraw(); }
  catch (er) { $('#berr').textContent = er.message; }
});

function pickTenant(list, title) { return new Promise(res => { const d = dialog(`<h3>${esc(title)}</h3><form method="dialog" id="pf"><select name="t" required><option value="">—</option>${list.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>
  <div class="btns"><button class="primary" value="ok">تأكيد</button><button value="x" formnovalidate>إلغاء</button></div></form>`); d.querySelector('#pf').onsubmit = e => res(e.submitter.value === 'ok' ? e.target.t.value : null); d.addEventListener('close', () => res(null), { once: true }); }); }
// ---------- contracts and their approval workflow ----------
async function contractsDraw() {
  const rows = await api.contracts.list();
  $('#crows').innerHTML = rows.map(c => `<tr data-id="${c.id}"><td>${esc(c.contract_no)}</td><td>${esc(c.property_name)}</td><td>${esc(c.tenant_name)} ${pmTag(c.tenant_method)}</td>
    <td>${dateAr(c.start_date)} – ${dateAr(c.end_date)}</td><td class="n">${fmt(c.annual_rent)}<span class="cstate">${{ residential: 'سكني: معفى من الضريبة', commercial: c.vat_mode === 'inclusive' ? 'تجاري: شامل 5%' : c.vat_mode === 'exclusive' ? 'تجاري: + 5%' : 'تجاري: حدد الضريبة' }[c.usage_type] || '⚠ حدد نوع الاستخدام'}</span></td>
    <td>${wfTag(c.workflow_status)}${c.owner_name && c.workflow_status !== 'draft' ? `<span class="cstate">المالك: ${esc(c.owner_name)}</span>` : ''}${c.registration_no ? `<span class="cstate">رقم التسجيل ${esc(c.registration_no)}</span>` : ''}${c.owner_decision_note && c.workflow_status === 'draft' ? `<span class="cstate">أُعيد من المالك: ${esc(c.owner_decision_note)}</span>` : ''}</td>
    <td class="act">${{ draft: '<button data-w="pending_owner">إرسال للمالك</button>', pending_owner: '<button data-w="approved">موافقة المالك</button><button data-w="draft">رفض / إعادة</button>', approved: '<button data-w="registered">تسجيل العقد</button>', registered: '' }[c.workflow_status]}<button data-w="invoices">الفواتير</button><button data-w="files">صور العقد</button><button data-w="history">السجل</button></td></tr>`).join('');
}
$('#crows').addEventListener('click', async e => {
  const b = e.target.closest('button[data-w]'); if (!b) return; const id = b.closest('tr').dataset.id, w = b.dataset.w;
  if (w === 'invoices') return invoicesDialog(id);
  if (w === 'files') return filesDialog('contract', id, 'صور العقد (PDF / صور)');
  if (w === 'history') { const h = await api.contracts.history(id); return dialog(`<h3>سجل العقد</h3>${h.map(x => `<p>${dateAr(x.at)}: ${x.from_state ? WF[x.from_state] + ' ← ' : ''}<b>${WF[x.to_state]}</b> ${esc(x.note || '')} ${x.user_name ? '· ' + esc(x.user_name) : ''}</p>`).join('') || '<p>لا يوجد.</p>'}<form method="dialog"><div class="btns"><button>إغلاق</button></div></form>`); }
  if (w === 'pending_owner') { try { await api.contracts.transition(id, w, {}); } catch (er) { alert(er.message); } return contractsDraw(); }
  const cur = (await api.contracts.list()).find(x => x.id === id);
  const fields = { approved: `<label>اسم المالك الموافق</label><input name="owner" required value="${esc(cur.owner_name)}"><label>ملاحظة (مثلاً: موافقة واتساب / بريد)</label><input name="note">`,
    draft: '<label>سبب الرفض / التعديل المطلوب</label><input name="note" required>', registered: '<label>رقم التسجيل (إيجاري / البلدية)</label><input name="reg" required>' }[w];
  const d = dialog(`<h3>${{ approved: 'موافقة المالك', draft: 'رفض المالك / إعادة للمسودة', registered: 'تسجيل العقد' }[w]}</h3><form method="dialog" id="f">${fields}
    <label>التاريخ</label><input name="date" type="date" value="${state.today}" required><div class="err" id="err"></div>
    <div class="btns"><button class="primary" value="ok">تأكيد</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { await api.contracts.transition(id, w, { ownerName: f.owner, note: f.note, registrationNo: f.reg, date: f.date }); d.close(); contractsDraw(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
});
$('#supplier').onclick = async () => {
  const st = await api.settings.get();
  const d = dialog(`<h3>بيانات المورّد (المؤجّر) على الفاتورة الضريبية</h3><form method="dialog" id="f"><label>الاسم القانوني</label><input name="n" required value="${esc(st.supplier_name)}">
    <label>العنوان</label><input name="a" required value="${esc(st.supplier_address)}"><label>الرقم الضريبي (TRN) - 15 رقماً</label><input name="t" required pattern="\\d{15}" value="${esc(st.supplier_trn)}"><div class="err" id="err"></div>
    <div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { await api.settings.save({ supplier_name: f.n, supplier_address: f.a, supplier_trn: f.t }); d.close(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
};
$('#addprop').onclick = () => simpleAdd('عقار جديد', 'اسم / رقم العقار', n => api.addProperty({ name: n }));
$('#addten').onclick = () => tenantEdit();
function simpleAdd(title, label, fn) {
  const d = dialog(`<h3>${title}</h3><form method="dialog" id="f"><label>${label}</label><input name="n" required><div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); try { await fn(new FormData(ev.target).get('n')); d.close(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
}
$('#addcon').onclick = async () => {
  const lk = await api.lookups(); const o = a => a.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
  const d = dialog(`<h3>عقد جديد (مسودة)</h3><form method="dialog" id="f"><label>العقار</label><select name="p" required>${o(lk.properties)}</select><label>المستأجر</label><select name="t" required>${o(lk.tenants)}</select>
    <label>رقم العقد</label><input name="no"><label>اسم المالك</label><input name="owner"><label>بداية العقد</label><input name="s" type="date" required value="${state.today}"><label>نهاية العقد</label><input name="e" type="date" required>
    <label>الإيجار السنوي (د.إ)</label><input name="r" type="number" step="0.01" min="0.01" required>
    <label>نوع الاستخدام (يحدد الضريبة)</label><select name="u"><option value="">— غير محدد —</option><option value="residential">سكني (معفى من ضريبة القيمة المضافة)</option><option value="commercial">تجاري (5%)</option></select>
    <label>للتجاري: هل الإيجار المتفق عليه</label><select name="v"><option value="">— غير محدد —</option><option value="exclusive">قبل الضريبة (تُضاف 5%)</option><option value="inclusive">شامل الضريبة</option></select><label>عدد الدفعات</label><input name="n" type="number" min="1" max="24" value="4" required><div class="err" id="err"></div>
    <div class="btns"><button class="primary" value="ok">حفظ كمسودة</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { const cid = await api.contracts.save({ property_id: f.p, tenant_id: f.t, contract_no: f.no, owner_name: f.owner, start_date: f.s, end_date: f.e, annual_rent: Math.round(parseFloat(f.r) * 100), payments_count: +f.n }); if (f.u) await api.setBilling(cid, { usage_type: f.u, vat_mode: f.v }); d.close(); contractsDraw(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
};

// ---------- tax invoices per contract ----------
async function invoicesDialog(cid) {
  const d = $('#dlg'); const c = (await api.contracts.list()).find(x => x.id === cid);
  const st = await api.settings.get(); const locked = st.invoicing === 'locked';
  const draw = async (msg) => {
    const inst = await api.invoices.installments(cid), all = await api.invoices.list(cid);
    const billing = c.usage_type === 'residential' ? '<p class="err">عقد سكني: الإيجار السكني معفى من ضريبة القيمة المضافة، فلا تصدر فاتورة ضريبية.</p>'
      : !c.usage_type ? '<p class="err">حدد نوع الاستخدام (سكني / تجاري) للعقد أولاً.</p>' : '';
    d.innerHTML = `<h3>فواتير العقد ${esc(c.contract_no)} - ${esc(c.tenant_name)}</h3>${billing}${locked && c.usage_type === 'commercial' ? '<p class="err">🔒 إصدار الفواتير الضريبية الفعلي مقفول لحين تأكيد أحمد لبيانات المورّد والمتطلبات الضريبية.</p>' : ''}<div class="err">${esc(msg || '')}</div>
      <table><thead><tr><th>الدفعة</th><th>الاستحقاق</th><th>المبلغ</th><th>الفاتورة</th><th></th></tr></thead><tbody>${inst.map(i => `<tr><td>${i.seq}</td><td>${dateAr(i.due_date)}</td><td class="n">${fmt(i.amount)}</td>
      <td>${i.invoice_number ? `<a href="/invoice/${i.invoice_id}" target="_blank">${esc(i.invoice_number)}</a> · <a href="/invoice/${i.invoice_id}.pdf" target="_blank">PDF</a>` : '—'}</td>
      <td class="act">${i.invoice_id ? `<button data-cancel="${i.invoice_id}">إلغاء (إشعار دائن)</button>` : c.usage_type === 'commercial' ? `<button data-issue="${i.id}" ${locked ? 'disabled title="مقفول لحين التأكيد"' : ''}>${locked ? '🔒 ' : ''}إصدار فاتورة</button>` : ''}</td></tr>`).join('')}</tbody></table>
      ${all.filter(x => x.kind === 'credit_note').map(x => `<p>إشعار دائن <a href="/invoice/${x.id}" target="_blank">${esc(x.number)}</a> · ${esc(x.reason)}</p>`).join('')}
      <div class="btns"><button id="fx">إغلاق</button></div>`;
    d.querySelector('#fx').onclick = () => d.close();
    d.querySelectorAll('[data-issue]').forEach(b => b.onclick = async () => { try { await api.invoices.issue(b.dataset.issue, { issueDate: state.today }); draw(); } catch (er) { draw(er.message); } });
    d.querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => { const r = await ask('إلغاء الفاتورة', 'سبب الإلغاء (سيصدر إشعار دائن)'); if (!r) return invoicesDialog(cid); try { await api.invoices.cancel(b.dataset.cancel, { reason: r, date: state.today }); await invoicesDialog(cid); } catch (er) { await invoicesDialog(cid); } });
  };
  await draw(); d.showModal();
}

// ---------- partner / owner statement ----------
const OT = { collection: 'إيجار محصّل (حصة المالك)', expense: 'مصروف عقار (حصة المالك)', payout: 'تحويل للمالك' };
async function ownersInit() {
  const names = await api.owners.list(); const cur = $('#osel').value;
  $('#osel').innerHTML = names.map(n => `<option ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('');
  ownersDraw();
}
async function ownersDraw() {
  ownerExportLinks(); const name = $('#osel').value; if (!name) { $('#obody').innerHTML = '<p>لا توجد تحويلات لملاك بعد. تُقيَّد من تسوية البنك (زر تحويل للمالك).</p>'; return; }
  const r = await api.owners.statement(name, $('#ofrom').value || null, $('#oto').value || null), t = r.totals;
  $('#obody').innerHTML = `<h3 style="margin:0 0 10px">${esc(name)}</h3><section id="cards" style="grid-template-columns:repeat(2,1fr)"><div class="card blue"><small>إجمالي ما حُوِّل للمالك</small><b>${fmt(t.payouts)}</b><small>د.إ</small></div><div class="card"><small>عدد التحويلات</small><b>${t.count}</b></div></section>
    <table><thead><tr><th>التاريخ</th><th>البيان</th><th>المبلغ</th><th>إجمالي ما حُوِّل</th></tr></thead><tbody>${r.entries.map(e => `<tr><td>${dateAr(e.date)}</td><td>${esc(e.description)}</td><td class="n">${fmt(e.amount)}</td><td class="n bal">${fmt(e.total)}</td></tr>`).join('') || '<tr><td colspan="4">لا تحويلات</td></tr>'}</tbody></table>
    <p class="hint">كشف المالك يعرض التحويلات المدفوعة له فقط، دون أي علاقة بالإيراد أو المصروفات.</p>`;
}
$('#osel').onchange = ownersDraw; $('#ofrom').onchange = ownersDraw; $('#oto').onchange = ownersDraw;
$('#oshares').onclick = async () => {
  const props = await api.owners.properties();
  const d = dialog(`<h3>توزيع ملكية العقار</h3><form method="dialog" id="f"><label>العقار</label><select name="p" id="osp">${props.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
    <label>الملاك ونسبهم (سطر لكل مالك: الاسم : النسبة%)</label><textarea name="o" rows="4" id="oso"></textarea><div class="err" id="err"></div>
    <div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  const load = async () => { const cur = await api.owners.ofProperty(d.querySelector('#osp').value); d.querySelector('#oso').value = cur.map(o => `${o.owner_name} : ${o.share_pct}`).join('\n'); };
  d.querySelector('#osp').onchange = load; load();
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault();
    try { const rows = d.querySelector('#oso').value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [n, p] = l.split(/[:：]/); return { owner_name: (n || '').trim(), share_pct: parseFloat(p) }; });
      await api.owners.set(d.querySelector('#osp').value, rows); d.close(); ownersInit(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
};

// ---------- properties (type, owner, fixed management fee) ----------
const PTYPE = { residential_unit: 'وحدة سكنية', commercial_unit: 'وحدة تجارية', commercial_building: 'مبنى تجاري' };
async function propsDraw() {
  const rows = await api.props.list();
  $('#pbody').innerHTML = `<table><thead><tr><th>العقار</th><th>النوع</th><th>المالك</th><th></th></tr></thead><tbody>${rows.map(p => `<tr><td>${esc(p.name)}${p.building ? `<span class="cstate">${esc(p.building)}</span>` : ''}</td><td>${PTYPE[p.kind] || '<i>غير محدد</i>'}</td><td>${esc(p.owner_name || '')}</td><td><button data-p="${p.id}">تعديل</button></td></tr>`).join('')}</tbody></table><p class="hint">رسوم الإدارة والحسابات والمحاماة مصروفات شهرية للمكتب غير مرتبطة بعقار، وتُقيَّد من تسوية البنك.</p>`;
  $('#pbody').querySelectorAll('button[data-p]').forEach(b => b.onclick = () => propEdit(rows.find(r => r.id === b.dataset.p)));
}
function propEdit(p) {
  p = p || {};
  const d = dialog(`<h3>${p.id ? 'تعديل عقار' : 'عقار جديد'}</h3><form method="dialog" id="f"><label>الاسم</label><input name="name" required value="${esc(p.name || '')}">
    <label>النوع</label><select name="kind">${Object.entries(PTYPE).map(([k, v]) => `<option value="${k}" ${p.kind === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <label>المالك</label><input name="owner" list="onames" value="${esc(p.owner_name || '')}">
    <label>العقار الرئيسي / المبنى (للتجميع في التقارير)</label><input name="building" value="${esc(p.building || '')}"><label>العنوان</label><input name="address" value="${esc(p.address || '')}"><label>ملاحظات</label><textarea name="notes" rows="2">${esc(p.notes || '')}</textarea>
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(d.querySelector('#f')));
    try { await api.props.save({ id: p.id, name: f.name, kind: f.kind, owner_name: f.owner, address: f.address, notes: f.notes, building: f.building }); d.close(); propsDraw(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
}
$('#padd').onclick = () => propEdit();
function ownerExportLinks() { const a = encodeURIComponent(JSON.stringify({ name: $('#osel').value, from: $('#ofrom').value || null, to: $('#oto').value || null })); $('#oxls').href = `/export/owner.xlsx?a=${a}`; $('#opdf').href = `/export/owner.pdf?a=${a}`; }

function checksExport() { const a = encodeURIComponent(JSON.stringify({ status: state.status })); $('#cxls').href = `/export/checks.xlsx?a=${a}`; $('#cpdf').href = `/export/checks.pdf?a=${a}`; }
setInterval(checksExport, 1000);

// ---------- consolidated revenue statement (all units together) ----------
async function revDraw() {
  const f = $('#rfrom').value || null, t = $('#rto').value || null, r = await api.revenue(f, t);
  const a = encodeURIComponent(JSON.stringify({ from: f, to: t })); $('#rxls').href = `/export/revenue.xlsx?a=${a}`; $('#rpdf').href = `/export/revenue.pdf?a=${a}`;
  $('#rbody').innerHTML = `<section id="cards" style="grid-template-columns:repeat(2,1fr)"><div class="card blue"><small>إجمالي الإيرادات (كل الوحدات)</small><b>${fmt(r.total)}</b><small>د.إ</small></div><div class="card"><small>عدد الحركات</small><b>${r.entries.length}</b></div></section>
  <h4>الإيراد الشهري المجمّع</h4><table><thead><tr><th>الشهر</th><th>الإيراد</th></tr></thead><tbody>${r.months.map(x => `<tr><td>${x.month}</td><td class="n">${fmt(x.amount)}</td></tr>`).join('') || '<tr><td colspan="2">لا إيرادات</td></tr>'}</tbody></table>
  <h4>الحركات</h4><table><thead><tr><th>التاريخ</th><th>الوحدة</th><th>المستأجر</th><th>البيان</th><th>المبلغ</th><th>الإجمالي التراكمي</th></tr></thead><tbody>${r.entries.map(e => `<tr><td>${dateAr(e.date)}</td><td>${esc(e.property)}</td><td>${esc(e.tenant)}</td><td>${esc(e.description)}</td><td class="n">${fmt(e.amount)}</td><td class="n bal">${fmt(e.total)}</td></tr>`).join('')}</tbody></table>`;
}
$('#rfrom').onchange = revDraw; $('#rto').onchange = revDraw;

// ---------- VAT statement ----------
async function vatDraw() {
  const f = $('#vfrom').value || null, t = $('#vto').value || null, r = await api.vat(f, t), x = r.totals;
  const sm = $('#vsum').checked; const a = encodeURIComponent(JSON.stringify({ from: f, to: t, summary: sm })); $('#vxls').href = `/export/vat.xlsx?a=${a}`; $('#vpdf').href = `/export/vat.pdf?a=${a}`;
  const tb = (h, rows) => `<table><thead><tr>${h.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${h.length}">لا بنود</td></tr>`}</tbody></table>`;
  $('#vbody').innerHTML = `<section id="cards" style="grid-template-columns:repeat(4,1fr)">${[['ضريبة مستحقة على الإيجار (5%)', x.output_vat, 'amber'], ['ضريبة محصّلة فعلاً', x.vat_collected, 'blue'], ['ضريبة غير محصّلة بعد', x.vat_outstanding, x.vat_outstanding ? 'red' : ''], ['ضريبة مدخلات على المصروفات', x.input_vat, ''], ['مدفوع للهيئة', x.vat_paid_fta, ''], ['صافي المستحق سداده', x.net_vat_due, 'amber'], ['توريدات معفاة (سكني)', x.exempt_amount, ''], ['غير مصنّف', x.unclassified_amount, x.unclassified_amount ? 'red' : '']].map(([n, v, c]) => `<div class="card ${c}"><small>${n}</small><b>${fmt(v)}</b><small>د.إ</small></div>`).join('')}</section>
  <p class="hint">الأساس: تاريخ استحقاق دفعات الإيجار (تقديري). الفواتير الضريبية الصادرة فعلياً في الفترة: ${r.issued_invoices.count}. الأرقام النهائية للإقرار تعتمد على تاريخ التوريد/الفاتورة وإقرار المحاسب.</p>
  <h4>ملخص شهري</h4>${tb(['الشهر', 'خاضع 5% قبل الضريبة', 'ضريبة مستحقة', 'ضريبة محصّلة', 'معفى (سكني)', 'غير مصنّف'], r.periods.map(q => `<tr><td>${q.month}</td><td class="n">${fmt(q.standard_net)}</td><td class="n">${fmt(q.output_vat)}</td><td class="n">${fmt(q.vat_collected)}</td><td class="n">${fmt(q.exempt_amount)}</td><td class="n">${fmt(q.unclassified_amount)}</td></tr>`).join(''))}
  ${sm ? '' : `<h4>خاضع 5% (إيجار تجاري)</h4>${tb(['الاستحقاق', 'العقد', 'الوحدة', 'المستأجر', 'قبل الضريبة', 'الضريبة', 'الإجمالي', 'ضريبة محصّلة'], r.standard.map(i => `<tr><td>${dateAr(i.due_date)}</td><td>${esc(i.contract_no)}</td><td>${esc(i.property)}</td><td>${esc(i.tenant)}</td><td class="n">${fmt(i.net)}</td><td class="n">${fmt(i.vat)}</td><td class="n">${fmt(i.total)}</td><td class="n">${fmt(i.vat_collected)}</td></tr>`).join(''))}`}
  ${sm ? '' : `<h4>معفى (إيجار سكني)</h4>${tb(['الاستحقاق', 'العقد', 'الوحدة', 'المستأجر', 'المبلغ'], r.exempt.map(i => `<tr><td>${dateAr(i.due_date)}</td><td>${esc(i.contract_no)}</td><td>${esc(i.property)}</td><td>${esc(i.tenant)}</td><td class="n">${fmt(i.amount)}</td></tr>`).join(''))}`}
  ${r.unclassified.length ? `<h4>غير مصنّف: يحتاج تحديد نوع الاستخدام أو هل الإيجار شامل الضريبة</h4>${tb(['الاستحقاق', 'العقد', 'الوحدة', 'المستأجر', 'المبلغ', 'السبب'], r.unclassified.map(i => `<tr><td>${dateAr(i.due_date)}</td><td>${esc(i.contract_no)}</td><td>${esc(i.property)}</td><td>${esc(i.tenant)}</td><td class="n">${fmt(i.amount)}</td><td>${esc(i.reason)}</td></tr>`).join(''))}` : ''}`;
}
$('#vfrom').onchange = vatDraw; $('#vto').onchange = vatDraw; $('#vsum').onchange = vatDraw;
// ---------- reminders ----------
async function remDraw() {
  const r = await api.reminders();
  const tb = (h, rows) => `<table><thead><tr>${h.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${h.length}">لا شيء</td></tr>`}</tbody></table>`;
  const dtxt = d => d < 0 ? `متأخر ${-d} يوم` : d === 0 ? 'اليوم' : `بعد ${d} يوم`;
  $('#rembody').innerHTML = `<h4>عقود تنتهي خلال 90 يوماً (للتجديد)</h4>${tb(['الوحدة', 'المستأجر', 'العقد', 'ينتهي', 'المتبقي'], r.contracts.map(c => `<tr><td>${esc(c.property_name)}</td><td>${esc(c.tenant_name)}</td><td>${esc(c.contract_no)}</td><td>${dateAr(c.end_date)}</td><td class="${c.days <= 30 ? 'late' : ''}">${dtxt(c.days)}</td></tr>`).join(''))}
  <h4>شيكات مستحقة خلال 7 أيام أو متأخرة</h4>${tb(['الشيك', 'المستأجر', 'الوحدة', 'الاستحقاق', 'المتبقي', ''], r.checks.map(k => `<tr><td>${esc(k.check_no)}</td><td>${esc(k.tenant_name)}</td><td>${esc(k.property_name)}</td><td>${dateAr(k.due_date)}</td><td class="n">${fmt(k.remaining)}</td><td class="${k.days < 0 ? 'late' : ''}">${dtxt(k.days)}</td></tr>`).join(''))}
  <p class="hint">يُرسَل تلخيص بالإيميل تلقائياً مرة لكل تنبيه جديد (العقود قبل 90/60/30/14/7 أيام وبعد الانتهاء، والشيكات قبل 7 أيام وفي يوم الاستحقاق وعند التأخر) عبر صندوق بريد العميل المجاني.</p>`;
}
$('#rsend').onclick = async () => { try { const m = await api.sendReminders(); $('#rmsg').style.color = '#1b2a41'; $('#rmsg').textContent = { sent: 'تم إرسال الإيميل', 'nothing new': 'لا توجد تنبيهات جديدة', 'not configured': 'إرسال الإيميل غير مفعّل بعد (يحتاج إعداد صندوق البريد على الخادم)' }[m] || m; } catch (e) { $('#rmsg').textContent = e.message; } };
