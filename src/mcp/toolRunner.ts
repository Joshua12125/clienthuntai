import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { CallToolResult, ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';
import type { z } from 'zod';
import { userFromAuthInfo, type AuthenticatedUser } from '../auth/verifiers.js';
import type { Deps } from '../container.js';
import { AppError, isAppError } from '../lib/errors.js';
import type { Feature, UsageMeter } from '../subscriptions/plans.js';
import type { Entitlement } from '../subscriptions/subscriptions.js';
import type { UsageReservation } from '../usage/usage.js';

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

export interface ToolContext {
  toolName: string;
  user: AuthenticatedUser;
  ent: Entitlement;
  deps: Deps;
  /** Hold usage units; they are committed if the tool succeeds and released if it fails. */
  reserve(meter: UsageMeter, units: number): Promise<UsageReservation>;
  /** Commit a reservation immediately (for work that continues in the background). */
  commitNow(r: UsageReservation): Promise<void>;
  requireFeature(feature: Feature): void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface ToolDefinition<I extends z.ZodObject<any> = z.ZodObject<any>, O extends z.ZodObject<any> = z.ZodObject<any>> {
  /** Title, description and annotations live in toolMetadata.ts. */
  name: string;
  input: I;
  output: O;
  /** Feature the user's plan must include. Omit only for account/self-service tools. */
  feature?: Feature;
  /**
   * External providers the tool cannot work without. Tools whose providers are not
   * configured are not listed (directory reviewers call every listed tool, and a tool
   * that can only fail must not be published). Any one of the listed providers suffices.
   */
  requiresAnyProvider?: ('businessSearch' | 'jobSearch')[];
  /** Usage reserved before the handler runs. Handlers can reserve more via ctx.reserve. */
  meter?: { meter: UsageMeter; units?: (args: z.infer<I>) => number };
  handler: (args: z.infer<I>, ctx: ToolContext) => Promise<z.infer<O>>;
}

export function defineTool<I extends z.ZodObject<any>, O extends z.ZodObject<any>>(def: ToolDefinition<I, O>): ToolDefinition<I, O> {
  return def;
}

function errorResult(code: string, message: string, details?: Record<string, unknown>, meta?: Record<string, unknown>): CallToolResult {
  const payload = { error: { code, message, ...(details ? { details } : {}) } };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(payload) }], ...(meta ? { _meta: meta } : {}) };
}

/**
 * Tool-level auth challenge. ChatGPT shows its account-linking UI when a tool
 * result carries `_meta["mcp/www_authenticate"]` (OpenAI Apps auth docs).
 */
export function authChallengeMeta(resourceMetadataUrl: string | undefined, description: string): Record<string, unknown> {
  const parts = [
    ...(resourceMetadataUrl ? [`resource_metadata="${resourceMetadataUrl}"`] : []),
    'error="invalid_token"',
    `error_description="${description}"`,
  ];
  return { 'mcp/www_authenticate': [`Bearer ${parts.join(', ')}`] };
}

/**
 * The single guarded path every tool call goes through:
 * authenticate -> rate limit -> resolve plan -> feature check -> reserve usage
 * -> run -> commit (or release on failure) -> audit.
 */
export async function runTool<I extends z.ZodObject<any>, O extends z.ZodObject<any>>(
  def: ToolDefinition<I, O>,
  args: z.infer<I>,
  extra: Extra,
  deps: Deps,
): Promise<CallToolResult> {
  const started = Date.now();
  const user = userFromAuthInfo(extra.authInfo);
  if (!user) {
    await deps.audit.record({ userId: null, action: def.name, outcome: 'denied', errorCode: 'UNAUTHENTICATED' });
    return errorResult(
      'UNAUTHENTICATED',
      'Please connect your ClientHunt account to use this tool.',
      undefined,
      authChallengeMeta(deps.resourceMetadataUrl, 'Sign in to ClientHunt'),
    );
  }

  const reservations: UsageReservation[] = [];
  const committed = new Set<string>();
  try {
    const rl = deps.userRateLimiter.hit(`user:${user.userId}`);
    if (!rl.allowed) {
      throw new AppError('RATE_LIMITED', `Too many requests. Try again in ${rl.retryAfterSeconds}s.`, {
        retryAfterSeconds: rl.retryAfterSeconds,
      });
    }

    const ent = await deps.entitlements.resolve(user.userId);
    if (def.feature) deps.entitlements.assertFeature(ent, def.feature);

    const ctx: ToolContext = {
      toolName: def.name,
      user,
      ent,
      deps,
      reserve: async (meter, units) => {
        const r = await deps.usage.reserve(ent, meter, units);
        reservations.push(r);
        return r;
      },
      commitNow: async (r) => {
        await deps.usage.commit(r, def.name);
        committed.add(r.id);
      },
      requireFeature: (f) => deps.entitlements.assertFeature(ent, f),
    };

    if (def.meter) await ctx.reserve(def.meter.meter, def.meter.units?.(args) ?? 1);

    const out = await def.handler(args, ctx);

    for (const r of reservations) if (!committed.has(r.id)) await deps.usage.commit(r, def.name);
    await deps.audit.record({
      userId: user.userId,
      action: def.name,
      outcome: 'success',
      meta: { plan: ent.plan.id, ms: Date.now() - started, unitsCharged: reservations.reduce((s, r) => s + r.units, 0) },
    });
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out as Record<string, unknown> };
  } catch (e) {
    for (const r of reservations) if (!committed.has(r.id)) await deps.usage.release(r);
    if (isAppError(e)) {
      const denied = ['FEATURE_NOT_IN_PLAN', 'USAGE_LIMIT_REACHED', 'STORAGE_LIMIT_REACHED', 'RATE_LIMITED', 'SUBSCRIPTION_INACTIVE', 'FORBIDDEN'].includes(e.code);
      await deps.audit.record({ userId: user.userId, action: def.name, outcome: denied ? 'denied' : 'error', errorCode: e.code });
      return errorResult(e.code, e.expose ? e.message : 'Request failed', e.expose ? e.details : undefined);
    }
    deps.logger.error({ err: e, tool: def.name, userId: user.userId }, 'tool failed');
    await deps.audit.record({ userId: user.userId, action: def.name, outcome: 'error', errorCode: 'INTERNAL_ERROR' });
    return errorResult('INTERNAL_ERROR', 'Something went wrong on our side. No usage was charged.');
  }
}
