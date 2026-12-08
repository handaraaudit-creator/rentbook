// Login, roles and activity log. Passwords: scrypt + per-user salt. Sessions: random token in an HttpOnly cookie, kept in memory.
const crypto = require('node:crypto');
const ROLES = { accountant: 'المحاسب (كل الصلاحيات)', contracts: 'العقود فقط' };
const READ = new Set(['checks/list', 'contracts/list', 'contracts/history', 'properties/full', 'settings/get', 'invoices/installments', 'invoices/list', 'bank/recon', 'revenue', 'reminders', 'vat', 'office/expenses', 'checks/history', 'attachments/list', 'tenants/profile', 'owners/list', 'owners/statement', 'owners/property', 'properties/list', 'statement', 'summary', 'lookups', 'today', 'tenants/list', 'transactions/list', 'categories', 'unclassified', 'partners/list', 'partners/plan', 'deposits/ledger', 'balances/get', 'reports/monthly', 'reports/grid']);
// what the contracts-only role may call
const CONTRACTS_OK = new Set(['contracts/list', 'contracts/save', 'contracts/transition', 'contracts/history', 'contracts/billing', 'properties/list', 'properties/full', 'properties/save', 'tenants/save', 'tenants/list', 'tenants/details', 'settings/get', 'lookups', 'today', 'attachments/list']);
class Auth {
  constructor(store) {
    this.s = store; this.sessions = new Map(); this.fails = new Map();
    const db = store.db; const has = c => db.prepare('PRAGMA table_info(users)').all().some(x => x.name === c);
    for (const c of ['username', 'pw_hash', 'pw_salt']) if (!has(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} TEXT`);
    db.exec(`CREATE TABLE IF NOT EXISTS activity (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_name TEXT, action TEXT NOT NULL, detail TEXT)`);
  }
  hash(pw, salt) { return crypto.scryptSync(pw, salt, 64).toString('hex'); }
  needsSetup() { return !this.s.db.prepare("SELECT 1 FROM users WHERE pw_hash IS NOT NULL AND deleted=0 AND role='accountant'").get(); }
  checkPw(pw) { if (typeof pw !== 'string' || pw.length < 8) throw new Error('كلمة المرور لازم تكون 8 أحرف على الأقل'); }
  setup(name, username, pw) {
    if (!this.needsSetup()) throw new Error('already set up'); this.checkPw(pw); username = String(username || '').trim().toLowerCase(); if (!username) throw new Error('اسم الدخول مطلوب');
    // reuse a seeded/legacy accountant row if one exists, else create
    const id = this.s.save('users', { name: String(name || '').trim() || username, role: 'accountant', username }); this._setPw(id, pw); this.log(name, 'setup', 'أول حساب محاسب'); return id;
  }
  _setPw(id, pw) { const salt = crypto.randomBytes(16).toString('hex'); this.s.db.prepare('UPDATE users SET pw_hash=?, pw_salt=?, updated_at=? WHERE id=?').run(this.hash(pw, salt), salt, this.s.now(), id); }
  createUser(by, { name, username, role, password }) {
    if (!ROLES[role]) throw new Error('bad role'); this.checkPw(password); username = String(username || '').trim().toLowerCase(); if (!username || !String(name || '').trim()) throw new Error('الاسم واسم الدخول مطلوبان');
    if (this.s.db.prepare('SELECT 1 FROM users WHERE username=? AND deleted=0').get(username)) throw new Error('اسم الدخول مستخدم');
    const id = this.s.save('users', { name: name.trim(), role, username }); this._setPw(id, password); this.log(by.name, 'user.create', `${username} (${role})`); return id;
  }
  resetPassword(by, id, pw) { this.checkPw(pw); const u = this.s.db.prepare('SELECT username FROM users WHERE id=? AND deleted=0').get(id); if (!u) throw new Error('not found'); this._setPw(id, pw); this.dropSessions(id); this.log(by.name, 'user.password', u.username); }
  removeUser(by, id) {
    const u = this.s.db.prepare('SELECT * FROM users WHERE id=? AND deleted=0').get(id); if (!u) throw new Error('not found');
    if (u.id === by.id) throw new Error('لا يمكنك حذف حسابك'); this.s.remove('users', id); this.dropSessions(id); this.log(by.name, 'user.remove', u.username);
  }
  dropSessions(id) { for (const [t, v] of this.sessions) if (v.id === id) this.sessions.delete(t); }
  listUsers() { return this.s.db.prepare("SELECT id, name, username, role FROM users WHERE deleted=0 AND pw_hash IS NOT NULL ORDER BY name").all(); }
  login(username, pw) {
    username = String(username || '').trim().toLowerCase(); const f = this.fails.get(username) || { n: 0, until: 0 };
    if (f.until > Date.now()) throw new Error('محاولات كثيرة. جرّب بعد دقيقة');
    const u = this.s.db.prepare('SELECT * FROM users WHERE username=? AND deleted=0 AND pw_hash IS NOT NULL').get(username);
    const ok = u && crypto.timingSafeEqual(Buffer.from(this.hash(String(pw), u.pw_salt), 'hex'), Buffer.from(u.pw_hash, 'hex'));
    if (!ok) { f.n++; if (f.n >= 5) { f.n = 0; f.until = Date.now() + 60e3; } this.fails.set(username, f); this.log(username, 'login.fail', ''); throw new Error('اسم الدخول أو كلمة المرور غير صحيحة'); }
    this.fails.delete(username); const token = crypto.randomBytes(32).toString('hex');
    this.sessions.set(token, { id: u.id, name: u.name, role: u.role, exp: Date.now() + 12 * 3600e3 }); this.log(u.name, 'login', ''); return { token, user: { id: u.id, name: u.name, role: u.role } };
  }
  fromReq(req) {
    const m = /(?:^|;\s*)rb_session=([a-f0-9]{64})/.exec(req.headers.cookie || ''); const v = m && this.sessions.get(m[1]);
    if (!v) return null; if (v.exp < Date.now()) { this.sessions.delete(m[1]); return null; } v.token = m[1]; return v;
  }
  logout(token) { this.sessions.delete(token); }
  can(user, key) { return user.role === 'accountant' || CONTRACTS_OK.has(key); }
  isRead(key) { return READ.has(key); }
  log(user, action, detail) { this.s.db.prepare('INSERT INTO activity (at, user_name, action, detail) VALUES (?,?,?,?)').run(new Date().toISOString(), user || '', action, String(detail || '').slice(0, 300)); }
  activity(limit = 300) { return this.s.db.prepare('SELECT at, user_name, action, detail FROM activity ORDER BY id DESC LIMIT ?').all(Math.min(limit, 2000)); }
}
module.exports = { Auth, ROLES };
