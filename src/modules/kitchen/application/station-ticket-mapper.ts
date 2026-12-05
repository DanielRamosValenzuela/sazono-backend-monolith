import type {
  OrderItemStatus,
  OrderSource,
  OrderStatus,
  PaymentPolicy,
  Prisma,
  PreparationStationType,
  StationTicketStatus,
} from '@prisma/client';
import { COUNTER_TABLE_CODE } from '../../floor/domain/counter-table';
import { allergensOf, hasAllergyNote } from '../../orders/domain/allergy-info';
import { formatModifierLines } from '../../orders/domain/modifier-lines';
import type {
  StationTicketPrintDto,
  StationTicketResponseDto,
} from '../presentation/http/dto/kitchen.dto';

export type StationTicketWithRelations = {
  id: string;
  orderId: string;
  branchId: string;
  preparationStationId: string;
  status: StationTicketStatus;
  displayNumber?: string | null;
  sentAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  preparationStation: {
    name: string;
    stationType: PreparationStationType;
  };
  order: {
    id: string;
    billId: string;
    status: OrderStatus;
    paymentPolicy: PaymentPolicy;
    source: OrderSource;
    notes: string | null;
    createdByStaffUserId: string | null;
    tableSession: {
      isCounter: boolean;
      ticketNumber: number | null;
      customerLabel: string | null;
      openedByStaffUserId: string | null;
      assignedStaffUserId: string | null;
      table: {
        code: string;
      };
    };
  };
  stationTicketItems: Array<{
    id: string;
    orderItemId: string;
    quantity: number;
    status: OrderItemStatus;
    orderItem: {
      nameSnapshot: string;
      notes: string | null;
      menuItem?: { dietaryTags: string[] } | null;
      modifiers: Array<{
        id: string;
        parentOrderItemModifierId: string | null;
        depth: number;
        pathSnapshot: string[];
        nameSnapshot: string;
      }>;
    };
  }>;
};

export const STATION_TICKET_SELECT = {
  id: true,
  orderId: true,
  branchId: true,
  preparationStationId: true,
  status: true,
  displayNumber: true,
  sentAt: true,
  startedAt: true,
  completedAt: true,
  preparationStation: {
    select: { name: true, stationType: true },
  },
  order: {
    select: {
      id: true,
      billId: true,
      status: true,
      paymentPolicy: true,
      source: true,
      notes: true,
      createdByStaffUserId: true,
      tableSession: {
        select: {
          isCounter: true,
          ticketNumber: true,
          customerLabel: true,
          openedByStaffUserId: true,
          assignedStaffUserId: true,
          table: { select: { code: true } },
        },
      },
    },
  },
  stationTicketItems: {
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
    select: {
      id: true,
      orderItemId: true,
      quantity: true,
      status: true,
      orderItem: {
        select: {
          nameSnapshot: true,
          notes: true,
          menuItem: { select: { dietaryTags: true } },
          modifiers: {
            orderBy: [
              { depth: 'asc' as const },
              { createdAt: 'asc' as const },
              { id: 'asc' as const },
            ],
            select: {
              id: true,
              parentOrderItemModifierId: true,
              depth: true,
              pathSnapshot: true,
              nameSnapshot: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.StationTicketSelect;

export const formatTicketLabel = (
  tableSession: Pick<
    StationTicketWithRelations['order']['tableSession'],
    'isCounter' | 'ticketNumber' | 'customerLabel' | 'table'
  >,
): string =>
  tableSession.isCounter
    ? [`#${tableSession.ticketNumber}`, tableSession.customerLabel]
        .filter(Boolean)
        .join(' ')
    : tableSession.table.code;

export const mapStationTicket = (
  ticket: StationTicketWithRelations,
  print: StationTicketPrintDto = {
    status: 'NONE',
    lastJobId: null,
    printerOffline: false,
  },
): StationTicketResponseDto => ({
  stationTicketId: ticket.id,
  orderId: ticket.orderId,
  branchId: ticket.branchId,
  preparationStationId: ticket.preparationStationId,
  stationName: ticket.preparationStation.name,
  stationType: ticket.preparationStation.stationType,
  status: ticket.status,
  displayNumber: ticket.displayNumber ?? null,
  print,
  orderSource: ticket.order.source,
  paymentPolicy: ticket.order.paymentPolicy,
  refundRequired:
    ticket.status === 'CANCELLED' && ticket.order.paymentPolicy === 'PREPAID',
  tableCode: ticket.order.tableSession.isCounter
    ? COUNTER_TABLE_CODE
    : ticket.order.tableSession.table.code,
  isCounter: ticket.order.tableSession.isCounter,
  ticketNumber: ticket.order.tableSession.ticketNumber,
  customerLabel: ticket.order.tableSession.customerLabel,
  orderNotes: ticket.order.notes,
  allergyAlert: hasAllergyNote([
    ticket.order.notes,
    ...ticket.stationTicketItems.map((item) => item.orderItem.notes),
  ]),
  sentAt: ticket.sentAt?.toISOString() ?? null,
  startedAt: ticket.startedAt?.toISOString() ?? null,
  completedAt: ticket.completedAt?.toISOString() ?? null,
  items: ticket.stationTicketItems.map((item) => ({
    stationTicketItemId: item.id,
    orderItemId: item.orderItemId,
    name: item.orderItem.nameSnapshot,
    quantity: item.quantity,
    status: item.status,
    notes: item.orderItem.notes,
    modifiers: formatModifierLines(item.orderItem.modifiers),
    allergens: allergensOf(item.orderItem.menuItem?.dietaryTags),
  })),
});
