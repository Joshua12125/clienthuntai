import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Router } from 'express';
import type { AppConfig } from '../config/env.js';

/**
 * Sign-in and consent page for Supabase Auth's OAuth 2.1 server.
 *
 * When Claude or ChatGPT connects, Supabase sends the user here with
 * ?authorization_id=…. The page signs the user in (or creates an account),
 * shows which app is asking and where it will send them back, and records
 * Approve or Deny through supabase-js. Without an authorization_id it lists
 * the apps connected to the account and lets the user revoke them.
 *
 * Only the public Supabase URL and anon key reach the browser. The supabase-js
 * bundle is served from this server, so the page loads no third-party scripts.
 */

const require = createRequire(import.meta.url);
let bundle: string | undefined;
function supabaseBundle(): string {
  bundle ??= readFileSync(require.resolve('@supabase/supabase-js/dist/umd/supabase.js'), 'utf8');
  return bundle;
}

const escapeJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

export function consentHtml(nonce: string, cfg: { supabaseUrl: string; anonKey: string; supportUrl?: string }): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>ClientHunt AI · Sign in</title>
<style nonce="${nonce}">
:root{--brand:#0F766E;--ink:#1a1a1a;--muted:#5b6470;--line:#e3e6ea;--bg:#f6f8f9;--err:#b42318}
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--ink);background:var(--bg);display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px}
main{background:#fff;border:1px solid var(--line);border-radius:16px;max-width:420px;width:100%;padding:28px}
h1{font-size:20px;margin:0 0 4px}p{margin:8px 0}.muted{color:var(--muted);font-size:14px}
label{display:block;font-size:14px;margin:14px 0 4px}input{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font:inherit}
button{width:100%;padding:11px;border-radius:8px;border:1px solid var(--brand);background:var(--brand);color:#fff;font:inherit;font-weight:600;margin-top:16px;cursor:pointer}
button.secondary{background:#fff;color:var(--ink);border-color:var(--line)}button:disabled{opacity:.6;cursor:default}
.link{background:none;border:none;color:var(--brand);padding:0;margin:10px 0 0;width:auto;font-weight:500}
.box{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:14px 0;background:#fafbfc}
.err{color:var(--err);font-size:14px;margin-top:10px}.warn{color:#8a5a00;font-size:14px}
ul{padding-left:20px;margin:6px 0}.row{display:flex;justify-content:space-between;align-items:center;gap:8px;border-top:1px solid var(--line);padding:10px 0}
.row button{width:auto;margin:0;padding:6px 12px}.brand{display:flex;gap:10px;align-items:center;margin-bottom:16px}
.logo{width:32px;height:32px;border-radius:8px;background:var(--brand);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700}
[hidden]{display:none!important}.foot{margin-top:20px;font-size:13px}
</style></head>
<body><main>
<div class="brand"><div class="logo" aria-hidden="true">C</div><strong>ClientHunt AI</strong></div>
<section id="loading"><p class="muted">Loading…</p></section>

<section id="signin" hidden>
  <h1 id="signin-title">Sign in</h1>
  <p class="muted" id="signin-sub">Sign in to your ClientHunt account to continue.</p>
  <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
  <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" minlength="8" required>
  <button id="signin-btn">Sign in</button>
  <button class="link" id="toggle-mode">New to ClientHunt? Create an account</button><br>
  <button class="link" id="forgot">Forgot password?</button>
  <p class="err" id="signin-err" role="alert"></p>
</section>

<section id="newpass" hidden>
  <h1>Set a new password</h1>
  <label for="newpassword">New password</label><input id="newpassword" type="password" autocomplete="new-password" minlength="8">
  <button id="newpass-btn">Save password</button>
  <p class="err" id="newpass-err" role="alert"></p>
</section>

<section id="consent" hidden>
  <h1><span id="client-name"></span> wants to use your ClientHunt account</h1>
  <p class="muted">Signed in as <span id="user-email"></span></p>
  <div class="box">
    <p><strong>It will be able to:</strong></p>
    <ul><li>Use ClientHunt tools on your behalf</li><li>Read and change your saved prospects, drafts and activity</li><li>Use your plan's monthly allowances</li></ul>
    <p class="muted">Requested scopes: <span id="scopes"></span></p>
  </div>
  <p class="muted">After you approve, you'll be sent back to <strong id="redirect-host"></strong>.</p>
  <p class="warn" id="loopback-warn" hidden>This app runs on your own computer (a local address). Only approve if you just started this connection yourself.</p>
  <button id="approve">Approve</button>
  <button class="secondary" id="deny">Deny</button>
  <button class="link" id="switch">Not you? Sign out</button>
  <p class="err" id="consent-err" role="alert"></p>
</section>

<section id="message" hidden><h1 id="msg-title"></h1><p id="msg-body" class="muted"></p></section>

<section id="account" hidden>
  <h1>Connected apps</h1>
  <p class="muted">Signed in as <span id="acct-email"></span>. Apps you've connected to ClientHunt:</p>
  <div id="grants"></div>
  <button class="secondary" id="signout">Sign out</button>
</section>
<p class="muted foot" id="foot">By continuing you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.</p>
</main>
<script nonce="${nonce}" src="/oauth/assets/supabase.js"></script>
<script nonce="${nonce}">
(function(){
  var CFG = ${escapeJson(cfg)};
  var sb = supabase.createClient(CFG.supabaseUrl, CFG.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' } });
  var params = new URLSearchParams(location.search);
  var authorizationId = params.get('authorization_id');
  var creating = false;
  var $ = function(id){ return document.getElementById(id); };
  function show(id){ ['loading','signin','newpass','consent','message','account'].forEach(function(s){ $(s).hidden = s !== id; }); }
  function msg(title, body){ $('msg-title').textContent = title; $('msg-body').textContent = body; show('message'); }
  function setBusy(btn, busy){ btn.disabled = busy; }
  function hostOf(u){ try { return new URL(u).host; } catch(e){ return u; } }
  function isLoopback(u){ try { var h = new URL(u).hostname; return h === 'localhost' || h === '127.0.0.1' || h === '[::1]'; } catch(e){ return false; } }
  function returnUrl(){ return location.origin + location.pathname + (authorizationId ? '?authorization_id=' + encodeURIComponent(authorizationId) : ''); }

  async function start(){
    var s = (await sb.auth.getSession()).data.session;
    if (!s) { show('signin'); return; }
    if (authorizationId) await loadConsent(s); else await loadAccount(s);
  }

  async function loadConsent(session){
    var res = await sb.auth.oauth.getAuthorizationDetails(authorizationId);
    if (res.error) { msg('This sign-in link has expired', 'Go back to Claude or ChatGPT and connect ClientHunt again.'); return; }
    var d = res.data;
    if (!d.authorization_id && d.redirect_url) { location.assign(d.redirect_url); return; }
    $('client-name').textContent = (d.client && d.client.name) || 'An app';
    $('user-email').textContent = (d.user && d.user.email) || session.user.email || '';
    $('scopes').textContent = d.scope || 'none';
    $('redirect-host').textContent = hostOf(d.redirect_uri);
    $('loopback-warn').hidden = !isLoopback(d.redirect_uri);
    show('consent');
  }

  async function decide(approve){
    var btns = [$('approve'), $('deny')]; btns.forEach(function(b){ setBusy(b, true); });
    var fn = approve ? sb.auth.oauth.approveAuthorization : sb.auth.oauth.denyAuthorization;
    var res = await fn.call(sb.auth.oauth, authorizationId, { skipBrowserRedirect: true });
    if (res.error || !res.data || !res.data.redirect_url) {
      $('consent-err').textContent = 'Something went wrong. Please try connecting again.';
      btns.forEach(function(b){ setBusy(b, false); });
      return;
    }
    location.assign(res.data.redirect_url);
  }

  async function loadAccount(session){
    $('acct-email').textContent = session.user.email || '';
    var wrap = $('grants'); wrap.textContent = '';
    var res = await sb.auth.oauth.listGrants();
    var grants = (res.data || []);
    if (!grants.length) { var p = document.createElement('p'); p.className = 'muted'; p.textContent = 'No apps connected yet.'; wrap.appendChild(p); }
    grants.forEach(function(g){
      var row = document.createElement('div'); row.className = 'row';
      var name = document.createElement('span'); name.textContent = (g.client && g.client.name) || 'App';
      var btn = document.createElement('button'); btn.className = 'secondary'; btn.textContent = 'Disconnect';
      btn.addEventListener('click', async function(){ setBusy(btn, true); await sb.auth.oauth.revokeGrant({ clientId: g.client.id }); loadAccount(session); });
      row.appendChild(name); row.appendChild(btn); wrap.appendChild(row);
    });
    show('account');
  }

  $('toggle-mode').addEventListener('click', function(){
    creating = !creating;
    $('signin-title').textContent = creating ? 'Create your ClientHunt account' : 'Sign in';
    $('signin-btn').textContent = creating ? 'Create account' : 'Sign in';
    $('toggle-mode').textContent = creating ? 'Already have an account? Sign in' : 'New to ClientHunt? Create an account';
    $('password').setAttribute('autocomplete', creating ? 'new-password' : 'current-password');
    $('signin-err').textContent = '';
  });

  $('signin-btn').addEventListener('click', async function(){
    var email = $('email').value.trim(), password = $('password').value;
    $('signin-err').textContent = '';
    if (!email || password.length < 8) { $('signin-err').textContent = 'Enter your email and a password of at least 8 characters.'; return; }
    setBusy($('signin-btn'), true);
    var res = creating
      ? await sb.auth.signUp({ email: email, password: password, options: { emailRedirectTo: returnUrl() } })
      : await sb.auth.signInWithPassword({ email: email, password: password });
    setBusy($('signin-btn'), false);
    if (res.error) { $('signin-err').textContent = res.error.message; return; }
    if (creating && !res.data.session) { msg('Check your email', 'We sent a confirmation link to ' + email + '. Open it on this device to finish connecting.'); return; }
    start();
  });

  $('forgot').addEventListener('click', async function(){
    var email = $('email').value.trim();
    if (!email) { $('signin-err').textContent = 'Enter your email first.'; return; }
    await sb.auth.resetPasswordForEmail(email, { redirectTo: returnUrl() });
    msg('Check your email', 'If an account exists for ' + email + ', we sent a link to reset the password.');
  });

  sb.auth.onAuthStateChange(function(event){ if (event === 'PASSWORD_RECOVERY') show('newpass'); });
  $('newpass-btn').addEventListener('click', async function(){
    var pw = $('newpassword').value;
    if (pw.length < 8) { $('newpass-err').textContent = 'Use at least 8 characters.'; return; }
    var res = await sb.auth.updateUser({ password: pw });
    if (res.error) { $('newpass-err').textContent = res.error.message; return; }
    start();
  });

  $('approve').addEventListener('click', function(){ decide(true); });
  $('deny').addEventListener('click', function(){ decide(false); });
  $('switch').addEventListener('click', async function(){ await sb.auth.signOut(); show('signin'); });
  $('signout').addEventListener('click', async function(){ await sb.auth.signOut(); show('signin'); });

  start().catch(function(){ msg('Something went wrong', 'Please reload the page or try connecting again.'); });
})();
</script>
</body></html>`;
}

export function consentRouter(config: AppConfig): Router {
  const router = Router();
  const supabaseUrl = config.SUPABASE_URL!.replace(/\/$/, '');
  router.get('/oauth/assets/supabase.js', (_req, res) => {
    res.set({ 'Cache-Control': 'public, max-age=86400', 'Content-Type': 'application/javascript; charset=utf-8' }).send(supabaseBundle());
  });
  for (const path of ['/oauth/consent', '/account']) {
    router.get(path, (_req, res) => {
      const nonce = randomBytes(16).toString('base64');
      res.set({
        'Content-Security-Policy': [
          "default-src 'none'",
          `script-src 'self' 'nonce-${nonce}'`,
          `style-src 'nonce-${nonce}'`,
          `connect-src ${supabaseUrl}`,
          "img-src 'self' data:",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'none'",
        ].join('; '),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      res.type('html').send(consentHtml(nonce, { supabaseUrl, anonKey: config.SUPABASE_ANON_KEY! }));
    });
  }
  return router;
}
