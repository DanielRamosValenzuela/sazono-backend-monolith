export const AUTO_DELIVER_SWEEP_INTERVAL_MS = 30_000;
export const AUTO_DELIVER_SWEEP_BATCH_SIZE = 100;
export const ORDER_AUTO_DELIVERED_AUDIT_ACTION = 'ORDER_AUTO_DELIVERED';

export function latestCompletedAt(
  tickets: { completedAt: Date | null }[],
): Date | null {
  return tickets.reduce<Date | null>((latest, ticket) => {
    if (!ticket.completedAt) {
      return latest;
    }

    return !latest || ticket.completedAt > latest ? ticket.completedAt : latest;
  }, null);
}

export function isAutoDeliveryDue(input: {
  isCounter: boolean;
  autoDeliverAfterMinutes: number | null;
  tickets: { completedAt: Date | null }[];
  now: number;
}): boolean {
  if (input.isCounter || input.autoDeliverAfterMinutes === null) {
    return false;
  }

  const readyAt = latestCompletedAt(input.tickets);

  return (
    readyAt !== null &&
    (input.now - readyAt.getTime()) / 60_000 >= input.autoDeliverAfterMinutes
  );
}
