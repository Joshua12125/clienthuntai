import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JwtTokenVerifier } from '../src/auth/verifiers.js';
import { loadConfig } from '../src/config/env.js';
import { startHarness, type Harness } from './helpers.js';

describe('Supabase Auth configuration', () => {
  it('derives the issuer and JWKS from SUPABASE_URL', () => {
    const c = loadConfig({ SUPABASE_URL: 'https://abcd.supabase.co/', SUPABASE_ANON_KEY: 'anon' });
    expect(c.AUTH_ISSUER).toBe('https://abcd.supabase.co/auth/v1');
    expect(c.AUTH_JWKS_URL).toBe('https://abcd.supabase.co/auth/v1/.well-known/jwks.json');
  });
  it('requires a database URL for postgres storage and Supabase keys for the consent page', () => {
    expect(() => loadConfig({ AUTH_MODE: 'dev', STORAGE_DRIVER: 'postgres' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ AUTH_MODE: 'dev', SERVE_CONSENT_PAGE: 'true' })).toThrow(/SUPABASE_ANON_KEY/);
  });
});

describe('Supabase access tokens', () => {
  const issuer = 'https://abcd.supabase.co/auth/v1';
  let keys: Awaited<ReturnType<typeof generateKeyPair>>;
  let verifier: JwtTokenVerifier;
  beforeAll(async () => {
    keys = await generateKeyPair('ES256');
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k', alg: 'ES256' };
    verifier = new JwtTokenVerifier({ issuer, jwksUrl: `${issuer}/.well-known/jwks.json`, keySet: createLocalJWKSet({ keys: [jwk] }) });
  });
  const token = (claims: Record<string, unknown>, sub?: string) => {
    const t = new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k' }).setIssuer(issuer).setExpirationTime('1h');
    return (sub ? t.setSubject(sub) : t).sign(keys.privateKey);
  };

  it('accepts a user OAuth token and reads the client', async () => {
    const info = await verifier.verifyAccessToken(await token({ role: 'authenticated', client_id: 'claude-client', email: 'a@b.test' }, 'user-1'));
    expect(info.extra).toMatchObject({ userId: 'user-1', email: 'a@b.test' });
    expect(info.clientId).toBe('claude-client');
  });
  it('falls back to the user_id claim', async () => {
    const info = await verifier.verifyAccessToken(await token({ role: 'authenticated', user_id: 'user-2' }));
    expect(info.extra?.['userId']).toBe('user-2');
  });
  it('rejects anon and service_role tokens', async () => {
    await expect(verifier.verifyAccessToken(await token({ role: 'service_role' }, 'x'))).rejects.toThrow(/not a user token/);
    await expect(verifier.verifyAccessToken(await token({ role: 'anon' }))).rejects.toThrow();
  });
});

describe('sign-in and consent page', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ config: { SERVE_CONSENT_PAGE: 'true', SUPABASE_URL: 'https://abcd.supabase.co', SUPABASE_ANON_KEY: 'public-anon-key' } });
  });
  afterAll(async () => h.close());

  it('serves the page with a strict nonce-based CSP and only public keys', async () => {
    const res = await request(h.url).get('/oauth/consent?authorization_id=abc');
    expect(res.status).toBe(200);
    const csp = res.headers['content-security-policy'] as string;
    const nonce = csp.match(/'nonce-([^']+)'/)![1]!;
    expect(csp).toContain("connect-src https://abcd.supabase.co");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(res.text).toContain(`nonce="${nonce}"`);
    expect(res.text).toContain('public-anon-key');
    expect(res.text).not.toMatch(/service_role|DATABASE_URL|BACHS/);
    expect(res.headers['cache-control']).toBe('no-store');
  });
  it('uses a fresh nonce for every request', async () => {
    const a = (await request(h.url).get('/oauth/consent')).headers['content-security-policy'];
    const b = (await request(h.url).get('/oauth/consent')).headers['content-security-policy'];
    expect(a).not.toBe(b);
  });
  it('serves supabase-js from this server', async () => {
    const res = await request(h.url).get('/oauth/assets/supabase.js');
    expect(res.status).toBe(200);
    expect(res.text).toContain('createClient');
  });
  it('is off unless enabled', async () => {
    const plain = await startHarness();
    try {
      expect((await request(plain.url).get('/oauth/consent')).status).toBe(404);
    } finally {
      await plain.close();
    }
  });
});
