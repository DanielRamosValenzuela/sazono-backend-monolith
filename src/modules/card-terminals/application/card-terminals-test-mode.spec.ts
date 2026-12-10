import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { CardTerminalAdapter } from '@prisma/client';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { CardTerminalsConfigService } from './card-terminals-config.service';
import { CardTerminalsService } from './card-terminals.service';

const authUser = { sub: 'u1' } as unknown as JwtPayload;

function configFor(nodeEnv: string | undefined) {
  return new CardTerminalsConfigService({
    get: (key: string) => (key === 'NODE_ENV' ? nodeEnv : undefined),
  } as unknown as ConfigService);
}

function makeService(nodeEnv: string | undefined) {
  const stored = {
    id: 't1',
    branchId: 'b1',
    name: 'Caja',
    adapter: CardTerminalAdapter.MERCADO_PAGO_POINT,
    externalId: 'NEWLAND_N950__SBX0000001',
    config: {},
    active: true,
  };
  const create = jest.fn().mockResolvedValue(stored);
  const update = jest.fn().mockResolvedValue(stored);
  const prisma = {
    $transaction: jest.fn((fn: (tx: unknown) => unknown) =>
      fn({ cardTerminal: { create, update } }),
    ),
    cardTerminal: { findFirst: jest.fn().mockResolvedValue(stored) },
    terminalCharge: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const service = new CardTerminalsService(
    prisma as never,
    {
      ensureAccess: jest
        .fn()
        .mockResolvedValue({ restaurantId: 'r1', staffUserId: 's1' }),
    } as never,
    { record: jest.fn() } as never,
    configFor(nodeEnv),
    { terminalExists: jest.fn().mockResolvedValue(true) } as never,
  );

  return { service, create, update };
}

const point = (testMode: boolean) => ({
  name: 'Caja',
  adapter: CardTerminalAdapter.MERCADO_PAGO_POINT,
  externalId: 'NEWLAND_N950__SBX0000001',
  config: { testMode },
});

const codeOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );

  return {
    error,
    code: (
      error as { getResponse?: () => { code?: string } } | null
    )?.getResponse?.().code,
  };
};

describe('CardTerminalsConfigService test mode', () => {
  it('allows test mode in every environment except production', () => {
    expect(configFor(undefined).testModeAllowed).toBe(true);
    expect(configFor('development').testModeAllowed).toBe(true);
    expect(configFor('test').testModeAllowed).toBe(true);
    expect(configFor('production').testModeAllowed).toBe(false);
  });

  it('rejects only an explicit testMode=true in production', () => {
    const production = configFor('production');

    expect(() => production.assertTestModeAllowed(true)).toThrow(
      BadRequestException,
    );
    expect(() => production.assertTestModeAllowed(false)).not.toThrow();
    expect(() => production.assertTestModeAllowed(undefined)).not.toThrow();
    expect(() =>
      configFor(undefined).assertTestModeAllowed(true),
    ).not.toThrow();
    expect(() => configFor('test').assertTestModeAllowed(true)).not.toThrow();
  });
});

describe('CardTerminalsService test mode in production', () => {
  it('refuses to create a test mode terminal with a clear domain error', async () => {
    const { service, create } = makeService('production');

    const { error, code } = await codeOf(
      service.create(authUser, 'b1', point(true)),
    );

    expect(error).toBeInstanceOf(BadRequestException);
    expect(code).toBe('TERMINAL_TEST_MODE_DISABLED');
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses to switch an existing terminal to test mode', async () => {
    const { service, update } = makeService('production');

    const { code } = await codeOf(
      service.update(authUser, 'b1', 't1', { config: { testMode: true } }),
    );

    expect(code).toBe('TERMINAL_TEST_MODE_DISABLED');
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps creating and editing live terminals in production', async () => {
    const { service, create, update } = makeService('production');

    await service.create(authUser, 'b1', point(false));
    await service.update(authUser, 'b1', 't1', { config: { testMode: false } });
    await service.update(authUser, 'b1', 't1', { name: 'Otra' });

    expect(create).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('keeps test mode working outside production', async () => {
    for (const nodeEnv of [undefined, 'development', 'test']) {
      const { service, create, update } = makeService(nodeEnv);

      await service.create(authUser, 'b1', point(true));
      await service.update(authUser, 'b1', 't1', {
        config: { testMode: true },
      });

      expect(create).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledTimes(1);
    }
  });
});
