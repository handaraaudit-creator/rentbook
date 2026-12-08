// Every table is sync-ready: UUID primary key, updated_at (ms, hybrid clock),
// device_id of last writer, deleted flag (soft delete). Sync later = exchange rows
// changed since a watermark; last-writer-wins per row.
const SYNC = `updated_at INTEGER NOT NULL, device_id TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0`;

module.exports = [
`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`,
`CREATE TABLE IF NOT EXISTS properties (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT, address TEXT, owner_name TEXT, notes TEXT, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT, national_id TEXT, notes TEXT,
  address TEXT, trn TEXT,
  payment_method TEXT NOT NULL DEFAULT 'checks',  -- checks (post-dated checks) | monthly (pays each month directly)
  ${SYNC})`,
`CREATE TABLE IF NOT EXISTS contracts (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
  contract_no TEXT, start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  annual_rent INTEGER NOT NULL,            -- fils (AED x 100)
  payments_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',   -- active | expired | terminated
  usage_type TEXT,                         -- residential | commercial (decides VAT treatment; must be set before invoicing)
  vat_mode TEXT,                           -- exclusive | inclusive: is annual_rent before or after 5% VAT (commercial only)
  workflow_status TEXT NOT NULL DEFAULT 'draft',  -- draft | pending_owner | approved | registered
  owner_name TEXT, owner_decision_at TEXT, owner_decision_note TEXT,
  registration_no TEXT, registered_at TEXT,
  notes TEXT, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS contract_events (
  id TEXT PRIMARY KEY, contract_id TEXT NOT NULL, at TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL,
  note TEXT, user_name TEXT, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS checks (
  id TEXT PRIMARY KEY, contract_id TEXT, tenant_id TEXT, property_id TEXT,
  check_no TEXT NOT NULL, bank TEXT, drawer_name TEXT,
  amount INTEGER NOT NULL,                 -- fils
  issue_date TEXT, due_date TEXT NOT NULL,
  installment_id TEXT,                     -- which rent installment this check pays
  collected INTEGER NOT NULL DEFAULT 0,    -- fils received so far (partial collection)
  status TEXT NOT NULL DEFAULT 'under_collection', -- under_collection | partial | cashed | bounced | postponed
  status_date TEXT, new_due_date TEXT, bounce_reason TEXT, notes TEXT, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS check_events (
  id TEXT PRIMARY KEY, check_id TEXT NOT NULL, at TEXT NOT NULL,
  from_status TEXT, to_status TEXT NOT NULL, note TEXT, user_name TEXT, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY, property_id TEXT, contract_id TEXT, check_id TEXT,
  installment_id TEXT,                     -- set for direct (non-check) rent payments
  owner_name TEXT,                         -- set for owner payouts (category 'تحويل للمالك')
  kind TEXT NOT NULL,                      -- income | expense
  category TEXT, amount INTEGER NOT NULL, date TEXT NOT NULL, description TEXT, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,  -- accountant | contracts | admin
  ${SYNC})`,
`CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY, entity TEXT NOT NULL,   -- check | contract
  entity_id TEXT NOT NULL, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  uploaded_by TEXT, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS installments (
  id TEXT PRIMARY KEY, contract_id TEXT NOT NULL, seq INTEGER NOT NULL, due_date TEXT NOT NULL,
  amount INTEGER NOT NULL, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS bank_lines (       -- imported bank statement lines
  id TEXT PRIMARY KEY, month TEXT NOT NULL,    -- YYYY-MM of the line date
  date TEXT NOT NULL, description TEXT, reference TEXT,
  amount INTEGER NOT NULL,                     -- fils, + credit (money in) / - debit (money out)
  status TEXT NOT NULL DEFAULT 'unmatched',    -- unmatched | matched | ignored
  matched_tx_id TEXT, flag TEXT, note TEXT, category TEXT, ${SYNC})`,
`CREATE INDEX IF NOT EXISTS idx_bank_month ON bank_lines(month)`,
`CREATE INDEX IF NOT EXISTS idx_att_entity ON attachments(entity, entity_id)`,
`CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'invoice',   -- invoice | credit_note
  number TEXT NOT NULL UNIQUE,                                  -- sequential, never reused
  contract_id TEXT NOT NULL, installment_id TEXT, credit_for TEXT,
  issue_date TEXT NOT NULL, supply_date TEXT NOT NULL, due_date TEXT,
  description TEXT NOT NULL, net_amount INTEGER NOT NULL, vat_rate REAL NOT NULL, vat_amount INTEGER NOT NULL, total INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued',                        -- issued | cancelled (by credit note)
  supplier_name TEXT NOT NULL, supplier_address TEXT NOT NULL, supplier_trn TEXT NOT NULL,   -- snapshots: an issued invoice never changes
  recipient_name TEXT NOT NULL, recipient_address TEXT, recipient_trn TEXT,
  issued_by TEXT, reason TEXT, is_demo INTEGER NOT NULL DEFAULT 0, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS property_owners (   -- partners/owners per property with ownership share; none = properties.owner_name at 100%
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL, owner_name TEXT NOT NULL, share_pct REAL NOT NULL, ${SYNC})`,
`CREATE TABLE IF NOT EXISTS partners (           -- partners/heirs who share the WHOLE portfolio (all properties) by percentage
  id TEXT PRIMARY KEY, name TEXT NOT NULL, share_pct REAL NOT NULL, ${SYNC})`,
`CREATE INDEX IF NOT EXISTS idx_checks_due ON checks(due_date, status)`,
`CREATE INDEX IF NOT EXISTS idx_checks_contract ON checks(contract_id)`,
`CREATE INDEX IF NOT EXISTS idx_contracts_end ON contracts(end_date)`,
];
