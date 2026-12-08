const ROLE_AR = { accountant: 'محاسب (كل الصلاحيات)', contracts: 'العقود فقط' };
const ESC = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
document.querySelectorAll('nav a').forEach(a => a.addEventListener('click', () => { document.querySelector('#v-admin').hidden = a.dataset.v !== 'admin'; if (a.dataset.v === 'admin') admDraw(); }));
async function admDraw() {
  try {
    const [us, act, bi] = await Promise.all([api.admin.users(), api.admin.activity(300), api.admin.backupInfo()]);
    document.querySelector('#binfo').textContent = `آخر نسخة احتياطية: ${bi.last ? new Date(bi.last).toLocaleString('ar-AE-u-nu-latn') : 'لا يوجد'} · عدد النسخ: ${bi.count} · المجلد: ${bi.dir}`;
    document.querySelector('#ubody').innerHTML = `<table><thead><tr><th>الاسم</th><th>اسم الدخول</th><th>الصلاحية</th><th></th></tr></thead><tbody>${us.map(u => `<tr><td>${ESC(u.name)}</td><td>${ESC(u.username)}</td><td>${ROLE_AR[u.role]}</td><td data-id="${u.id}"><button data-a="reset">كلمة مرور جديدة</button> <button data-a="rm">حذف</button></td></tr>`).join('')}</tbody></table>`;
    document.querySelector('#abody').innerHTML = `<table><thead><tr><th>الوقت</th><th>المستخدم</th><th>العملية</th><th>تفاصيل</th></tr></thead><tbody>${act.map(a => `<tr><td>${new Date(a.at).toLocaleString('ar-AE-u-nu-latn')}</td><td>${ESC(a.user_name)}</td><td>${ESC(a.action)}</td><td>${ESC(a.detail)}</td></tr>`).join('')}</tbody></table>`;
  } catch (e) { document.querySelector('#aerr').textContent = e.message; }
}
document.querySelector('#bnow').onclick = async () => { try { await api.admin.backupNow(); admDraw(); } catch (e) { document.querySelector('#aerr').textContent = e.message; } };
document.querySelector('#uadd').onclick = () => { const d = document.querySelector('#dlg'); d.innerHTML = `<h3>مستخدم جديد</h3><form method="dialog" id="uf"><label>الاسم</label><input name="name" required><label>اسم الدخول</label><input name="username" required><label>كلمة المرور (8 أحرف+)</label><input name="password" type="password" required><label>الصلاحية</label><select name="role"><option value="contracts">العقود فقط</option><option value="accountant">محاسب (كل الصلاحيات)</option></select><div class="err" id="uerr"></div><p><button class="primary">حفظ</button> <button type="button" onclick="document.querySelector('#dlg').close()">إلغاء</button></p></form>`; d.showModal();
  document.querySelector('#uf').onsubmit = async e => { e.preventDefault(); try { await api.admin.create(Object.fromEntries(new FormData(e.target))); d.close(); admDraw(); } catch (x) { document.querySelector('#uerr').textContent = x.message; } }; };
document.querySelector('#ubody').onclick = async e => { const b = e.target.closest('button'); if (!b) return; const id = b.parentElement.dataset.id;
  try { if (b.dataset.a === 'reset') { const p = await ask('كلمة مرور جديدة', 'كلمة المرور الجديدة (8 أحرف+)', { type: 'password' }); if (p) { await api.admin.reset(id, p); alert('تم تغيير كلمة المرور'); } } else if (confirm('حذف المستخدم؟')) { await api.admin.remove(id); admDraw(); } } catch (x) { document.querySelector('#aerr').textContent = x.message; } };
