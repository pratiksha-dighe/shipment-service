import type { IncomingMessage } from 'node:http';
import express, { type Express } from 'express';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import { correlationId } from './middleware/correlationId.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import type { ShipmentRepository } from './shipments/repository.js';
import { shipmentRoutes } from './shipments/routes.js';

export interface AppDeps {
  repo: ShipmentRepository;
  logger: Logger;
  /** Dependency checks for /ready, e.g. { postgres: () => pool.query('SELECT 1') }. */
  readinessChecks?: Record<string, () => Promise<unknown>>;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use(correlationId);
  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: (req: IncomingMessage) => (req as express.Request).correlationId,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/ready' },
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  // Liveness: the process is up.
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Readiness: the process can serve traffic (dependencies reachable).
  app.get('/ready', async (_req, res) => {
    const entries = Object.entries(deps.readinessChecks ?? {});
    const results = await Promise.all(
      entries.map(async ([name, check]) => {
        try {
          await check();
          return [name, 'ok'] as const;
        } catch {
          return [name, 'failing'] as const;
        }
      }),
    );
    const ready = results.every(([, status]) => status === 'ok');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', checks: Object.fromEntries(results) });
  });

  app.use('/shipments', shipmentRoutes(deps));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
