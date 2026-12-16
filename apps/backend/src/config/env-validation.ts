import { z } from 'zod';

const secretPlaceholderValues = new Set([
  'replace-with-a-strong-database-password',
  'replace-with-at-least-32-random-characters',
  'replace-with-exactly-64-hex-characters',
  'replace-with-a-long-unique-admin-password',
  'change_me_to_a_long_random_string_at_least_32_chars_long',
  'change_me_to_a_long_random_string',
]);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    HOST: z.string().default('0.0.0.0'),
    DATABASE_URL: z.string().min(1),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    DB_SSL_CA_PEM: z.string().optional(),
    DB_SSL_SERVERNAME: z.string().optional(),
    JWT_SECRET: z.string().min(32),
    MASTER_ENCRYPTION_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/, {
      message: 'must be exactly 64 hexadecimal characters',
    }),
    ADMIN_CORS_ORIGINS: z.string().default('http://localhost:5173'),
    APP_EDITION: z.enum(['lite', 'pro']).default('pro'),
    ENTITLEMENT_PROVIDER: z.enum(['community', 'cloud']).default('community'),
    ENTITLEMENT_POLICY_VERSION: z.string().min(1).default('community-v1'),
    CLOUD_TENANT_PLANS: z.string().optional(),
    UPLOADS_DIR: z.string().default('./uploads'),
    APP_URL: z.string().url().default('http://localhost:3000'),
    PUBLIC_BASE_URL: z.string().url().optional(),
    // Phase 3 — Knowledge Indexing
    OPENAI_API_KEY: z.string().default(''),
    QDRANT_URL: z.string().default('http://localhost:6333'),
    QDRANT_API_KEY: z.string().optional(),
    MAX_DOCUMENT_SIZE_MB: z.coerce.number().int().positive().default(50),
    START_BACKGROUND_WORKERS: z
      .string()
      .trim()
      .pipe(z.stringbool({ truthy: ['true', '1', 'yes'], falsy: ['false', '0', 'no'] }))
      .default(false),
    // Phase 4 — Chat Engine
    OPENROUTER_BASE_URL: z.string().url().default('https://openrouter.ai/api/v1'),
    OPENROUTER_API_KEY: z.string().default(''),
    // Optional dedicated key for embeddings on OpenRouter (allows separate rate-limit/budget)
    OPENROUTER_EMBEDDING_API_KEY: z.string().default(''),
    // Phase 5 — STT
    DEEPGRAM_API_KEY: z.string().default(''),
    // Deployment — cron trigger secret (used by Passenger / external scheduler)
    CRON_SECRET: z.string().min(32).optional(),
  })
  .superRefine((value, ctx) => {
    if (Boolean(value.DB_SSL_CA_PEM) !== Boolean(value.DB_SSL_SERVERNAME)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DB_SSL_CA_PEM'],
        message: 'DB_SSL_CA_PEM and DB_SSL_SERVERNAME must be set together',
      });
    }
    if (value.DB_SSL_CA_PEM && !value.DB_SSL_CA_PEM.includes('-----BEGIN CERTIFICATE-----')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DB_SSL_CA_PEM'],
        message: 'must contain a PEM certificate',
      });
    }

    for (const [key, candidate] of Object.entries({
      JWT_SECRET: value.JWT_SECRET,
      MASTER_ENCRYPTION_KEY: value.MASTER_ENCRYPTION_KEY,
      CRON_SECRET: value.CRON_SECRET,
    })) {
      if (candidate && secretPlaceholderValues.has(candidate)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: 'must be replaced with a unique random value',
        });
      }
    }

    const adminOrigins = value.ADMIN_CORS_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
    if (adminOrigins.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ADMIN_CORS_ORIGINS'],
        message: 'must include at least one trusted admin origin',
      });
    }
    for (const origin of adminOrigins) {
      if (origin === '*') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_CORS_ORIGINS'],
          message: 'cannot include wildcard origins',
        });
        continue;
      }
      try {
        const parsed = new URL(origin);
        if (parsed.origin !== origin.replace(/\/+$/, '')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['ADMIN_CORS_ORIGINS'],
            message: `origin must not include a path: ${origin}`,
          });
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_CORS_ORIGINS'],
          message: `invalid URL origin: ${origin}`,
        });
      }
    }

    if (value.NODE_ENV === 'production' && value.CLOUD_TENANT_PLANS?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CLOUD_TENANT_PLANS'],
        message: 'is a dev/test fallback and must not be set in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(input: NodeJS.ProcessEnv): Env {
  return envSchema.parse(input);
}

export function formatEnvIssues(error: z.ZodError): string[] {
  return Object.entries(z.flattenError(error).fieldErrors).flatMap(([key, errors]) => {
    if (!Array.isArray(errors) || errors.length === 0) return [];
    return [`  ${key}: ${errors.join(', ')}`];
  });
}
