// Partners & monthly distribution, tenant deposits, opening balances, and the two reports laid out like Ahmed's Excel books («التقرير» and «جرد»).
const ym = d => (d || '').slice(0, 7);
const yearRange = () => { const y = state.today.slice(0, 4); return [`${y}-01`, `${y}-12`]; };
const tblHtml = (cols, rows, cls = '') => `<div class="wide"><table class="${cls}"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${cols.length}">لا بيانات</td></tr>`}</tbody></table></div>`;
const numCells = v => v.map(x => `<td class="n ${x < 0 ? 'neg' : ''}">${x ? fmt(x) : ''}</td>`).join('');

// ---------- partners (shares of all properties) + monthly distribution ----------
async function partnersDraw() {
  const ps = await api.partners.list(), total = ps.reduce((n, p) => n + p.share_pct, 0);
  $('#pabody').innerHTML = `<h4>الشركاء ونسبهم (على كل العقارات) <button id="paedit">تعديل الشركاء والنسب</button></h4>
    ${tblHtml(['الشريك', 'النسبة'], ps.map(p => `<tr><td>${esc(p.name)}</td><td class="n">${p.share_pct}%</td></tr>`))}
    ${ps.length ? `<p class="hint">مجموع النسب: ${+total.toFixed(4)}%${Math.abs(total - 100) > 0.0001 ? ' (فيه فرق تقريب عن 100%، والتوزيع بيتحسب بالنسب زي ما هي)' : ''}</p>` : '<p class="err">لسه مفيش شركاء متسجلين. البرنامج مش بيخمّن النسب.</p>'}
    <h4>تسجيل التوزيع الشهري</h4>
    <form id="dform" class="inline"><label>الشهر</label><input type="month" name="m" required value="${ym(state.today)}"><label>المبلغ الثابت للتوزيع (د.إ)</label><input type="number" name="a" step="0.01" min="0.01" required>
      <label>تاريخ التحويل</label><input type="date" name="d" required value="${state.today}"><button class="primary">معاينة التوزيع</button></form><div class="err" id="derr"></div><div id="dprev"></div>`;
  $('#paedit').onclick = () => partnersEdit(ps);
  $('#dform').onsubmit = async e => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), amt = Math.round(parseFloat(f.a) * 100);
    try { const plan = await api.partners.plan(amt), sum = plan.reduce((n, p) => n + p.amount, 0);
      $('#derr').textContent = ''; $('#dprev').innerHTML = `${tblHtml(['الشريك', 'النسبة', 'المبلغ'], plan.map(p => `<tr><td>${esc(p.name)}</td><td class="n">${p.share_pct}%</td><td class="n">${fmt(p.amount)}</td></tr>`))}
        <p>إجمالي التوزيع ${fmt(sum)}${sum !== amt ? ` <b class="neg">(يختلف عن المبلغ ${fmt(amt)} بـ ${fmt(sum - amt)} بسبب مجموع النسب/التقريب)</b>` : ''}</p>
        <button id="dok" class="primary">تأكيد وتسجيل التحويلات لشهر ${esc(f.m)}</button>`;
      $('#dok').onclick = async () => { try { await api.partners.distribute(f.m, amt, { date: f.d }); $('#dprev').innerHTML = '<p>✔ تم تسجيل التوزيع كتحويلات للملاك. تظهر في كشف حساب كل شريك.</p>'; } catch (er) { $('#derr').textContent = er.message; } };
    } catch (er) { $('#derr').textContent = er.message; } };
}
function partnersEdit(ps) {
  const d = dialog(`<h3>الشركاء ونسبهم على كل العقارات</h3><form method="dialog" id="f"><label>سطر لكل شريك: الاسم : النسبة%</label><textarea name="o" rows="7">${ps.map(p => `${esc(p.name)} : ${p.share_pct}`).join('\n')}</textarea>
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault();
    const rows = ev.target.o.value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const i = l.search(/[:：](?=[^:：]*$)/); return { name: l.slice(0, i).trim(), share_pct: parseFloat(l.slice(i + 1)) }; });
    try { await api.partners.set(rows); d.close(); partnersDraw(); } catch (er) { d.querySelector('#err').textContent = er.message; } };
}

// ---------- tenant deposits (refundable, not income) ----------
async function depositsDraw() {
  const f = $('#dpfrom').value || null, t = $('#dpto').value || null, r = await api.deposits.ledger(f, t), a = encodeURIComponent(JSON.stringify({ from: f, to: t }));
  $('#dpxls').href = `/export/deposits.xlsx?a=${a}`; $('#dppdf').href = `/export/deposits.pdf?a=${a}`;
  $('#dpbody').innerHTML = `<section id="cards" style="grid-template-columns:repeat(2,1fr)"><div class="card blue"><small>رصيد التأمينات المحتفظ بها</small><b>${fmt(r.end)}</b><small>د.إ</small></div><div class="card"><small>رصيد أول المدة</small><b>${fmt(r.start)}</b><small>د.إ</small></div></section>
    <h4>الحركات</h4>${tblHtml(['التاريخ', 'المستأجر', 'الوحدة', 'البيان', 'مستلم', 'مسترد / مخصوم', 'الرصيد', ''], r.entries.map(x => `<tr data-id="${x.id}"><td>${dateAr(x.date)}</td><td>${esc(x.tenant_name || '')}</td><td>${esc(x.property_name || '')}</td><td>${esc(x.description || x.category)}</td>
      <td class="n">${x.kind === 'deposit_in' ? fmt(x.amount) : ''}</td><td class="n">${x.kind === 'deposit_out' ? fmt(x.amount) : ''}</td><td class="n bal">${fmt(x.balance)}</td><td class="act"><button data-rm="1">حذف</button></td></tr>`))}
    <h4>التأمين المحتفظ به لكل مستأجر</h4>${tblHtml(['المستأجر', 'الرصيد'], r.byTenant.map(x => `<tr><td>${esc(x.name)}</td><td class="n">${fmt(x.balance)}</td></tr>`))}`;
  $('#dpbody').querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => { if (!confirm('حذف حركة التأمين؟')) return; try { await api.transactions.remove(b.closest('tr').dataset.id); depositsDraw(); } catch (er) { alert(er.message); } });
}
async function depositEdit() {
  const lk = await api.lookups();
  const d = dialog(`<h3>حركة تأمين</h3><form method="dialog" id="f"><label>المستأجر</label><select name="t" required><option value="">—</option>${lk.tenants.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>
    <label>الحركة</label><select name="k"><option value="in">استلام تأمين</option><option value="refund">استرداد للمستأجر</option><option value="deduct">خصم من التأمين (أضرار/مستحقات)</option></select>
    <label>المبلغ (د.إ)</label><input name="a" type="number" step="0.01" min="0.01" required><label>التاريخ</label><input name="d" type="date" required value="${state.today}"><label>البيان</label><input name="s">
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { await api.deposits.save({ kind: f.k === 'in' ? 'deposit_in' : 'deposit_out', reason: f.k, tenant_id: f.t, amount: Math.round(parseFloat(f.a) * 100), date: f.d, description: f.s }); d.close(); depositsDraw(); }
    catch (er) { d.querySelector('#err').textContent = er.message; } };
}
$('#dpadd').onclick = depositEdit; $('#dpfrom').onchange = depositsDraw; $('#dpto').onchange = depositsDraw;

// ---------- opening balances ----------
async function balancesDialog(after) {
  const b = await api.balances.get(), row = (k, l) => `<label>${l}: التاريخ والمبلغ (د.إ، بالسالب لو مدين)</label><div class="two"><input type="date" name="${k}d" value="${b[k].date || ''}"><input type="number" step="0.01" name="${k}a" value="${b[k].amount / 100}"></div>`;
  const d = dialog(`<h3>الأرصدة الافتتاحية</h3><form method="dialog" id="f">${row('bank', 'البنك (حسب كشف البنك)')}${row('deposits', 'التأمينات')}${row('vat', 'ضريبة القيمة المضافة')}
    <div class="err" id="err"></div><div class="btns"><button class="primary" value="ok">حفظ</button><button value="x" formnovalidate>إلغاء</button></div></form>`);
  d.querySelector('#f').onsubmit = async ev => { if (ev.submitter.value !== 'ok') return; ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    try { for (const k of ['bank', 'deposits', 'vat']) await api.balances.set(k, { date: f[k + 'd'] || null, amount: Math.round(parseFloat(f[k + 'a'] || 0) * 100) }); d.close(); after && after(); }
    catch (er) { d.querySelector('#err').textContent = er.message; } };
}

// ---------- «التقرير» monthly report ----------
async function monthlyDraw() {
  if (!$('#mfrom').value) [$('#mfrom').value, $('#mto').value] = yearRange();
  const f = $('#mfrom').value, t = $('#mto').value, r = await api.reports.monthly(f, t), a = encodeURIComponent(JSON.stringify({ from: f, to: t }));
  $('#mxls').href = `/export/monthly.xlsx?a=${a}`; $('#mpdf').href = `/export/monthly.pdf?a=${a}`;
  const sum = v => v.reduce((n, x) => n + x, 0);
  const line = (l, v, cls = '') => `<tr class="${cls}"><td>${esc(l)}</td>${numCells(v)}<td class="n bal">${fmt(sum(v))}</td></tr>`;
  const bal = (l, v) => `<tr class="sub"><td>${esc(l)}</td>${v.map(x => `<td class="n ${x < 0 ? 'neg' : ''}">${fmt(x)}</td>`).join('')}<td></td></tr>`;
  const head = ['البيان', ...r.monthNames, 'الإجمالي'];
  const PTK = { residential_unit: 'سكني', commercial_unit: 'تجاري', commercial_building: 'تجاري' };
  $('#mbody').innerHTML = tblHtml(head, [line('الإيرادات المحصلة', r.income, 'hl'), ...r.expenses.map(e => line(e.label, e.values)), line('إجمالي المصروفات', r.expTotal, 'hl'),
    ...r.dist.map(e => line(e.label, e.values)), line('التوزيعات الشهرية', r.distTotal, 'hl'), line('الصافي', r.net, 'hl'),
    bal('رصيد VAT أول الشهر', r.balances.vat[0]), bal('رصيد VAT آخر الشهر', r.balances.vat[1]), bal('رصيد التأمينات أول الشهر', r.balances.deposits[0]), bal('رصيد التأمينات آخر الشهر', r.balances.deposits[1]),
    bal('رصيد البنك أول الشهر', r.balances.bank[0]), bal('رصيد البنك آخر الشهر', r.balances.bank[1])], 'rep') +
    `<h4>الإيرادات لكل وحدة</h4>` + tblHtml(['الوحدة', ...r.monthNames, 'الإجمالي'], [...r.units.flatMap(g => [`<tr class="grp"><td colspan="${head.length}">${esc(g.building)}</td></tr>`, ...g.units.map(u => line(`${u.label}${PTK[u.kind] ? ' ' + PTK[u.kind] : ''}`, u.values))]),
      ...(r.unlinked.some(Boolean) ? [line('إيراد غير مرتبط بوحدة', r.unlinked)] : []), line('الإجمالي', r.income, 'hl')], 'rep') +
    `<p class="hint">رصيد البنك = الرصيد الافتتاحي + حركات كشوف البنك المستوردة. رصيد VAT = الافتتاحي + الضريبة المحصلة − ضريبة المدخلات − المسدد للهيئة. التجميع حسب «العقار الرئيسي» المسجل لكل وحدة في شاشة العقارات.</p>`;
}
$('#mfrom').onchange = monthlyDraw; $('#mto').onchange = monthlyDraw; $('#mbal').onclick = () => balancesDialog(monthlyDraw);

// ---------- «جرد» monthly collection grid per unit ----------
async function gridDraw() {
  if (!$('#gfrom').value) [$('#gfrom').value, $('#gto').value] = yearRange();
  const f = $('#gfrom').value, t = $('#gto').value, c = $('#gcom').checked, r = await api.reports.grid(f, t, { commercialOnly: c }), a = encodeURIComponent(JSON.stringify({ from: f, to: t, commercial: c }));
  $('#gxls').href = `/export/grid.xlsx?a=${a}`; $('#gpdf').href = `/export/grid.pdf?a=${a}`;
  const U = { residential: 'سكني', commercial: 'تجاري' };
  $('#gbody').innerHTML = tblHtml(['م', 'العقار', 'الوحدة', 'الاستخدام', 'المستأجر', 'التحصيل', 'بداية العقد', 'نهاية العقد', 'الإيجار السنوي', 'التأمين', ...r.monthNames, 'الإجمالي'],
    [...r.rows.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.building)}</td><td>${esc(x.unit)}</td><td>${U[x.usage] || '<i>غير مصنف</i>'}</td><td>${esc(x.tenant)}</td><td>${esc(x.method)}</td><td>${x.start ? dateAr(x.start) : ''}</td><td>${x.end ? dateAr(x.end) : ''}</td>
      <td class="n">${x.rent ? fmt(x.rent) : ''}</td><td class="n">${x.deposit ? fmt(x.deposit) : ''}</td>${x.cells.map(v => typeof v === 'number' ? `<td class="n">${fmt(v)}</td>` : v ? `<td class="unpaid">${v}</td>` : '<td></td>').join('')}<td class="n bal">${fmt(x.total)}</td></tr>`),
    `<tr class="hl"><td colspan="10">الإجمالي</td>${numCells(r.totals)}<td class="n bal">${fmt(r.totals.reduce((n, v) => n + v, 0))}</td></tr>`], 'rep');
}
$('#gfrom').onchange = gridDraw; $('#gto').onchange = gridDraw; $('#gcom').onchange = gridDraw;

Object.assign(VIEWS, { partners: partnersDraw, deposits: depositsDraw, monthly: monthlyDraw, grid: gridDraw });
window.balancesDialog = balancesDialog;
