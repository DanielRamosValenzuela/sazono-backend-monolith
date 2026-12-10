import {
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CardTerminalAdapter, Role } from '@prisma/client';
import type { AuditService } from '../../../common/audit/audit.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { MercadoPagoPointAdapter } from '../infrastructure/mercado-pago-point.adapter';
import type { CardTerminalsConfigService } from './card-terminals-config.service';
import { CardTerminalsService } from './card-terminals.service';

describe('CardTerminalsService live terminal verification', () => {
  const ensureAccessMock = jest.fn();
  const terminalExistsMock = jest.fn();
  const createMock = jest.fn();
  const updateMock = jest.fn();
  const findFirstMock = jest.fn();
  const recordMock = jest.fn();
  const authUser = {} as JwtPayload;
  const tx = { cardTerminal: { create: createMock, update: updateMock } };
  const service = new CardTerminalsService(
    {
      cardTerminal: { findFirst: findFirstMock },
      terminalCharge: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: (callback: (client: unknown) => Promise<unknown>) =>
        callback(tx),
    } as unknown as PrismaService,
    { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
    { record: recordMock } as unknown as AuditService,
    {
      assertAdapterAllowed: jest.fn(),
      assertTestModeAllowed: jest.fn(),
    } as unknown as CardTerminalsConfigService,
    {
      terminalExists: terminalExistsMock,
    } as unknown as MercadoPagoPointAdapter,
  );

  const stored = (overrides: Record<string, unknown> = {}) => ({
    id: 'terminal-1',
    branchId: 'branch-1',
    name: 'Caja 1',
    adapter: CardTerminalAdapter.MERCADO_PAGO_POINT,
    externalId: 'NEWLAND_N950__X1',
    config: { testMode: false },
    active: true,
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      roles: [Role.ADMIN],
    });
    createMock.mockImplementation(({ data }: { data: object }) =>
      Promise.resolve(stored(data as Record<string, unknown>)),
    );
    updateMock.mockResolvedValue(stored());
    findFirstMock.mockResolvedValue(stored());
  });

  const create = (config: Record<string, unknown>, externalId = 'TYPO') =>
    service.create(authUser, 'branch-1', {
      name: 'Caja 1',
      adapter: CardTerminalAdapter.MERCADO_PAGO_POINT,
      externalId,
      config,
    });

  it('rejects a live Mercado Pago terminal the account does not know', async () => {
    terminalExistsMock.mockResolvedValue(false);

    const error = await create({ testMode: false }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(UnprocessableEntityException);
    expect((error as UnprocessableEntityException).getResponse()).toMatchObject(
      { code: 'TERMINAL_EXTERNAL_ID_UNKNOWN' },
    );
    expect(terminalExistsMock).toHaveBeenCalledWith('restaurant-1', 'TYPO');
    expect(createMock).not.toHaveBeenCalled();
  });

  it('treats a missing testMode as live and verifies it', async () => {
    terminalExistsMock.mockResolvedValue(false);

    await expect(create({})).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('creates the terminal when Mercado Pago knows it', async () => {
    terminalExistsMock.mockResolvedValueOnce(true);

    await create({ testMode: false });

    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed with 503 when the live terminal list cannot be read', async () => {
    terminalExistsMock.mockResolvedValue(null);

    const error = await create({ testMode: false }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).getResponse()).toMatchObject({
      code: 'TERMINAL_PROVIDER_UNAVAILABLE',
    });
    expect(createMock).not.toHaveBeenCalled();
  });

  it('treats a missing testMode as live and fails closed when the list cannot be read', async () => {
    terminalExistsMock.mockResolvedValue(null);

    await expect(create({})).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(createMock).not.toHaveBeenCalled();
  });

  it('skips verification for test mode, simulated terminals and no external id', async () => {
    await create({ testMode: true });
    await service.create(authUser, 'branch-1', {
      name: 'Sim',
      adapter: CardTerminalAdapter.SIMULATED,
      config: {},
    });

    expect(terminalExistsMock).not.toHaveBeenCalled();
    expect(createMock).toHaveBeenCalledTimes(2);
  });

  it('verifies on update only when the id or the config change', async () => {
    terminalExistsMock.mockResolvedValue(true);

    await service.update(authUser, 'branch-1', 'terminal-1', { name: 'Otra' });
    expect(terminalExistsMock).not.toHaveBeenCalled();

    await service.update(authUser, 'branch-1', 'terminal-1', {
      config: { testMode: false },
    });
    expect(terminalExistsMock).toHaveBeenCalledWith(
      'restaurant-1',
      'NEWLAND_N950__X1',
    );

    terminalExistsMock.mockResolvedValue(false);
    await expect(
      service.update(authUser, 'branch-1', 'terminal-1', {
        externalId: 'TYPO',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    terminalExistsMock.mockResolvedValue(null);
    updateMock.mockClear();
    await expect(
      service.update(authUser, 'branch-1', 'terminal-1', {
        externalId: 'OTHER',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('still lets the admin rename or deactivate a live terminal while Mercado Pago is down', async () => {
    terminalExistsMock.mockResolvedValue(null);

    await service.update(authUser, 'branch-1', 'terminal-1', { name: 'Otra' });
    await service.update(authUser, 'branch-1', 'terminal-1', { active: false });

    expect(terminalExistsMock).not.toHaveBeenCalled();
    expect(updateMock).toHaveBeenCalledTimes(2);
  });
  it('audits only the applied fields with the sanitized config', async () => {
    terminalExistsMock.mockResolvedValue(true);

    await service.update(authUser, 'branch-1', 'terminal-1', {
      name: '  Caja 2  ',
      config: { delayMs: 5, secretKey: 'x', junk: { a: 1 } },
    });

    expect(recordMock).toHaveBeenCalledTimes(1);
    const input = (
      recordMock.mock.calls[0] as [unknown, { after: unknown; action: string }]
    )[1];
    expect(input.action).toBe('CARD_TERMINAL_UPDATED');
    expect(input.after).toEqual({ name: 'Caja 2', config: { delayMs: 5 } });
    expect(JSON.stringify(input.after)).not.toContain('secretKey');
  });

  it('audits a cleared external id as null and the active flag', async () => {
    await service.update(authUser, 'branch-1', 'terminal-1', {
      externalId: '   ',
      active: true,
    });

    expect(
      (recordMock.mock.calls[0] as [unknown, { after: unknown }])[1].after,
    ).toEqual({ externalId: null, active: true });
  });
});
