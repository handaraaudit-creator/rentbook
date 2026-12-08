// Demo data (fictional) so the UI can be shown. Only runs with --seed on an empty DB.
module.exports = function seed(s, today) {
  if (s.db.prepare('SELECT COUNT(*) n FROM properties').get().n) return;
  const add = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
  s.save('users', { name: 'أحمد', role: 'accountant' });
  s.save('users', { name: 'زميل التعاقدات', role: 'contracts' });
  const props = [['برج الندى - شقة 1204', 'شقة', 'دبي مارينا'], ['فيلا الورقاء 7', 'فيلا', 'الورقاء'], ['محل 3 - شارع الشيخ زايد', 'محل تجاري', 'الشيخ زايد'], ['مكتب 502 - بيزنس باي', 'مكتب', 'الخليج التجاري']]
    .map(([name, kind, address], i) => s.save('properties', { name, kind: ({ 'شقة': 'residential_unit', 'فيلا': 'residential_unit' })[kind] || 'commercial_unit', address, owner_name: ['سلطان الشامسي', 'ريم الظاهري', 'ريم الظاهري', 'سلطان الشامسي'][i] }));
  const ten = ['خالد المنصوري', 'شركة النور للتجارة', 'محمد عبد الله', 'سارة الكعبي'].map(name => s.save('tenants', { name }));
  s.setTenantPaymentMethod(ten[3], 'monthly');
  const cons = props.map((p, i) => s.saveContract( { property_id: p, tenant_id: ten[i], contract_no: `C-2026-0${i + 1}`,
    start_date: add(today, -120 + i * 30), end_date: add(today, 245 + i * 30), annual_rent: [7500000, 21000000, 12000000, 9000000][i], payments_count: 4 }));
  const banks = ['بنك أبوظبي الأول', 'الإمارات دبي الوطني', 'بنك دبي الإسلامي', 'مصرف أبوظبي الإسلامي'];
  let n = 1000;
  cons.forEach((c, i) => {
    const rent = [7500000, 21000000, 12000000, 9000000][i] / 4;
    for (let k = 0; k < 4; k++) {
      s.save('checks', { contract_id: c, tenant_id: ten[i], property_id: props[i], check_no: String(++n), bank: banks[(i + k) % 4],
        drawer_name: null, amount: rent, issue_date: add(today, -130), due_date: add(today, -45 + k * 30 + i * 4 - 3), status: 'under_collection' });
    }
  });
  s.setSettings({ supplier_name: 'شركة النموذج العقارية ذ.م.م (بيانات تجريبية)', supplier_address: 'مكتب 101، بر دبي، الإمارات العربية المتحدة', supplier_trn: '100123456700003' });
  s.setTenantDetails(ten[1], { address: 'مكتب 12، ديرة، دبي', trn: '100987654300003' });
  s.setContractBilling(cons[0], { usage_type: 'residential' }); s.setContractBilling(cons[1], { usage_type: 'residential' });
  s.setContractBilling(cons[2], { usage_type: 'commercial', vat_mode: 'exclusive' }); s.setContractBilling(cons[3], { usage_type: 'commercial', vat_mode: 'inclusive' });
  cons.forEach(c => s.autoLinkChecks(c));
  // contracts at different workflow stages; checks exist for all of them regardless
  s.contractTransition(cons[0], 'pending_owner', { user: 'زميل التعاقدات', date: add(today, -100) });
  s.contractTransition(cons[0], 'approved', { ownerName: 'م. سلطان الشامسي', note: 'موافقة هاتفية', date: add(today, -98) });
  s.contractTransition(cons[0], 'registered', { registrationNo: 'EJ-2026-48211', user: 'زميل التعاقدات', date: add(today, -95) });
  s.contractTransition(cons[1], 'pending_owner', { user: 'زميل التعاقدات', date: add(today, -3) });
  s.contractTransition(cons[1], 'approved', { ownerName: 'السيدة ريم الظاهري', date: add(today, -1) });
  s.contractTransition(cons[2], 'pending_owner', { user: 'زميل التعاقدات', date: add(today, -2) });
  const all = s.listChecks();
  s.setCheckStatus(all[0].id, 'cashed', { date: add(today, -44), user: 'أحمد' });
  s.setCheckStatus(all[1].id, 'bounced', { date: add(today, -14), reason: 'رصيد غير كافٍ', user: 'أحمد' });
  s.setCheckStatus(all[2].id, 'postponed', { newDueDate: add(today, 20), note: 'بطلب المستأجر', user: 'أحمد' });
  s.collectCheck(all[3].id, Math.round(all[3].amount * 0.4), { date: add(today, -5), note: 'دفعة أولى', user: 'أحمد' });
  s.save('transactions', { property_id: props[0], kind: 'expense', category: 'صيانة', amount: 85000, date: add(today, -20), description: 'صيانة تكييف' });
};
