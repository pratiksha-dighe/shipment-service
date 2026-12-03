import { z } from 'zod';

export const ShipmentStatus = z.enum([
  'CREATED',
  'PICKED_UP',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
]);
export type ShipmentStatus = z.infer<typeof ShipmentStatus>;

export const CreateShipmentBody = z.strictObject({
  senderName: z.string().trim().min(1).max(200),
  recipientName: z.string().trim().min(1).max(200),
  origin: z.string().trim().min(1).max(200),
  destination: z.string().trim().min(1).max(200),
  weightKg: z.number().positive().max(10_000),
});
export type CreateShipmentInput = z.infer<typeof CreateShipmentBody>;

export const UpdateStatusBody = z.strictObject({
  status: ShipmentStatus,
  location: z.string().trim().min(1).max(200).optional(),
});

export const ListShipmentsQuery = z.object({
  status: ShipmentStatus.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListShipmentsQuery = z.infer<typeof ListShipmentsQuery>;

export const ShipmentIdParam = z.object({ id: z.uuid() });

export interface Shipment {
  id: string;
  senderName: string;
  recipientName: string;
  origin: string;
  destination: string;
  weightKg: number;
  status: ShipmentStatus;
  createdAt: string;
  updatedAt: string;
}

/** Which status a shipment may move to next. Anything else is rejected with 409. */
export const ALLOWED_TRANSITIONS: Record<ShipmentStatus, readonly ShipmentStatus[]> = {
  CREATED: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['IN_TRANSIT', 'CANCELLED'],
  IN_TRANSIT: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'IN_TRANSIT'],
  DELIVERED: [],
  CANCELLED: [],
};

export function canTransition(from: ShipmentStatus, to: ShipmentStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}
