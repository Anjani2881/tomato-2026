import type { Role, TokenUser } from '../auth.ts';
import { AppError } from '../errors.ts';

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

// Every legal change, and who may make it. Anything not listed is illegal.
// Admins may make any legal change.
const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderStatus, Role[]>>> = {
  PLACED: { ACCEPTED: ['restaurant'], CANCELLED: ['customer', 'restaurant'] },
  ACCEPTED: { READY: ['restaurant'], CANCELLED: ['customer', 'restaurant'] },
  READY: { PICKED_UP: ['rider'] },
  PICKED_UP: { DELIVERED: ['rider'] },
  DELIVERED: {},
  CANCELLED: {},
};

export interface OrderPeople {
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
}

// Only people involved in an order, and admins, may see or change it.
export function checkAccess(order: OrderPeople, user: TokenUser) {
  const involved = [order.customer_id, order.restaurant_id, order.rider_id].includes(user.id);
  if (!involved && user.role !== 'admin') {
    throw new AppError(403, 'FORBIDDEN', 'This is not your order');
  }
}

export function checkTransition(
  order: { status: OrderStatus; rider_id: string | null; paid: boolean },
  next: OrderStatus,
  role: Role,
) {
  const allowedRoles = TRANSITIONS[order.status][next];
  if (!allowedRoles) {
    throw new AppError(
      409,
      'ILLEGAL_TRANSITION',
      `An order cannot go from ${order.status} to ${next}`,
    );
  }
  if (role !== 'admin' && !allowedRoles.includes(role)) {
    throw new AppError(403, 'FORBIDDEN', `A ${role} cannot set an order to ${next}`);
  }
  if (next === 'ACCEPTED' && !order.paid) {
    throw new AppError(409, 'NOT_PAID', 'This order has not been paid for yet');
  }
  if (next === 'PICKED_UP' && !order.rider_id) {
    throw new AppError(409, 'NO_RIDER', 'No rider is assigned to this order yet');
  }
}
