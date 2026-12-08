// Minimal SMTP sender (no paid service, no dependencies). Works with any free mailbox that gives SMTP access, e.g. the client's own Gmail/Outlook account with an app password.
// Config (environment only, never stored in the project): RENTBOOK_SMTP_HOST, _PORT (465 = TLS, default), _USER, _PASS, _FROM, _SECURE=0 (plain, tests only).
const tls = require('node:tls'), net = require('node:net');
function config() { const e = process.env; if (!e.RENTBOOK_SMTP_HOST || !e.RENTBOOK_REMIND_TO) return null;
  return { host: e.RENTBOOK_SMTP_HOST, port: +(e.RENTBOOK_SMTP_PORT || 465), user: e.RENTBOOK_SMTP_USER, pass: e.RENTBOOK_SMTP_PASS, from: e.RENTBOOK_SMTP_FROM || e.RENTBOOK_SMTP_USER || 'rentbook@localhost', to: e.RENTBOOK_REMIND_TO.split(',').map(x => x.trim()).filter(Boolean), secure: e.RENTBOOK_SMTP_SECURE !== '0' }; }
function send(cfg, subject, text) {
  return new Promise((resolve, reject) => {
    const sock = (cfg.secure ? tls.connect : net.connect)({ host: cfg.host, port: cfg.port, servername: cfg.host });
    sock.setEncoding('utf8'); sock.setTimeout(20000, () => done(new Error('smtp timeout')));
    let buf = '', step = 0, finished = false; const done = e => { if (finished) return; finished = true; sock.destroy(); e ? reject(e) : resolve(); };
    const b64 = s => Buffer.from(s).toString('base64'); const w = l => sock.write(l + '\r\n');
    const cmds = [() => w('EHLO rentbook')];
    if (cfg.user) cmds.push(() => w('AUTH LOGIN'), () => w(b64(cfg.user)), () => w(b64(cfg.pass || '')));
    cmds.push(() => w(`MAIL FROM:<${cfg.from.replace(/.*<|>.*/g, '')}>`), ...cfg.to.map(t => () => w(`RCPT TO:<${t}>`)), () => w('DATA'),
      () => { const body = text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'); w(`From: ${cfg.from}\r\nTo: ${cfg.to.join(', ')}\r\nSubject: =?UTF-8?B?${b64(subject)}?=\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(body).toString('base64').replace(/(.{76})/g, '$1\r\n')}\r\n.`); }, () => w('QUIT'));
    sock.on('error', done); sock.on('data', d => {
      buf += d; if (!/(^|\n)\d{3} [^\n]*\n$/.test(buf)) return; const code = +buf.trim().split('\n').pop().slice(0, 3); buf = '';
      if (code >= 400) return done(new Error('smtp ' + code));
      if (step === 0 && code === 220) { cmds[step++](); return; }
      if (step < cmds.length) cmds[step++](); else done();
    });
  });
}
module.exports = { config, send };
