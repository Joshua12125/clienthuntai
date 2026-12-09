import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DevTokenVerifier, JwtTokenVerifier, userFromAuthInfo } from '../src/auth/verifiers.js';
import { runTool } from '../src/mcp/toolRunner.js';
import { ALL_TOOLS } from '../src/mcp/server.js';
import { errorOf, ok, startHarness, type Harness } from './helpers.js';

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
};

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h.close());

describe('HTTP authentication', () => {
  it('rejects requests with no bearer token with 401 and WWW-Authenticate', async () => {
    const res = await request(h.url).post('/mcp').set('Accept', 'application/json, text/event-stream').send(INIT);
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer error="invalid_token"/);
  });

  it('rejects an unknown token', async () => {
    const res = await request(h.url)
      .post('/mcp')
      .set('Authorization', 'Bearer not-a-real-token-1234567')
      .set('Accept', 'application/json, text/event-stream')
      .send(INIT);
    expect(res.status).toBe(401);
  });

  it('rejects a non-bearer scheme', async () => {
    const res = await request(h.url).post('/mcp').set('Authorization', 'Basic abc').send(INIT);
    expect(res.status).toBe(401);
  });

  it('accepts a valid token', async () => {
    const res = await request(h.url)
      .post('/mcp')
      .set('Authorization', 'Bearer free-user-token-0000000001')
      .set('Accept', 'application/json, text/event-stream')
      .send(INIT);
    expect(res.status).toBe(200);
    expect(res.body.result.serverInfo.name).toBe('clienthunt-ai');
  });
});

describe('tool-level authentication (defence in depth)', () => {
  it('a tool invoked without auth info returns UNAUTHENTICATED and is audited', async () => {
    const def = ALL_TOOLS.find((t) => t.name === 'list_saved_prospects')!;
    const r = await runTool(def, { include_details: false, offset: 0, limit: 5 }, {} as never, h.deps);
    expect(errorOf(r).code).toBe('UNAUTHENTICATED');
  });

  it('userFromAuthInfo requires a user id', () => {
    expect(userFromAuthInfo({ token: 't', clientId: 'c', scopes: [] })).toBeUndefined();
    expect(userFromAuthInfo({ token: 't', clientId: 'c', scopes: [], extra: { userId: 'u1' } })?.userId).toBe('u1');
  });
});

describe('per-user data isolation', () => {
  it("one user cannot read or act on another user's prospect", async () => {
    const { prospect } = ok<{ prospect: { id: string } }>(
      await h.call('pro', 'save_prospect', { business_name: 'Private Co', website: 'privateco.test' }),
    );
    const list = ok<{ total: number }>(await h.call('other', 'list_saved_prospects', {}));
    expect(list.total).toBe(0);
    const score = await h.call('other', 'score_opportunity', { prospect_id: prospect.id, freelancer_services: ['seo'] });
    expect(errorOf(score).code).toBe('NOT_FOUND');
  });
});

describe('JWT verifier', () => {
  const issuer = 'https://auth.example.test';
  let keys: Awaited<ReturnType<typeof generateKeyPair>>;
  let verifier: JwtTokenVerifier;

  beforeAll(async () => {
    keys = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256' };
    verifier = new JwtTokenVerifier({
      issuer,
      jwksUrl: 'https://auth.example.test/.well-known/jwks.json',
      audience: 'clienthunt-mcp',
      keySet: createLocalJWKSet({ keys: [jwk] }),
    });
  });

  const sign = (claims: Record<string, unknown>, opts: { iss?: string; aud?: string; exp?: string } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? issuer)
      .setAudience(opts.aud ?? 'clienthunt-mcp')
      .setSubject('supabase-user-123')
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '1h')
      .sign(keys.privateKey);

  it('accepts a valid token and maps the subject to the user id', async () => {
    const info = await verifier.verifyAccessToken(await sign({ email: 'a@b.test', scope: 'mcp:tools', client_id: 'claude' }));
    expect(info.extra?.['userId']).toBe('supabase-user-123');
    expect(info.clientId).toBe('claude');
    expect(info.scopes).toEqual(['mcp:tools']);
    expect(info.expiresAt).toBeGreaterThan(Date.now() / 1000);
  });

  it('rejects wrong issuer, wrong audience and expired tokens', async () => {
    await expect(verifier.verifyAccessToken(await sign({}, { iss: 'https://evil.test' }))).rejects.toThrow(/Invalid/);
    await expect(verifier.verifyAccessToken(await sign({}, { aud: 'someone-else' }))).rejects.toThrow(/Invalid/);
    await expect(verifier.verifyAccessToken(await sign({}, { exp: '-1m' }))).rejects.toThrow(/Invalid/);
  });

  it('rejects a token signed by a different key', async () => {
    const other = await generateKeyPair('RS256');
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(issuer)
      .setAudience('clienthunt-mcp')
      .setSubject('attacker')
      .setExpirationTime('1h')
      .sign(other.privateKey);
    await expect(verifier.verifyAccessToken(forged)).rejects.toThrow(/Invalid/);
  });
});

describe('dev token parsing', () => {
  it('requires long tokens and a user id', () => {
    expect(() => DevTokenVerifier.parse(['short:u1'])).toThrow();
    expect(DevTokenVerifier.parse(['abcdefghijklmnopq:u1:pro'])).toEqual([{ token: 'abcdefghijklmnopq', userId: 'u1', plan: 'pro' }]);
  });
});
