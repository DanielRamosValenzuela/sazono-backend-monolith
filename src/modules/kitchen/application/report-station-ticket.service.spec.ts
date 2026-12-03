import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { Role, StationTicketStatus } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import { STATION_TICKET_REPORTED_EVENT } from '../domain/station-ticket-events';
import { ReportStationTicketService } from './report-station-ticket.service';

describe('ReportStationTicketService', () => {
  const findUniqueMock = jest.fn();
  const ensureAccessMock = jest.fn();
  const emitMock = jest.fn();
  const auditRecordMock = jest.fn();
  const service = new ReportStationTicketService(
    {
      stationTicket: { findUnique: findUniqueMock },
    } as unknown as PrismaService,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
    { emit: emitMock } as unknown as EventEmitter2,
    { record: auditRecordMock } as unknown as AuditService,
  );
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const ticket = (status: StationTicketStatus, session = {}) => ({
    id: 'ticket-1',
    orderId: 'order-1',
    branchId: 'branch-1',
    status,
    preparationStation: { name: 'Cocina' },
    order: {
      tableSession: {
        isCounter: false,
        ticketNumber: null,
        customerLabel: null,
        openedByStaffUserId: null,
        table: { code: 'M01' },
        ...session,
      },
    },
  });

  beforeEach(() => {
    jest.resetAllMocks();
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      roles: [Role.KITCHEN],
    });
  });

  it('records the report and signals supervisors for a pending ticket', async () => {
    findUniqueMock.mockResolvedValue(ticket(StationTicketStatus.PENDING));

    const result = await service.execute(authUser, 'ticket-1', {
      reason: 'Pedido duplicado',
    });

    expect(result).toEqual({ reported: true });
    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, 'branch-1', [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.KITCHEN,
      Role.BAR,
    ]);
    expect(auditRecordMock).toHaveBeenCalledWith(null, {
      restaurantId: 'restaurant-1',
      branchId: 'branch-1',
      actorStaffUserId: 'staff-1',
      actorRole: Role.KITCHEN,
      action: 'STATION_TICKET_REPORTED',
      entityType: 'StationTicket',
      entityId: 'ticket-1',
      after: { status: StationTicketStatus.PENDING },
      reason: 'Pedido duplicado',
    });
    expect(emitMock).toHaveBeenCalledWith(STATION_TICKET_REPORTED_EVENT, {
      stationTicketId: 'ticket-1',
      orderId: 'order-1',
      branchId: 'branch-1',
      label: 'M01',
      stationName: 'Cocina',
      reason: 'Pedido duplicado',
      reportedByStaffUserId: 'staff-1',
    });
  });

  it('labels counter tickets with the number and customer', async () => {
    findUniqueMock.mockResolvedValue(
      ticket(StationTicketStatus.IN_PROGRESS, {
        isCounter: true,
        ticketNumber: 7,
        customerLabel: 'Ana',
      }),
    );

    await service.execute(authUser, 'ticket-1', {
      reason: 'Se pagó por error',
    });

    expect(emitMock).toHaveBeenCalledWith(
      STATION_TICKET_REPORTED_EVENT,
      expect.objectContaining({ label: '#7 Ana' }),
    );
  });

  it.each([StationTicketStatus.READY, StationTicketStatus.CANCELLED])(
    'rejects a %s ticket',
    async (status) => {
      findUniqueMock.mockResolvedValue(ticket(status));

      await expect(
        service.execute(authUser, 'ticket-1', { reason: 'Pedido duplicado' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(emitMock).not.toHaveBeenCalled();
      expect(auditRecordMock).not.toHaveBeenCalled();
    },
  );

  it('rejects an unknown ticket', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'ticket-1', { reason: 'Pedido duplicado' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('propagates the access error for roles outside the kitchen set', async () => {
    findUniqueMock.mockResolvedValue(ticket(StationTicketStatus.PENDING));
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'ticket-1', { reason: 'Pedido duplicado' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(emitMock).not.toHaveBeenCalled();
  });
});
