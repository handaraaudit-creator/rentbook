// Starts the real HTTP service (loopback only) and checks the auth gate, the Host-header check and that the login page's own files load before login.
const test = require('node:test'); const assert = require('node:assert'); const { spawn } = require('node:child_process');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const http = require('node:http');
const get = (port, p, headers = {}, method = 'GET', body) => new Promise((res, rej) => { const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, x => { let b = ''; x.on('data', c => b += c); x.on('end', () => res({ status: x.statusCode, body: b, headers: x.headers })); }); r.on('error', rej); if (body) r.write(body); r.end(); });
test('login screen files are public, data needs a session, foreign Host is refused', async t => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-')); const port = 30000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, [path.join(__dirname, '../src/server/server.js')], { env: { ...process.env, PORT: String(port), RENTBOOK_DB: path.join(d, 'x.db'), RENTBOOK_UPLOADS: path.join(d, 'up'), RENTBOOK_NO_TIMERS: '1' }, stdio: 'pipe' });
  t.after(() => p.kill());
  await new Promise(r => p.stdout.on('data', r));
  for (const f of ['/', '/api.js', '/boot.js', '/style.css']) assert.equal((await get(port, f)).status, 200, f);
  assert.equal((await get(port, '/api/checks/list', {}, 'POST')).status, 401);
  assert.equal((await get(port, '/export/full.xlsx')).status, 401);
  assert.equal((await get(port, '/', { host: 'evil.example:80' })).status, 403);
  const st = JSON.parse((await get(port, '/api/auth/status')).body); assert.equal(st.needsSetup, true);
  const s = await get(port, '/api/auth/setup', {}, 'POST', JSON.stringify(['محاسب', 'acc', 'long-password-1'])); assert.equal(s.status, 200);
  const cookie = s.headers['set-cookie'][0].split(';')[0];
  assert.equal((await get(port, '/api/tenants/list', { cookie }, 'POST')).status, 200);
  assert.equal((await get(port, '/export/full.xlsx', { cookie })).headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});
