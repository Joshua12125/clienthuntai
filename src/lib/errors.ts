/**
 * Application errors carry a stable machine-readable code. Tool handlers convert
 * them into MCP tool error results; anything that is not an AppError becomes
 * INTERNAL_ERROR with no internal detail exposed to the caller.
 */
export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'SUBSCRIPTION_INACTIVE'
  | 'FEATURE_NOT_IN_PLAN'
  | 'USAGE_LIMIT_REACHED'
  | 'STORAGE_LIMIT_REACHED'
  | 'RATE_LIMITED'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_ERROR'
  | 'ROBOTS_DISALLOWED'
  | 'FETCH_BLOCKED'
  | 'FETCH_FAILED'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
    /** True when the message is safe to show to the end user. */
    public readonly expose = true,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  unauthenticated: (msg = 'Authentication required') => new AppError('UNAUTHENTICATED', msg),
  forbidden: (msg = 'Not allowed') => new AppError('FORBIDDEN', msg),
  notFound: (what: string) => new AppError('NOT_FOUND', `${what} not found`),
  validation: (msg: string, details?: Record<string, unknown>) => new AppError('VALIDATION_ERROR', msg, details),
  providerNotConfigured: (capability: string) =>
    new AppError(
      'PROVIDER_NOT_CONFIGURED',
      `The ${capability} provider is not configured on this server yet, so no results can be returned. No usage was charged.`,
      { capability },
    ),
};

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}
