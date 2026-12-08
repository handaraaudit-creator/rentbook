// Bank statement PDF import (text PDFs). Format learned from an Emirates NBD current-account statement:
// columns Date | Details | Debit | Credit | Balance ("1,234.56 Cr"), a BROUGHT FORWARD opening row,
// descriptions that can wrap onto several lines. Amount sign is taken from the column and
// cross-checked against the running balance; the statement is rejected if they disagree.
const pdfjs = () => import('pdfjs-dist/legacy/build/pdf.mjs');
const money = s => Math.round(parseFloat(s.replace(/,/g, '')) * 100);
const MONEY = /^[\d,]+\.\d\d$/, DATE = /^(\d\d)\/(\d\d)\/(\d{4})$/;

async function parseStatementPdf(buf) {
  const { getDocument } = await pdfjs();
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: true }).promise;
  const raw = []; let opening = null, meta = {};
  for (let pn = 1; pn <= doc.numPages; pn++) {
    const tc = await (await doc.getPage(pn)).getTextContent();
    const items = tc.items.map(i => ({ s: i.str.trim(), x: i.transform[4], y: i.transform[5] })).filter(i => i.s);
    const hdr = k => items.find(i => i.s === k);
    const dH = hdr('Debit'), cH = hdr('Credit'), bH = hdr('Balance');
    if (!dH || !cH || !bH) continue;                      // page without the transaction table
    const mid = (dH.x + cH.x) / 2, balX = bH.x - 40;
    const rows = items.filter(i => DATE.test(i.s) && i.x < 60 && i.y < dH.y - 5).sort((a, b) => b.y - a.y);
    const pageRows = rows.map(r => ({ date: r.s, y: r.y, parts: [], debit: null, credit: null, balance: null, cr: null }));
    for (const i of items) {
      if (i.y >= dH.y - 5 || DATE.test(i.s) && i.x < 60) continue;
      let best = null, bd = 1e9; pageRows.forEach(r => { const d = Math.abs(r.y - i.y); if (d < bd) { bd = d; best = r; } });
      if (!best || bd > 24) continue;                     // footer text, far from any row
      if (MONEY.test(i.s) && i.x >= dH.x - 40) {
        if (i.x >= balX) best.balance = money(i.s); else if (i.x < mid) best.debit = money(i.s); else best.credit = money(i.s);
      } else if ((i.s === 'Cr' || i.s === 'Dr') && i.x >= balX) best.cr = i.s;
      else if (/\d[\d,]*\.\d\d (Cr|Dr)$/.test(i.s) && i.x >= balX) { best.balance = money(i.s.split(' ')[0]); best.cr = i.s.slice(-2); }
      else if (i.x < dH.x - 40) best.parts.push(i);
    }
    for (const r of pageRows) raw.push(r);
    if (pn === 1) {
      const t = k => { const l = items.find(i => i.s === k); return l && items.filter(i => Math.abs(i.y - l.y) < 3 && i.x > l.x).sort((a, b) => a.x - b.x)[0]?.s; };
      meta = { account: t('Account number'), iban: t('IBAN'), currency: t('Currency'), period: t('Statement period') };
    }
  }
  if (!raw.length) throw new Error('no transaction table found in this PDF');
  const sgnBal = r => (r.cr === 'Dr' ? -1 : 1) * r.balance;
  const lines = []; let prev = null, warnings = [];
  for (const r of raw) {
    const desc = r.parts.sort((a, b) => b.y - a.y || a.x - b.x).map(p => p.s).join(' ').replace(/\s+/g, ' ').trim();
    if (/BROUGHT FORWARD/i.test(desc)) { prev = sgnBal(r); opening = prev; continue; }
    if (r.balance == null) throw new Error(`row ${r.date}: balance not found`);
    const bal = sgnBal(r); let amount = r.credit != null ? r.credit : r.debit != null ? -r.debit : null;
    if (prev != null) {
      const delta = bal - prev;
      if (amount == null) amount = delta; else if (amount !== delta) throw new Error(`row ${r.date}: amount does not match the running balance (statement misread, nothing imported)`);
    }
    if (amount == null) throw new Error(`row ${r.date}: no amount`);
    prev = bal;
    const [, dd, mm, yy] = r.date.match(DATE);
    const chq = (desc.match(/CHQ\.?\s*NO:?\s*0*(\d+)/i) || [])[1];
    const ref = chq ? `CHQ:${chq}` : (desc.match(/Ref(?:No)?[:.\-\s]+([A-Z0-9]{8,})/i) || [])[1] || '';
    lines.push({ date: `${yy}-${mm}-${dd}`, description: desc, amount, reference: ref, balance: bal });
  }
  const closing = lines.length ? lines[lines.length - 1].balance : opening;
  const sum = lines.reduce((n, l) => n + l.amount, 0);
  return { meta, opening, closing, lines, checked: opening == null ? false : opening + sum === closing };
}
module.exports = { parseStatementPdf };
