import { ForbiddenException } from '@nestjs/common';
import { PaymentAccountStatus, PaymentGatewayProvider } from '@prisma/client';
import { GetPaymentAccountStatusService } from './get-payment-account-status.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';

describe('GetPaymentAccountStatusService', () => {
  const getStaffContextMock = jest.fn();
  const branchAccessService = {
    getStaffContext: getStaffContextMock,
  } as unknown as BranchAccessService;

  const findUniqueMock = jest.fn();
  const prisma = {
    restaurantPaymentAccount: { findUnique: findUniqueMock },
  } as unknown as PrismaService;

  const authUser = {} as JwtPayload;
  const account = {
    provider: PaymentGatewayProvider.MERCADO_PAGO,
    status: PaymentAccountStatus.CONNECTED,
    environment: 'sandbox',
    displayPriority: 0,
    externalAccountId: 'mp-123',
    publicKey: 'APP_USR-public',
    childCommerceCode: null,
    liveMode: false,
    scope: 'read write',
    connectedAt: new Date('2026-07-27T12:00:00.000Z'),
    accessTokenExpiresAt: null,
    lastErrorMessage: 'detalle interno',
  };

  const contextWith = (roles: string[]) => ({
    staffUserId: 'staff-1',
    restaurantId: 'restaurant-1',
    memberBranchIds: new Set(['branch-1']),
    adminBranchIds: new Set(roles.includes('ADMIN') ? ['branch-1'] : []),
    roles: new Set(roles),
    isRestaurantOwner: roles.includes('ADMIN'),
  });

  let service: GetPaymentAccountStatusService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new GetPaymentAccountStatusService(prisma, branchAccessService);
  });

  it.each(['WAITER', 'KITCHEN', 'BAR'])(
    'rejects %s staff before reading the account',
    async (role) => {
      getStaffContextMock.mockResolvedValue(contextWith([role]));

      await expect(service.execute(authUser)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(findUniqueMock).not.toHaveBeenCalled();
    },
  );

  it.each(['CASHIER', 'SUPERVISOR'])(
    'gives %s staff the status without account identifiers',
    async (role) => {
      getStaffContextMock.mockResolvedValue(contextWith([role]));
      findUniqueMock.mockResolvedValue(account);

      const result = await service.execute(authUser);

      expect(result).toMatchObject({
        status: PaymentAccountStatus.CONNECTED,
        environment: 'sandbox',
        externalAccountId: null,
        publicKey: null,
        lastErrorMessage: null,
      });
    },
  );

  it('gives an ADMIN the full status', async () => {
    getStaffContextMock.mockResolvedValue(contextWith(['ADMIN']));
    findUniqueMock.mockResolvedValue(account);

    const result = await service.execute(authUser);

    expect(result).toMatchObject({
      externalAccountId: 'mp-123',
      publicKey: 'APP_USR-public',
      lastErrorMessage: 'detalle interno',
    });
  });

  it('hides every identifier from a support session but keeps the error message', async () => {
    getStaffContextMock.mockResolvedValue(contextWith(['ADMIN']));
    findUniqueMock.mockResolvedValue(account);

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
    getStaffContextMock.mockResolvedValue(contextWith(['ADMIN']));
    findUniqueMock.mockResolvedValue({
      ...account,
      lastErrorMessage: 'x'.repeat(500),
    });

    const result = await service.execute({
      imp: { sessionId: 'session-1', platformAdminId: 'admin-1' },
    } as JwtPayload);

    expect(result?.lastErrorMessage).toBe('x'.repeat(200));
  });

  it('keeps a missing error message null for a support session', async () => {
    getStaffContextMock.mockResolvedValue(contextWith(['ADMIN']));
    findUniqueMock.mockResolvedValue({ ...account, lastErrorMessage: null });

    const result = await service.execute({
      imp: { sessionId: 'session-1', platformAdminId: 'admin-1' },
    } as JwtPayload);

    expect(result?.lastErrorMessage).toBeNull();
  });

  it('returns null when the restaurant has no Mercado Pago account', async () => {
    getStaffContextMock.mockResolvedValue(contextWith(['CASHIER']));
    findUniqueMock.mockResolvedValue(null);

    await expect(service.execute(authUser)).resolves.toBeNull();
  });
});
