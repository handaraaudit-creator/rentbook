const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { Store } = require('../src/server/db'); const { Auth } = require('../src/server/auth'); const backup = require('../src/server/backup');
test('setup once, login, roles, lockout, activity', () => {
  const s = new Store(':memory:'); const a = new Auth(s);
  assert.ok(a.needsSetup()); assert.throws(() => a.setup('A', 'ahmed', 'short'));
  a.setup('أحمد', 'Ahmed', 'longenough1'); assert.ok(!a.needsSetup()); assert.throws(() => a.setup('X', 'x', 'longenough1'));
  const me = a.login('ahmed', 'longenough1').user; assert.equal(me.role, 'accountant');
  a.createUser(me, { name: 'زميل', username: 'col', role: 'contracts', password: 'password12' });
  const c = a.login('col', 'password12').user; assert.ok(a.can(c, 'contracts/save')); assert.ok(!a.can(c, 'checks/list')); assert.ok(!a.can(c, 'bank/recon')); assert.ok(a.can(me, 'bank/recon'));
  assert.throws(() => a.login('col', 'wrong')); for (let i = 0; i < 5; i++) try { a.login('col', 'wrong'); } catch {}
  assert.throws(() => a.login('col', 'password12'), /محاولات/);
  assert.ok(a.activity().some(x => x.action === 'login.fail'));
  assert.throws(() => a.removeUser(me, me.id));
});
test('backup snapshot + full export', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-')); const s = new Store(path.join(d, 'x.db'));
  s.save('checks', { check_no: '9', amount: 100, due_date: '2026-12-10' }); fs.mkdirSync(path.join(d, 'up')); fs.writeFileSync(path.join(d, 'up', 'f'), 'x');
  assert.ok(backup.dueToday(s)); const out = backup.backupNow(s, path.join(d, 'bk'), path.join(d, 'up')); assert.ok(!backup.dueToday(s));
  assert.ok(fs.existsSync(path.join(out, 'rentbook.db'))); assert.ok(fs.existsSync(path.join(out, 'uploads', 'f')));
  const copy = new Store(path.join(out, 'rentbook.db')); assert.equal(copy.listChecks().length, 1);
  assert.equal(JSON.parse(backup.fullExport(s)).tables.checks.length, 1);
});
