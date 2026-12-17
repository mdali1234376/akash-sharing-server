const $ = id => document.getElementById(id);
const setMessage = (message, error = false) => { $('message').textContent = message; $('message').classList.toggle('is-error', error); };
function formatUptime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const days = Math.floor(s / 86400), hours = Math.floor((s % 86400) / 3600), mins = Math.floor((s % 3600) / 60);
  return days ? days + 'd ' + hours + 'h' : hours ? hours + 'h ' + mins + 'm' : mins + 'm';
}
async function refresh() {
  const response = await fetch('/admin/api/status', { credentials: 'same-origin', cache: 'no-store' });
  if (response.status === 401) {
    $('dashboard').classList.add('hidden');
    $('loginPanel').classList.remove('hidden');
    $('serverState').textContent = 'Sign in required';
    return;
  }
  if (!response.ok) throw new Error('Could not load server status.');
  const data = await response.json();
  $('loginPanel').classList.add('hidden');
  $('dashboard').classList.remove('hidden');
  $('serverState').textContent = 'Connected and running';
  $('activeRooms').textContent = data.activeRooms ?? 0;
  $('connectedPhones').textContent = data.connectedPhones ?? 0;
  $('pendingRequests').textContent = data.pendingRequests ?? 0;
  $('activeLinks').textContent = data.activeLinks ?? 0;
  $('uptime').textContent = formatUptime(data.uptimeSeconds);
  $('updated').textContent = 'Updated just now';
}
$('loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('loginButton');
  button.disabled = true;
  button.textContent = 'Signing in…';
  setMessage('');
  try {
    const response = await fetch('/admin/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: $('password').value })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Sign in failed.');
    $('password').value = '';
    await refresh();
  } catch (error) {
    setMessage(error.message || 'Unable to sign in.', true);
  } finally {
    button.disabled = false;
    button.textContent = 'Sign in securely';
  }
});
$('refresh').addEventListener('click', async () => {
  const button = $('refresh');
  button.classList.add('is-loading');
  try { await refresh(); }
  catch { $('serverState').textContent = 'Connection unavailable'; $('updated').textContent = 'Refresh failed. Try again.'; }
  finally { button.classList.remove('is-loading'); }
});
$('logout').addEventListener('click', async () => {
  try { await fetch('/admin/logout', { method: 'POST', credentials: 'same-origin' }); } finally {
    $('dashboard').classList.add('hidden');
    $('loginPanel').classList.remove('hidden');
    $('password').value = '';
    setMessage('You have been signed out.');
  }
});
refresh().catch(() => setMessage('Cannot contact the server. Please refresh the page.', true));