import { OrderStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ACTIVE_CHARGE_STATUSES } from '../../card-terminals/domain/terminal-charge-state';
import { ACTIVE_TABLE_SESSION_STATUSES } from '../domain/active-table-session-statuses';
import { rollupCounterReadiness } from '../domain/counter-readiness';
import type { CounterSessionListItemDto } from '../presentation/http/dto/floor.dto';

export interface LoadCounterSessionItemsFilter {
  branchId: string;
  openedByStaffUserId?: string;
}

export async function loadCounterSessionItems(
  prisma: Pick<PrismaService, 'tableSession'>,
  filter: LoadCounterSessionItemsFilter,
): Promise<CounterSessionListItemDto[]> {
  const sessions = await prisma.tableSession.findMany({
    relationLoadStrategy: 'join',
    where: {
      branchId: filter.branchId,
      isCounter: true,
      status: { in: ACTIVE_TABLE_SESSION_STATUSES },
      bill: { isNot: null },
      ...(filter.openedByStaffUserId
        ? { openedByStaffUserId: filter.openedByStaffUserId }
        : {}),
    },
    select: {
      id: true,
      ticketNumber: true,
      customerLabel: true,
      status: true,
      openedByStaffUserId: true,
      openedAt: true,
      bill: {
        select: {
          id: true,
          status: true,
          discountAmount: true,
          totalAmount: true,
          remainingAmount: true,
          terminalCharges: {
            where: { status: { in: ACTIVE_CHARGE_STATUSES } },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { id: true },
          },
        },
      },
      orders: { select: { id: true, status: true, updatedAt: true } },
    },
    orderBy: [{ openedAt: 'asc' }, { id: 'asc' }],
  });

  return sessions.map((session) => {
    const bill = session.bill!;
    const readiness = rollupCounterReadiness(
      session.orders.map((order) => order.status),
    );
    const readyAt =
      readiness === 'READY'
        ? session.orders
            .filter((order) => order.status === OrderStatus.READY)
            .reduce<Date | null>(
              (latest, order) =>
                !latest || order.updatedAt > latest ? order.updatedAt : latest,
              null,
            )
        : null;

    return {
      tableSessionId: session.id,
      billId: bill.id,
      activeTerminalChargeId: bill.terminalCharges[0]?.id ?? null,
      ticketNumber: session.ticketNumber!,
      customerLabel: session.customerLabel,
      status: session.status,
      openedByStaffUserId: session.openedByStaffUserId,
      openedAt: session.openedAt.toISOString(),
      bill: {
        status: bill.status,
        discount: bill.discountAmount.toString(),
        total: bill.totalAmount.toString(),
        paid: bill.totalAmount.minus(bill.remainingAmount).toString(),
        remaining: bill.remainingAmount.toString(),
      },
      orders: session.orders.map((order) => ({
        orderId: order.id,
        status: order.status,
      })),
      readiness,
      ...(readyAt ? { readyAt: readyAt.toISOString() } : {}),
    };
  });
}
