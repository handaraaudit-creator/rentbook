// Daily automatic backups (database snapshot + uploaded files) and a full-data export. Free: just files on the computer.
const fs = require('node:fs'); const path = require('node:path');
const TABLES = ['properties', 'tenants', 'contracts', 'checks', 'check_events', 'transactions', 'attachments', 'installments', 'bank_lines', 'contract_events', 'invoices', 'property_owners', 'meta'];
function backupNow(store, dir, uploads, keep = 30) {
  const day = new Date().toISOString().slice(0, 10); const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.join(dir, 'backup-' + stamp); fs.mkdirSync(out, { recursive: true });
  store.db.exec(`VACUUM INTO '${path.join(out, 'rentbook.db').replace(/'/g, "''")}'`);
  if (fs.existsSync(uploads)) fs.cpSync(uploads, path.join(out, 'uploads'), { recursive: true });
  store._setMeta('last_backup', new Date().toISOString());
  const all = fs.readdirSync(dir).filter(n => n.startsWith('backup-')).sort();
  // keep the newest per day for `keep` days, drop older
  const byDay = new Map(); for (const n of all) byDay.set(n.slice(7, 17), n);
  const keepSet = new Set([...byDay.entries()].sort().slice(-keep).map(e => e[1]));
  for (const n of all) if (!keepSet.has(n) && n.slice(7, 17) !== day) fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  return out;
}
function dueToday(store) { const l = store._meta('last_backup'); return !l || l.slice(0, 10) !== new Date().toISOString().slice(0, 10); }
function fullExport(store) {
  const data = { exported_at: new Date().toISOString(), tables: {} };
  for (const t of TABLES) data.tables[t] = store.db.prepare(`SELECT * FROM ${t}`).all();
  return JSON.stringify(data, null, 1);
}
// Same data as the JSON export, one Excel sheet per table (amounts stay in fils, as stored; column names are the database names).
function fullExportXlsx(store) {
  return require('./xlsx').build(TABLES.map(t => { const rows = store.db.prepare(`SELECT * FROM ${t}`).all(); const cols = rows.length ? Object.keys(rows[0]) : store.db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    return { name: t, rtl: false, bold: [0], rows: [cols, ...rows.map(r => cols.map(c => r[c]))] }; }));
}
module.exports = { backupNow, dueToday, fullExport, fullExportXlsx };
