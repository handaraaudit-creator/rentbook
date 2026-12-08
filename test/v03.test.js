const test = require('node:test'); const assert = require('node:assert'); const zlib = require('node:zlib');
const { Store } = require('../src/server/db'); const backup = require('../src/server/backup'); const exporter = require('../src/server/exporter'); const xlsx = require('../src/server/xlsx');

test('tenant register keeps all fields, validates TRN, partial update keeps the rest', () => {
  const s = new Store(':memory:');
  const id = s.saveTenant({ name: 'مستأجر تجريبي', phone: '0500000000', national_id: '784-0000-0000000-0', address: 'عنوان تجريبي', notes: 'ملاحظة', payment_method: 'monthly' });
  assert.throws(() => s.saveTenant({ name: 'x', trn: '123' }), /15/);
  assert.throws(() => s.saveTenant({ name: '' }));
  s.saveTenant({ id, name: 'مستأجر تجريبي 2', trn: '100000000000003' });
  const t = s.listTenants()[0];
  assert.equal(t.name, 'مستأجر تجريبي 2'); assert.equal(t.phone, '0500000000'); assert.equal(t.national_id, '784-0000-0000000-0'); assert.equal(t.payment_method, 'monthly'); assert.equal(t.trn, '100000000000003');
});

test('manual income/expense entries: categories, links, input VAT, owner payout needs owner, generated entries are protected', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P' }), t = s.saveTenant({ name: 'T' });
  const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 120000, payments_count: 1 });
  const e = s.saveTransaction({ kind: 'expense', category: 'صيانة', amount: 10500, vat_amount: 500, date: '2026-02-01', contract_id: c });
  assert.equal(s.listTransactions().rows[0].property_id, p);                       // property taken from the contract
  assert.throws(() => s.saveTransaction({ kind: 'expense', category: 'تحويل للمالك', amount: 100, date: '2026-02-01' }), /المالك/);
  assert.throws(() => s.saveTransaction({ kind: 'expense', category: 'x', amount: 100, vat_amount: 200, date: '2026-02-01' }));
  assert.throws(() => s.saveTransaction({ kind: 'other', category: 'x', amount: 1, date: '2026-02-01' }));
  s.saveTransaction({ kind: 'expense', category: 'تحويل للمالك', owner_name: 'مالك تجريبي', amount: 5000, date: '2026-02-03' });
  assert.equal(s.ownerStatement('مالك تجريبي').totals.payouts, 5000);
  assert.equal(s.vatStatement().totals.input_vat, 500);
  const k = s.save('checks', { check_no: '77', amount: 30000, due_date: '2026-02-01', contract_id: c, property_id: p, tenant_id: t }); s.collectCheck(k, 30000);
  const gen = s.listTransactions({ kind: 'income' }).rows[0]; assert.equal(gen.editable, false);
  assert.throws(() => s.removeTransaction(gen.id)); assert.throws(() => s.saveTransaction({ ...gen, amount: 1 }));
  s.removeTransaction(e); assert.equal(s.listTransactions({ kind: 'expense' }).rows.length, 1);
  assert.ok(s.categories().expense.includes('صيانة'));
});

test('bank line with a cheque number is only a suggestion until accepted; accepting collects the cheque and matches the line', () => {
  const s = new Store(':memory:');
  const k = s.save('checks', { check_no: '000123', amount: 250000, due_date: '2026-03-01' });
  const r = s.importBankLines([{ date: '2026-03-02', description: 'INWARD CLEARING CHQ NO 123', amount: 250000 }, { date: '2026-03-03', description: 'CHQ NO 999', amount: 1000 }]);
  assert.equal(r.matched, 0);                                                         // nothing posted silently
  assert.equal(s.listChecks()[0].status, 'under_collection');
  const rec = s.reconciliation('2026-03'); const line = rec.lines.find(l => l.amount === 250000);
  assert.equal(line.check_suggestions.length, 1); assert.equal(rec.lines.find(l => l.amount === 1000).check_suggestions.length, 0);
  assert.throws(() => s.acceptCheck(rec.lines.find(l => l.amount === 1000).id, k));
  s.acceptCheck(line.id, k, 'tester');
  assert.equal(s.listChecks()[0].status, 'cashed');
  assert.equal(s.reconciliation('2026-03').lines.find(l => l.id === line.id).status, 'matched');
  assert.throws(() => s.acceptCheck(line.id, k));                                    // not twice
});

test('bulk accept takes cheque suggestions too', () => {
  const s = new Store(':memory:');
  s.save('checks', { check_no: '55', amount: 9000, due_date: '2026-04-01' });
  s.importBankLines([{ date: '2026-04-02', description: 'CHQ NO 55', amount: 9000 }]);
  assert.equal(s.acceptUniqueSuggestions('2026-04', 'tester'), 1); assert.equal(s.listChecks()[0].status, 'cashed');
});

test('unclassified list: usage, VAT answer, property type and owner are never guessed', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P' }), t = s.saveTenant({ name: 'T' });
  const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 100, payments_count: 1 });
  let u = s.unclassified(); assert.equal(u.contracts_usage.length, 1); assert.equal(u.properties_kind.length, 1); assert.equal(u.properties_owner.length, 1);
  s.setContractBilling(c, { usage_type: 'commercial' }); u = s.unclassified(); assert.equal(u.contracts_usage.length, 0); assert.equal(u.contracts_vat.length, 1);
  s.setPropertyOwners(p, [{ owner_name: 'A', share_pct: 60 }, { owner_name: 'B', share_pct: 40 }]); assert.equal(s.unclassified().properties_owner.length, 0);
});

test('invoices stay locked by default with an Arabic message', () => {
  const s = new Store(':memory:'); assert.equal(s.getSettings().invoicing, 'locked');
  assert.throws(() => s.issueInvoice('x'), /مقفول/);
});

test('property notes are saved', () => {
  const s = new Store(':memory:'); const id = s.saveProperty({ name: 'P', notes: 'ملاحظة' }); s.saveProperty({ id, name: 'P2' });
  assert.equal(s.listPropertiesFull()[0].notes, 'ملاحظة');
});

// unzip the stored xlsx and check it is a valid package with the expected parts
const unzip = buf => { const out = {}; let o = 0; while (buf.readUInt32LE(o) === 0x04034b50) { const cl = buf.readUInt32LE(o + 18), nl = buf.readUInt16LE(o + 26), el = buf.readUInt16LE(o + 28); const name = buf.slice(o + 30, o + 30 + nl).toString(); const data = buf.slice(o + 30 + nl + el, o + 30 + nl + el + cl); out[name] = zlib.inflateRawSync(data).toString(); o += 30 + nl + el + cl; } return out; };
test('real xlsx for reports and the full export', () => {
  const s = new Store(':memory:'); s.saveTenant({ name: 'مستأجر <تجريبي> & شركاه' });
  const f = unzip(exporter.toXlsx(exporter.build(s, 'tenants', {})));
  assert.ok(f['[Content_Types].xml'] && f['xl/workbook.xml'] && f['xl/worksheets/sheet1.xml']);
  assert.match(f['xl/worksheets/sheet1.xml'], /&lt;تجريبي&gt; &amp;/); assert.match(f['xl/worksheets/sheet1.xml'], /rightToLeft="1"/);
  const full = unzip(backup.fullExportXlsx(s)); assert.ok(Object.keys(full).filter(n => n.startsWith('xl/worksheets/')).length >= 10);
  for (const r of ['transactions', 'reminders', 'tenants']) assert.ok(exporter.toHtml(exporter.build(s, r, {})).includes('<table'));
  assert.ok(exporter.build(s, 'recon', { month: '2026-01' }).sections.length === 3);
  const dup = unzip(xlsx.build([{ name: 'a', rows: [[1]] }, { name: 'A', rows: [['x']] }])); assert.match(dup['xl/workbook.xml'], /name="A 2"/);
});
