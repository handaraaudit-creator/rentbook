// Printable bilingual tax invoice / tax credit note (UAE VAT Executive Regulation art. 59 particulars).
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const aed = f => (f / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function invoiceHtml(inv) {
  const cn = inv.kind === 'credit_note';
  const title = cn ? ['Tax Credit Note', 'إشعار دائن ضريبي'] : ['Tax Invoice', 'فاتورة ضريبية'];
  const sign = cn ? -1 : 1;
  const row = (en, ar, v) => `<tr><td class="l">${en}</td><td>${v}</td><td class="l r">${ar}</td></tr>`;
  const party = (h, name, addr, trn) => `<div class="box"><h3>${h}</h3><b>${esc(name)}</b><div>${esc(addr || '')}</div><div>TRN / الرقم الضريبي: <b>${esc(trn || '-')}</b></div></div>`;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(inv.number)}</title><style>
  @page{size:A4;margin:14mm}body{font-family:"Segoe UI","Noto Naskh Arabic","Noto Sans Arabic",Tahoma,Arial,sans-serif;color:#111;font-size:13px;margin:0;padding:0}
  .wrap{max-width:780px;margin:0 auto;padding:16px}h1{margin:0;font-size:26px}h1 small{display:block;font-size:15px;font-weight:400;color:#444}
  .top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #12344d;padding-bottom:10px;margin-bottom:14px}
  .meta td{padding:2px 8px}.parties{display:flex;gap:12px;margin-bottom:14px}.box{flex:1;border:1px solid #bbb;border-radius:6px;padding:8px 10px}.box h3{margin:0 0 4px;font-size:12px;color:#555}
  table.items{width:100%;border-collapse:collapse;margin:8px 0}table.items th,table.items td{border:1px solid #999;padding:6px 8px;text-align:right}table.items th{background:#eaf0f5;font-size:12px}
  .num{direction:ltr;text-align:left!important;font-variant-numeric:tabular-nums}table.tot{margin-inline-start:auto;border-collapse:collapse;min-width:320px}table.tot td{padding:4px 10px;border-bottom:1px solid #ddd}table.tot td.l{color:#444}table.tot td.r{text-align:left;color:#444}
  .grand td{font-weight:700;font-size:15px;border-top:2px solid #12344d}.foot{margin-top:18px;font-size:11px;color:#555;border-top:1px solid #ccc;padding-top:8px}.noprint{margin:10px 0}
  body .demo{position:fixed;top:45%;left:0;right:0;text-align:center;font-size:34px;font-weight:700;color:#b0002033;transform:rotate(-20deg);pointer-events:none}@media print{.noprint{display:none}}.void{color:#b00020;font-weight:700;margin:6px 0}</style></head><body><div class="wrap">
  ${inv.is_demo ? '<div class="demo">نموذج تجريبي - ليست فاتورة ضريبية / SAMPLE - NOT A TAX INVOICE</div>' : ''}<div class="noprint"><button onclick="window.print()">طباعة / حفظ PDF</button></div>
  <div class="top"><h1>${title[1]}<small>${title[0]}</small></h1>
  <table class="meta">${row('Number', 'رقم', `<b dir="ltr">${esc(inv.number)}</b>`)}${row('Issue date', 'تاريخ الإصدار', esc(inv.issue_date))}${row('Date of supply', 'تاريخ التوريد', esc(inv.supply_date))}${inv.due_date && !cn ? row('Due date', 'تاريخ الاستحقاق', esc(inv.due_date)) : ''}</table></div>
  ${inv.status === 'cancelled' ? '<div class="void">ملغاة بإشعار دائن / Cancelled by credit note</div>' : ''}
  <div class="parties">${party('Supplier / المورّد', inv.supplier_name, inv.supplier_address, inv.supplier_trn)}${party('Recipient / المستلم', inv.recipient_name, inv.recipient_address, inv.recipient_trn)}</div>
  <table class="items"><thead><tr><th>الوصف<br>Description</th><th>الكمية<br>Qty</th><th>سعر الوحدة (د.إ)<br>Unit price (AED)</th><th>نسبة الضريبة<br>VAT rate</th><th>مبلغ الضريبة (د.إ)<br>VAT (AED)</th><th>الإجمالي (د.إ)<br>Amount (AED)</th></tr></thead>
  <tbody><tr><td>${esc(inv.description)}${cn && inv.reason ? `<br><i>${esc(inv.reason)}</i>` : ''}</td><td class="num">1</td><td class="num">${cn ? '-' : ''}${aed(inv.net_amount)}</td><td class="num">${inv.vat_rate}%</td><td class="num">${cn ? '-' : ''}${aed(inv.vat_amount)}</td><td class="num">${cn ? '-' : ''}${aed(inv.total)}</td></tr></tbody></table>
  <table class="tot">${row('Total excluding VAT', 'الإجمالي بدون الضريبة', `<span class="num">${aed(sign * inv.net_amount)}</span>`)}${row(`VAT ${inv.vat_rate}%`, `ضريبة القيمة المضافة ${inv.vat_rate}%`, `<span class="num">${aed(sign * inv.vat_amount)}</span>`)}
  <tr class="grand"><td class="l">Total payable (AED)</td><td><span class="num">${aed(sign * inv.total)}</span></td><td class="l r">الإجمالي المستحق (د.إ)</td></tr></table>
  <div class="foot">${cn ? `إشعار دائن للفاتورة رقم ${esc(inv.credit_for_number || '')} / Credit note for invoice ${esc(inv.credit_for_number || '')}<br>` : ''}All amounts in UAE Dirhams (AED). جميع المبالغ بالدرهم الإماراتي.</div></div></body></html>`;
}
module.exports = { invoiceHtml };
