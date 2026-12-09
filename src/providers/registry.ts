import dns from 'node:dns/promises';
import type { AppConfig } from '../config/env.js';
import type { Logger } from '../lib/logger.js';
import type { MxResolver, ProviderRegistry } from './types.js';
import { SafeWebFetcher } from './website/safeFetcher.js';
import { CompositeBusinessSearch } from './business/composite.js';
import { FoursquareProvider } from './business/foursquare.js';
import { OpenStreetMapProvider } from './business/openstreetmap.js';
import type { BusinessSearchProvider, JobSearchProvider } from './types.js';
import { CompositeJobSearch, HimalayasBoard, JobicyBoard, RemoteOkBoard } from './jobs/boards.js';

export const systemMxResolver: MxResolver = {
  resolveMx: (domain) => dns.resolveMx(domain),
};

/**
 * Builds the provider registry from configuration. Business search uses Foursquare
 * and/or OpenStreetMap; job search uses Himalayas, Remote OK and/or Jobicy. Mailbox
 * verification vendors are not integrated yet, so that stays null even if keys are present. Adding one means writing an
 * adapter for its interface in providers/types.ts and wiring it in below.
 */
export function buildProviders(config: AppConfig, logger: Logger): ProviderRegistry {
  for (const [name, key] of [
    ['EMAIL_VERIFICATION_PROVIDER', config.EMAIL_VERIFICATION_PROVIDER],
  ] as const) {
    if (key) logger.warn({ setting: name, value: key }, 'provider configured but no adapter exists yet; capability stays disabled');
  }
  const business: BusinessSearchProvider[] = config.BUSINESS_SEARCH_PROVIDERS.map((name) =>
    name === 'foursquare'
      ? new FoursquareProvider({
          apiKey: config.FOURSQUARE_API_KEY!,
          apiVersion: config.FOURSQUARE_API_VERSION,
          logger,
          ...(config.FOURSQUARE_BASE_URL ? { baseUrl: config.FOURSQUARE_BASE_URL } : {}),
        })
      : new OpenStreetMapProvider({
          contactEmail: config.OSM_CONTACT_EMAIL!,
          userAgent: config.CRAWLER_USER_AGENT,
          logger,
          ...(config.OSM_OVERPASS_URL ? { overpassUrl: config.OSM_OVERPASS_URL } : {}),
          ...(config.OSM_NOMINATIM_URL ? { nominatimUrl: config.OSM_NOMINATIM_URL } : {}),
        }),
  );
  const ua = config.CRAWLER_USER_AGENT;
  const boards: JobSearchProvider[] = config.JOB_SEARCH_PROVIDERS.map((name) =>
    name === 'himalayas'
      ? new HimalayasBoard({ userAgent: ua, logger, ...(config.HIMALAYAS_API_URL ? { url: config.HIMALAYAS_API_URL } : {}) })
      : name === 'remoteok'
        ? new RemoteOkBoard({ userAgent: ua, logger, ...(config.REMOTEOK_API_URL ? { url: config.REMOTEOK_API_URL } : {}) })
        : new JobicyBoard({ userAgent: ua, logger, ...(config.JOBICY_API_URL ? { url: config.JOBICY_API_URL } : {}) }),
  );
  return {
    businessSearch: business.length ? new CompositeBusinessSearch(business, logger) : null,
    jobSearch: boards.length ? new CompositeJobSearch(boards, logger) : null,
    emailVerification: null,
    webFetcher: new SafeWebFetcher({
      userAgent: config.CRAWLER_USER_AGENT,
      timeoutMs: config.CRAWLER_TIMEOUT_MS,
      maxBytes: config.CRAWLER_MAX_BYTES,
      allowPrivateNetworks: config.CRAWLER_ALLOW_PRIVATE_NETWORKS,
    }),
    mx: systemMxResolver,
  };
}
