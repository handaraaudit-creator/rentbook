// Gate: login (or first-run account setup) before the app scripts load.
const q = s => document.querySelector(s);
function loadApp(user) {
  window.me = user; q('#login').style.display = 'none'; q('#whoami').textContent = 'المستخدم: ' + user.name + (user.role === 'contracts' ? ' (العقود)' : ' (محاسب)');
  if (user.role !== 'accountant') { document.querySelectorAll('nav a').forEach(a => { if (!['contracts', 'props', 'tenants'].includes(a.dataset.v)) a.style.display = 'none'; }); }
  q('#logout').onclick = async () => { await api.auth.logout(); location.reload(); };
  for (const f of user.role === 'accountant' ? ['app.js', 'admin.js', 'reports.js', 'more.js'] : ['app.js', 'more.js']) { const s = document.createElement('script'); s.src = f; s.async = false; document.body.appendChild(s); }
}
(async () => {
  const st = await api.auth.status(); if (st.user) return loadApp(st.user);
  q('#login').style.display = 'flex';
  if (st.needsSetup) { q('#lt').textContent = 'إعداد أول حساب (المحاسب)'; q('#lname').innerHTML = '<label>الاسم</label><input id="ln" required>'; q('#lp').autocomplete = 'new-password'; q('#lp').placeholder = '8 أحرف على الأقل'; }
  q('#lf').onsubmit = async e => { e.preventDefault(); try { loadApp(st.needsSetup ? await api.auth.setup(q('#ln').value, q('#lu').value, q('#lp').value) : await api.auth.login(q('#lu').value, q('#lp').value)); } catch (x) { q('#lerr').textContent = x.message; } };
})();
