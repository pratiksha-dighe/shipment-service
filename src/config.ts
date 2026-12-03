import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().default('postgres://postgres:postgres@localhost:5433/shipments'),
  /** Direct (non-pooled) URL used only for migrations. Falls back to DATABASE_URL. */
  DATABASE_URL_UNPOOLED: z.string().optional(),
  /** Where the outbox relay POSTs shipment events. Empty string disables delivery (events stay queued). */
  EVENTS_WEBHOOK_URL: z.string().default('http://localhost:3002/events/shipment'),
  /** Shared secret sent as a Bearer token with each event. */
  EVENTS_WEBHOOK_SECRET: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return EnvSchema.parse(env);
}
