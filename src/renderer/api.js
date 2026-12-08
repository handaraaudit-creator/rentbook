// Same API surface in browser and in the desktop wrapper.
window.me = null; const ME = () => (window.me && window.me.name) || '';
const post = (p, ...a) => fetch('/api/' + p, { method: 'POST', body: JSON.stringify(a) })
  .then(async r => { const j = await r.json(); if (!r.ok) { if (r.status === 401) location.reload(); throw new Error(j.error); } return j; });
const upload = (entity, id, file) => fetch(`/api/upload?entity=${entity}&id=${id}&name=${encodeURIComponent(file.name)}`,
  { method: 'POST', headers: { 'content-type': file.type }, body: file })
  .then(async r => { const j = await r.json(); if (!r.ok) { if (r.status === 401) location.reload(); throw new Error(j.error); } return j; });
window.api = { attachments: { list: (e, id) => post('attachments/list', e, id), upload, remove: id => post('attachments/remove', id) },
  checks: { collect: (...a) => post('checks/collect', ...a), list: f => post('checks/list', f), save: r => post('checks/save', r), setStatus: (...a) => post('checks/status', ...a),
  history: id => post('checks/history', id), remove: id => post('checks/remove', id) },
  bank: { acceptInstallment: (l, i) => post('bank/accept-installment', l, i), acceptCheck: (l, k) => post('bank/accept-check', l, k), deposit: (l, t) => post('bank/deposit', l, t), acceptUnique: m => post('bank/accept-unique', m, ME()), vatPayment: l => post('bank/vat-payment', l, ME()), officeExpense: (l, c) => post('bank/office-expense', l, c, ME()), ownerPayout: (l, o) => post('bank/owner-payout', l, o, ME()), importPdf: f => fetch('/api/bank/import-pdf', { method: 'POST', body: f }).then(async r => { const j = await r.json(); if (!r.ok) { if (r.status === 401) location.reload(); throw new Error(j.error); } return j; }), ignoreDebits: m => post('bank/ignore-debits', m), import: r => post('bank/import', r), recon: m => post('bank/recon', m), match: (l, t) => post('bank/match', l, t), ignore: (l, n) => post('bank/ignore', l, n) },
  tenantMethod: (id, m) => post('tenants/method', id, m), recordPayment: (...a) => post('payments/record', ...a),
  contracts: { list: () => post('contracts/list'), save: r => post('contracts/save', r), transition: (...a) => post('contracts/transition', ...a), history: id => post('contracts/history', id) },
  settings: { get: () => post('settings/get'), save: o => post('settings/save', o) }, setBilling: (id, o) => post('contracts/billing', id, o), setTenantDetails: (id, o) => post('tenants/details', id, o),
  invoices: { installments: id => post('invoices/installments', id), list: id => post('invoices/list', id), issue: (i, o) => post('invoices/issue', i, o), cancel: (i, o) => post('invoices/cancel', i, o) },
  addProperty: r => post('properties/save', r), addTenant: r => post('tenants/save', r),
  tenants: { list: () => post('tenants/list'), save: r => post('tenants/save', r) },
  transactions: { list: f => post('transactions/list', f), save: r => post('transactions/save', r), remove: id => post('transactions/remove', id) },
  partners: { list: () => post('partners/list'), set: l => post('partners/set', l), plan: a => post('partners/plan', a), distribute: (...a) => post('partners/distribute', ...a) },
  deposits: { save: r => post('deposits/save', r), ledger: (f, t) => post('deposits/ledger', f, t) },
  balances: { get: () => post('balances/get'), set: (k, o) => post('balances/set', k, o) },
  reports: { monthly: (f, t) => post('reports/monthly', f, t), grid: (f, t, o) => post('reports/grid', f, t, o) },
  categories: () => post('categories'), unclassified: () => post('unclassified'),
  tenantProfile: id => post('tenants/profile', id),
  revenue: (f, t) => post('revenue', f, t),
  vat: (f, t) => post('vat', f, t), reminders: () => post('reminders'), sendReminders: () => post('reminders/send-now'),
  props: { list: () => post('properties/full'), save: r => post('properties/save', r) },
  owners: { list: () => post('owners/list'), statement: (n, f, t) => post('owners/statement', n, f, t), ofProperty: id => post('owners/property', id), set: (id, o) => post('owners/set', id, o), properties: () => post('properties/list') },
  statement: (k, id) => post('statement', k, id), summary: () => post('summary'), lookups: () => post('lookups'), today: () => post('today') };

window.api.auth = { status: () => fetch('/api/auth/status').then(r => r.json()), login: (u, p) => authPost('login', u, p), setup: (n, u, p) => authPost('setup', n, u, p), logout: () => authPost('logout') };
function authPost(a, ...x) { return fetch('/api/auth/' + a, { method: 'POST', body: JSON.stringify(x) }).then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; }); }
const adm = (p, ...a) => fetch('/api/admin/' + p, { method: 'POST', body: JSON.stringify(a) }).then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; });
window.api.admin = { users: () => adm('users'), create: o => adm('users/create', o), reset: (i, p) => adm('users/reset', i, p), remove: i => adm('users/remove', i), activity: n => adm('activity', n), backupNow: () => adm('backup-now'), backupInfo: () => adm('backup-info') };
