const $ = id => document.getElementById(id);
async function refresh() {
  const r = await fetch('/admin/api/status');
  if (!r.ok) { $('dashboard').classList.add('hidden'); $('loginPanel').classList.remove('hidden'); return; }
  const d = await r.json(); $('loginPanel').classList.add('hidden'); $('dashboard').classList.remove('hidden');
  $('stats').textContent = `সক্রিয় রুম: ${d.activeRooms} · সংযুক্ত ফোন: ${d.connectedPhones} · সার্ভার চালু: ${d.uptimeSeconds} সেকেন্ড`;
}
$('loginForm').addEventListener('submit', async e => {
  e.preventDefault(); $('message').textContent = 'যাচাই হচ্ছে…';
  try { const r = await fetch('/admin/login', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({password:$('password').value}) }); const d=await r.json(); if(!r.ok) throw new Error(d.error || 'লগইন ব্যর্থ'); $('password').value=''; $('message').textContent=''; await refresh(); }
  catch(err) { $('message').textContent=err.message; }
});
$('logout').addEventListener('click', async()=>{ await fetch('/admin/logout',{method:'POST'}); await refresh(); });
refresh().catch(()=>{$('message').textContent='সার্ভারের সাথে যোগাযোগ করা যাচ্ছে না।';});
