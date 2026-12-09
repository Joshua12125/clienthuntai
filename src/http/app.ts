import express, { type NextFunction, type Request, type Response } from 'express';
import { hostHeaderValidation, localhostHostValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { Deps } from '../container.js';
import { createMcpServer, SERVER_INFO } from '../mcp/server.js';
import { billingRouter } from './billingRoutes.js';
import { publicDocumentRouter } from './publicDocs.js';
import { consentRouter } from './consentPage.js';

function jsonRpcError(res: Response, status: number, code: number, message: string) {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

/**
 * HTTP surface: one MCP endpoint (Streamable HTTP, stateless), a health check
 * and OAuth Protected Resource Metadata so MCP clients (Claude, ChatGPT) can
 * discover the authorization server. No web pages are served.
 */
export function createHttpApp(deps: Deps, verifier: OAuthTokenVerifier) {
  const { config, logger } = deps;
  // Same protections as the SDK's createMcpExpressApp (DNS-rebinding Host checks),
  // but without its global JSON parser: the Bachs webhook needs the raw body to verify
  // its signature, so each route chooses its own body parser.
  const app = express();
  // Health checks from the host platform (and Docker) arrive with internal Host
  // headers, so /healthz is answered before the Host check. It reveals nothing.
  const hostCheck = config.ALLOWED_HOSTS.length
    ? hostHeaderValidation(config.ALLOWED_HOSTS)
    : ['127.0.0.1', 'localhost', '::1'].includes(config.HOST)
      ? localhostHostValidation()
      : null;
  if (hostCheck) app.use((req, res, next) => (req.path === '/healthz' ? next() : hostCheck(req, res, next)));
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    next();
  });

  // Per-IP limit applies before authentication to blunt brute-force and floods.
  app.use((req, res, next) => {
    const rl = deps.ipRateLimiter.hit(`ip:${req.ip}`);
    if (!rl.allowed) {
      res.set('Retry-After', String(rl.retryAfterSeconds));
      return jsonRpcError(res, 429, -32000, 'Too many requests');
    }
    next();
  });

  app.get('/healthz', async (_req, res) => {
    let database: 'ok' | 'error' | 'memory' = 'memory';
    if (deps.db) {
      try {
        await Promise.race([deps.db.tx('system', (q) => q('select 1')), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
        database = 'ok';
      } catch {
        database = 'error';
      }
    }
    res.status(database === 'error' ? 503 : 200).json({ status: database === 'error' ? 'degraded' : 'ok', service: 'clienthunt-mcp', version: SERVER_INFO.version, database });
  });

  // ChatGPT domain verification: the exact token as plain text, nothing else.
  app.get('/.well-known/openai-apps-challenge', (_req, res) => {
    if (!config.OPENAI_APPS_CHALLENGE_TOKEN) return res.status(404).type('text/plain').send('Not found');
    res.type('text/plain').send(config.OPENAI_APPS_CHALLENGE_TOKEN);
  });

  // OAuth 2.0 Protected Resource Metadata (RFC 9728). Claude and ChatGPT read this
  // to find the authorization server. `resource` must equal the MCP URL exactly.
  const mcpUrl = config.PUBLIC_MCP_URL ? new URL(config.PUBLIC_MCP_URL) : undefined;
  const resourceMetadataUrl = config.AUTH_MODE === 'jwt' ? deps.resourceMetadataUrl : undefined;
  if (mcpUrl && resourceMetadataUrl) {
    const metadata = {
      resource: config.PUBLIC_MCP_URL!,
      // Claude uses only the first entry, so list exactly one issuer.
      authorization_servers: [config.AUTH_AUTHORIZATION_SERVER_URL ?? config.AUTH_ISSUER!],
      bearer_methods_supported: ['header'],
      resource_name: 'ClientHunt AI',
      ...(config.AUTH_SCOPES_SUPPORTED.length ? { scopes_supported: config.AUTH_SCOPES_SUPPORTED } : {}),
      ...(config.DOCS_URL ? { resource_documentation: config.DOCS_URL } : {}),
    };
    const paths = [...new Set([new URL(resourceMetadataUrl).pathname, '/.well-known/oauth-protected-resource'])];
    const cors = (_req: Request, res: Response, next: NextFunction) => {
      res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Cache-Control': 'public, max-age=3600' });
      next();
    };
    app.options(paths, cors, (_req, res) => {
      res.status(204).end();
    });
    app.get(paths, cors, (_req, res) => {
      res.json(metadata);
    });
  }

  if (config.SERVE_LEGAL_PAGES) app.use(publicDocumentRouter(config));
  if (config.SERVE_CONSENT_PAGE) app.use(consentRouter(config));

  const auth = requireBearerAuth({
    verifier,
    ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}),
    ...(config.AUTH_REQUIRED_SCOPES.length ? { requiredScopes: config.AUTH_REQUIRED_SCOPES } : {}),
  });

  app.use(billingRouter(deps, auth));

  app.post('/mcp', express.json({ limit: '1mb' }), auth, async (req: Request, res: Response) => {
    // Stateless mode: a fresh server + transport per request. No session state is
    // kept in memory, so any replica can serve any request.
    const server = createMcpServer(deps);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error({ err }, 'mcp request failed');
      if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal server error');
    }
  });

  // Stateless server: no server-initiated streams or sessions to delete.
  app.get('/mcp', (_req, res) => jsonRpcError(res, 405, -32000, 'Method not allowed'));
  app.delete('/mcp', (_req, res) => jsonRpcError(res, 405, -32000, 'Method not allowed'));

  app.use((_req, res) => jsonRpcError(res, 404, -32601, 'Not found'));

  // Malformed JSON and other unhandled errors never leak stack traces.
  app.use((err: Error & { type?: string; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === 'entity.parse.failed') return jsonRpcError(res, 400, -32700, 'Parse error');
    if (err.type === 'entity.too.large') return jsonRpcError(res, 413, -32600, 'Request too large');
    logger.error({ err }, 'unhandled http error');
    jsonRpcError(res, 500, -32603, 'Internal server error');
  });

  return app;
}
