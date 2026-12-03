import { pino } from 'pino';
import { createApp, type AppDeps } from '../src/app.js';
import { InMemoryShipmentRepository } from '../src/shipments/memoryRepository.js';

export function buildTestApp(overrides: Partial<AppDeps> = {}) {
  const repo = new InMemoryShipmentRepository();
  const app = createApp({ repo, logger: pino({ level: 'silent' }), ...overrides });
  return { app, repo, outbox: repo.outbox };
}

export const validShipment = {
  senderName: 'Acme Corp',
  recipientName: 'Jane Doe',
  origin: 'Pune',
  destination: 'Mumbai',
  weightKg: 2.5,
};
