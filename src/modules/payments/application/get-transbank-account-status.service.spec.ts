import { ForbiddenException } from '@nestjs/common';
import { PaymentAccountStatus, PaymentGatewayProvider } from '@prisma/client';
import { GetTransbankAccountStatusService } from './get-transbank-account-status.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { RestaurantPaymentAccountRepository } from '../infrastructure/mercado-pago/restaurant-payment-account.repository';

describe('GetTransbankAccountStatusService', () => {
  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const findByRestaurantAndProviderMock = jest.fn();
  const restaurantPaymentAccountRepository = {
    findByRestaurantAndProvider: findByRestaurantAndProviderMock,
  } as unknown as RestaurantPaymentAccountRepository;

  let service: GetTransbankAccountStatusService;

  const authUser = {} as JwtPayload;

  beforeEach(() => {
    jest.clearAllMocks();
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1']),
      adminBranchIds: new Set(['branch-1']),
      roles: new Set(['ADMIN']),
      isRestaurantOwner: true,
    });
    service = new GetTransbankAccountStatusService(
      branchAccessService,
      restaurantPaymentAccountRepository,
    );
  });

  it('returns null when the restaurant never connected a Transbank account', async () => {
    findByRestaurantAndProviderMock.mockResolvedValue(null);

    await expect(service.execute(authUser)).resolves.toBeNull();
    expect(findByRestaurantAndProviderMock).toHaveBeenCalledWith(
      'restaurant-1',
      PaymentGatewayProvider.TRANSBANK,
    );
  });

  it('maps the connected account to a status response without exposing platform credentials', async () => {
    findByRestaurantAndProviderMock.mockResolvedValue({
      provider: PaymentGatewayProvider.TRANSBANK,
      status: PaymentAccountStatus.CONNECTED,
      environment: 'integration',
      displayPriority: 0,
      externalAccountId: null,
      publicKey: null,
      childCommerceCode: '597055555536',
      liveMode: false,
      scope: null,
      connectedAt: new Date('2026-07-27T12:00:00.000Z'),
      accessTokenExpiresAt: null,
      lastErrorMessage: null,
    });

    const result = await service.execute(authUser);

    expect(result?.childCommerceCode).toBe('597055555536');
    expect(result?.status).toBe(PaymentAccountStatus.CONNECTED);
  });

  const connectedAccount = {
    provider: PaymentGatewayProvider.TRANSBANK,
    status: PaymentAccountStatus.CONNECTED,
    environment: 'integration',
    displayPriority: 0,
    externalAccountId: 'ext-1',
    publicKey: 'pk-1',
    childCommerceCode: '597055555536',
    liveMode: false,
    scope: null,
    connectedAt: new Date('2026-07-27T12:00:00.000Z'),
    accessTokenExpiresAt: null,
    lastErrorMessage: 'detalle interno',
  };

  it.each(['WAITER', 'KITCHEN', 'BAR'])(
    'rejects %s staff without reading the account',
    async (role) => {
      getStaffContextMock.mockResolvedValue({
        staffUserId: 'staff-1',
        restaurantId: 'restaurant-1',
        memberBranchIds: new Set(['branch-1']),
        adminBranchIds: new Set(),
        roles: new Set([role]),
        isRestaurantOwner: false,
      });

      await expect(service.execute(authUser)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(findByRestaurantAndProviderMock).not.toHaveBeenCalled();
    },
  );

  it('hides account identifiers from a CASHIER but keeps the connection status', async () => {
    getStaffContextMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      memberBranchIds: new Set(['branch-1']),
      adminBranchIds: new Set(),
      roles: new Set(['CASHIER']),
      isRestaurantOwner: false,
    });
    findByRestaurantAndProviderMock.mockResolvedValue(connectedAccount);

    const result = await service.execute(authUser);

    expect(result).toMatchObject({
      status: PaymentAccountStatus.CONNECTED,
      externalAccountId: null,
      publicKey: null,
      childCommerceCode: null,
      lastErrorMessage: null,
    });
  });

  it('hides every identifier from a support session but keeps the error message', async () => {
    findByRestaurantAndProviderMock.mockResolvedValue(connectedAccount);

    const result = await service.execute({
      imp: { sessionId: 'session-1', platformAdminId: 'admin-1' },
    } as JwtPayload);

    expect(result).toMatchObject({
      status: PaymentAccountStatus.CONNECTED,
      externalAccountId: null,
      publicKey: null,
      childCommerceCode: null,
      lastErrorMessage: 'detalle interno',
    });
  });

  it('caps the error message shown to a support session at 200 characters', async () => {
    findByRestaurantAndProviderMock.mockResolvedValue({
      ...connectedAccount,
      lastErrorMessage: 'x'.repeat(500),
    });

    const result = await service.execute({
      imp: { sessionId: 'session-1', platformAdminId: 'admin-1' },
    } as JwtPayload);

    expect(result?.lastErrorMessage).toBe('x'.repeat(200));
  });

  it('returns every identifier to an ADMIN', async () => {
    findByRestaurantAndProviderMock.mockResolvedValue(connectedAccount);

    const result = await service.execute(authUser);

    expect(result).toMatchObject({
      externalAccountId: 'ext-1',
      publicKey: 'pk-1',
      childCommerceCode: '597055555536',
      lastErrorMessage: 'detalle interno',
    });
  });
});
