/**
 * Browser check of the sign-in + consent page against a mocked Supabase Auth API.
 * Needs a running server with SERVE_CONSENT_PAGE=true and SUPABASE_URL=https://fakeproj.supabase.co,
 * and Playwright with Chromium installed. Usage: node scripts/e2e-consent.mjs http://127.0.0.1:3995
 */
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://127.0.0.1:3995';
const SUPA = 'https://fakeproj.supabase.co/auth/v1';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', email: 'joshy@test.dev', exp, aud: 'authenticated', role: 'authenticated' })}.sig`;
const user = { id: 'u1', email: 'joshy@test.dev', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
page.on('pageerror', (e) => problems.push(String(e)));
const calls = [];
await page.route(`${SUPA}/**`, async (route) => {
  const url = new URL(route.request().url());
  const path = url.pathname.replace('/auth/v1', '');
  calls.push(`${route.request().method()} ${path}`);
  const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  if (path === '/token') return json({ access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r1', user });
  if (path === '/user') return json(user);
  if (path === '/oauth/authorizations/auth123') return json({ authorization_id: 'auth123', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', client: { id: 'c1', name: 'Claude', uri: '', logo_uri: '' }, user: { id: 'u1', email: 'joshy@test.dev' }, scope: 'openid email profile' });
  if (path === '/oauth/authorizations/auth123/consent') {
    const action = JSON.parse(route.request().postData() ?? '{}').action;
    return json({ redirect_url: `https://claude.ai/api/mcp/auth_callback?${action === 'approve' ? 'code=xyz' : 'error=access_denied'}&state=s` });
  }
  if (path === '/user/oauth/grants') return json([{ client: { id: 'c1', name: 'Claude', uri: '', logo_uri: '' }, scopes: ['openid'], granted_at: new Date().toISOString() }]);
  return json({}, 404);
});
await page.route('https://claude.ai/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: 'callback reached' }));

const step = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) process.exitCode = 1; };

await page.goto(`${base}/oauth/consent?authorization_id=auth123`);
await page.waitForSelector('#signin:not([hidden])', { timeout: 10000 });
step('unsigned user sees the sign-in form', true);
await page.fill('#email', 'joshy@test.dev');
await page.fill('#password', 'correct-horse-battery');
await page.click('#signin-btn');
await page.waitForSelector('#consent:not([hidden])', { timeout: 10000 });
step('consent shows the client name', (await page.textContent('#client-name')) === 'Claude');
step('consent shows the redirect host', (await page.textContent('#redirect-host')) === 'claude.ai');
step('consent shows the signed-in email', (await page.textContent('#user-email')) === 'joshy@test.dev');
step('no loopback warning for claude.ai', await page.isHidden('#loopback-warn'));
await Promise.all([page.waitForURL(/claude\.ai\/api\/mcp\/auth_callback\?code=xyz/, { timeout: 10000 }), page.click('#approve')]);
step('approve sends the user back with an authorization code', page.url().includes('code=xyz'));

await page.goto(`${base}/account`);
await page.waitForSelector('#account:not([hidden])', { timeout: 10000 });
step('account page lists connected apps', (await page.textContent('#grants')).includes('Claude'));

step('no console errors or CSP violations', problems.length === 0);
if (problems.length) console.log(problems);
console.log('Supabase calls:', calls.join(', '));
await browser.close();
