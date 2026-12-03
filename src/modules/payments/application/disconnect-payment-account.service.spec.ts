import { ForbiddenException } from '@nestjs/common';
import { DisconnectPaymentAccountService } from './disconnect-payment-account.service';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { RestaurantPaymentAccountRepository } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';

describe('DisconnectPaymentAccountService', () => {
  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const markDisconnectedMock = jest.fn();
  const repository = {
    markDisconnected: markDisconnectedMock,
  } as unknown as RestaurantPaymentAccountRepository;

  const auditRecordMock = jest.fn();
  const auditService = { record: auditRecordMock } as unknown as AuditService;

  const authUser = {} as JwtPayload;
  let service: DisconnectPaymentAccountService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DisconnectPaymentAccountService(
      branchAccessService,
      repository,
      auditService,
    );
  });

  it('rejects a staff member without an ADMIN role', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1']),
      adminBranchIds: new Set(),
      roles: new Set(['CASHIER']),
      isRestaurantOwner: false,
    });

    await expect(service.execute(authUser)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(markDisconnectedMock).not.toHaveBeenCalled();
  });

  it('rejects an ADMIN of only some of the restaurant branches with a stable code', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1']),
      adminBranchIds: new Set(['branch-1']),
      roles: new Set(['ADMIN']),
      isRestaurantOwner: false,
    });

    await expect(service.execute(authUser)).rejects.toMatchObject({
      response: { code: 'RESTAURANT_OWNER_REQUIRED' },
    });
    expect(markDisconnectedMock).not.toHaveBeenCalled();
  });

  it('disconnects the restaurant gateway for the owner', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1']),
      adminBranchIds: new Set(['branch-1']),
      roles: new Set(['ADMIN']),
      isRestaurantOwner: true,
    });

    await service.execute(authUser);

    expect(markDisconnectedMock).toHaveBeenCalledWith('restaurant-1');
    expect(auditRecordMock).toHaveBeenCalledWith(null, {
      restaurantId: 'restaurant-1',
      branchId: null,
      actorStaffUserId: 'staff-1',
      actorRole: 'ADMIN',
      action: 'PAYMENT_ACCOUNT_DISCONNECTED',
      entityType: 'PaymentAccount',
      entityId: 'MERCADO_PAGO',
      after: { provider: 'MERCADO_PAGO' },
    });
  });
});
