import path from 'node:path';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool, runMigrations } from './db.js';
import { httpDelivery } from './events/httpDelivery.js';
import { OutboxRelay } from './events/outboxRelay.js';
import { PgOutboxStore } from './events/pgOutbox.js';
import { createLogger } from './logger.js';
import { PgShipmentRepository } from './shipments/pgRepository.js';

// Local development: read .env if present (real environment variables win). Docker passes env directly.
try {
  process.loadEnvFile('.env');
} catch {
  // no .env file
}

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);

const pool = createPool(config.DATABASE_URL, logger);

// Migrations need a direct connection (session state, DDL), not the transaction pooler.
const migrationPool = createPool(config.DATABASE_URL_UNPOOLED ?? config.DATABASE_URL, logger, 1);
try {
  await runMigrations(migrationPool, path.resolve('migrations'), logger);
} finally {
  await migrationPool.end();
}

const relay = config.EVENTS_WEBHOOK_URL
  ? new OutboxRelay(
      new PgOutboxStore(pool),
      httpDelivery({ url: config.EVENTS_WEBHOOK_URL, secret: config.EVENTS_WEBHOOK_SECRET }),
      logger,
    )
  : undefined;
if (relay) {
  relay.start();
  logger.info({ url: config.EVENTS_WEBHOOK_URL }, 'outbox relay started');
} else {
  logger.warn('EVENTS_WEBHOOK_URL is empty: events are stored in the outbox but not delivered');
}

const app = createApp({
  logger,
  repo: new PgShipmentRepository(pool),
  readinessChecks: {
    postgres: () => pool.query('SELECT 1'),
  },
});

const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'shipment-service listening');
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  server.close();
  await relay?.stop();
  await pool.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
