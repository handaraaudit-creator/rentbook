const test = require('node:test'); const assert = require('node:assert');
const { Store } = require('../src/server/db');
const inc = s => s.db.prepare("SELECT COALESCE(SUM(amount),0) n FROM transactions WHERE kind='income' AND deleted=0").get().n;
test('lifecycle: postpone, bounce, full cash, history', () => {
  const s = new Store(':memory:');
  const id = s.save('checks', { check_no: '1', amount: 100000, due_date: '2026-12-10', property_id: 'p' });
  s.setCheckStatus(id, 'postponed', { newDueDate: '2026-12-30' });
  assert.equal(s.listChecks()[0].due_date, '2026-12-30');
  assert.throws(() => s.setCheckStatus(id, 'postponed', {}));
  s.setCheckStatus(id, 'cashed', { date: '2026-12-30' });
  assert.equal(inc(s), 100000); assert.equal(s.listChecks()[0].status, 'cashed');
  assert.throws(() => s.setCheckStatus(id, 'bounced', {}));
  assert.equal(s.checkHistory(id).length, 2);
});
test('partial collection keeps remainder open and records income', () => {
  const s = new Store(':memory:');
  const id = s.save('checks', { check_no: '2', amount: 100000, due_date: '2026-12-01' });
  s.collectCheck(id, 40000);
  let c = s.listChecks()[0]; assert.equal(c.status, 'partial'); assert.equal(c.collected, 40000); assert.equal(inc(s), 40000);
  assert.equal(s.summary('2026-12-07').overdue.s, 60000);          // only remainder counts
  assert.throws(() => s.collectCheck(id, 70000));                  // more than remaining
  assert.throws(() => s.collectCheck(id, 0));
  s.setCheckStatus(id, 'bounced', { reason: 'x' });                // remainder bounced, 400 stays income
  assert.equal(inc(s), 40000); assert.equal(s.summary('2026-12-07').bounced.s, 60000);
  s.setCheckStatus(id, 'cashed');                                   // collects remaining 600
  c = s.listChecks()[0]; assert.equal(c.status, 'cashed'); assert.equal(inc(s), 100000);
});
test('attachments metadata', () => {
  const s = new Store(':memory:');
  const a = s.addAttachment('check', 'c1', { filename: 'a.jpg', mime: 'image/jpeg', size: 5 });
  assert.equal(s.listAttachments('check', 'c1').length, 1);
  s.remove('attachments', a); assert.equal(s.listAttachments('check', 'c1').length, 0);
  assert.throws(() => s.addAttachment('x', '1', {}));
});

test('per-property and per-tenant statements', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P' }), t = s.save('tenants', { name: 'T' });
  s.save('contracts', { property_id: p, tenant_id: t, start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 400000 });
  const c1 = s.save('checks', { check_no: '1', amount: 100000, due_date: '2026-01-01', property_id: p, tenant_id: t });
  s.save('checks', { check_no: '2', amount: 100000, due_date: '2099-01-01', property_id: p, tenant_id: t });
  s.collectCheck(c1, 60000);
  s.save('transactions', { property_id: p, kind: 'expense', amount: 10000, date: '2026-02-01', category: 'صيانة' });
  const ps = s.statement('property', p).totals;
  assert.equal(ps.collected, 60000); assert.equal(ps.outstanding, 140000); assert.equal(ps.not_yet_covered_by_checks, 200000);
  assert.equal(ps.expenses, 10000); assert.equal(ps.net, 50000); assert.equal(ps.overdue, 40000);
  const ts = s.statement('tenant', t); assert.equal(ts.totals.collected, 60000); assert.equal(ts.ledger.length, 1);
});

test('payment plan generates installments and tracks paid/remaining', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P' }), t = s.save('tenants', { name: 'T' });
  const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-01-15', end_date: '2026-12-31', annual_rent: 1000001, payments_count: 4 });
  const inst = s.db.prepare('SELECT * FROM installments ORDER BY seq').all();
  assert.equal(inst.length, 4); assert.equal(inst.reduce((n, i) => n + i.amount, 0), 1000001);
  assert.deepEqual(inst.map(i => i.due_date), ['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15']);
  const k = s.save('checks', { check_no: '9', amount: inst[0].amount, due_date: '2026-01-15', contract_id: c, tenant_id: t, property_id: p });
  s.autoLinkChecks(c); s.collectCheck(k, 100000);
  const plan = s.statement('tenant', t).plan;
  assert.equal(plan[0].paid, 100000); assert.equal(plan[0].status, 'partial_overdue'); assert.equal(plan[1].status, 'overdue');
});
test('bank reconciliation: auto-match, amount difference flag, manual match, ignore', () => {
  const s = new Store(':memory:');
  const k1 = s.save('checks', { check_no: '1013', amount: 50000, due_date: '2026-12-01' });
  const k2 = s.save('checks', { check_no: '1014', amount: 80000, due_date: '2026-12-02' });
  s.collectCheck(k1, 50000, { date: '2026-12-03' }); s.collectCheck(k2, 80000, { date: '2026-12-04' });
  s.save('transactions', { kind: 'expense', amount: 7000, date: '2026-12-10', category: 'صيانة' });
  s.importBankLines([{ date: '2026-12-04', description: 'CHQ 1013 deposit', amount: 50000 },
    { date: '2026-12-05', description: 'CHQ 1014', amount: 79000 }, { date: '2026-12-31', description: 'bank fee', amount: -525 }]);
  let r = s.reconciliation('2026-12');
  assert.equal(r.totals.matched, 1); assert.equal(r.totals.flagged, 1); assert.equal(r.reconciled, false);
  assert.equal(r.lines.find(l => l.flag).note.includes('1014'), true);
  const diff = r.lines.find(l => l.flag), exp = r.book_only.find(x => x.kind === 'expense'), k2tx = r.book_only.find(x => x.check_id === k2);
  assert.throws(() => s.matchBankLine(diff.id, 'nope'));
  s.matchBankLine(diff.id, k2tx.id);                       // accept the 10.00 difference manually
  s.ignoreBankLine(r.lines.find(l => l.description === 'bank fee').id);
  r = s.reconciliation('2026-12');
  assert.equal(r.totals.unmatched_bank, 0); assert.equal(r.book_only.length, 1);  // the expense is still not in the bank
  assert.equal(r.totals.bank_net, 50000 + 79000);
});

test('payment method tag and direct monthly payments', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P' }), t = s.save('tenants', { name: 'T' });
  assert.equal(s.lookups().tenants[0].payment_method, 'checks');
  s.setTenantPaymentMethod(t, 'monthly'); assert.throws(() => s.setTenantPaymentMethod(t, 'x'));
  s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 1200000, payments_count: 12 });
  const i1 = s.db.prepare('SELECT * FROM installments WHERE seq=1').get();
  s.recordPayment(i1.id, 60000, { date: '2026-01-02' }); assert.throws(() => s.recordPayment(i1.id, 60001));
  const st = s.statement('tenant', t); assert.equal(st.plan[0].paid, 60000); assert.equal(st.plan[0].remaining, 40000);
  assert.equal(st.totals.collected, 60000); assert.equal(st.ledger.length, 1);
});

test('contract workflow: draft -> owner -> registered; checks never blocked', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P' }), t = s.save('tenants', { name: 'T' });
  const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 400000, payments_count: 4 });
  assert.equal(s.listContracts()[0].workflow_status, 'draft');
  // checks can be entered and collected while the contract is still a draft
  const k = s.save('checks', { check_no: '5', amount: 100000, due_date: '2026-01-01', contract_id: c, tenant_id: t, property_id: p });
  s.autoLinkChecks(c); s.collectCheck(k, 100000);
  assert.equal(s.listChecks()[0].contract_state, 'draft'); assert.equal(s.listChecks()[0].status, 'cashed');
  // invalid jumps
  assert.throws(() => s.contractTransition(c, 'approved', { ownerName: 'X' }));
  assert.throws(() => s.contractTransition(c, 'registered', { registrationNo: '1' }));
  s.contractTransition(c, 'pending_owner');
  assert.throws(() => s.contractTransition(c, 'draft', {}));            // rejection needs a reason
  assert.throws(() => s.contractTransition(c, 'approved', {}));         // owner name needed
  s.contractTransition(c, 'draft', { note: 'غيّر الدفعات' }); assert.equal(s.listContracts()[0].owner_decision_note, 'غيّر الدفعات');
  s.contractTransition(c, 'pending_owner'); s.contractTransition(c, 'approved', { ownerName: 'Owner', note: 'whatsapp' });
  assert.throws(() => s.contractTransition(c, 'registered', {}));       // registration no. needed
  s.contractTransition(c, 'registered', { registrationNo: 'EJ-1' });
  const x = s.listContracts()[0]; assert.equal(x.workflow_status, 'registered'); assert.equal(x.owner_name, 'Owner'); assert.equal(x.registration_no, 'EJ-1');
  assert.throws(() => s.contractTransition(c, 'draft', { note: 'x' }));
  assert.equal(s.contractHistory(c).length, 5);
});

test('VAT invoices: exempt residential, 5% commercial, sequential numbers, credit notes', () => {
  const s = new Store(':memory:'); s.invoicingMode = 'demo';
  assert.deepEqual(Store.vat(100000, 'exclusive'), { net: 100000, vat: 5000, total: 105000 });
  assert.deepEqual(Store.vat(105000, 'inclusive'), { net: 100000, vat: 5000, total: 105000 });
  const p = s.save('properties', { name: 'Shop' }), t = s.save('tenants', { name: 'T' });
  const mk = u => s.saveContract({ property_id: p, tenant_id: t, contract_no: 'C1', start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 1200000, payments_count: 4 });
  const c = mk(); const i = () => s.contractInstallments(c);
  assert.throws(() => s.issueInvoice(i()[0].id), /usage/);
  s.setContractBilling(c, { usage_type: 'residential' }); assert.throws(() => s.issueInvoice(i()[0].id), /exempt/);
  s.setContractBilling(c, { usage_type: 'commercial' }); assert.throws(() => s.issueInvoice(i()[0].id), /includes VAT/);
  s.setContractBilling(c, { usage_type: 'commercial', vat_mode: 'exclusive' }); assert.throws(() => s.issueInvoice(i()[0].id), /TRN/);
  assert.throws(() => s.setSettings({ supplier_trn: '123' }), /15 digits/);
  s.setSettings({ supplier_name: 'Landlord LLC', supplier_address: 'Dubai', supplier_trn: '100123456700003' });
  const a = s.issueInvoice(i()[0].id, { issueDate: '2026-01-02' }), b = s.issueInvoice(i()[1].id, { issueDate: '2026-04-01' });
  assert.equal(s.getInvoice(a).number, 'INV-2026-000001'); assert.equal(s.getInvoice(b).number, 'INV-2026-000002');
  const inv = s.getInvoice(a); assert.equal(inv.net_amount, 300000); assert.equal(inv.vat_amount, 15000); assert.equal(inv.total, 315000); assert.equal(inv.supplier_trn, '100123456700003');
  assert.throws(() => s.issueInvoice(i()[0].id), /already exists/);
  assert.throws(() => s.setContractBilling(c, { usage_type: 'commercial', vat_mode: 'inclusive' }), /locked/);
  s.setSettings({ supplier_name: 'Changed', supplier_address: 'X', supplier_trn: '100123456700003' });
  assert.equal(s.getInvoice(a).supplier_name, 'Landlord LLC');             // issued invoices are snapshots
  assert.throws(() => s.cancelInvoice(a, {}), /reason/);
  const cn = s.cancelInvoice(a, { reason: 'خطأ في المبلغ', date: '2026-01-05' });
  assert.equal(s.getInvoice(cn).number, 'CN-2026-000001'); assert.equal(s.getInvoice(a).status, 'cancelled');
  const again = s.issueInvoice(i()[0].id, { issueDate: '2026-01-06' }); assert.equal(s.getInvoice(again).number, 'INV-2026-000003');  // numbers never reused
});

test('bank import: dedupe, zero-padded cheque numbers, ignore debits', () => {
  const s = new Store(':memory:');
  const k = s.save('checks', { check_no: '124', amount: 600000, due_date: '2026-11-18' }); s.collectCheck(k, 600000, { date: '2026-11-18' });
  const rows = [{ date: '2026-11-18', description: 'CLRG CHQ DEPOSIT ~1 CHQ. NO: 000124~600', amount: 600000, reference: 'CHQ:124' }, { date: '2026-11-01', description: 'TRANSFER Salary', amount: -6800000, reference: 'X' }];
  let r = s.importBankLines(rows); assert.equal(r.imported, 2); assert.equal(r.matched, 1);
  r = s.importBankLines(rows); assert.equal(r.imported, 0); assert.equal(r.skipped, 2);
  assert.equal(s.ignoreUnmatchedDebits('2026-11'), 1); assert.equal(s.reconciliation('2026-11').reconciled, true);
});

test('invoicing is locked by default; live mode forbids inferred dates and late issue without reason', () => {
  const s = new Store(':memory:'); assert.equal(s.invoicingMode, 'locked');
  const p = s.save('properties', { name: 'Shop' }), t = s.save('tenants', { name: 'T' });
  const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 1200000, payments_count: 4 });
  s.setContractBilling(c, { usage_type: 'commercial', vat_mode: 'exclusive' }); s.setSettings({ supplier_name: 'L', supplier_address: 'D', supplier_trn: '100123456700003' });
  const i = s.contractInstallments(c)[0].id;
  assert.throws(() => s.issueInvoice(i, { issueDate: '2026-01-02', supplyDate: '2026-01-01' }), /مقفول/);
  s.invoicingMode = 'live';
  assert.throws(() => s.issueInvoice(i), /explicitly/);
  assert.throws(() => s.issueInvoice(i, { issueDate: '2026-02-01', supplyDate: '2026-01-01' }), /14 days/);
  const id = s.issueInvoice(i, { issueDate: '2026-01-05', supplyDate: '2026-01-01' }); assert.equal(s.getInvoice(id).is_demo, 0);
  s.invoicingMode = 'demo'; const j = s.contractInstallments(c)[1].id; assert.equal(s.getInvoice(s.issueInvoice(j)).is_demo, 1);
});

test('bank: deposit-machine credits suggest monthly-payer installments; owner payouts become expenses', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P', owner_name: 'Owner A' }), t = s.save('tenants', { name: 'Monthly T' }), t2 = s.save('tenants', { name: 'Check T' });
  s.setTenantPaymentMethod(t, 'monthly');
  const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-11-05', end_date: '2027-11-04', annual_rent: 1200000, payments_count: 12 });
  s.saveContract({ property_id: p, tenant_id: t2, start_date: '2026-11-05', end_date: '2027-11-04', annual_rent: 1200000, payments_count: 12 });  // same amounts, but a cheque payer: must not be suggested
  s.importBankLines([{ date: '2026-11-04', description: 'SDM REF.-E40119 cash', amount: 100000, reference: 'E40119' },
    { date: '2026-11-01', description: 'MOBILE BANKING TRANSFER TO AE90 RefNo:-52B3 Salary', amount: -6800000, reference: '52B3' },
    { date: '2026-11-02', description: 'ATM', amount: -50000, reference: '' }]);
  let r = s.reconciliation('2026-11');
  const sdm = r.lines.find(l => l.reference === 'E40119'); assert.equal(sdm.suggestions.length, 1); assert.equal(sdm.suggestions[0].tenant_name, 'Monthly T');
  assert.equal(r.lines.find(l => l.reference === '52B3').payout_hint, true); assert.equal(r.lines.find(l => l.description === 'ATM').payout_hint, false);
  assert.equal(s.acceptUniqueSuggestions('2026-11'), 1);
  assert.equal(s.statement('tenant', t).plan[0].paid, 100000); assert.equal(s.statement('tenant', t).totals.collected, 100000);
  assert.throws(() => s.recordOwnerPayout(r.lines.find(l => l.reference === '52B3').id, ''), /owner/);
  s.recordOwnerPayout(r.lines.find(l => l.reference === '52B3').id, 'Owner A');
  r = s.reconciliation('2026-11'); assert.equal(r.totals.owner_payouts, 6800000); assert.equal(r.totals.unmatched_bank, 1);
  assert.deepEqual(s.ownerNames(), ['Owner A']);
  assert.throws(() => s.acceptInstallment(sdm.id, s.contractInstallments(c)[1].id), /available/);   // already matched
});

test('deposit receipts on bank lines/payments and the one-page tenant profile', () => {
  const s = new Store(':memory:');
  const p = s.save('properties', { name: 'P' }), t = s.save('tenants', { name: 'T' }); s.setTenantPaymentMethod(t, 'monthly');
  s.saveContract({ property_id: p, tenant_id: t, contract_no: 'C9', start_date: '2026-11-05', end_date: '2027-11-04', annual_rent: 1200000, payments_count: 12 });
  s.importBankLines([{ date: '2026-11-04', description: 'SDM cash deposit', amount: 100000, reference: 'E1' }]);
  const line = s.reconciliation('2026-11').lines[0];
  s.addAttachment('bank_line', line.id, { filename: 'slip.jpg', mime: 'image/jpeg', size: 10 });   // slip attached before matching
  assert.equal(s.reconciliation('2026-11').lines[0].att_count, 1);
  s.acceptUniqueSuggestions('2026-11');
  s.addAttachment('tenant', t, { filename: 'id.pdf', mime: 'application/pdf', size: 5 });
  const pr = s.tenantProfile(t);
  assert.equal(pr.payments.length, 1); assert.equal(pr.payments[0].receipts, 1);                  // the slip follows the payment
  assert.deepEqual(pr.documents.map(d => d.label).sort(), ['ملف المستأجر', 'إيصال إيداع بنكي'].sort());
  assert.equal(pr.contracts.length, 1); assert.equal(pr.plan.length, 12);
});

test('property ownership split can still be stored and validated', () => {
  const s = new Store(':memory:');
  const p2 = s.save('properties', { name: 'B', owner_name: 'Omar' });
  s.setPropertyOwners(p2, [{ owner_name: 'Omar', share_pct: 60 }, { owner_name: 'Reem', share_pct: 40 }]);
  assert.throws(() => s.setPropertyOwners(p2, [{ owner_name: 'Omar', share_pct: 50 }]), /100%/);
  assert.deepEqual(s.ownerNames(), ['Omar', 'Reem']);
});
test('owner statement lists ONLY payouts with a running total; revenue, expenses and office fees never enter it', () => {
  const s = new Store(':memory:'); const D = n => n * 100;
  const p = s.saveProperty({ name: 'A', kind: 'commercial_unit', owner_name: 'Omar' });
  assert.throws(() => s.saveProperty({ name: 'X', kind: 'bogus' }), /type/);
  s.save('transactions', { property_id: p, kind: 'income', category: 'إيجار', amount: D(10000), date: '2026-11-03' });
  s.save('transactions', { property_id: p, kind: 'expense', category: 'صيانة', amount: D(1000), date: '2026-11-08' });
  s.importBankLines([{ date: '2026-11-20', description: 'TRANSFER Salary', amount: -D(7000) }, { date: '2026-11-25', description: 'fee', amount: -D(500) }, { date: '2026-12-20', description: 'TRANSFER Salary', amount: -D(3000) }]);
  const ls = s.reconciliation('2026-11').lines.concat(s.reconciliation('2026-12').lines);
  s.recordOwnerPayout(ls.find(l => l.amount === -D(7000)).id, 'Omar'); s.recordOwnerPayout(ls.find(l => l.amount === -D(3000)).id, 'Omar');
  s.recordOfficeExpense(ls.find(l => l.amount === -D(500)).id, 'accounting');
  const o = s.ownerStatement('Omar');
  assert.deepEqual(o.entries.map(e => [e.amount, e.total]), [[D(7000), D(7000)], [D(10000) - D(7000), D(10000)]].map(([a, t], i) => i ? [D(3000), t] : [a, t]));
  assert.deepEqual(Object.keys(o.totals).sort(), ['count', 'payouts']); assert.equal(o.totals.payouts, D(10000));
  assert.equal(s.ownerStatement('Omar', '2026-12-01').totals.payouts, D(3000));            // date filter
  assert.equal(s.ownerStatement('Reem').entries.length, 0);
  assert.equal(s.statement('property', p).totals.expenses, D(1000));                         // payout and fee are not property expenses
  const f = s.portfolioReport(); assert.equal(f.property_expenses, D(1000)); assert.equal(f.owner_payouts, D(10000)); assert.equal(f.office_fees, D(500));
  assert.equal(s.officeExpenses().reduce((n, x) => n + x.amount, 0), D(500));
  const ex = require('../src/server/exporter'); const x = ex.build(s, 'owner', { name: 'Omar' });
  assert.ok(ex.toXls(x).includes('Workbook')); assert.ok(!JSON.stringify(x).includes('إيجار'));
});

test('revenue statement is one consolidated ledger across all units', () => {
  const s = new Store(':memory:');
  const a = s.saveProperty({ name: 'A' }), b = s.saveProperty({ name: 'B' });
  s.save('transactions', { property_id: a, kind: 'income', category: 'إيجار', amount: 100000, date: '2026-11-03' });
  s.save('transactions', { property_id: b, kind: 'income', category: 'إيجار', amount: 250000, date: '2026-11-09' });
  s.save('transactions', { property_id: b, kind: 'income', category: 'إيجار', amount: 50000, date: '2026-12-01' });
  s.save('transactions', { property_id: a, kind: 'expense', category: 'صيانة', amount: 9999, date: '2026-11-10' });
  const r = s.revenueStatement(); assert.equal(r.total, 400000); assert.equal(r.entries.length, 3);
  assert.deepEqual(r.months, [{ month: '2026-11', amount: 350000 }, { month: '2026-12', amount: 50000 }]);
  assert.equal(s.revenueStatement('2026-12-01').total, 50000);
  assert.ok(require('../src/server/exporter').build(s, 'revenue', {}).sections.length === 2);
});

test('VAT statement: commercial 5% (exclusive/inclusive), residential exempt, unclassified kept out of totals', () => {
  const s = new Store(':memory:');
  const mk = (n, usage, mode) => { const p = s.saveProperty({ name: n }), t = s.save('tenants', { name: 'T' + n });
    const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-11-01', end_date: '2027-10-31', annual_rent: 1200000, payments_count: 4, contract_no: n });
    if (usage) s.setContractBilling(c, { usage_type: usage, vat_mode: mode }); return c; };
  mk('EX', 'commercial', 'exclusive'); mk('IN', 'commercial', 'inclusive'); mk('RES', 'residential'); mk('UNK', null); mk('NOMODE', 'commercial');
  const r = s.vatStatement('2026-11-01', '2026-11-30');   // first installment of each contract: 300,000 fils x... = 3,000.00
  assert.equal(r.standard.length, 2); assert.equal(r.exempt.length, 1); assert.equal(r.unclassified.length, 2);
  assert.equal(r.totals.standard_net, 300000 + Math.round(300000 * 100 / 105)); assert.equal(r.totals.output_vat, 15000 + (300000 - Math.round(300000 * 100 / 105)));
  assert.equal(r.totals.exempt_amount, 300000); assert.equal(r.totals.unclassified_amount, 600000); assert.equal(r.issued_invoices.count, 0);
  assert.equal(r.totals.vat_collected, 0); assert.equal(r.totals.vat_outstanding, r.totals.output_vat); assert.equal(r.totals.net_vat_due, 0);
  const inst = s.db.prepare("SELECT i.id FROM installments i JOIN contracts c ON c.id=i.contract_id WHERE c.contract_no='EX' ORDER BY i.seq").get().id;
  s.save('transactions', { kind: 'income', category: 'إيجار', amount: 150000, date: '2026-11-05', installment_id: inst });           // half of the EX installment (net 3,000.00 + VAT 150.00)
  s.importBankLines([{ date: '2026-11-28', description: 'FTA VAT', amount: -5000 }]); const ln = s.reconciliation('2026-11').lines.find(l => l.amount === -5000); s.recordVatPayment(ln.id);
  const r2 = s.vatStatement('2026-11-01', '2026-11-30'); assert.equal(r2.totals.vat_collected, 7500); assert.equal(r2.totals.vat_paid_fta, 5000); assert.equal(r2.totals.net_vat_due, 2500);
  assert.equal(s.portfolioReport().property_expenses, 0);                                                                           // VAT payment is not a property expense
  assert.equal(s.vatStatement('2030-01-01').standard.length, 0);
  assert.ok(require('../src/server/exporter').build(s, 'vat', {}).sections.length === 5 && require('../src/server/exporter').build(s, 'vat', { summary: true }).sections.length === 2);
});
test('reminders: renewals within 90 days (unless already renewed) and checks due; each mailed once; SMTP sender talks to a local fake server', async () => {
  const s = new Store(':memory:'); const p = s.saveProperty({ name: 'A' }), t = s.save('tenants', { name: 'T' });
  s.save('contracts', { property_id: p, tenant_id: t, start_date: '2026-01-10', end_date: '2027-01-09', annual_rent: 1000, contract_no: 'C1' });
  const p2 = s.saveProperty({ name: 'B' }); s.save('contracts', { property_id: p2, tenant_id: t, start_date: '2025-01-01', end_date: '2026-12-31', annual_rent: 1000, contract_no: 'OLD' });
  s.save('contracts', { property_id: p2, tenant_id: t, start_date: '2027-01-01', end_date: '2027-12-31', annual_rent: 1000, contract_no: 'NEW' });
  s.save('checks', { tenant_id: t, property_id: p, check_no: '1', bank: 'x', amount: 5000, collected: 0, due_date: '2026-12-10', status: 'under_collection' });
  const r = s.reminders('2026-12-07'); assert.deepEqual(r.contracts.map(c => c.contract_no), ['C1']); assert.equal(r.checks.length, 1);   // OLD is renewed by NEW
  const pend = s.pendingReminders('2026-12-07'); assert.equal(pend.contracts.length, 1); s.markReminded(pend.keys);
  assert.equal(s.pendingReminders('2026-12-07').keys.length, 0);                     // not mailed twice
  assert.equal(s.pendingReminders('2027-01-01').contracts.length, 1);                // crossed the 7-day step: mailed again
  const net = require('node:net'); let got = ''; const srv = net.createServer(c => { c.write('220 hi\r\n'); let data = false; c.on('data', d => { const x = d.toString(); got += x;
    if (data) { if (/\r\n\.\r\n$/.test(x)) { data = false; c.write('250 ok\r\n'); } return; }
    for (const l of x.split('\r\n').filter(Boolean)) { if (l === 'DATA') { data = true; c.write('354 go\r\n'); } else if (l === 'QUIT') c.end('221 bye\r\n'); else if (l.startsWith('EHLO')) c.write('250 ok\r\n'); else c.write('250 ok\r\n'); } }); });
  await new Promise(r => srv.listen(0, r));
  await require('../src/server/mailer').send({ host: '127.0.0.1', port: srv.address().port, secure: false, from: 'a@x.test', to: ['b@x.test'] }, 'تذكير', 'نص');
  srv.close(); assert.ok(/RCPT TO:<b@x.test>/.test(got)); assert.ok(/Subject: =\?UTF-8\?B\?/.test(got));
});
