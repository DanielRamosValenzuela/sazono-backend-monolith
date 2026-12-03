import { Role } from '@prisma/client';
import { STATION_TICKET_REPORTED_EVENT } from '../../kitchen/domain/station-ticket-events';
import type { PushNotificationService } from './push-notification.service';
import { StationTicketReportedListener } from './station-ticket-reported.listener';

describe('StationTicketReportedListener', () => {
  const notifyBranchRolesMock = jest.fn();
  const listener = new StationTicketReportedListener({
    notifyBranchRoles: notifyBranchRolesMock,
  } as unknown as PushNotificationService);

  const event = {
    stationTicketId: 'ticket-1',
    orderId: 'order-1',
    branchId: 'branch-1',
    label: 'M01',
    stationName: 'Cocina',
    reason: 'Pedido duplicado',
    reportedByStaffUserId: 'staff-1',
  };

  beforeEach(() => jest.resetAllMocks());

  it('pushes the table, station and reason to admins and supervisors', async () => {
    await listener.handle(event);

    expect(notifyBranchRolesMock).toHaveBeenCalledWith(
      'branch-1',
      [Role.ADMIN, Role.SUPERVISOR],
      {
        title: 'Ticket reportado',
        body: 'M01 (Cocina): Pedido duplicado',
        data: {
          orderId: 'order-1',
          stationTicketId: 'ticket-1',
          type: STATION_TICKET_REPORTED_EVENT,
        },
      },
    );
  });

  it('never throws when the push fails', async () => {
    notifyBranchRolesMock.mockRejectedValue(new Error('fcm down'));

    await expect(listener.handle(event)).resolves.toBeUndefined();
  });
});
