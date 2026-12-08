const test = require('node:test'); const assert = require('node:assert');
const { Store } = require('../src/server/db'); const exporter = require('../src/server/exporter');
const setup = () => { const s = new Store(':memory:'); const p = s.saveProperty({ name: 'وحدة 1', kind: 'residential_unit', building: 'مبنى أ' }), t = s.saveTenant({ name: 'مستأجر' });
  const c = s.saveContract({ property_id: p, tenant_id: t, start_date: '2026-01-01', end_date: '2026-12-31', annual_rent: 1200000, payments_count: 12 }); s.setContractBilling(c, { usage_type: 'residential' }); return { s, p, t, c }; };

test('partners: portfolio shares, tolerance 0.1, fixed amount split, one distribution per month, shows in owner statement', () => {
  const { s } = setup();
  assert.throws(() => s.setPartners([{ name: 'أ', share_pct: 50 }, { name: 'ب', share_pct: 40 }]), /100/);
  s.setPartners([{ name: 'أ', share_pct: 29.69 }, { name: 'ب', share_pct: 29.69 }, { name: 'ج', share_pct: 25 }, { name: 'د', share_pct: 12.5 }, { name: 'هـ', share_pct: 3.13 }]);   // sums to 100.01
  const plan = s.distributionPlan(1000000); assert.equal(plan.find(p => p.name === 'أ').amount, 296900);
  s.recordDistribution('2026-03', 1000000, { date: '2026-03-31' }); assert.throws(() => s.recordDistribution('2026-03', 1000000, {}), /قبل/);
  assert.equal(s.ownerStatement('ج').totals.payouts, 250000);
  const r = s.monthlyReport('2026-01', '2026-12'); assert.equal(r.distTotal[2], plan.reduce((n, p) => n + p.amount, 0)); assert.equal(r.dist.length, 5);
});

test('deposits: separate refundable account, never income, cannot refund more than held, bank line can be booked as deposit', () => {
  const { s, t, c } = setup();
  s.saveDeposit({ kind: 'deposit_in', amount: 500000, date: '2026-01-01', contract_id: c });
  assert.equal(s.depositBalance(t), 500000); assert.equal(s.revenueStatement().total, 0); assert.equal(s.statement('tenant', t).totals.collected, 0);
  assert.throws(() => s.saveDeposit({ kind: 'deposit_out', amount: 600000, date: '2026-02-01', tenant_id: t }), /رصيد/);
  s.saveDeposit({ kind: 'deposit_out', reason: 'deduct', amount: 100000, date: '2026-12-31', tenant_id: t });
  assert.equal(s.statement('tenant', t).totals.deposit_balance, 400000);
  s.importBankLines([{ date: '2026-02-03', description: 'CASH DEP', amount: 70000 }]);
  const l = s.reconciliation('2026-02').lines[0]; s.recordBankDeposit(l.id, t, 'x');
  assert.equal(s.depositBalance(t), 470000); assert.equal(s.reconciliation('2026-02').totals.difference, 0);
  const g = s.depositsLedger(); assert.equal(g.end, 470000); assert.equal(g.byTenant[0].balance, 470000);
});

test('monthly report rows and balances follow the Excel layout', () => {
  const { s, p, c } = setup();
  s.setOpeningBalance('bank', { date: '2026-01-01', amount: 1000000 });
  s.recordPayment(s.contractInstallments(c)[0].id, 100000, { date: '2026-01-05' });
  s.saveTransaction({ kind: 'expense', category: 'صيانة', amount: 20000, date: '2026-01-10', property_id: p });
  s.importBankLines([{ date: '2026-01-05', description: 'TRANSFER', amount: 100000 }]);
  const r = s.monthlyReport('2026-01', '2026-02');
  assert.deepEqual(r.monthNames, ['يناير 2026', 'فبراير 2026']); assert.equal(r.income[0], 100000); assert.equal(r.expTotal[0], 20000); assert.equal(r.net[0], 80000);
  assert.equal(r.balances.bank[0][0], 1000000); assert.equal(r.balances.bank[1][0], 1100000);
  assert.equal(r.units[0].building, 'مبنى أ'); assert.equal(r.units[0].units[0].values[0], 100000);
  const x = exporter.build(s, 'monthly', { from: '2026-01', to: '2026-02' }); assert.equal(x.sections[0].cols.length, 4);
});

test('collection grid: amount per month, «غير مدفوع» for a missed installment, commercial filter', () => {
  const { s, c } = setup();
  s.recordPayment(s.contractInstallments(c)[0].id, 100000, { date: '2026-01-03' });
  const g = s.collectionGrid('2026-01', '2026-03'); assert.equal(g.rows[0].cells[0], 100000); assert.equal(g.rows[0].cells[1], 'غير مدفوع');
  assert.equal(s.collectionGrid('2026-01', '2026-03', { commercialOnly: true }).rows.length, 0);
  assert.ok(exporter.build(s, 'grid', { from: '2026-01', to: '2026-03' }).sections[0].rows.length === 2);
});
