import { PaymentGatewayProvider, type Prisma } from '@prisma/client';
import type { PrismaService } from '../../../../common/prisma/prisma.service';
import type { SecretCipherService } from '../../../../common/crypto/secret-cipher.service';
import type { MercadoPagoConfigService } from './mercado-pago-config.service';
import type { MercadoPagoOAuthClient } from './mercado-pago-oauth.client';
import { RestaurantPaymentAccountRepository } from './restaurant-payment-account.repository';

describe('RestaurantPaymentAccountRepository.setPreferred', () => {
  const executeRawMock = jest.fn();
  const prisma = {
    $executeRaw: executeRawMock,
  } as unknown as PrismaService;

  const repository = new RestaurantPaymentAccountRepository(
    prisma,
    {} as SecretCipherService,
    {} as MercadoPagoOAuthClient,
    {} as MercadoPagoConfigService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('flips the whole restaurant in one statement, so two providers can never tie', async () => {
    executeRawMock.mockResolvedValue(2);

    const updated = await repository.setPreferred(
      'restaurant-1',
      PaymentGatewayProvider.TRANSBANK,
    );

    expect(updated).toBe(2);
    expect(executeRawMock).toHaveBeenCalledTimes(1);

    const statement = executeRawMock.mock.calls[0][0] as Prisma.Sql;
    expect(statement.values).toEqual([
      PaymentGatewayProvider.TRANSBANK,
      'restaurant-1',
      'restaurant-1',
      PaymentGatewayProvider.TRANSBANK,
    ]);
    expect(statement.sql).toContain('THEN 1');
    expect(statement.sql).toContain('ELSE 0');
    expect(statement.sql).toContain('EXISTS');
  });

  it('reports zero rows when the restaurant has no account for that provider', async () => {
    executeRawMock.mockResolvedValue(0);

    await expect(
      repository.setPreferred(
        'restaurant-1',
        PaymentGatewayProvider.MERCADO_PAGO,
      ),
    ).resolves.toBe(0);
  });
});
