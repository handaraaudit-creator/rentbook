// Online-first server: one shared database, HTTP JSON API + the web UI.
// Any browser on any device can open it; a desktop wrapper (src/desktop) just loads the same URL.
const http = require('node:http'); const fs = require('node:fs'); const path = require('node:path');
const { Store } = require('./db'); const { invoiceHtml } = require('./invoice');
const PORT = process.env.PORT || 3000; const HOST = process.env.RENTBOOK_HOST || '127.0.0.1';   // loopback only unless explicitly opened later (connect mode)
const store = new Store(process.env.RENTBOOK_DB || path.join(__dirname, '../../data/rentbook.db').replace(/^(.*)$/, p => (fs.mkdirSync(path.dirname(p), { recursive: true }), p)));
const { Auth } = require('./auth'); const backup = require('./backup');
const auth = new Auth(store);
const today = () => new Date().toISOString().slice(0, 10);
if (process.argv.includes('--seed')) { if (store.invoicingMode === 'locked') store.invoicingMode = 'demo'; require('./seed')(store, today()); }   // demo DB only

const routes = {
  'POST /api/checks/list': b => store.listChecks(b[0]),
  'POST /api/checks/save': b => { const id = store.save('checks', b[0]); const c = store.db.prepare('SELECT contract_id FROM checks WHERE id=?').get(id); if (c.contract_id) store.autoLinkChecks(c.contract_id); return id; },
  'POST /api/contracts/list': () => store.listContracts(),
  'POST /api/contracts/transition': (b, u) => store.contractTransition(b[0], b[1], { ...(b[2] || {}), user: u.name }),
  'POST /api/contracts/history': b => store.contractHistory(b[0]),
  'POST /api/properties/save': b => store.saveProperty(b[0]),
  'POST /api/properties/full': () => store.listPropertiesFull(),
  'POST /api/tenants/save': b => store.saveTenant(b[0] || {}),
  'POST /api/tenants/list': (b, u) => store.listTenants().map(t => u.role === 'accountant' ? t : { ...t, open_checks: undefined }),
  'POST /api/transactions/list': b => store.listTransactions(b[0] || {}),
  'POST /api/transactions/save': b => store.saveTransaction(b[0] || {}),
  'POST /api/transactions/remove': b => store.removeTransaction(b[0]),
  'POST /api/categories': () => store.categories(),
  'POST /api/partners/list': () => store.listPartners(),
  'POST /api/partners/set': b => store.setPartners(b[0]),
  'POST /api/partners/plan': b => store.distributionPlan(b[0]),
  'POST /api/partners/distribute': (b, u) => store.recordDistribution(b[0], b[1], { ...(b[2] || {}), user: u.name }),
  'POST /api/deposits/save': b => store.saveDeposit(b[0] || {}),
  'POST /api/deposits/ledger': b => store.depositsLedger(b[0], b[1]),
  'POST /api/bank/deposit': (b, u) => store.recordBankDeposit(b[0], b[1], u.name),
  'POST /api/balances/get': () => store.openingBalances(),
  'POST /api/balances/set': b => store.setOpeningBalance(b[0], b[1] || {}),
  'POST /api/reports/monthly': b => store.monthlyReport(b[0], b[1]),
  'POST /api/reports/grid': b => store.collectionGrid(b[0], b[1], b[2] || {}),
  'POST /api/unclassified': () => store.unclassified(),
  'POST /api/settings/get': () => store.getSettings(),
  'POST /api/settings/save': b => store.setSettings(b[0]),
  'POST /api/contracts/billing': b => store.setContractBilling(b[0], b[1]),
  'POST /api/tenants/details': b => store.setTenantDetails(b[0], b[1]),
  'POST /api/invoices/installments': b => store.contractInstallments(b[0]),
  'POST /api/invoices/list': b => store.listInvoices(b[0]),
  'POST /api/invoices/issue': (b, u) => store.issueInvoice(b[0], { ...(b[1] || {}), user: u.name }),
  'POST /api/invoices/cancel': (b, u) => store.cancelInvoice(b[0], { ...(b[1] || {}), user: u.name }),
  'POST /api/tenants/method': b => store.setTenantPaymentMethod(...b),
  'POST /api/payments/record': b => store.recordPayment(...b),
  'POST /api/contracts/save': b => { const r = b[0]; if (!r.property_id || !r.tenant_id || !r.start_date || !r.end_date || !(r.annual_rent > 0)) throw new Error('missing contract fields'); return store.saveContract({ property_id: r.property_id, tenant_id: r.tenant_id, contract_no: r.contract_no || null, start_date: r.start_date, end_date: r.end_date, annual_rent: r.annual_rent, payments_count: Math.max(1, r.payments_count | 0), owner_name: r.owner_name || null, workflow_status: 'draft' }); },  // create only; state changes go through transition
  'POST /api/bank/import': b => store.importBankLines(b[0]),
  'POST /api/bank/recon': b => store.reconciliation(b[0]),
  'POST /api/bank/ignore-debits': b => store.ignoreUnmatchedDebits(b[0]),
  'POST /api/bank/accept-installment': (b, u) => store.acceptInstallment(b[0], b[1], u.name),
  'POST /api/bank/accept-check': (b, u) => store.acceptCheck(b[0], b[1], u.name),
  'POST /api/bank/accept-unique': (b, u) => store.acceptUniqueSuggestions(b[0], u.name),
  'POST /api/bank/owner-payout': (b, u) => store.recordOwnerPayout(b[0], b[1], u.name),
  'POST /api/bank/office-expense': (b, u) => store.recordOfficeExpense(b[0], b[1], u.name),
  'POST /api/revenue': b => store.revenueStatement(...b),
  'POST /api/reminders/send-now': () => runReminders(),
  'POST /api/reminders': () => store.reminders(today()),
  'POST /api/vat': b => store.vatStatement(...b),
  'POST /api/bank/vat-payment': (b, u) => store.recordVatPayment(b[0], u.name),
  'POST /api/office/expenses': b => store.officeExpenses(...b),
  'POST /api/bank/auto': () => store.autoMatchBank(),
  'POST /api/bank/match': b => store.matchBankLine(...b),
  'POST /api/bank/ignore': b => store.ignoreBankLine(...b),
  'POST /api/checks/collect': (b, u) => store.collectCheck(b[0], b[1], { ...(b[2] || {}), user: u.name }),
  'POST /api/attachments/list': b => store.listAttachments(...b),
  'POST /api/attachments/remove': b => store.remove('attachments', b[0]),
  'POST /api/checks/status': (b, u) => store.setCheckStatus(b[0], b[1], { ...(b[2] || {}), user: u.name }),
  'POST /api/checks/history': b => store.checkHistory(b[0]),
  'POST /api/checks/remove': b => store.remove('checks', b[0]),
  'POST /api/tenants/profile': b => store.tenantProfile(b[0]),
  'POST /api/owners/list': () => store.ownerNames(),
  'POST /api/owners/statement': b => store.ownerStatement(...b),
  'POST /api/owners/property': b => store.propertyOwners(b[0]),
  'POST /api/owners/set': b => store.setPropertyOwners(b[0], b[1]),
  'POST /api/properties/list': () => store.db.prepare('SELECT id, name FROM properties WHERE deleted=0 ORDER BY name').all(),
  'POST /api/statement': b => store.statement(...b),
  'POST /api/summary': () => store.summary(today()),
  'POST /api/lookups': () => store.lookups(),
  'POST /api/today': () => today(),
};
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const UI = path.join(__dirname, '../renderer');

const UPLOADS = path.join(process.env.RENTBOOK_UPLOADS || path.join(__dirname, '../../data/uploads'));
fs.mkdirSync(UPLOADS, { recursive: true });

function readBody(req, cb) { let b = ''; req.on('data', c => { b += c; if (b.length > 1e6) req.destroy(); }).on('end', () => { try { cb(b ? JSON.parse(b) : []); } catch (e) { cb(null, e); } }); }
const cookieHdr = (t, maxAge) => `rb_session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
function authRoute(req, res, u) {
  const act = u.pathname.slice('/api/auth/'.length);
  if (act === 'status') { const me = auth.fromReq(req); return json(res, 200, { needsSetup: auth.needsSetup(), user: me && { id: me.id, name: me.name, role: me.role } }); }
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  readBody(req, (b, err) => { try {
    if (err) throw new Error('bad request');
    if (act === 'setup') { auth.setup(b[0], b[1], b[2]); const r = auth.login(b[1], b[2]); res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': cookieHdr(r.token, 43200) }); return res.end(JSON.stringify(r.user)); }
    if (act === 'login') { const r = auth.login(b[0], b[1]); res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': cookieHdr(r.token, 43200) }); return res.end(JSON.stringify(r.user)); }
    if (act === 'logout') { const me = auth.fromReq(req); if (me) { auth.logout(me.token); auth.log(me.name, 'logout', ''); } res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': cookieHdr('', 0) }); return res.end('null'); }
    res.writeHead(404); res.end();
  } catch (e) { json(res, 400, { error: e.message }); } });
}
const BACKUPS = process.env.RENTBOOK_BACKUPS || path.join(path.dirname(process.env.RENTBOOK_DB || path.join(__dirname, '../../data/x')), 'backups');
fs.mkdirSync(BACKUPS, { recursive: true });
function adminRoute(req, res, u, user) {
  const act = u.pathname.slice('/api/admin/'.length);
  readBody(req, (b, err) => { try {
    if (err) throw new Error('bad request'); let out = null;
    if (act === 'users') out = auth.listUsers();
    else if (act === 'users/create') out = auth.createUser(user, b[0]);
    else if (act === 'users/reset') out = auth.resetPassword(user, b[0], b[1]);
    else if (act === 'users/remove') out = auth.removeUser(user, b[0]);
    else if (act === 'activity') out = auth.activity(b[0] || 300);
    else if (act === 'backup-now') { backup.backupNow(store, BACKUPS, UPLOADS); auth.log(user.name, 'backup.manual', ''); out = { last: store._meta('last_backup'), dir: BACKUPS }; }
    else if (act === 'backup-info') out = { last: store._meta('last_backup'), dir: BACKUPS, count: fs.readdirSync(BACKUPS).filter(n => n.startsWith('backup-')).length };
    else { res.writeHead(404); return res.end(); }
    json(res, 200, out ?? null);
  } catch (e) { json(res, 400, { error: e.message }); } });
}
// automatic daily backup: on start (if none today) and hourly check
const autoBackup = () => { try { if (backup.dueToday(store)) backup.backupNow(store, BACKUPS, UPLOADS); } catch (e) { console.error('backup failed:', e.message); } };
if (!process.env.RENTBOOK_NO_TIMERS) { autoBackup(); setInterval(autoBackup, 3600e3).unref(); }


// HTML -> PDF. Inside the desktop app this uses the app's own engine (no Chrome needed); otherwise Chrome/Edge headless.
function renderPdf(html, cb) {
  if (global.rentbookPdf) return global.rentbookPdf(html).then(b => cb(null, b), e => cb(e));
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'rep-')); const hf = path.join(tmp, 'r.html'), pf = path.join(tmp, 'r.pdf'); fs.writeFileSync(hf, html);
  const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(fs.existsSync);
  const done = (e, b) => { fs.rmSync(tmp, { recursive: true, force: true }); cb(e, b); };
  if (!chrome) return done(new Error('PDF engine not configured (set CHROME_PATH)'));
  require('node:child_process').execFile(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${pf}`, 'file://' + hf], { timeout: 30000 }, err => done(err || (!fs.existsSync(pf) && new Error('PDF failed')) || null, !err && fs.existsSync(pf) ? fs.readFileSync(pf) : null));
}
const OK_MIME = /^(image\/(jpeg|png|webp|heic)|application\/pdf)$/; const MAX = 15 * 1024 * 1024;
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (HOST === '127.0.0.1' && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }   // blocks DNS-rebinding
  const isApp = /^\/(api|files|export|invoice)(\/|$)/.test(u.pathname);   // not \b: that also caught the UI file /api.js and left the login screen blank
  if (isApp) {
    if (u.pathname.startsWith('/api/auth/')) return authRoute(req, res, u);
    const user = auth.fromReq(req); if (!user) return json(res, 401, { error: 'login required' });
    if (req.method !== 'GET' && !/^(localhost|127\.0\.0\.1)/.test(req.headers.host || '') && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(res, 403, { error: 'bad origin' });
    const key0 = u.pathname.replace(/^\/api\//, '');
    if (u.pathname.startsWith('/api/admin/')) { if (user.role !== 'accountant') return json(res, 403, { error: 'not allowed' }); return adminRoute(req, res, u, user); }
    if (u.pathname === '/export/full.xlsx') { if (user.role !== 'accountant') return json(res, 403, { error: 'not allowed' }); auth.log(user.name, 'export.full.xlsx', ''); res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="rentbook-full-export-${today()}.xlsx"` }); return res.end(backup.fullExportXlsx(store)); }
    if (u.pathname === '/export/full.json') { if (user.role !== 'accountant') return json(res, 403, { error: 'not allowed' }); auth.log(user.name, 'export.full', ''); res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': `attachment; filename="rentbook-full-export-${today()}.json"` }); return res.end(backup.fullExport(store)); }
    if (u.pathname.startsWith('/api/') && routes[`${req.method} ${u.pathname}`]) {
      if (!auth.can(user, key0)) return json(res, 403, { error: 'ليس لديك صلاحية لهذه العملية' });
      if (!auth.isRead(key0)) auth.log(user.name, key0, req.headers['x-log'] || '');
      req.user = user;
    } else if (u.pathname.startsWith('/files/')) {
      const a = store.getAttachment(path.basename(u.pathname)); if (user.role !== 'accountant' && !(a && a.entity === 'contract')) return json(res, 403, { error: 'not allowed' });
    } else if (u.pathname === '/api/upload') {
      if (user.role !== 'accountant' && u.searchParams.get('entity') !== 'contract') return json(res, 403, { error: 'not allowed' });
      auth.log(user.name, 'upload', u.searchParams.get('entity') + ' ' + (u.searchParams.get('name') || ''));
    } else { if (user.role !== 'accountant') return json(res, 403, { error: 'not allowed' }); if (u.pathname === '/api/bank/import-pdf') auth.log(user.name, 'bank/import-pdf', ''); }
  }
  if (req.method === 'POST' && u.pathname === '/api/bank/import-pdf') {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > 25 * 1024 * 1024) { json(res, 413, { error: 'file too large' }); req.destroy(); } else chunks.push(c); });
    req.on('end', async () => { try {
      const r = await require('./bankparse').parseStatementPdf(Buffer.concat(chunks));
      if (!r.checked) throw new Error('statement totals do not add up (opening + movements != closing); nothing imported');
      const out = store.importBankLines(r.lines.map(({ date, description, amount, reference }) => ({ date, description, amount, reference })));
      json(res, 200, { ...out, lines: r.lines.length, period: r.meta.period, opening: r.opening, closing: r.closing, month: r.lines[0] && r.lines[0].date.slice(0, 7) });
    } catch (e) { json(res, 400, { error: e.message }); } }); return;
  }
  if (req.method === 'POST' && u.pathname === '/api/upload') {   // raw file body; ?entity=&id=&name=
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > MAX) { json(res, 413, { error: 'file too large (max 15MB)' }); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try {
      const mime = (req.headers['content-type'] || '').split(';')[0];
      if (!OK_MIME.test(mime)) return json(res, 400, { error: 'only images or PDF allowed' });
      if (!n) return json(res, 400, { error: 'empty file' });
      const id = store.addAttachment(u.searchParams.get('entity'), u.searchParams.get('id'), { filename: (u.searchParams.get('name') || 'file').slice(0, 120), mime, size: n, user: req.user.name });
      fs.writeFileSync(path.join(UPLOADS, id), Buffer.concat(chunks)); json(res, 200, { id });
    } catch (e) { json(res, 400, { error: e.message }); } }); return;
  }
  const em = u.pathname.match(/^\/export\/(owner|statement|checks|portfolio|revenue|vat|transactions|recon|reminders|tenants|monthly|grid|deposits)\.(pdf|xlsx|xls)$/);
  if (req.method === 'GET' && em) {
    const exporter = require('./exporter'); let rep;
    try { rep = exporter.build(store, em[1], JSON.parse(u.searchParams.get('a') || '{}')); } catch (e) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(e.message); }
    const fname = encodeURIComponent(rep.title.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60));
    if (em[2] !== 'pdf') { res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename*=UTF-8''${fname}.xlsx` }); return res.end(exporter.toXlsx(rep)); }
    return renderPdf(exporter.toHtml(rep), (err, buf) => { if (err) { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(err.message); } res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `inline; filename*=UTF-8''${fname}.pdf` }); res.end(buf); });
  }
  const im = u.pathname.match(/^\/invoice\/([\w-]+?)(\.pdf)?$/);
  if (req.method === 'GET' && im) {
    const inv = store.getInvoice(im[1]); if (!inv) { res.writeHead(404); return res.end(); }
    if (inv.credit_for) inv.credit_for_number = (store.getInvoice(inv.credit_for) || {}).number;
    const html = invoiceHtml(inv);
    if (!im[2]) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(html); }
    return renderPdf(html, (err, buf) => { if (err) { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(err.message); } res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${inv.number}.pdf"` }); res.end(buf); });
  }
  if (req.method === 'GET' && u.pathname.startsWith('/files/')) {
    const a = store.getAttachment(path.basename(u.pathname)); const f = a && path.join(UPLOADS, a.id);
    if (!a || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': a.mime, 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(a.filename)}`, 'x-content-type-options': 'nosniff' });
    return fs.createReadStream(f).pipe(res);
  }
  const key = `${req.method} ${u.pathname}`;
  if (routes[key]) {
    let body = ''; req.on('data', c => body += c).on('end', async () => {
      try { const out = await routes[key](body ? JSON.parse(body) : [], req.user); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out ?? null)); }
      catch (e) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); }
    }); return;
  }
  const f = path.join(UI, u.pathname === '/' ? 'index.html' : path.normalize(u.pathname).replace(/^(\.\.[/\\])+/, ''));
  if (!f.startsWith(UI) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(PORT, HOST, () => console.log(`rentbook on http://localhost:${PORT}`));
// Daily reminder email (free: uses the client's own mailbox over SMTP; off until configured). Checked hourly, sends once per new reminder.
const mailer = require('./mailer');
const digest = p => ['تذكيرات دفتر الإيجارات', '', ...(p.contracts.length ? ['عقود تقترب من الانتهاء (للتجديد):', ...p.contracts.map(c => `- ${c.property_name} · ${c.tenant_name} · ينتهي ${c.end_date} (${c.days < 0 ? 'انتهى منذ ' + -c.days + ' يوم' : 'بعد ' + c.days + ' يوم'})`), ''] : []),
  ...(p.checks.length ? ['شيكات مستحقة أو متأخرة:', ...p.checks.map(k => `- شيك ${k.check_no || ''} · ${k.tenant_name || ''} · ${k.property_name || ''} · ${k.due_date} · المتبقي ${(k.remaining / 100).toFixed(2)} د.إ (${k.days < 0 ? 'متأخر ' + -k.days + ' يوم' : k.days === 0 ? 'اليوم' : 'بعد ' + k.days + ' يوم'})`)] : [])].join('\n');
async function runReminders() { const cfg = mailer.config(); if (!cfg) return 'not configured'; const p = store.pendingReminders(today()); if (!p.keys.length) return 'nothing new';
  await mailer.send(cfg, `تذكيرات: ${p.contracts.length} عقد، ${p.checks.length} شيك`, digest(p)); store.markReminded(p.keys); return 'sent'; }
if (!process.env.RENTBOOK_NO_TIMERS) setInterval(() => runReminders().catch(e => console.error('reminder email failed:', e.message)), 3600e3).unref();
