/**
 * Admin dashboard page (functional prototype).
 *
 * The owner's diagram draws this as a "React Dashboard". This
 * prototype serves the same sections as ONE vanilla-JS page
 * with no build step, from this template string — the data all comes
 * from the auth-protected /api/admin/* JSON APIs in src/index.ts.
 * A React rewrite is a front-end swap only (OWNER/LATER in
 * docs/ARCHITECTURE.md); the APIs are the contract.
 *
 * The page itself contains no data. On load it asks for the device
 * bearer token (kept in localStorage on the operator's browser) and
 * sends it as Authorization: Bearer on every API call.
 */

export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open-Call Admin</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; background: #0f172a; color: #e2e8f0; }
  h1 { font-size: 1.4rem; } h2 { font-size: 1.05rem; margin-top: 2rem; }
  section { background: #1e293b; border-radius: 8px; padding: 1rem 1.25rem; margin-top: 1rem; }
  table { border-collapse: collapse; width: 100%; } td, th { text-align: left; padding: 0.3rem 0.6rem; border-bottom: 1px solid #334155; }
  pre { white-space: pre-wrap; word-break: break-word; }
  button { margin-left: 0.5rem; }
  .muted { color: #94a3b8; }
  .pill { display: inline-block; padding: 0.05rem 0.55rem; border-radius: 999px; font-size: 0.85rem; border: 1px solid #334155; }
  .pill-ok { background: #14532d; color: #bbf7d0; }
  .pill-bad { background: #7f1d1d; color: #fecaca; }
  .pill-muted { background: #334155; color: #cbd5e1; }
</style>
</head>
<body>
<h1>Open-Call Admin Dashboard</h1>
<p class="muted">Data comes from the authenticated /api/admin/* APIs. The page shell itself holds no data.</p>
<p>
  <label>Bearer token: <input id="token" type="password" size="40" autocomplete="off"></label>
  <button id="save">Save + refresh</button>
  <span id="status" class="muted"></span>
</p>

<section>
  <h2>NepVoice AI</h2>
  <div id="nepvoice"><p class="muted">Loading…</p></div>
</section>

<section>
  <h2>Live Calls</h2>
  <div id="live-calls"><p class="muted">Loading…</p></div>
</section>

<section>
  <h2>Call Analytics</h2>
  <div id="analytics"><p class="muted">Loading…</p></div>
</section>

<section>
  <h2>Customer Management</h2>
  <div id="customers"><p class="muted">Loading…</p></div>
</section>

<section>
  <h2>AI Models / Quotas / Settings</h2>
  <div id="models"><p class="muted">Loading…</p></div>
</section>

<script>
  var tokenInput = document.getElementById('token');
  tokenInput.value = localStorage.getItem('opencall-admin-token') || '';
  document.getElementById('save').addEventListener('click', function () {
    localStorage.setItem('opencall-admin-token', tokenInput.value);
    refresh();
  });
  function headers() {
    return { 'Authorization': 'Bearer ' + tokenInput.value };
  }
  function render(id, data) {
    document.getElementById(id).innerHTML = '<pre>' + JSON.stringify(data, null, 2).replace(/</g, '&lt;') + '</pre>';
  }
  function fail(id, err) {
    document.getElementById(id).innerHTML = '<p>Failed: ' + String(err).replace(/</g, '&lt;') + '</p>';
  }
  async function load(id, url) {
    try {
      var res = await fetch(url, { headers: headers() });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      render(id, await res.json());
    } catch (err) { fail(id, err); }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }
  function pill(status) {
    if (status === 'connected') return '<span class="pill pill-ok">Connected</span>';
    if (status === 'unreachable') return '<span class="pill pill-bad">Unreachable</span>';
    return '<span class="pill pill-muted">Not configured</span>';
  }
  function renderNepvoice(data) {
    var sourceText = data.source === 'admin' ? 'Admin setting' : (data.source === 'env' ? '.env (NEPVOICE_URL)' : '—');
    var html = '';
    html += '<p>Active engine: <strong>' + esc(data.engine) + '</strong> &nbsp; Status: ' + pill(data.status) + '</p>';
    html += '<p>Service URL: ' + (data.effectiveUrl ? esc(data.effectiveUrl) : '<span class="muted">not configured</span>') +
      ' <span class="muted">(source: ' + esc(sourceText) + ')</span></p>';
    if (data.detail) html += '<p class="muted">Health check: ' + esc(data.detail) + '</p>';
    html += '<p><label>NepVoice service URL: <input id="nepvoice-url" type="text" size="36" value="' +
      esc(data.effectiveUrl || '') + '" placeholder="http://127.0.0.1:9100"></label>' +
      ' <button id="nepvoice-connect">Connect</button>';
    if (data.source === 'admin') html += ' <button id="nepvoice-disconnect">Disconnect</button>';
    html += '</p><p id="nepvoice-msg" class="muted"></p>';
    document.getElementById('nepvoice').innerHTML = html;
    document.getElementById('nepvoice-connect').addEventListener('click', connectNepvoice);
    var disc = document.getElementById('nepvoice-disconnect');
    if (disc) disc.addEventListener('click', disconnectNepvoice);
  }
  async function loadNepvoice() {
    try {
      var res = await fetch('/api/admin/nepvoice', { headers: headers() });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      renderNepvoice(await res.json());
    } catch (err) { fail('nepvoice', err); }
  }
  async function connectNepvoice() {
    var url = document.getElementById('nepvoice-url').value;
    var msg = document.getElementById('nepvoice-msg');
    msg.textContent = 'Probing ' + url + ' …';
    try {
      var res = await fetch('/api/admin/nepvoice/connect', {
        method: 'POST',
        headers: Object.assign({}, headers(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ url: url })
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      renderNepvoice(data);
      document.getElementById('nepvoice-msg').textContent = 'Connected — new calls now use this NepVoice service.';
    } catch (err) {
      msg.textContent = 'Connect failed: ' + String(err && err.message ? err.message : err);
    }
  }
  async function disconnectNepvoice() {
    try {
      var res = await fetch('/api/admin/nepvoice/disconnect', { method: 'POST', headers: headers() });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      renderNepvoice(await res.json());
    } catch (err) {
      var msg = document.getElementById('nepvoice-msg');
      if (msg) msg.textContent = 'Disconnect failed: ' + String(err && err.message ? err.message : err);
    }
  }
  function refresh() {
    document.getElementById('status').textContent = 'Refreshing…';
    Promise.all([
      loadNepvoice(),
      load('live-calls', '/api/admin/live-calls'),
      load('analytics', '/api/admin/analytics'),
      load('customers', '/api/admin/customers'),
      load('models', '/api/admin/models')
    ]).then(function () { document.getElementById('status').textContent = 'Updated ' + new Date().toLocaleTimeString(); });
  }
  refresh();
</script>
</body>
</html>
`;
