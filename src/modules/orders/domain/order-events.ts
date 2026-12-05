export const ORDER_CREATED_EVENT = 'order.created';

export interface OrderCreatedEvent {
  orderId: string;
  branchId: string;
}

export const ORDER_CANCELLED_EVENT = 'order.cancelled';

export interface OrderCancelledEvent {
  orderId: string;
  branchId: string;
}
