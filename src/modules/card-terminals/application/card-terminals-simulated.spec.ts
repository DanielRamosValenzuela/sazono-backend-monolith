import type { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { CardTerminalAdapter, Prisma } from '@prisma/client';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { CardTerminalsConfigService } from './card-terminals-config.service';
import { CardTerminalsService } from './card-terminals.service';
import { TerminalChargesService } from './terminal-charges.service';

const authUser = { sub: 'u1' } as unknown as JwtPayload;

function configWith(value: boolean | undefined) {
  return new CardTerminalsConfigService({
    get: (key: string) =>
      key === 'CARD_TERMINALS_ALLOW_SIMULATED' ? value : undefined,
  } as unknown as ConfigService);
}

function makeService(allowSimulated: boolean) {
  const prisma = {
    $transaction: jest.fn((fn: (tx: unknown) => unknown) =>
      fn({
        cardTerminal: {
          create: jest.fn().mockResolvedValue({
            id: 't1',
            branchId: 'b1',
            name: 'Caja',
            adapter: CardTerminalAdapter.SIMULATED,
            externalId: null,
            config: {},
            active: true,
          }),
          update: jest.fn().mockResolvedValue({
            id: 't1',
            branchId: 'b1',
            name: 'Caja',
            adapter: CardTerminalAdapter.SIMULATED,
            externalId: null,
            config: {},
            active: true,
          }),
        },
      }),
    ),
    cardTerminal: {
      findFirst: jest.fn().mockResolvedValue({
        id: 't1',
        branchId: 'b1',
        adapter: CardTerminalAdapter.SIMULATED,
      }),
    },
    terminalCharge: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const branchAccess = {
    ensureAccess: jest
      .fn()
      .mockResolvedValue({ restaurantId: 'r1', staffUserId: 's1' }),
  };
  const audit = { record: jest.fn() };
  const service = new CardTerminalsService(
    prisma as never,
    branchAccess as never,
    audit as never,
    configWith(allowSimulated),
    { terminalExists: jest.fn().mockResolvedValue(true) } as never,
  );

  return { service, prisma };
}

describe('CardTerminalsConfigService simulated terminals', () => {
  it('allows simulated terminals unless the flag is false', () => {
    expect(configWith(undefined).allowSimulated).toBe(true);
    expect(configWith(true).allowSimulated).toBe(true);
    expect(configWith(false).allowSimulated).toBe(false);
  });

  it('rejects only the simulated adapter when disallowed', () => {
    const config = configWith(false);

    expect(() =>
      config.assertAdapterAllowed(CardTerminalAdapter.SIMULATED),
    ).toThrow(BadRequestException);
    expect(() =>
      config.assertAdapterAllowed(CardTerminalAdapter.MERCADO_PAGO_POINT),
    ).not.toThrow();
    expect(() =>
      configWith(true).assertAdapterAllowed(CardTerminalAdapter.SIMULATED),
    ).not.toThrow();
  });
});

describe('CardTerminalsService simulated gate', () => {
  it('creates a simulated terminal when allowed', async () => {
    const { service } = makeService(true);

    await expect(
      service.create(authUser, 'b1', {
        name: 'Caja',
        adapter: CardTerminalAdapter.SIMULATED,
      }),
    ).resolves.toMatchObject({ id: 't1' });
  });

  it('rejects creating a simulated terminal when disallowed', async () => {
    const { service, prisma } = makeService(false);

    await expect(
      service.create(authUser, 'b1', {
        name: 'Caja',
        adapter: CardTerminalAdapter.SIMULATED,
      }),
    ).rejects.toMatchObject({
      response: { code: 'SIMULATED_TERMINALS_DISABLED' },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('keeps Mercado Pago Point creation working when simulated is disallowed', async () => {
    const { service } = makeService(false);

    await expect(
      service.create(authUser, 'b1', {
        name: 'Point',
        adapter: CardTerminalAdapter.MERCADO_PAGO_POINT,
        externalId: 'NEWLAND_N950__SBX0000001',
      }),
    ).resolves.toMatchObject({ id: 't1' });
  });

  it('blocks reactivating a simulated terminal when disallowed but allows deactivating it', async () => {
    const { service } = makeService(false);

    await expect(
      service.update(authUser, 'b1', 't1', { active: true }),
    ).rejects.toMatchObject({
      response: { code: 'SIMULATED_TERMINALS_DISABLED' },
    });
    await expect(
      service.update(authUser, 'b1', 't1', { active: false }),
    ).resolves.toMatchObject({ id: 't1' });
  });
});

describe('TerminalChargesService simulated gate', () => {
  it('refuses to start a charge on a simulated terminal when disallowed', async () => {
    const prisma = {
      terminalCharge: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      bill: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'bill1',
          status: 'OPEN',
          remainingAmount: new Prisma.Decimal(10000),
          branch: { restaurant: { currency: 'CLP' } },
          tableSession: { isCounter: true },
        }),
      },
      cardTerminal: {
        findFirst: jest.fn().mockResolvedValue({
          id: 't1',
          active: true,
          adapter: CardTerminalAdapter.SIMULATED,
        }),
      },
    };
    const registry = { get: jest.fn() };
    const service = new TerminalChargesService(
      prisma as never,
      {
        ensureAccess: jest
          .fn()
          .mockResolvedValue({ staffUserId: 's1', roles: ['CASHIER'] }),
      } as never,
      { record: jest.fn() } as never,
      registry as never,
      {} as never,
      configWith(false),
      {} as never,
    );

    await expect(
      service.create(
        authUser,
        'b1',
        { billId: 'bill1', terminalId: 't1', amount: '5000' },
        'key-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'SIMULATED_TERMINALS_DISABLED' },
    });
    expect(prisma.terminalCharge.create).not.toHaveBeenCalled();
    expect(registry.get).not.toHaveBeenCalled();
  });
});
