// Report export: one neutral report shape {title, subtitle, sections:[{heading, cols, rows}]} -> Excel (SpreadsheetML, opens in Excel) or printable HTML (PDF via headless Chrome).
const m = v => (v / 100).toFixed(2);
const PT = { residential_unit: 'وحدة سكنية', commercial_unit: 'وحدة تجارية', commercial_building: 'مبنى تجاري' };
const ST = { under_collection: 'تحت التحصيل', partial: 'محصّل جزئياً', cashed: 'تم الصرف', bounced: 'مرتد', postponed: 'مؤجل' };
const OT = { collection: 'إيجار محصّل (حصة المالك)', expense: 'مصروف عقار (حصة المالك)', payout: 'تحويل للمالك' };
function build(store, report, a) {
  if (report === 'owner') {
    const r = store.ownerStatement(a.name, a.from, a.to);
    return { title: `كشف حساب المالك: ${r.owner}`, subtitle: `التحويلات المدفوعة للمالك · الفترة: ${r.from || 'البداية'} إلى ${r.to || 'اليوم'}`, sections: [
      { heading: '', cols: ['التاريخ', 'البيان', 'المبلغ (د.إ)', 'إجمالي ما حُوِّل'], rows: r.entries.map(e => [e.date, e.description, m(e.amount), m(e.total)]).concat([['', 'الإجمالي', m(r.totals.payouts), m(r.totals.payouts)]]) }] };
  }
  if (report === 'statement') {
    const r = store.statement(a.kind, a.id), t = r.totals;
    return { title: `كشف حساب ${a.kind === 'tenant' ? 'المستأجر' : 'العقار'}: ${r.entity.name}`, subtitle: '', sections: [
      { heading: 'الملخص', cols: ['البند', 'المبلغ (د.إ)'], rows: [['قيمة العقود', m(t.contract_value)], ['المحصّل', m(t.collected)], ['المتبقي على الشيكات', m(t.outstanding)], ['المتأخر', m(t.overdue)], ['شيكات مرتدة', m(t.bounced)], ['المصروفات', m(t.expenses)], ['الصافي', m(t.net)]] },
      { heading: 'العقود', cols: ['رقم العقد', 'العقار', 'المستأجر', 'البداية', 'النهاية', 'الإيجار السنوي'], rows: r.contracts.map(c => [c.contract_no, c.property_name, c.tenant_name, c.start_date, c.end_date, m(c.annual_rent)]) },
      { heading: 'جدول الدفعات', cols: ['الاستحقاق', 'المبلغ', 'المسدّد', 'المتبقي'], rows: r.plan.map(i => [i.due_date, m(i.amount), m(Math.min(i.paid, i.amount)), m(i.remaining)]) },
      { heading: 'الشيكات', cols: ['رقم الشيك', 'الاستحقاق', 'المبلغ', 'المحصّل', 'الحالة'], rows: r.checks.map(c => [c.check_no, c.due_date, m(c.amount), m(c.collected), ST[c.status] || c.status]) },
      { heading: 'الحركات', cols: ['التاريخ', 'البيان', 'النوع', 'المبلغ', 'الرصيد'], rows: r.ledger.map(x => [x.date, x.description || x.category, x.kind === 'income' ? 'إيراد' : 'مصروف', m(x.amount), m(x.balance)]) }] };
  }
  if (report === 'checks') {
    const rows = store.listChecks({ status: a.status && a.status !== 'all' ? a.status : undefined });
    const list = Array.isArray(rows) ? rows : rows.rows || [];
    return { title: 'سجل الشيكات', subtitle: a.status && a.status !== 'all' ? ST[a.status] : 'كل الحالات', sections: [{ heading: '', cols: ['رقم الشيك', 'البنك', 'المستأجر', 'العقار', 'الاستحقاق', 'المبلغ', 'المحصّل', 'الحالة'], rows: list.map(c => [c.check_no, c.bank, c.tenant_name, c.property_name, c.due_date, m(c.amount), m(c.collected), ST[c.status] || c.status]) }] };
  }
  if (report === 'revenue') {
    const r = store.revenueStatement(a.from, a.to);
    return { title: 'كشف حساب الإيرادات (مجمّع لكل الوحدات)', subtitle: `الفترة: ${r.from || 'البداية'} إلى ${r.to || 'اليوم'}`, sections: [
      { heading: 'الإيراد الشهري المجمّع', cols: ['الشهر', 'الإيراد (د.إ)'], rows: r.months.map(x => [x.month, m(x.amount)]).concat([['الإجمالي', m(r.total)]]) },
      { heading: 'الحركات', cols: ['التاريخ', 'الوحدة', 'المستأجر', 'البيان', 'المبلغ', 'الإجمالي التراكمي'], rows: r.entries.map(e => [e.date, e.property, e.tenant, e.description, m(e.amount), m(e.total)]) }] };
  }
  if (report === 'vat') {
    const r = store.vatStatement(a.from, a.to), t = r.totals;
    const periods = { heading: 'ملخص شهري', cols: ['الشهر', 'خاضع 5% قبل الضريبة', 'ضريبة مستحقة', 'ضريبة محصّلة', 'معفى (سكني)', 'غير مصنّف'], rows: r.periods.map(q => [q.month, m(q.standard_net), m(q.output_vat), m(q.vat_collected), m(q.exempt_amount), m(q.unclassified_amount)]).concat([['الإجمالي', m(t.standard_net), m(t.output_vat), m(t.vat_collected), m(t.exempt_amount), m(t.unclassified_amount)]]) };
    const head = { title: a.summary ? 'ملخص كشف حساب الضريبة' : 'كشف حساب الضريبة (ضريبة القيمة المضافة على الإيجار)', subtitle: `الفترة: ${r.from || 'البداية'} إلى ${r.to || 'اليوم'} · الأساس: تاريخ استحقاق دفعات الإيجار (تقديري، وليس الفواتير الفعلية)`, sections: [
      { heading: 'الملخص (على نمط الإقرار الضريبي)', cols: ['البند', 'المبلغ (د.إ)'], rows: [['توريدات خاضعة بنسبة 5% (الإيجار التجاري) قبل الضريبة', m(t.standard_net)], ['ضريبة المخرجات المستحقة 5%', m(t.output_vat)], ['منها محصّل فعلاً (المحصل)', m(t.vat_collected)], ['غير محصّل بعد', m(t.vat_outstanding)], ['ضريبة المدخلات المسجّلة على المصروفات (المدفوع)', m(t.input_vat)], ['ضريبة مسدّدة للهيئة (المدفوع)', m(t.vat_paid_fta)], ['صافي المستحق سداده = المحصّل - المدخلات - المسدّد', m(t.net_vat_due)], ['إجمالي التوريدات الخاضعة شامل الضريبة', m(t.standard_total)], ['توريدات معفاة (الإيجار السكني)', m(t.exempt_amount)], ['غير مصنّف (خارج الإجماليات)', m(t.unclassified_amount)], [`فواتير ضريبية صادرة فعلياً في الفترة (${r.issued_invoices.count})، الصافي / الضريبة`, `${m(r.issued_invoices.net)} / ${m(r.issued_invoices.vat)}`]] }] };
    head.sections.push(periods); if (!a.summary) head.sections.push(
      { heading: 'خاضع 5%', cols: ['الاستحقاق', 'العقد', 'الوحدة', 'المستأجر', 'قبل الضريبة', 'الضريبة', 'الإجمالي', 'ضريبة محصّلة'], rows: r.standard.map(x => [x.due_date, x.contract_no, x.property, x.tenant, m(x.net), m(x.vat), m(x.total), m(x.vat_collected)]) },
      { heading: 'معفى (سكني)', cols: ['الاستحقاق', 'العقد', 'الوحدة', 'المستأجر', 'المبلغ'], rows: r.exempt.map(x => [x.due_date, x.contract_no, x.property, x.tenant, m(x.amount)]) },
      { heading: 'غير مصنّف: يحتاج قراراً', cols: ['الاستحقاق', 'العقد', 'الوحدة', 'المستأجر', 'المبلغ', 'السبب'], rows: r.unclassified.map(x => [x.due_date, x.contract_no, x.property, x.tenant, m(x.amount), x.reason]) });
    return head;
  }
  if (report === 'portfolio') {
    const r = store.portfolioReport(a.from, a.to), o = store.officeExpenses(a.from, a.to);
    return { title: 'ملخص الإيرادات والمصروفات', subtitle: `الفترة: ${a.from || 'البداية'} إلى ${a.to || 'اليوم'}`, sections: [
      { heading: 'الملخص', cols: ['البند', 'المبلغ (د.إ)'], rows: [['الإيجار المحصّل', m(r.rent_income)], ['مصروفات العقارات', m(r.property_expenses)], ['رسوم المكتب (إدارة/حسابات/محاماة)', m(r.office_fees)], ['الصافي قبل تحويلات الملاك', m(r.net_before_payouts)], ['تحويلات الملاك (توزيعات، ليست مصروف تشغيل)', m(r.owner_payouts)], ['المتبقي بعد التحويلات', m(r.cash_after_payouts)]] },
      { heading: 'رسوم المكتب حسب الشهر', cols: ['الشهر', 'الفئة', 'المبلغ'], rows: o.map(x => [x.month, x.category, m(x.amount)]) }] };
  }
  if (report === 'transactions') {
    const r = store.listTransactions(a || {}), KD = { income: 'إيراد', expense: 'مصروف' };
    return { title: a.kind === 'income' ? 'قيود الإيرادات' : a.kind === 'expense' ? 'قيود المصروفات' : 'قيود الإيرادات والمصروفات', subtitle: `الفترة: ${a.from || 'البداية'} إلى ${a.to || 'اليوم'}`, sections: [
      { heading: 'الإجماليات', cols: ['البند', 'المبلغ (د.إ)'], rows: [['الإيرادات', m(r.totals.income)], ['المصروفات', m(r.totals.expense)], ['ضريبة المدخلات على المصروفات', m(r.totals.input_vat)], ['الصافي', m(r.totals.net)]] },
      { heading: 'القيود', cols: ['التاريخ', 'النوع', 'الفئة', 'البيان', 'العقار', 'العقد', 'الشيك', 'المالك', 'المبلغ (د.إ)', 'ضريبة مدخلات'], rows: r.rows.map(x => [x.date, KD[x.kind], x.category, x.description, x.property_name, x.contract_no, x.check_no, x.owner_name, m(x.amount), x.vat_amount ? m(x.vat_amount) : '']) }] };
  }
  if (report === 'recon') {
    const r = store.reconciliation(a.month), t = r.totals, LS = { matched: 'مطابق', unmatched: 'غير مطابق', ignored: 'متجاهَل' };
    return { title: `تسوية كشف البنك: ${a.month}`, subtitle: r.reconciled ? 'الشهر مُسوّى بالكامل' : `غير مُسوّى: ${t.unmatched_bank} بند بنك و ${t.book_only_count} بند دفتر بلا مطابقة`, sections: [
      { heading: 'الملخص', cols: ['البند', 'المبلغ (د.إ)'], rows: [['حركة البنك (صافي)', m(t.bank_net)], ['حركة الدفتر (صافي)', m(t.book_net)], ['الفرق', m(t.difference)], ['تحويلات للملاك', m(t.owner_payouts)], ['رسوم المكتب', m(t.office_fees)], ['بنود بنك غير مطابقة', m(t.unmatched_bank_sum)]] },
      { heading: 'بنود كشف البنك', cols: ['التاريخ', 'البيان', 'المرجع', 'المبلغ', 'الحالة', 'القيد المقابل', 'ملاحظة'], rows: r.lines.map(l => [l.date, l.description, l.reference, m(l.amount), LS[l.status] || l.status, l.book_desc || '', l.note || '']) },
      { heading: 'في الدفتر ولم تظهر في البنك', cols: ['التاريخ', 'البيان', 'المبلغ'], rows: r.book_only.map(x => [x.date, x.description || x.category, m(x.kind === 'income' ? x.amount : -x.amount)]) }] };
  }
  if (report === 'reminders') {
    const r = store.reminders(new Date().toISOString().slice(0, 10)), dt = d => d < 0 ? `متأخر ${-d} يوم` : d === 0 ? 'اليوم' : `بعد ${d} يوم`;
    return { title: 'التنبيهات والتجديدات', subtitle: `بتاريخ ${new Date().toISOString().slice(0, 10)}`, sections: [
      { heading: 'عقود تنتهي خلال 90 يوماً', cols: ['الوحدة', 'المستأجر', 'العقد', 'ينتهي', 'المتبقي'], rows: r.contracts.map(c => [c.property_name, c.tenant_name, c.contract_no, c.end_date, dt(c.days)]) },
      { heading: 'شيكات تستحق خلال 7 أيام أو متأخرة', cols: ['الشيك', 'المستأجر', 'الوحدة', 'الاستحقاق', 'المتبقي (د.إ)', ''], rows: r.checks.map(k => [k.check_no, k.tenant_name, k.property_name, k.due_date, m(k.remaining), dt(k.days)]) }] };
  }
  if (report === 'monthly') {
    const r = store.monthlyReport(a.from, a.to), row = (l, v) => [l, ...v.map(m), m(v.reduce((n, x) => n + x, 0))], bal = (l, v) => [l, ...v.map(m), ''];
    const PTK = { residential_unit: 'سكني', commercial_unit: 'تجاري', commercial_building: 'تجاري' };
    return { title: a.title || 'التقرير الشهري', subtitle: `${r.monthNames[0]} إلى ${r.monthNames[r.monthNames.length - 1]}`, sections: [
      { heading: '', cols: ['البيان', ...r.monthNames, 'الإجمالي'], rows: [row('الإيرادات المحصلة', r.income), ...r.expenses.map(e => row(e.label, e.values)), row('إجمالي المصروفات', r.expTotal),
        ...r.dist.map(e => row(e.label, e.values)), row('التوزيعات الشهرية', r.distTotal), row('الصافي', r.net),
        bal('رصيد VAT أول الشهر', r.balances.vat[0]), bal('رصيد VAT آخر الشهر', r.balances.vat[1]), bal('رصيد التأمينات أول الشهر', r.balances.deposits[0]), bal('رصيد التأمينات آخر الشهر', r.balances.deposits[1]),
        bal('رصيد البنك أول الشهر', r.balances.bank[0]), bal('رصيد البنك آخر الشهر', r.balances.bank[1])] },
      { heading: 'الإيرادات لكل وحدة', cols: ['الوحدة', ...r.monthNames, 'الإجمالي'], rows: [...r.units.flatMap(g => [[g.building], ...g.units.map(u => row(`${u.label}${PTK[u.kind] ? ' ' + PTK[u.kind] : ''}`, u.values))]),
        ...(r.unlinked.some(Boolean) ? [row('إيراد غير مرتبط بوحدة', r.unlinked)] : []), row('الإجمالي', r.income)] }] };
  }
  if (report === 'grid') {
    const r = store.collectionGrid(a.from, a.to, { commercialOnly: !!a.commercial }), U = { residential: 'سكني', commercial: 'تجاري' };
    return { title: a.commercial ? 'جدول التحصيل الشهري - الوحدات التجارية' : 'جدول التحصيل الشهري لكل وحدة', subtitle: `${r.monthNames[0]} إلى ${r.monthNames[r.monthNames.length - 1]}`, sections: [
      { heading: '', cols: ['م', 'العقار', 'الوحدة', 'نوع الاستخدام', 'المستأجر', 'طريقة التحصيل', 'بداية العقد', 'نهاية العقد', 'الإيجار السنوي', 'التأمين', ...r.monthNames, 'الإجمالي'],
        rows: [...r.rows.map((x, i) => [i + 1, x.building, x.unit, U[x.usage] || 'غير مصنف', x.tenant, x.method, x.start, x.end, x.rent ? m(x.rent) : '', x.deposit ? m(x.deposit) : '', ...x.cells.map(v => typeof v === 'number' ? m(v) : v || ''), m(x.total)]),
          ['', '', 'الإجمالي', '', '', '', '', '', '', '', ...r.totals.map(m), m(r.totals.reduce((n, v) => n + v, 0))]] }] };
  }
  if (report === 'deposits') {
    const r = store.depositsLedger(a.from, a.to);
    return { title: 'حساب تأمين الوحدات', subtitle: `الفترة: ${a.from || 'البداية'} إلى ${a.to || 'اليوم'}`, sections: [
      { heading: 'الحركات', cols: ['التاريخ', 'المستأجر', 'الوحدة', 'البيان', 'مدين (مستلم)', 'دائن (مسترد/مخصوم)', 'الرصيد'], rows: [['', '', '', 'رصيد أول المدة', '', '', m(r.start)],
        ...r.entries.map(x => [x.date, x.tenant_name, x.property_name, x.description || x.category, x.kind === 'deposit_in' ? m(x.amount) : '', x.kind === 'deposit_out' ? m(x.amount) : '', m(x.balance)]), ['', '', '', 'رصيد آخر المدة', '', '', m(r.end)]] },
      { heading: 'التأمين المحتفظ به لكل مستأجر', cols: ['المستأجر', 'الرصيد'], rows: r.byTenant.map(t => [t.name, m(t.balance)]) }] };
  }
  if (report === 'tenants') {
    const PMT = { checks: 'شيكات آجلة', monthly: 'سداد شهري' };
    return { title: 'سجل المستأجرين', subtitle: '', sections: [{ heading: '', cols: ['الاسم', 'التليفون', 'الهوية', 'العنوان', 'الرقم الضريبي', 'طريقة السداد', 'عدد العقود', 'شيكات مفتوحة (د.إ)', 'ملاحظات'],
      rows: store.listTenants().map(t => [t.name, t.phone, t.national_id, t.address, t.trn, PMT[t.payment_method], t.contracts, m(t.open_checks), t.notes]) }] };
  }
  throw new Error('unknown report');
}
const x = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function toXls(r) {
  const cell = v => /^-?\d+(\.\d+)?$/.test(String(v)) && String(v).length < 15 ? `<Cell><Data ss:Type="Number">${v}</Data></Cell>` : `<Cell><Data ss:Type="String">${x(v)}</Data></Cell>`;
  const sheets = r.sections.map((s, i) => `<Worksheet ss:Name="${x((s.heading || r.title).slice(0, 28).replace(/[\\\/?*\[\]:]/g, ' ')) || 'Sheet' + (i + 1)}"><Table>` +
    (i === 0 ? `<Row><Cell><Data ss:Type="String">${x(r.title)}</Data></Cell></Row><Row><Cell><Data ss:Type="String">${x(r.subtitle)}</Data></Cell></Row>` : '') +
    `<Row>${s.cols.map(c => `<Cell ss:StyleID="h"><Data ss:Type="String">${x(c)}</Data></Cell>`).join('')}</Row>${s.rows.map(row => `<Row>${row.map(cell).join('')}</Row>`).join('')}</Table><WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><DisplayRightToLeft/></WorksheetOptions></Worksheet>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="h"><Font ss:Bold="1"/><Interior ss:Color="#DDE6F0" ss:Pattern="Solid"/></Style></Styles>${sheets}</Workbook>`;
}
function toHtml(r) {
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><style>body{font:12px 'Noto Naskh Arabic','Segoe UI',Tahoma,sans-serif;margin:24px}h1{font-size:20px;margin:0}h3{margin:18px 0 6px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ccd;padding:4px 7px;text-align:right}th{background:#e6edf5}.sub{color:#555}</style>
<h1>${x(r.title)}</h1><div class="sub">${x(r.subtitle)}</div>${r.sections.map(s => `${s.heading ? `<h3>${x(s.heading)}</h3>` : ''}<table><tr>${s.cols.map(c => `<th>${x(c)}</th>`).join('')}</tr>${s.rows.map(row => `<tr>${row.map(v => `<td>${x(v)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${s.cols.length}">لا بيانات</td></tr>`}</table>`).join('')}</html>`;
}
// Real .xlsx: one sheet per report (title + subtitle on top, each section under its heading).
function toXlsx(r) {
  const rows = [[r.title], ...(r.subtitle ? [[r.subtitle]] : []), []], bold = [0];
  for (const s of r.sections) { if (s.heading) { bold.push(rows.length); rows.push([s.heading]); } bold.push(rows.length); rows.push(s.cols); s.rows.forEach(x => rows.push(x)); rows.push([]); }
  return require('./xlsx').build([{ name: r.title.slice(0, 31), rows, bold }]);
}
module.exports = { build, toXls, toXlsx, toHtml, PT };
