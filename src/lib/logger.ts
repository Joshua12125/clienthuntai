import { pino, type Logger } from 'pino';

export type { Logger };

/** Paths that must never reach log output. */
const REDACT_PATHS = [
  'req.headers.authorization',
  'headers.authorization',
  'authorization',
  'token',
  'accessToken',
  'apiKey',
  '*.apiKey',
  '*.token',
  '*.password',
  '*.secret',
  'SUPABASE_SERVICE_ROLE_KEY',
];

export function createLogger(level: string, pretty = false): Logger {
  return pino({
    level,
    base: { service: 'clienthunt-mcp' },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...(pretty ? { transport: { target: 'pino-pretty', options: { colorize: true } } } : {}),
  });
}
