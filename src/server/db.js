const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const schema = require('./schema');

const STATUSES = ['under_collection', 'partial', 'cashed', 'bounced', 'postponed'];
const VAT_PAYMENT = 'سداد ضريبة القيمة المضافة';
const OFFICE_FEES = { management: 'رسوم إدارة', accounting: 'رسوم حسابات', legal: 'رسوم محاماة' };
const IN = ['income', 'deposit_in'], DEP = ['deposit_in', 'deposit_out'];
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const TABLES = ['partners', 'properties', 'tenants', 'contracts', 'checks', 'check_events', 'transactions', 'users', 'attachments', 'installments', 'bank_lines', 'contract_events', 'invoices', 'property_owners'];

class Store {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=OFF;');
    schema.forEach(s => this.db.exec(s));
    // migration for databases created before partial collection existed
    const has = (t, c) => this.db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c);
    for (const [c, def] of [['workflow_status', "TEXT NOT NULL DEFAULT 'draft'"], ['owner_name', 'TEXT'], ['owner_decision_at', 'TEXT'], ['owner_decision_note', 'TEXT'], ['registration_no', 'TEXT'], ['registered_at', 'TEXT']])
      if (!has('contracts', c)) this.db.exec(`ALTER TABLE contracts ADD COLUMN ${c} ${def}`);
    for (const [t, c] of [['contracts', 'usage_type'], ['contracts', 'vat_mode'], ['tenants', 'address'], ['tenants', 'trn']])
      if (!has(t, c)) this.db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} TEXT`);
    if (!has('properties', 'mgmt_fee')) this.db.exec('ALTER TABLE properties ADD COLUMN mgmt_fee INTEGER NOT NULL DEFAULT 0');
    if (!has('transactions', 'vat_amount')) this.db.exec('ALTER TABLE transactions ADD COLUMN vat_amount INTEGER NOT NULL DEFAULT 0');
    if (!has('transactions', 'owner_name')) this.db.exec('ALTER TABLE transactions ADD COLUMN owner_name TEXT');
    if (!has('bank_lines', 'category')) this.db.exec('ALTER TABLE bank_lines ADD COLUMN category TEXT');
    if (!has('tenants', 'payment_method')) this.db.exec("ALTER TABLE tenants ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'checks'");
    if (!has('properties', 'building')) this.db.exec('ALTER TABLE properties ADD COLUMN building TEXT');
    if (!has('transactions', 'tenant_id')) this.db.exec('ALTER TABLE transactions ADD COLUMN tenant_id TEXT');
    if (!has('transactions', 'dist_month')) this.db.exec('ALTER TABLE transactions ADD COLUMN dist_month TEXT');
    if (!has('transactions', 'manual')) this.db.exec('ALTER TABLE transactions ADD COLUMN manual INTEGER NOT NULL DEFAULT 0');
    if (!has('transactions', 'installment_id')) this.db.exec('ALTER TABLE transactions ADD COLUMN installment_id TEXT');
    if (!this.db.prepare('PRAGMA table_info(checks)').all().some(c => c.name === 'installment_id'))
      this.db.exec('ALTER TABLE checks ADD COLUMN installment_id TEXT');
    if (!this.db.prepare('PRAGMA table_info(checks)').all().some(c => c.name === 'collected'))
      this.db.exec('ALTER TABLE checks ADD COLUMN collected INTEGER NOT NULL DEFAULT 0');
    this.deviceId = this._meta('device_id') || this._setMeta('device_id', crypto.randomUUID());
    this._last = 0;
    // Invoicing is LOCKED until the client's tax requirements are confirmed. 'demo' issues watermarked sample invoices; 'live' is set only by RENTBOOK_INVOICING=live.
    this.invoicingMode = process.env.RENTBOOK_INVOICING === 'live' ? 'live' : process.env.RENTBOOK_INVOICING === 'demo' ? 'demo' : 'locked';
    if (!this.db.prepare('PRAGMA table_info(invoices)').all().some(c => c.name === 'is_demo')) this.db.exec('ALTER TABLE invoices ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0');
  }
  _meta(k) { const r = this.db.prepare('SELECT value FROM meta WHERE key=?').get(k); return r && r.value; }
  _setMeta(k, v) { this.db.prepare('INSERT OR REPLACE INTO meta VALUES(?,?)').run(k, v); return v; }
  now() { this._last = Math.max(Date.now(), this._last + 1); return this._last; }

  // generic upsert used by every table (keeps sync fields correct in one place)
  save(table, rec) {
    if (!TABLES.includes(table)) throw new Error('bad table');
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    const row = { ...rec };
    row.id = row.id || crypto.randomUUID();
    row.updated_at = this.now(); row.device_id = this.deviceId; row.deleted = row.deleted ? 1 : 0;
    const keys = Object.keys(row).filter(k => cols.includes(k));
    this.db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})
      ON CONFLICT(id) DO UPDATE SET ${keys.filter(k => k !== 'id').map(k => `${k}=excluded.${k}`).join(',')}`)
      .run(...keys.map(k => row[k] === undefined ? null : row[k]));
    return row.id;
  }
  remove(table, id) {
    if (!TABLES.includes(table)) throw new Error('bad table');
    this.db.prepare(`UPDATE ${table} SET deleted=1, updated_at=?, device_id=? WHERE id=?`).run(this.now(), this.deviceId, id);
  }

  listChecks({ status, q, from, to } = {}) {
    const w = ['c.deleted=0']; const p = [];
    if (status && status !== 'all') { w.push('c.status=?'); p.push(status); }
    if (from) { w.push('c.due_date>=?'); p.push(from); }
    if (to) { w.push('c.due_date<=?'); p.push(to); }
    if (q) { w.push('(c.check_no LIKE ? OR c.bank LIKE ? OR t.name LIKE ? OR pr.name LIKE ?)'); const l = `%${q}%`; p.push(l, l, l, l); }
    return this.db.prepare(`
      SELECT c.*, t.name AS tenant_name, t.payment_method AS tenant_method, pr.name AS property_name, ct.workflow_status AS contract_state
      FROM checks c
      LEFT JOIN contracts ct ON ct.id=c.contract_id
      LEFT JOIN tenants t ON t.id=c.tenant_id
      LEFT JOIN properties pr ON pr.id=c.property_id
      WHERE ${w.join(' AND ')} ORDER BY c.due_date ASC, c.check_no`).all(...p);
  }
  // Receive money against a check. Full remaining amount => cashed, less => partial.
  collectCheck(id, amount, { date, note, user } = {}) {
    const cur = this.db.prepare('SELECT * FROM checks WHERE id=? AND deleted=0').get(id);
    if (!cur) throw new Error('check not found');
    const remaining = cur.amount - cur.collected;
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('invalid amount');
    if (amount > remaining) throw new Error('amount exceeds remaining balance');
    const when = date || new Date().toISOString().slice(0, 10);
    const collected = cur.collected + amount;
    const to = collected >= cur.amount ? 'cashed' : 'partial';
    this.save('checks', { ...cur, collected, status: to, status_date: when, new_due_date: null, bounce_reason: null });
    this.save('check_events', { check_id: id, at: when, from_status: cur.status, to_status: to,
      note: [`تحصيل ${(amount / 100).toFixed(2)}`, note].filter(Boolean).join(' - '), user_name: user || null });
    this.save('transactions', { property_id: cur.property_id, contract_id: cur.contract_id, check_id: id, kind: 'income',
      category: 'إيجار', amount, date: when, description: `شيك رقم ${cur.check_no}${to === 'partial' ? ' (تحصيل جزئي)' : ''}` });
    return id;
  }
  // cashed = collect the whole remainder; bounced/postponed apply to the uncollected remainder only.
  // Money already collected stays recorded as income.
  setCheckStatus(id, to, { date, newDueDate, reason, note, user } = {}) {
    if (!STATUSES.includes(to) || to === 'partial') throw new Error('bad status');
    const cur = this.db.prepare('SELECT * FROM checks WHERE id=? AND deleted=0').get(id);
    if (!cur) throw new Error('check not found');
    if (to === 'cashed') return this.collectCheck(id, cur.amount - cur.collected, { date, note, user });
    if (to === 'postponed' && !newDueDate) throw new Error('new due date required');
    if (cur.collected >= cur.amount) throw new Error('check already fully collected');
    const when = date || new Date().toISOString().slice(0, 10);
    const upd = { ...cur, status: to, status_date: when, new_due_date: to === 'postponed' ? newDueDate : null,
      bounce_reason: to === 'bounced' ? (reason || '') : null };
    if (to === 'postponed') upd.due_date = newDueDate;
    this.save('checks', upd);
    this.save('check_events', { check_id: id, at: when, from_status: cur.status, to_status: to, note: note || reason || null, user_name: user || null });
    return id;
  }
  checkHistory(id) { return this.db.prepare('SELECT * FROM check_events WHERE check_id=? AND deleted=0 ORDER BY updated_at').all(id); }

  summary(today) {
    const d = new Date(today); const plus = n => { const x = new Date(d); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
    const one = (sql, ...p) => this.db.prepare(sql).get(...p);
    const open = `FROM checks WHERE deleted=0 AND status IN ('under_collection','partial')`;
    const agg = 'COUNT(*) n, COALESCE(SUM(amount-collected),0) s';
    return {
      under_collection: one(`SELECT ${agg} ${open}`),
      overdue: one(`SELECT ${agg} ${open} AND due_date<?`, today),
      due_7: one(`SELECT ${agg} ${open} AND due_date>=? AND due_date<=?`, today, plus(7)),
      bounced: one(`SELECT ${agg} FROM checks WHERE deleted=0 AND status='bounced'`),
    };
  }
  // VAT statement (كشف حساب الضريبة), shaped like the FTA return boxes: standard-rated supplies (5%) with output VAT, and exempt supplies (residential rent) shown separately.
  // Basis = scheduled rent installments by due date (a planning estimate; the legal tax point is still an open question). Contracts with no usage type, or commercial with no
  // "includes VAT" answer, are listed as unclassified and left out of the totals. Actual invoices issued in the period (when invoicing is enabled) are reported next to the estimate.
  vatStatement(from, to) {
    const rows = this.db.prepare(`SELECT i.id, i.seq, i.due_date, i.amount, c.id contract_id, c.contract_no, c.usage_type, c.vat_mode, p.name property_name, t.name tenant_name
      FROM installments i JOIN contracts c ON c.id=i.contract_id AND c.deleted=0 JOIN properties p ON p.id=c.property_id JOIN tenants t ON t.id=c.tenant_id
      WHERE i.deleted=0 ORDER BY i.due_date`).all().filter(x => (!from || x.due_date >= from) && (!to || x.due_date <= to));
    const std = [], exempt = [], unclassified = [];
    for (const x of rows) {
      const base = { due_date: x.due_date, contract_no: x.contract_no, property: x.property_name, tenant: x.tenant_name, seq: x.seq };
      x.paid = Math.min(x.amount, this.db.prepare("SELECT COALESCE(SUM(amount),0) n FROM transactions WHERE deleted=0 AND kind='income' AND installment_id=?").get(x.id).n);
      if (x.usage_type === 'residential') exempt.push({ ...base, amount: x.amount });
      else if (x.usage_type === 'commercial' && x.vat_mode) { const v = Store.vat(x.amount, x.vat_mode); std.push({ ...base, ...v, vat_collected: Math.round(v.vat * x.paid / x.amount) }); }
      else unclassified.push({ ...base, amount: x.amount, reason: !x.usage_type ? 'نوع الاستخدام غير محدد' : 'لم يُحدَّد هل الإيجار شامل الضريبة' });
    }
    const sum = (a, k) => a.reduce((n, r) => n + r[k], 0);
    const per = {}; const slot = d => per[d.slice(0, 7)] ||= { month: d.slice(0, 7), standard_net: 0, output_vat: 0, vat_collected: 0, exempt_amount: 0, unclassified_amount: 0 };
    std.forEach(r => { const q = slot(r.due_date); q.standard_net += r.net; q.output_vat += r.vat; q.vat_collected += r.vat_collected; }); exempt.forEach(r => { slot(r.due_date).exempt_amount += r.amount; }); unclassified.forEach(r => { slot(r.due_date).unclassified_amount += r.amount; });
    const periods = Object.values(per).sort((a, b) => a.month.localeCompare(b.month));
    // The "paid" side: VAT remitted to the FTA (bank debits booked with the VAT-payment button) and input VAT recorded on expenses (transactions.vat_amount, optional).
    const tx = this.db.prepare("SELECT category, kind, amount, vat_amount, date FROM transactions WHERE deleted=0 AND kind='expense'").all().filter(x => (!from || x.date >= from) && (!to || x.date <= to));
    const paid = { fta: tx.filter(x => x.category === VAT_PAYMENT).reduce((n, x) => n + x.amount, 0), input: tx.filter(x => x.category !== VAT_PAYMENT).reduce((n, x) => n + x.vat_amount, 0) };
    const inv = this.db.prepare("SELECT kind, net_amount, vat_amount FROM invoices WHERE deleted=0 AND issue_date>=? AND issue_date<=?").all(from || '0000-01-01', to || '9999-12-31');
    const sg = r => r.kind === 'credit_note' ? -1 : 1;
    return { from: from || null, to: to || null, standard: std, exempt, unclassified, periods,
      totals: { standard_net: sum(std, 'net'), output_vat: sum(std, 'vat'), vat_collected: sum(std, 'vat_collected'), vat_outstanding: sum(std, 'vat') - sum(std, 'vat_collected'), vat_paid_fta: paid.fta, input_vat: paid.input, net_vat_due: sum(std, 'vat_collected') - paid.input - paid.fta, standard_total: sum(std, 'total'), exempt_amount: sum(exempt, 'amount'), unclassified_amount: sum(unclassified, 'amount') },
      issued_invoices: { count: inv.length, net: inv.reduce((n, r) => n + sg(r) * r.net_amount, 0), vat: inv.reduce((n, r) => n + sg(r) * r.vat_amount, 0) } };
  }
  // Reminders: contracts nearing expiry (not already followed by a later contract on the same unit) and checks due soon or overdue.
  reminders(today, renewDays = 90, checkDays = 7) {
    const d = new Date(today + 'T00:00:00Z'); const days = x => Math.round((new Date(x + 'T00:00:00Z') - d) / 864e5);
    const contracts = this.db.prepare(`SELECT c.id, c.contract_no, c.end_date, p.name property_name, t.name tenant_name FROM contracts c JOIN properties p ON p.id=c.property_id JOIN tenants t ON t.id=c.tenant_id
      WHERE c.deleted=0 AND NOT EXISTS (SELECT 1 FROM contracts n WHERE n.deleted=0 AND n.property_id=c.property_id AND n.id<>c.id AND n.start_date>c.start_date) ORDER BY c.end_date`).all()
      .map(c => ({ ...c, days: days(c.end_date) })).filter(c => c.days <= renewDays && c.days >= -30);
    const checks = this.db.prepare(`SELECT k.id, k.check_no, k.due_date, k.amount-k.collected remaining, t.name tenant_name, p.name property_name FROM checks k LEFT JOIN tenants t ON t.id=k.tenant_id LEFT JOIN properties p ON p.id=k.property_id
      WHERE k.deleted=0 AND k.status IN ('under_collection','partial') ORDER BY k.due_date`).all().map(k => ({ ...k, days: days(k.due_date) })).filter(k => k.days <= checkDays);
    return { contracts, checks };
  }
  // Daily email digest. Each item is mailed once per threshold (renewals: 90/60/30/14/7 days and after expiry; checks: 7 days before, on the day, and each time it is overdue first seen).
  pendingReminders(today) {
    const r = this.reminders(today); const thr = [7, 14, 30, 60, 90]; const out = { contracts: [], checks: [], keys: [] };
    const fresh = k => !this._meta('rem:' + k);
    for (const c of r.contracts) { const t = c.days < 0 ? -1 : thr.find(x => c.days <= x); const k = `c:${c.id}:${c.end_date}:${t}`; if (fresh(k)) { out.contracts.push(c); out.keys.push(k); } }
    for (const c of r.checks) { const t = c.days < 0 ? 'late' : c.days === 0 ? 'today' : 'soon'; const k = `k:${c.id}:${c.due_date}:${t}`; if (fresh(k)) { out.checks.push(c); out.keys.push(k); } }
    return out;
  }
  markReminded(keys) { keys.forEach(k => this._setMeta('rem:' + k, new Date().toISOString())); }
  // One-page client file: statement + every payment (with deposit-receipt counts) + all documents attached anywhere for this tenant.
  tenantProfile(id) {
    const st = this.statement('tenant', id);
    const a = (sql, ...p) => this.db.prepare(sql).all(...p);
    const txIds = st.ledger.filter(x => x.kind === 'income').map(x => x.id);
    const lines = txIds.length ? a(`SELECT id, matched_tx_id FROM bank_lines WHERE deleted=0 AND matched_tx_id IN (${txIds.map(() => '?').join(',')})`, ...txIds) : [];
    const targets = [['tenant', id, 'ملف المستأجر'], ...st.contracts.map(c => ['contract', c.id, `عقد ${c.contract_no || ''}`]), ...st.checks.map(c => ['check', c.id, `شيك ${c.check_no}`]),
      ...txIds.map(t => ['transaction', t, 'إيصال دفعة']), ...lines.map(l => ['bank_line', l.id, 'إيصال إيداع بنكي'])];
    const documents = []; const perTx = {};
    for (const [entity, eid, label] of targets) for (const f of this.listAttachments(entity, eid)) {
      documents.push({ ...f, entity, entity_id: eid, label });
      if (entity === 'transaction') perTx[eid] = (perTx[eid] || 0) + 1;
      if (entity === 'bank_line') { const tx = lines.find(l => l.id === eid).matched_tx_id; perTx[tx] = (perTx[tx] || 0) + 1; }
    }
    const payments = st.ledger.filter(x => x.kind === 'income').map(x => ({ ...x, receipts: perTx[x.id] || 0 }));
    return { ...st, payments, documents };
  }
  // ---- attachments (files live on disk, metadata in the table) ----
  addAttachment(entity, entityId, { filename, mime, size, user }) {
    if (!['check', 'contract', 'bank_line', 'tenant', 'transaction'].includes(entity)) throw new Error('bad entity');
    return this.save('attachments', { entity, entity_id: entityId, filename, mime, size, uploaded_by: user || null });
  }
  listAttachments(entity, entityId) {
    return this.db.prepare('SELECT id, filename, mime, size, updated_at FROM attachments WHERE entity=? AND entity_id=? AND deleted=0 ORDER BY updated_at').all(entity, entityId);
  }
  getAttachment(id) { return this.db.prepare('SELECT * FROM attachments WHERE id=? AND deleted=0').get(id); }
  // Account statement for one property (apartment) or one tenant.
  statement(kind, id) {
    const col = { property: 'property_id', tenant: 'tenant_id' }[kind]; if (!col) throw new Error('bad kind');
    const a = (sql, ...p) => this.db.prepare(sql).all(...p);
    const entity = kind === 'property' ? a('SELECT * FROM properties WHERE id=? AND deleted=0', id)[0] : a('SELECT * FROM tenants WHERE id=? AND deleted=0', id)[0];
    if (!entity) throw new Error('not found');
    const contracts = a(`SELECT c.*, t.name tenant_name, p.name property_name FROM contracts c JOIN tenants t ON t.id=c.tenant_id JOIN properties p ON p.id=c.property_id
      WHERE c.deleted=0 AND c.${col}=? ORDER BY c.start_date`, id);
    const checks = a(`SELECT c.*, t.name tenant_name, p.name property_name FROM checks c LEFT JOIN tenants t ON t.id=c.tenant_id LEFT JOIN properties p ON p.id=c.property_id
      WHERE c.deleted=0 AND c.${col}=? ORDER BY c.due_date`, id);
    // tenants have no expenses; property transactions are linked by property_id, tenant ones through their checks
    let txs = kind === 'property'
      ? a('SELECT * FROM transactions WHERE deleted=0 AND property_id=? ORDER BY date, updated_at', id)
      : a('SELECT x.* FROM transactions x WHERE x.deleted=0 AND (x.check_id IN (SELECT id FROM checks WHERE tenant_id=?) OR x.contract_id IN (SELECT id FROM contracts WHERE tenant_id=?) OR x.tenant_id=?) ORDER BY x.date, x.updated_at', id, id, id);
    const deposits = txs.filter(x => DEP.includes(x.kind)); txs = txs.filter(x => !DEP.includes(x.kind));
    let run = 0; const ledger = txs.map(x => ({ ...x, balance: run += x.kind === 'income' ? x.amount : -x.amount }));
    const sum = (arr, f) => arr.reduce((n, x) => n + f(x), 0);
    const open = checks.filter(c => ['under_collection', 'partial', 'postponed'].includes(c.status));
    const today = new Date().toISOString().slice(0, 10);
    const totals = {
      contract_value: sum(contracts, c => c.annual_rent),
      checks_total: sum(checks, c => c.amount),
      collected: sum(txs.filter(x => x.kind === 'income'), x => x.amount),
      outstanding: sum(open, c => c.amount - c.collected),
      overdue: sum(open.filter(c => c.due_date < today), c => c.amount - c.collected),
      bounced: sum(checks.filter(c => c.status === 'bounced'), c => c.amount - c.collected),
      expenses: sum(txs.filter(x => x.kind === 'expense'), x => x.amount),
    };
    totals.not_yet_covered_by_checks = Math.max(0, totals.contract_value - totals.checks_total);
    totals.net = sum(txs, x => x.kind === 'income' ? x.amount : -x.amount);
    const plan = this.paymentPlan(col, id, today);
    totals.plan_total = sum(plan, i => i.amount); totals.plan_paid = sum(plan, i => Math.min(i.paid, i.amount)); totals.plan_remaining = sum(plan, i => i.remaining);
    totals.deposit_balance = deposits.reduce((n, x) => n + (x.kind === 'deposit_in' ? x.amount : -x.amount), 0);
    return { kind, entity, contracts, checks, ledger, plan, totals, deposits };
  }
  // ---- contracts and tenant payment plans ----
  saveContract(rec) {
    const id = this.save('contracts', rec);
    const has = this.db.prepare('SELECT COUNT(*) n FROM installments WHERE contract_id=? AND deleted=0').get(id).n;
    if (!has) this.generateInstallments(id);
    return id;
  }
  generateInstallments(contractId) {
    const c = this.db.prepare('SELECT * FROM contracts WHERE id=?').get(contractId); if (!c) throw new Error('contract not found');
    const n = Math.max(1, c.payments_count | 0);
    const sd = new Date(c.start_date + 'T00:00:00Z'), ed = new Date(c.end_date + 'T00:00:00Z');
    const months = Math.max(1, (ed.getUTCFullYear() - sd.getUTCFullYear()) * 12 + ed.getUTCMonth() - sd.getUTCMonth());
    const step = Math.max(1, Math.round(months / n)); const base = Math.floor(c.annual_rent / n);
    for (let i = 0; i < n; i++) {
      const d = new Date(Date.UTC(sd.getUTCFullYear(), sd.getUTCMonth() + i * step, 1));
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(sd.getUTCDate(), last));
      this.save('installments', { contract_id: contractId, seq: i + 1, due_date: d.toISOString().slice(0, 10), amount: i === n - 1 ? c.annual_rent - base * (n - 1) : base });
    }
  }
  // attach unlinked checks of a contract to the first installment that still has room
  autoLinkChecks(contractId) {
    const inst = this.db.prepare('SELECT * FROM installments WHERE contract_id=? AND deleted=0 ORDER BY seq').all(contractId);
    const checks = this.db.prepare('SELECT * FROM checks WHERE contract_id=? AND deleted=0 ORDER BY due_date, check_no').all(contractId);
    const load = {}; checks.filter(c => c.installment_id).forEach(c => load[c.installment_id] = (load[c.installment_id] || 0) + c.amount);
    for (const c of checks.filter(c => !c.installment_id)) {
      const t = inst.find(i => (load[i.id] || 0) < i.amount); if (!t) break;
      load[t.id] = (load[t.id] || 0) + c.amount; this.save('checks', { ...c, installment_id: t.id });
    }
  }
  // Contract lifecycle: draft -> pending_owner -> approved -> registered.
  // The owner may send it back to draft (with a reason). Checks are NOT gated by this state.
  contractTransition(id, to, { note, user, ownerName, registrationNo, date } = {}) {
    const c = this.db.prepare('SELECT * FROM contracts WHERE id=? AND deleted=0').get(id); if (!c) throw new Error('contract not found');
    const allowed = { draft: ['pending_owner'], pending_owner: ['approved', 'draft'], approved: ['registered'], registered: [] };
    if (!(allowed[c.workflow_status] || []).includes(to)) throw new Error(`cannot move contract from ${c.workflow_status} to ${to}`);
    const when = date || new Date().toISOString().slice(0, 10); const upd = { ...c, workflow_status: to };
    if (c.workflow_status === 'pending_owner') {
      if (to === 'draft' && !note) throw new Error('rejection reason required');
      if (to === 'approved' && !(ownerName || c.owner_name)) throw new Error('owner name required');
      upd.owner_decision_at = when; upd.owner_decision_note = note || null; if (ownerName) upd.owner_name = ownerName;
    }
    if (to === 'registered') { if (!registrationNo) throw new Error('registration number required'); upd.registration_no = registrationNo; upd.registered_at = when; }
    this.save('contracts', upd);
    this.save('contract_events', { contract_id: id, at: when, from_state: c.workflow_status, to_state: to, note: note || registrationNo || null, user_name: user || null });
    return id;
  }
  contractHistory(id) { return this.db.prepare('SELECT * FROM contract_events WHERE contract_id=? AND deleted=0 ORDER BY updated_at').all(id); }
  listContracts() {
    return this.db.prepare(`SELECT c.*, t.name tenant_name, t.payment_method tenant_method, p.name property_name FROM contracts c
      JOIN tenants t ON t.id=c.tenant_id JOIN properties p ON p.id=c.property_id WHERE c.deleted=0 ORDER BY c.start_date DESC`).all();
  }
  // ---- VAT tax invoices (UAE: Executive Regulation art. 59). Residential rent is exempt, commercial rent is 5%. ----
  getSettings() { const g = k => this._meta(k) || ''; return { supplier_name: g('supplier_name'), supplier_address: g('supplier_address'), supplier_trn: g('supplier_trn'), invoicing: this.invoicingMode }; }
  setSettings(o) {
    const trn = String(o.supplier_trn || '').replace(/\s/g, '');
    if (trn && !/^\d{15}$/.test(trn)) throw new Error('TRN must be 15 digits');
    this._setMeta('supplier_name', String(o.supplier_name || '').trim()); this._setMeta('supplier_address', String(o.supplier_address || '').trim()); this._setMeta('supplier_trn', trn);
  }
  setContractBilling(id, { usage_type, vat_mode }) {
    const c = this.db.prepare('SELECT * FROM contracts WHERE id=? AND deleted=0').get(id); if (!c) throw new Error('contract not found');
    if (this.db.prepare('SELECT COUNT(*) n FROM invoices WHERE contract_id=? AND deleted=0').get(id).n) throw new Error('billing terms are locked once an invoice was issued');
    if (usage_type && !['residential', 'commercial'].includes(usage_type)) throw new Error('bad usage type');
    if (vat_mode && !['exclusive', 'inclusive'].includes(vat_mode)) throw new Error('bad vat mode');
    this.save('contracts', { ...c, usage_type: usage_type || null, vat_mode: usage_type === 'commercial' ? (vat_mode || null) : null });
  }
  setTenantDetails(id, { address, trn }) {
    const t = this.db.prepare('SELECT * FROM tenants WHERE id=? AND deleted=0').get(id); if (!t) throw new Error('tenant not found');
    const n = String(trn || '').replace(/\s/g, ''); if (n && !/^\d{15}$/.test(n)) throw new Error('TRN must be 15 digits');
    this.save('tenants', { ...t, address: String(address || '').trim() || null, trn: n || null });
  }
  static vat(amount, mode, rate = 5) {
    if (mode === 'inclusive') { const net = Math.round(amount * 100 / (100 + rate)); return { net, vat: amount - net, total: amount }; }
    const vat = Math.round(amount * rate / 100); return { net: amount, vat, total: amount + vat };
  }
  _nextNumber(prefix, date) {
    const key = `seq_${prefix}_${date.slice(0, 4)}`; const n = (parseInt(this._meta(key) || '0', 10)) + 1; this._setMeta(key, String(n));
    return `${prefix}-${date.slice(0, 4)}-${String(n).padStart(6, '0')}`;
  }
  issueInvoice(installmentId, { issueDate, supplyDate, user, lateReason } = {}) {
    if (this.invoicingMode === 'locked') throw new Error('إصدار الفواتير الضريبية مقفول لحين تأكيد بيانات المورّد والمتطلبات الضريبية من أحمد');
    const i = this.db.prepare('SELECT * FROM installments WHERE id=? AND deleted=0').get(installmentId); if (!i) throw new Error('installment not found');
    const c = this.db.prepare('SELECT * FROM contracts WHERE id=?').get(i.contract_id);
    const t = this.db.prepare('SELECT * FROM tenants WHERE id=?').get(c.tenant_id), p = this.db.prepare('SELECT * FROM properties WHERE id=?').get(c.property_id);
    if (!c.usage_type) throw new Error('set the contract usage (residential/commercial) first');
    if (c.usage_type === 'residential') throw new Error('residential rent is exempt from VAT: no tax invoice is issued');
    if (!c.vat_mode) throw new Error('set whether the contract rent includes VAT first');
    const st = this.getSettings();
    if (!st.supplier_name || !st.supplier_address || !/^\d{15}$/.test(st.supplier_trn)) throw new Error('supplier name, address and 15-digit TRN are required');
    if (this.db.prepare("SELECT COUNT(*) n FROM invoices WHERE installment_id=? AND kind='invoice' AND status='issued' AND deleted=0").get(installmentId).n) throw new Error('an active invoice already exists for this installment');
    const live = this.invoicingMode === 'live';
    if (live && (!issueDate || !supplyDate)) throw new Error('issue date and date of supply must be entered explicitly');   // no inferred tax dates on real invoices
    const issue = issueDate || new Date().toISOString().slice(0, 10), supply = supplyDate || i.due_date;
    if (live && (new Date(issue) - new Date(supply)) / 864e5 > 14 && !lateReason) throw new Error('issue date is more than 14 days after the date of supply; confirm with a reason');
    const { net, vat, total } = Store.vat(i.amount, c.vat_mode);
    const n = this.db.prepare('SELECT COUNT(*) n FROM installments WHERE contract_id=? AND deleted=0').get(c.id).n;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const id = this.save('invoices', { kind: 'invoice', number: this._nextNumber('INV', issue), contract_id: c.id, installment_id: i.id, issue_date: issue, supply_date: supply, due_date: i.due_date,
        description: `إيجار ${p.name} - عقد ${c.contract_no || ''} - الدفعة ${i.seq} من ${n} (Rent installment ${i.seq}/${n})`, net_amount: net, vat_rate: 5, vat_amount: vat, total,
        supplier_name: st.supplier_name, supplier_address: st.supplier_address, supplier_trn: st.supplier_trn,
        recipient_name: t.name, recipient_address: t.address, recipient_trn: t.trn, issued_by: user || null, reason: lateReason || null, is_demo: live ? 0 : 1 });
      this.db.exec('COMMIT'); return id;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  cancelInvoice(id, { reason, date, user } = {}) {
    const inv = this.db.prepare("SELECT * FROM invoices WHERE id=? AND kind='invoice' AND deleted=0").get(id);
    if (!inv) throw new Error('invoice not found'); if (inv.status !== 'issued') throw new Error('invoice already cancelled'); if (!reason) throw new Error('reason required');
    const d = date || new Date().toISOString().slice(0, 10);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const cn = this.save('invoices', { ...inv, id: undefined, kind: 'credit_note', number: this._nextNumber('CN', d), credit_for: inv.id, issue_date: d, supply_date: inv.supply_date, status: 'issued', reason, issued_by: user || null, installment_id: null });
      this.save('invoices', { ...inv, status: 'cancelled' });
      this.db.exec('COMMIT'); return cn;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  listInvoices(contractId) { return this.db.prepare('SELECT * FROM invoices WHERE contract_id=? AND deleted=0 ORDER BY number').all(contractId); }
  getInvoice(id) { return this.db.prepare('SELECT * FROM invoices WHERE id=? AND deleted=0').get(id); }
  contractInstallments(contractId) {
    return this.db.prepare(`SELECT i.*, (SELECT id FROM invoices v WHERE v.installment_id=i.id AND v.kind='invoice' AND v.status='issued' AND v.deleted=0) invoice_id,
      (SELECT number FROM invoices v WHERE v.installment_id=i.id AND v.kind='invoice' AND v.status='issued' AND v.deleted=0) invoice_number
      FROM installments i WHERE i.contract_id=? AND i.deleted=0 ORDER BY seq`).all(contractId);
  }
  setTenantPaymentMethod(tenantId, method) {
    if (!['checks', 'monthly'].includes(method)) throw new Error('bad payment method');
    const t = this.db.prepare('SELECT * FROM tenants WHERE id=? AND deleted=0').get(tenantId); if (!t) throw new Error('tenant not found');
    this.save('tenants', { ...t, payment_method: method });
  }
  // Direct (non-check) payment against an installment, e.g. a monthly bank transfer or cash.
  recordPayment(installmentId, amount, { date, method, note } = {}) {
    const i = this.db.prepare('SELECT i.*, c.property_id, c.tenant_id FROM installments i JOIN contracts c ON c.id=i.contract_id WHERE i.id=? AND i.deleted=0').get(installmentId);
    if (!i) throw new Error('installment not found');
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('invalid amount');
    const paid = this._paid(installmentId);
    if (amount > i.amount - paid) throw new Error('amount exceeds remaining balance');
    return this.save('transactions', { property_id: i.property_id, contract_id: i.contract_id, installment_id: installmentId, kind: 'income', category: 'إيجار',
      amount, date: date || new Date().toISOString().slice(0, 10), description: ['دفعة إيجار', method, note].filter(Boolean).join(' - ') });
  }
  _paid(installmentId) {
    return this.db.prepare(`SELECT COALESCE((SELECT SUM(collected) FROM checks WHERE installment_id=? AND deleted=0),0)
      + COALESCE((SELECT SUM(amount) FROM transactions WHERE installment_id=? AND kind='income' AND deleted=0),0) n`).get(installmentId, installmentId).n;
  }
  paymentPlan(col, id, today) {
    const rows = this.db.prepare(`SELECT i.*, ct.contract_no, p.name property_name, t.name tenant_name,
        COALESCE((SELECT SUM(k.collected) FROM checks k WHERE k.installment_id=i.id AND k.deleted=0),0)
        + COALESCE((SELECT SUM(x.amount) FROM transactions x WHERE x.installment_id=i.id AND x.kind='income' AND x.deleted=0),0) paid,
        (SELECT COUNT(*) FROM checks k WHERE k.installment_id=i.id AND k.deleted=0) checks_count
      FROM installments i JOIN contracts ct ON ct.id=i.contract_id JOIN properties p ON p.id=ct.property_id JOIN tenants t ON t.id=ct.tenant_id
      WHERE i.deleted=0 AND ct.deleted=0 AND ct.${col}=? ORDER BY ct.start_date, i.seq`).all(id);
    return rows.map(r => {
      const remaining = Math.max(0, r.amount - r.paid);
      const status = remaining === 0 ? 'paid' : r.paid > 0 ? (r.due_date < today ? 'partial_overdue' : 'partial') : (r.due_date < today ? 'overdue' : 'upcoming');
      return { ...r, remaining, status };
    });
  }

  // ---- monthly bank reconciliation ----
  importBankLines(rows) {
    // re-importing the same statement must not duplicate: skip lines already stored (same date/amount/description), counting repeats
    const have = {}; for (const l of this.db.prepare('SELECT date, amount, description FROM bank_lines WHERE deleted=0').all()) { const k = `${l.date}|${l.amount}|${l.description}`; have[k] = (have[k] || 0) + 1; }
    const seen = {}; let n = 0, skipped = 0;
    for (const r of rows) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date) || !Number.isInteger(r.amount) || r.amount === 0) throw new Error(`invalid bank line: ${r.date}`);
      const k = `${r.date}|${r.amount}|${r.description || ''}`; seen[k] = (seen[k] || 0) + 1;
      if (seen[k] <= (have[k] || 0)) { skipped++; continue; }
      this.save('bank_lines', { month: r.date.slice(0, 7), date: r.date, description: r.description || '', reference: r.reference || '', amount: r.amount }); n++;
    }
    const matched = this.autoMatchBank();
    return { imported: n, skipped, matched };
  }
  // Unmatched credit with no cheque number: suggest installments of MONTHLY payers with that remaining amount, due within 15 days of the deposit.
  suggestInstallments(line) {
    if (line.amount <= 0 || /CHQ/i.test(line.description + line.reference)) return [];
    const days = (a, b) => Math.abs((new Date(a) - new Date(b)) / 864e5);
    return this.db.prepare(`SELECT i.id installment_id, i.seq, i.due_date, i.amount, t.name tenant_name, p.name property_name, ct.contract_no,
        i.amount - (COALESCE((SELECT SUM(k.collected) FROM checks k WHERE k.installment_id=i.id AND k.deleted=0),0)
        + COALESCE((SELECT SUM(x.amount) FROM transactions x WHERE x.installment_id=i.id AND x.kind='income' AND x.deleted=0),0)) remaining
      FROM installments i JOIN contracts ct ON ct.id=i.contract_id JOIN tenants t ON t.id=ct.tenant_id JOIN properties p ON p.id=ct.property_id
      WHERE i.deleted=0 AND ct.deleted=0 AND t.payment_method='monthly'`).all()
      .filter(r => r.remaining === line.amount && days(r.due_date, line.date) <= 15)
      .sort((a, b) => days(a.due_date, line.date) - days(b.due_date, line.date));
  }
  // Accept a suggestion: record the cash/transfer payment on the installment and clear the bank line against it.
  acceptInstallment(lineId, installmentId, user) {
    const l = this.db.prepare("SELECT * FROM bank_lines WHERE id=? AND deleted=0 AND status='unmatched'").get(lineId); if (!l) throw new Error('line not available');
    if (l.amount <= 0) throw new Error('not a credit line');
    const txId = this.recordPayment(installmentId, l.amount, { date: l.date, method: 'إيداع نقدي (بنك)', note: l.reference || null });
    this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: txId, flag: null, note: user ? `قُبل بواسطة ${user}` : l.note });
    return txId;
  }
  acceptUniqueSuggestions(month, user) {
    let n = 0;
    for (const l of this.db.prepare("SELECT * FROM bank_lines WHERE deleted=0 AND month=? AND status='unmatched' AND amount>0 ORDER BY date").all(month)) {
      const k = this.suggestChecks(l); if (k.length === 1) { this.acceptCheck(l.id, k[0].check_id, user); n++; continue; }
      const s = this.suggestInstallments(l); if (s.length === 1) { this.acceptInstallment(l.id, s[0].installment_id, user); n++; }
    }
    return n;
  }
  // Monthly payout to a property owner, seen as a debit on the bank statement. Becomes an expense in the client's books.
  recordOwnerPayout(lineId, ownerName, user) {
    const l = this.db.prepare("SELECT * FROM bank_lines WHERE id=? AND deleted=0 AND status='unmatched'").get(lineId); if (!l) throw new Error('line not available');
    if (l.amount >= 0) throw new Error('not a debit line'); if (!String(ownerName || '').trim()) throw new Error('owner name required');
    const txId = this.save('transactions', { kind: 'expense', category: 'تحويل للمالك', owner_name: ownerName.trim(), amount: -l.amount, date: l.date, description: `تحويل شهري للمالك ${ownerName.trim()}` });
    this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: txId, category: 'owner_payout', note: user ? `قُيد بواسطة ${user}` : l.note });
    return txId;
  }
  listPropertiesFull() { return this.db.prepare('SELECT id, name, kind, address, owner_name, notes, building FROM properties WHERE deleted=0 ORDER BY name').all(); }
  saveProperty(b) {
    const name = String(b.name || '').trim(); if (!name) throw new Error('name required');
    if (b.kind && !['residential_unit', 'commercial_unit', 'commercial_building'].includes(b.kind)) throw new Error('bad property type');
    const old = b.id ? this.db.prepare('SELECT * FROM properties WHERE id=?').get(b.id) || {} : {};
    return this.save('properties', { ...old, id: b.id, name, kind: b.kind || null, address: b.address ?? old.address ?? null, notes: b.notes ?? old.notes ?? null, building: b.building !== undefined ? (String(b.building || '').trim() || null) : old.building ?? null, owner_name: (b.owner_name || '').trim() || null });
  }
  // Consolidated revenue statement: ALL units in one combined ledger (client's definition of الإيرادات), with monthly totals.
  revenueStatement(from, to) {
    const rows = this.db.prepare(`SELECT x.*, p.name property_name, COALESCE(t1.name, t2.name, t3.name) tenant_name FROM transactions x LEFT JOIN properties p ON p.id=x.property_id
      LEFT JOIN checks ck ON ck.id=x.check_id LEFT JOIN tenants t1 ON t1.id=ck.tenant_id LEFT JOIN contracts c ON c.id=x.contract_id LEFT JOIN tenants t2 ON t2.id=c.tenant_id LEFT JOIN tenants t3 ON t3.id=ck.tenant_id
      WHERE x.deleted=0 AND x.kind='income' ORDER BY x.date, x.updated_at`).all().filter(x => (!from || x.date >= from) && (!to || x.date <= to));
    let run = 0; const entries = rows.map(x => ({ date: x.date, property: x.property_name || '', tenant: x.tenant_name || '', description: x.description || x.category, amount: x.amount, total: run += x.amount }));
    const months = {}; entries.forEach(e => { months[e.date.slice(0, 7)] = (months[e.date.slice(0, 7)] || 0) + e.amount; });
    return { from: from || null, to: to || null, entries, months: Object.entries(months).map(([month, amount]) => ({ month, amount })), total: run };
  }
  // Office-level monthly fees paid from the bank account, not linked to any property or owner.
  recordOfficeExpense(lineId, category, user) {
    const cat = OFFICE_FEES[category]; if (!cat) throw new Error('unknown fee category');
    const l = this.db.prepare("SELECT * FROM bank_lines WHERE id=? AND deleted=0 AND status='unmatched'").get(lineId); if (!l) throw new Error('line not available');
    if (l.amount >= 0) throw new Error('not a debit line');
    const txId = this.save('transactions', { kind: 'expense', category: cat, amount: -l.amount, date: l.date, description: `${cat} (شهري)` });
    this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: txId, category: 'office_fee', note: user ? `قُيد بواسطة ${user}` : l.note });
    return txId;
  }
  recordVatPayment(lineId, user) {
    const l = this.db.prepare("SELECT * FROM bank_lines WHERE id=? AND deleted=0 AND status='unmatched'").get(lineId); if (!l) throw new Error('line not available');
    if (l.amount >= 0) throw new Error('not a debit line');
    const txId = this.save('transactions', { kind: 'expense', category: VAT_PAYMENT, amount: -l.amount, date: l.date, description: 'سداد ضريبة للهيئة الاتحادية للضرائب' });
    this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: txId, category: 'vat_payment', note: user ? `قُيد بواسطة ${user}` : l.note });
    return txId;
  }
  officeExpenses(from, to) {
    const rows = this.db.prepare(`SELECT substr(date,1,7) month, category, SUM(amount) amount FROM transactions WHERE deleted=0 AND kind='expense' AND property_id IS NULL AND category IN (${Object.values(OFFICE_FEES).map(() => '?').join(',')}) GROUP BY 1,2 ORDER BY 1`).all(...Object.values(OFFICE_FEES));
    return rows.filter(r => (!from || r.month >= from.slice(0, 7)) && (!to || r.month <= to.slice(0, 7)));
  }
  // Portfolio income/expense view. Owner payouts are distributions of owner money, not operating expenses; office fees are reported separately.
  portfolioReport(from, to) {
    const rows = this.db.prepare('SELECT * FROM transactions WHERE deleted=0').all().filter(x => (!from || x.date >= from) && (!to || x.date <= to));
    const office = Object.values(OFFICE_FEES);
    const sum = f => rows.filter(f).reduce((n, x) => n + x.amount, 0);
    const r = { rent_income: sum(x => x.kind === 'income'), property_expenses: sum(x => x.kind === 'expense' && x.category !== 'تحويل للمالك' && x.category !== VAT_PAYMENT && !office.includes(x.category)),
      vat_paid: sum(x => x.kind === 'expense' && x.category === VAT_PAYMENT),
      office_fees: sum(x => x.kind === 'expense' && office.includes(x.category)), owner_payouts: sum(x => x.kind === 'expense' && x.category === 'تحويل للمالك') };
    r.net_before_payouts = r.rent_income - r.property_expenses - r.office_fees - r.vat_paid; r.cash_after_payouts = r.net_before_payouts - r.owner_payouts;
    return r;
  }
  propertyOwners(propertyId) {
    const rows = this.db.prepare('SELECT owner_name, share_pct FROM property_owners WHERE property_id=? AND deleted=0 ORDER BY owner_name').all(propertyId);
    if (rows.length) return rows;
    const p = this.db.prepare('SELECT owner_name FROM properties WHERE id=? AND deleted=0').get(propertyId);
    return p && p.owner_name ? [{ owner_name: p.owner_name, share_pct: 100 }] : [];
  }
  setPropertyOwners(propertyId, owners) {
    const clean = owners.map(o => ({ owner_name: String(o.owner_name || '').trim(), share_pct: Number(o.share_pct) }));
    if (!clean.length || clean.some(o => !o.owner_name || !(o.share_pct > 0))) throw new Error('each owner needs a name and a share above 0');
    if (Math.abs(clean.reduce((n, o) => n + o.share_pct, 0) - 100) > 0.001) throw new Error('ownership shares must add up to 100%');
    this.db.prepare('SELECT id FROM property_owners WHERE property_id=? AND deleted=0').all(propertyId).forEach(r => this.remove('property_owners', r.id));
    clean.forEach(o => this.save('property_owners', { property_id: propertyId, ...o }));
  }
  // Owner statement = ONLY what was transferred to the owner (client's rule): date, amount, running total. No rent, expenses or entitlement.
  ownerStatement(name, from, to) {
    const rows = this.db.prepare("SELECT * FROM transactions WHERE deleted=0 AND category='تحويل للمالك' AND owner_name=? ORDER BY date, updated_at").all(name)
      .filter(x => (!from || x.date >= from) && (!to || x.date <= to));
    let run = 0; const entries = rows.map(x => ({ date: x.date, description: x.description || '', amount: x.amount, total: run += x.amount }));
    return { owner: name, from: from || null, to: to || null, entries, totals: { payouts: run, count: entries.length } };
  }
  ownerNames() { return this.db.prepare("SELECT DISTINCT owner_name n FROM (SELECT name owner_name FROM partners WHERE deleted=0 UNION SELECT owner_name FROM properties WHERE deleted=0 UNION SELECT owner_name FROM transactions WHERE deleted=0 UNION SELECT owner_name FROM property_owners WHERE deleted=0) WHERE owner_name IS NOT NULL AND owner_name<>'' ORDER BY 1").all().map(r => r.n); }
  ignoreUnmatchedDebits(month) {
    const ls = this.db.prepare("SELECT * FROM bank_lines WHERE deleted=0 AND month=? AND status='unmatched' AND amount<0").all(month);
    ls.forEach(l => this.save('bank_lines', { ...l, status: 'ignored', note: 'مصروف بنكي خارج دفتر الإيجارات' })); return ls.length;
  }
  _bookTxs() {   // book transactions not yet cleared against a bank line
    return this.db.prepare(`SELECT x.*, k.check_no FROM transactions x LEFT JOIN checks k ON k.id=x.check_id
      WHERE x.deleted=0 AND x.id NOT IN (SELECT matched_tx_id FROM bank_lines WHERE deleted=0 AND matched_tx_id IS NOT NULL)`).all();
  }
  autoMatchBank() {
    const book = this._bookTxs(); const used = new Set(); let matched = 0;
    const days = (a, b) => Math.abs((new Date(a) - new Date(b)) / 864e5);
    const lines = this.db.prepare("SELECT * FROM bank_lines WHERE deleted=0 AND status='unmatched' ORDER BY date").all();
    for (const l of lines) {
      const amt = Math.abs(l.amount);
      const text = `${l.description} ${l.reference}`;
      const mine = book.filter(x => !used.has(x.id) && IN.includes(x.kind) === (l.amount > 0));
      const chq = (text.match(/CHQ\.?\s*(?:NO:?\s*)?0*(\d+)/i) || [])[1];
      const norm = v => String(v || '').replace(/\D/g, '').replace(/^0+/, '');
      const byRef = x => x.check_no && (chq ? chq === norm(x.check_no) : new RegExp(`(^|\\D)0*${norm(x.check_no)}(\\D|$)`).test(text) && norm(x.check_no));
      let hit = mine.find(x => x.amount === amt && byRef(x)) || mine.find(x => x.amount === amt && days(x.date, l.date) <= 7);
      if (hit) { used.add(hit.id); matched++; this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: hit.id, flag: null }); continue; }
      const near = mine.find(x => byRef(x));
      if (near) this.save('bank_lines', { ...l, flag: 'amount_differs', note: `الشيك ${near.check_no}: الدفتر ${(near.amount / 100).toFixed(2)} مقابل البنك ${(amt / 100).toFixed(2)}`, matched_tx_id: null });
    }
    return matched;
  }
  matchBankLine(lineId, txId) {
    const l = this.db.prepare('SELECT * FROM bank_lines WHERE id=? AND deleted=0').get(lineId); if (!l) throw new Error('line not found');
    if (txId) {
      if (!this._bookTxs().some(x => x.id === txId)) throw new Error('transaction not available');
      this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: txId });
    } else this.save('bank_lines', { ...l, status: 'unmatched', matched_tx_id: null });
  }
  ignoreBankLine(lineId, note) {
    const l = this.db.prepare('SELECT * FROM bank_lines WHERE id=? AND deleted=0').get(lineId); if (!l) throw new Error('line not found');
    this.save('bank_lines', { ...l, status: 'ignored', matched_tx_id: null, note: note || l.note });
  }
  reconciliation(month) {
    const lines = this.db.prepare(`SELECT l.*, x.description book_desc, x.amount book_amount, (SELECT COUNT(*) FROM attachments a WHERE a.entity='bank_line' AND a.entity_id=l.id AND a.deleted=0) att_count FROM bank_lines l LEFT JOIN transactions x ON x.id=l.matched_tx_id
      WHERE l.deleted=0 AND l.month=? ORDER BY l.date`).all(month);
    const book = this._bookTxs().filter(x => x.date.slice(0, 7) === month);
    const sum = (a, f) => a.reduce((n, x) => n + f(x), 0); const sgn = x => IN.includes(x.kind) ? x.amount : -x.amount;
    const active = lines.filter(l => l.status !== 'ignored');
    const bank_net = sum(active, l => l.amount);
    const matchedBook = this.db.prepare(`SELECT x.* FROM bank_lines l JOIN transactions x ON x.id=l.matched_tx_id WHERE l.deleted=0 AND l.month=? AND l.status='matched'`).all(month);
    const book_net = sum(book, sgn) + sum(matchedBook, sgn);
    const unmatchedBank = lines.filter(l => l.status === 'unmatched');
    lines.forEach(l => { if (l.status === 'unmatched') { l.suggestions = this.suggestInstallments(l); l.check_suggestions = this.suggestChecks(l); l.payout_hint = l.amount < 0 && /salary/i.test(l.description); } });
    const office = this.db.prepare(`SELECT COALESCE(SUM(x.amount),0) n FROM bank_lines l JOIN transactions x ON x.id=l.matched_tx_id WHERE l.deleted=0 AND l.month=? AND l.category='office_fee'`).get(month).n;
    const payouts = this.db.prepare(`SELECT COALESCE(SUM(x.amount),0) n FROM bank_lines l JOIN transactions x ON x.id=l.matched_tx_id WHERE l.deleted=0 AND l.month=? AND l.category='owner_payout'`).get(month).n;
    return { month, lines, book_only: book, owners: this.ownerNames(), totals: { owner_payouts: payouts, office_fees: office, bank_net, book_net, difference: bank_net - book_net,
      matched: lines.filter(l => l.status === 'matched').length, unmatched_bank: unmatchedBank.length, unmatched_bank_sum: sum(unmatchedBank, l => l.amount),
      book_only_count: book.length, book_only_sum: sum(book, sgn), flagged: lines.filter(l => l.flag).length },
      reconciled: unmatchedBank.length === 0 && book.length === 0 };
  }

  // ---- tenants register (full record) ----
  saveTenant(b) {
    const name = String(b.name || '').trim(); if (!name) throw new Error('اسم المستأجر مطلوب');
    const old = b.id ? this.db.prepare('SELECT * FROM tenants WHERE id=? AND deleted=0').get(b.id) : null; if (b.id && !old) throw new Error('المستأجر غير موجود');
    const trn = String(b.trn ?? old?.trn ?? '').replace(/\s/g, ''); if (trn && !/^\d{15}$/.test(trn)) throw new Error('الرقم الضريبي لازم يكون 15 رقماً');
    const method = b.payment_method || old?.payment_method || 'checks'; if (!['checks', 'monthly'].includes(method)) throw new Error('bad payment method');
    const t = v => (v === undefined ? undefined : String(v ?? '').trim() || null);
    const pick = k => (t(b[k]) === undefined ? old?.[k] ?? null : t(b[k]));
    return this.save('tenants', { ...(old || {}), id: b.id, name, phone: pick('phone'), national_id: pick('national_id'), address: pick('address'), notes: pick('notes'), trn: trn || null, payment_method: method });
  }
  listTenants() {
    return this.db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM contracts c WHERE c.tenant_id=t.id AND c.deleted=0) contracts,
      (SELECT COALESCE(SUM(k.amount-k.collected),0) FROM checks k WHERE k.tenant_id=t.id AND k.deleted=0 AND k.status IN ('under_collection','partial','postponed')) open_checks
      FROM tenants t WHERE t.deleted=0 ORDER BY t.name`).all();
  }
  // ---- manual income / expense entries (categories, optional link to property / contract / check, optional input VAT on expenses) ----
  saveTransaction(b) {
    if (!['income', 'expense'].includes(b.kind)) throw new Error('نوع القيد لازم يكون إيراد أو مصروف');
    const category = String(b.category || '').trim(); if (!category) throw new Error('الفئة مطلوبة');
    if (!Number.isInteger(b.amount) || b.amount <= 0) throw new Error('المبلغ غير صحيح');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw new Error('التاريخ غير صحيح');
    const vat = b.kind === 'expense' && b.vat_amount ? b.vat_amount : 0; if (!Number.isInteger(vat) || vat < 0 || vat > b.amount) throw new Error('ضريبة المدخلات غير صحيحة');
    if (category === 'تحويل للمالك' && !String(b.owner_name || '').trim()) throw new Error('اسم المالك مطلوب لقيد تحويل للمالك');
    let old = null;
    if (b.id) { old = this.db.prepare('SELECT * FROM transactions WHERE id=? AND deleted=0').get(b.id); if (!old) throw new Error('القيد غير موجود'); if (!this._manualTx(old)) throw new Error('هذا القيد ناتج عن شيك أو دفعة أو تسوية بنك: عدّله من مكانه'); }
    let property_id = b.property_id || null, contract_id = b.contract_id || null, check_id = b.check_id || null;
    if (check_id) { const k = this.db.prepare('SELECT * FROM checks WHERE id=? AND deleted=0').get(check_id); if (!k) throw new Error('الشيك غير موجود'); contract_id ||= k.contract_id; property_id ||= k.property_id; }
    if (contract_id) { const c = this.db.prepare('SELECT * FROM contracts WHERE id=? AND deleted=0').get(contract_id); if (!c) throw new Error('العقد غير موجود'); property_id ||= c.property_id; }
    return this.save('transactions', { ...(old || {}), id: b.id, kind: b.kind, category, amount: b.amount, date: b.date, description: String(b.description || '').trim() || null,
      property_id, contract_id, check_id, owner_name: category === 'تحويل للمالك' ? String(b.owner_name).trim() : null, vat_amount: vat, manual: 1 });
  }
  _manualTx(x) { return !x.installment_id && !this.db.prepare('SELECT 1 FROM bank_lines WHERE deleted=0 AND matched_tx_id=?').get(x.id) && (x.manual || !x.check_id); }
  removeTransaction(id) {
    const x = this.db.prepare('SELECT * FROM transactions WHERE id=? AND deleted=0').get(id); if (!x) throw new Error('القيد غير موجود');
    if (!this._manualTx(x)) throw new Error('هذا القيد ناتج عن شيك أو دفعة أو تسوية بنك ولا يُحذف من هنا');
    this.remove('transactions', id);
  }
  listTransactions({ kind, from, to, category, property_id } = {}) {
    const w = ['x.deleted=0'], p = [];
    if (kind) { w.push('x.kind=?'); p.push(kind); } if (from) { w.push('x.date>=?'); p.push(from); } if (to) { w.push('x.date<=?'); p.push(to); }
    if (category) { w.push('x.category=?'); p.push(category); } if (property_id) { w.push('x.property_id=?'); p.push(property_id); }
    const rows = this.db.prepare(`SELECT x.*, p.name property_name, c.contract_no, k.check_no,
        (SELECT 1 FROM bank_lines l WHERE l.deleted=0 AND l.matched_tx_id=x.id) in_bank
      FROM transactions x LEFT JOIN properties p ON p.id=x.property_id LEFT JOIN contracts c ON c.id=x.contract_id LEFT JOIN checks k ON k.id=x.check_id
      WHERE ${w.join(' AND ')} ORDER BY x.date DESC, x.updated_at DESC`).all(...p);
    rows.forEach(r => { r.editable = !!this._manualTx(r) && !DEP.includes(r.kind); });
    const sum = k => rows.filter(r => r.kind === k).reduce((n, r) => n + r.amount, 0);
    return { rows, totals: { income: sum('income'), expense: sum('expense'), input_vat: rows.reduce((n, r) => n + (r.vat_amount || 0), 0), net: sum('income') - sum('expense') } };
  }
  categories() {
    const base = { income: ['إيجار', 'تأمين', 'رسوم تأخير', 'إيراد آخر'], expense: ['صيانة', 'كهرباء ومياه', 'رسوم خدمات', 'تأمين', 'تحويل للمالك', ...Object.values(OFFICE_FEES), VAT_PAYMENT, 'مصروف آخر'] };
    for (const r of this.db.prepare('SELECT DISTINCT kind, category FROM transactions WHERE deleted=0 AND category IS NOT NULL').all()) if (base[r.kind] && !base[r.kind].includes(r.category)) base[r.kind].push(r.category);
    return base;
  }
  // ---- things the user still has to classify (never guessed) ----
  unclassified() {
    const a = s => this.db.prepare(s).all();
    return {
      contracts_usage: a(`SELECT c.id, c.contract_no, p.name property_name, t.name tenant_name FROM contracts c JOIN properties p ON p.id=c.property_id JOIN tenants t ON t.id=c.tenant_id WHERE c.deleted=0 AND c.usage_type IS NULL ORDER BY p.name`),
      contracts_vat: a(`SELECT c.id, c.contract_no, p.name property_name, t.name tenant_name FROM contracts c JOIN properties p ON p.id=c.property_id JOIN tenants t ON t.id=c.tenant_id WHERE c.deleted=0 AND c.usage_type='commercial' AND c.vat_mode IS NULL ORDER BY p.name`),
      properties_kind: a(`SELECT id, name FROM properties WHERE deleted=0 AND kind IS NULL ORDER BY name`),
      properties_owner: a(`SELECT p.id, p.name FROM properties p WHERE p.deleted=0 AND (p.owner_name IS NULL OR p.owner_name='') AND NOT EXISTS (SELECT 1 FROM property_owners o WHERE o.property_id=p.id AND o.deleted=0) ORDER BY p.name`),
    };
  }
  // ---- bank line -> open cheque (by cheque number + remaining amount). Suggestion only; the user accepts it. ----
  suggestChecks(line) {
    if (line.amount <= 0) return [];
    const text = `${line.description} ${line.reference}`; const chq = (text.match(/CHQ\.?\s*(?:NO:?\s*)?0*(\d+)/i) || [])[1];
    const norm = v => String(v || '').replace(/\D/g, '').replace(/^0+/, '');
    return this.db.prepare(`SELECT k.id check_id, k.check_no, k.amount, k.collected, k.amount-k.collected remaining, k.due_date, t.name tenant_name, p.name property_name
      FROM checks k LEFT JOIN tenants t ON t.id=k.tenant_id LEFT JOIN properties p ON p.id=k.property_id WHERE k.deleted=0 AND k.status IN ('under_collection','partial','postponed','bounced')`).all()
      .filter(k => norm(k.check_no) && (chq ? chq === norm(k.check_no) : new RegExp(`(^|\\D)0*${norm(k.check_no)}(\\D|$)`).test(text)) && k.remaining === line.amount);
  }
  acceptCheck(lineId, checkId, user) {
    const l = this.db.prepare("SELECT * FROM bank_lines WHERE id=? AND deleted=0 AND status='unmatched'").get(lineId); if (!l) throw new Error('line not available');
    if (!this.suggestChecks(l).some(k => k.check_id === checkId)) throw new Error('الشيك لا يطابق هذا البند (الرقم أو المبلغ)');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.collectCheck(checkId, l.amount, { date: l.date, note: 'من كشف البنك', user });
      const tx = this.db.prepare('SELECT id FROM transactions WHERE check_id=? AND deleted=0 ORDER BY updated_at DESC LIMIT 1').get(checkId).id;
      this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: tx, flag: null, note: user ? `قُبل بواسطة ${user}` : l.note });
      this.db.exec('COMMIT'); return tx;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // ---- partners: shares of the WHOLE portfolio; monthly distribution = a fixed amount split by share ----
  listPartners() { return this.db.prepare('SELECT id, name, share_pct FROM partners WHERE deleted=0 ORDER BY share_pct DESC, name').all(); }
  setPartners(list) {
    const clean = (list || []).map(o => ({ name: String(o.name || '').trim(), share_pct: Number(o.share_pct) }));
    if (clean.some(o => !o.name || !(o.share_pct > 0))) throw new Error('كل شريك محتاج اسم ونسبة أكبر من صفر');
    if (new Set(clean.map(o => o.name)).size !== clean.length) throw new Error('اسم شريك مكرر');
    const total = clean.reduce((n, o) => n + o.share_pct, 0);
    if (clean.length && Math.abs(total - 100) > 0.1) throw new Error(`مجموع النسب ${total.toFixed(2)}% ولازم يكون 100% (مسموح فرق تقريب 0.1)`);
    this.db.exec('BEGIN IMMEDIATE');
    try { this.listPartners().forEach(r => this.remove('partners', r.id)); clean.forEach(o => this.save('partners', o)); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return { total };
  }
  // preview of a month's distribution (nothing saved)
  distributionPlan(amount) {
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('مبلغ التوزيع غير صحيح');
    const ps = this.listPartners(); if (!ps.length) throw new Error('سجّل الشركاء ونسبهم أولاً');
    return ps.map(p => ({ name: p.name, share_pct: p.share_pct, amount: Math.round(amount * p.share_pct / 100) }));
  }
  // records one owner-payout entry per partner (category «تحويل للمالك»), after the user confirmed the plan
  recordDistribution(month, amount, { date, user } = {}) {
    if (!/^\d{4}-\d{2}$/.test(month || '')) throw new Error('الشهر غير صحيح');
    if (this.db.prepare("SELECT 1 FROM transactions WHERE deleted=0 AND category='تحويل للمالك' AND dist_month=?").get(month)) throw new Error(`توزيع شهر ${month} متسجل قبل كده`);
    const plan = this.distributionPlan(amount), d = date || new Date().toISOString().slice(0, 10);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ids = plan.map(p => this.save('transactions', { kind: 'expense', category: 'تحويل للمالك', owner_name: p.name, amount: p.amount, date: d, dist_month: month, manual: 1,
        description: `توزيع شهر ${month} - ${p.name} ${p.share_pct}%` }));
      this.db.exec('COMMIT'); return { ids, plan, user };
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  // ---- tenant security deposits: a separate refundable account, never income ----
  saveDeposit(b) {
    if (!['deposit_in', 'deposit_out'].includes(b.kind)) throw new Error('نوع الحركة غير صحيح');
    if (!Number.isInteger(b.amount) || b.amount <= 0) throw new Error('المبلغ غير صحيح');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw new Error('التاريخ غير صحيح');
    let tenant_id = b.tenant_id || null, property_id = b.property_id || null;
    if (b.contract_id) { const c = this.db.prepare('SELECT * FROM contracts WHERE id=? AND deleted=0').get(b.contract_id); if (!c) throw new Error('العقد غير موجود'); tenant_id ||= c.tenant_id; property_id ||= c.property_id; }
    if (!tenant_id) throw new Error('اختار المستأجر');
    if (b.kind === 'deposit_out') { const bal = this.depositBalance(tenant_id); if (b.amount > bal) throw new Error(`المبلغ أكبر من رصيد تأمين المستأجر (${(bal / 100).toFixed(2)})`); }
    return this.save('transactions', { kind: b.kind, category: b.kind === 'deposit_in' ? 'تأمين مستلم' : (b.reason === 'deduct' ? 'تأمين مخصوم' : 'تأمين مسترد'), amount: b.amount, date: b.date,
      tenant_id, property_id, contract_id: b.contract_id || null, description: String(b.description || '').trim() || null, manual: 1 });
  }
  depositBalance(tenantId) { return this.db.prepare("SELECT COALESCE(SUM(CASE kind WHEN 'deposit_in' THEN amount ELSE -amount END),0) n FROM transactions WHERE deleted=0 AND kind IN ('deposit_in','deposit_out') AND tenant_id=?").get(tenantId).n; }
  depositsLedger(from, to) {
    const open = this.openingBalance('deposits');
    const rows = this.db.prepare(`SELECT x.*, t.name tenant_name, p.name property_name FROM transactions x LEFT JOIN tenants t ON t.id=x.tenant_id LEFT JOIN properties p ON p.id=x.property_id
      WHERE x.deleted=0 AND x.kind IN ('deposit_in','deposit_out') ORDER BY x.date, x.updated_at`).all();
    let bal = open.amount; const before = rows.filter(x => from && x.date < from); before.forEach(x => { bal += x.kind === 'deposit_in' ? x.amount : -x.amount; });
    const start = bal; const entries = rows.filter(x => (!from || x.date >= from) && (!to || x.date <= to)).map(x => ({ ...x, balance: bal += x.kind === 'deposit_in' ? x.amount : -x.amount }));
    const byTenant = this.db.prepare(`SELECT t.id, t.name, SUM(CASE x.kind WHEN 'deposit_in' THEN x.amount ELSE -x.amount END) balance FROM transactions x JOIN tenants t ON t.id=x.tenant_id
      WHERE x.deleted=0 AND x.kind IN ('deposit_in','deposit_out') GROUP BY t.id HAVING balance<>0 ORDER BY t.name`).all();
    return { opening: open, start, entries, end: bal, byTenant };
  }
  // bank credit/debit line that is a tenant deposit received / refunded (user picks the tenant; nothing automatic)
  recordBankDeposit(lineId, tenantId, user) {
    const l = this.db.prepare("SELECT * FROM bank_lines WHERE id=? AND deleted=0 AND status='unmatched'").get(lineId); if (!l) throw new Error('line not available');
    const txId = this.saveDeposit({ kind: l.amount > 0 ? 'deposit_in' : 'deposit_out', amount: Math.abs(l.amount), date: l.date, tenant_id: tenantId, description: l.description });
    this.save('bank_lines', { ...l, status: 'matched', matched_tx_id: txId, category: 'deposit', note: user ? `قُيد بواسطة ${user}` : l.note });
    return txId;
  }
  // ---- opening balances (bank, deposits, VAT) entered once by the user ----
  openingBalance(k) { const v = this._meta('opening_' + k); return v ? JSON.parse(v) : { date: null, amount: 0 }; }
  setOpeningBalance(k, { date, amount }) {
    if (!['bank', 'deposits', 'vat'].includes(k)) throw new Error('bad balance');
    if (!Number.isInteger(amount)) throw new Error('المبلغ غير صحيح'); if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('التاريخ غير صحيح');
    this._setMeta('opening_' + k, JSON.stringify({ date: date || null, amount }));
  }
  openingBalances() { return { bank: this.openingBalance('bank'), deposits: this.openingBalance('deposits'), vat: this.openingBalance('vat') }; }
  // balances at the END of a day (inclusive)
  _balancesAt(day) {
    const ob = this.openingBalances(), one = (sql, ...p) => this.db.prepare(sql).get(...p).n;
    const bank = ob.bank.amount + one('SELECT COALESCE(SUM(amount),0) n FROM bank_lines WHERE deleted=0 AND date<=? AND date>=?', day, ob.bank.date || '0000');
    const deposits = ob.deposits.amount + one("SELECT COALESCE(SUM(CASE kind WHEN 'deposit_in' THEN amount ELSE -amount END),0) n FROM transactions WHERE deleted=0 AND kind IN ('deposit_in','deposit_out') AND date<=?", day);
    const v = this.vatStatement(ob.vat.date || null, day).totals;   // VAT collected from tenants, less input VAT and payments to the FTA
    return { bank, deposits, vat: ob.vat.amount + v.vat_collected - v.input_vat - v.vat_paid_fta };
  }
  // «التقرير»: Ahmed's monthly report layout. Months as columns.
  monthlyReport(from, to) {
    const months = []; const f = (from || `${new Date().getFullYear()}-01`).slice(0, 7), t = (to || `${new Date().getFullYear()}-12`).slice(0, 7);
    for (let [y, m] = f.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= t && months.length < 60; m === 12 ? (y++, m = 1) : m++) months.push(`${y}-${String(m).padStart(2, '0')}`);
    const txs = this.db.prepare('SELECT * FROM transactions WHERE deleted=0').all().filter(x => months.includes(x.date.slice(0, 7)));
    const by = (pred) => months.map(mo => txs.filter(x => x.date.startsWith(mo) && pred(x)).reduce((n, x) => n + x.amount, 0));
    const tot = a => a.reduce((n, v) => n + v, 0), add = (a, b) => a.map((v, i) => v + b[i]);
    const income = by(x => x.kind === 'income');
    const skip = ['تحويل للمالك', VAT_PAYMENT];
    const cats = [...new Set(txs.filter(x => x.kind === 'expense' && !skip.includes(x.category)).map(x => x.category || 'أخرى'))].sort((a, b) => a.localeCompare(b, 'ar'));
    const expenses = cats.map(c => ({ label: c, values: by(x => x.kind === 'expense' && (x.category || 'أخرى') === c) }));
    const expTotal = expenses.reduce((a, e) => add(a, e.values), months.map(() => 0));
    const partners = this.listPartners(); const names = new Set(partners.map(p => p.name));
    const payoutNames = [...new Set(txs.filter(x => x.category === 'تحويل للمالك').map(x => x.owner_name || ''))];
    const dist = [...partners.map(p => ({ label: `${p.name} ${p.share_pct}%`, values: by(x => x.category === 'تحويل للمالك' && x.owner_name === p.name) })),
      ...payoutNames.filter(n => !names.has(n)).map(n => ({ label: n || 'مالك غير محدد', values: by(x => x.category === 'تحويل للمالك' && (x.owner_name || '') === n) }))];
    const distTotal = dist.reduce((a, e) => add(a, e.values), months.map(() => 0));
    const net = income.map((v, i) => v - expTotal[i] - distTotal[i]);
    const prevDay = mo => { const d = new Date(Date.UTC(+mo.slice(0, 4), +mo.slice(5) - 1, 1) - 864e5); return d.toISOString().slice(0, 10); };
    const lastDay = mo => new Date(Date.UTC(+mo.slice(0, 4), +mo.slice(5), 0)).toISOString().slice(0, 10);
    const open = months.map(mo => this._balancesAt(prevDay(mo))), close = months.map(mo => this._balancesAt(lastDay(mo)));
    const props = this.db.prepare('SELECT id, name, building, kind FROM properties WHERE deleted=0').all();
    const groups = {}; for (const p of props) (groups[p.building || 'بدون عقار رئيسي'] ||= []).push(p);
    const units = Object.keys(groups).sort((a, b) => a.localeCompare(b, 'ar')).map(g => ({ building: g, units: groups[g].sort((a, b) => a.name.localeCompare(b.name, 'ar', { numeric: true })).map(p => ({ label: p.name, kind: p.kind, values: by(x => x.kind === 'income' && x.property_id === p.id) })) }));
    const unlinked = by(x => x.kind === 'income' && !x.property_id);
    return { months, monthNames: months.map(mo => `${MONTHS[+mo.slice(5) - 1]} ${mo.slice(0, 4)}`), income, expenses, expTotal, dist, distTotal, net,
      balances: { vat: [open.map(b => b.vat), close.map(b => b.vat)], deposits: [open.map(b => b.deposits), close.map(b => b.deposits)], bank: [open.map(b => b.bank), close.map(b => b.bank)] },
      units, unlinked, totals: { income: tot(income), expenses: tot(expTotal), dist: tot(distTotal), net: tot(net) } };
  }
  // «جرد»: one row per unit, money received each month (rent; deposit shown separately), «غير مدفوع» when an installment fell due that month and nothing came in.
  collectionGrid(from, to, { commercialOnly } = {}) {
    const months = this.monthlyReport(from, to).months;
    const today = new Date().toISOString().slice(0, 10);
    const props = this.db.prepare('SELECT * FROM properties WHERE deleted=0').all().filter(p => !commercialOnly || ['commercial_unit', 'commercial_building'].includes(p.kind) ||
      this.db.prepare("SELECT 1 FROM contracts WHERE deleted=0 AND property_id=? AND usage_type='commercial'").get(p.id));
    const rows = props.map(p => {
      const c = this.db.prepare(`SELECT c.*, t.name tenant_name, t.payment_method, t.id tid FROM contracts c JOIN tenants t ON t.id=c.tenant_id WHERE c.deleted=0 AND c.property_id=? ORDER BY c.start_date DESC LIMIT 1`).get(p.id);
      const inc = this.db.prepare("SELECT date, amount FROM transactions WHERE deleted=0 AND kind='income' AND property_id=?").all(p.id);
      const due = c ? this.db.prepare('SELECT due_date FROM installments WHERE deleted=0 AND contract_id=?').all(c.id).map(i => i.due_date.slice(0, 7)) : [];
      const cells = months.map(mo => { const v = inc.filter(x => x.date.startsWith(mo)).reduce((n, x) => n + x.amount, 0); return v ? v : (due.includes(mo) && `${mo}-01` <= today ? 'غير مدفوع' : null); });
      return { building: p.building || '', unit: p.name, kind: p.kind, tenant: c?.tenant_name || '', method: c ? (c.payment_method === 'monthly' ? 'سداد شهري' : 'شيكات') : '', start: c?.start_date || '', end: c?.end_date || '',
        rent: c?.annual_rent || 0, usage: c?.usage_type || '', deposit: c ? this.depositBalance(c.tid) : 0, cells, total: cells.reduce((n, v) => n + (typeof v === 'number' ? v : 0), 0) };
    }).sort((a, b) => a.building.localeCompare(b.building, 'ar') || a.unit.localeCompare(b.unit, 'ar', { numeric: true }));
    return { months, monthNames: months.map(mo => `${MONTHS[+mo.slice(5) - 1]} ${mo.slice(0, 4)}`), rows, totals: months.map((_, i) => rows.reduce((n, r) => n + (typeof r.cells[i] === 'number' ? r.cells[i] : 0), 0)) };
  }

  lookups() {
    const a = s => this.db.prepare(s).all();
    return {
      properties: a('SELECT id,name FROM properties WHERE deleted=0 ORDER BY name'),
      tenants: a('SELECT id,name,payment_method FROM tenants WHERE deleted=0 ORDER BY name'),
      contracts: a(`SELECT c.id, c.contract_no, c.workflow_status, c.property_id, c.tenant_id, t.name tenant_name, p.name property_name
        FROM contracts c JOIN tenants t ON t.id=c.tenant_id JOIN properties p ON p.id=c.property_id
        WHERE c.deleted=0 AND c.status='active' ORDER BY p.name`),
    };
  }
}
module.exports = { Store, STATUSES };
