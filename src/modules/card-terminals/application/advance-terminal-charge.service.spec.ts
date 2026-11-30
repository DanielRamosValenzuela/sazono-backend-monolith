import { Prisma, TerminalChargeStatus } from '@prisma/client';
import { AdvanceTerminalChargeService } from './advance-terminal-charge.service';

type Overrides = Partial<{
  status: TerminalChargeStatus;
  expiresAt: Date | null;
  createdAt: Date;
}>;

function makeCharge(overrides: Overrides = {}) {
  return {
    id: 'c1',
    billId: 'b1',
    terminalId: 't1',
    amount: new Prisma.Decimal(5000),
    tipAmount: new Prisma.Decimal(0),
    currency: 'CLP',
    status: TerminalChargeStatus.SENT,
    providerReference: 'ref',
    sentAt: new Date(Date.now() - 1000),
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
    requestedByStaffId: 's1',
    terminal: {
      id: 't1',
      externalId: null,
      config: {},
      adapter: 'SIMULATED',
      branch: { restaurantId: 'r1' },
    },
    ...overrides,
  };
}

function setup(charge: ReturnType<typeof makeCharge>, port: object) {
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const prisma = {
    terminalCharge: {
      findUnique: jest.fn().mockResolvedValue(charge),
      updateMany,
    },
    $transaction: jest.fn(),
  };
  const registry = { get: jest.fn().mockReturnValue(port) };
  const config = { unsentGraceMs: 60_000 };
  const service = new AdvanceTerminalChargeService(
    prisma as never,
    registry as never,
    {} as never,
    config as never,
  );

  return { service, updateMany, prisma };
}

describe('AdvanceTerminalChargeService', () => {
  it('marca rechazado cuando el terminal rechaza', async () => {
    const { service, updateMany } = setup(makeCharge(), {
      poll: jest
        .fn()
        .mockResolvedValue({ kind: 'DECLINED', reason: 'sin fondos' }),
    });

    await service.advance('c1');

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: TerminalChargeStatus.DECLINED,
        }),
      }),
    );
  });

  it('sigue esperando si el terminal no responde antes de vencer', async () => {
    const { service, updateMany } = setup(makeCharge(), {
      poll: jest.fn().mockRejectedValue(new Error('sin red')),
    });

    await service.advance('c1');

    expect(updateMany).not.toHaveBeenCalled();
  });

  it('vence como EXPIRED cuando se puede cancelar', async () => {
    const { service, updateMany } = setup(
      makeCharge({ expiresAt: new Date(Date.now() - 1) }),
      {
        poll: jest.fn().mockResolvedValue({ kind: 'WAITING' }),
        cancel: jest.fn().mockResolvedValue({ cancelled: true }),
      },
    );

    await service.advance('c1');

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: TerminalChargeStatus.EXPIRED }),
      }),
    );
  });

  it('pasa a UNKNOWN si vence y el terminal no deja cancelar', async () => {
    const { service, updateMany } = setup(
      makeCharge({ expiresAt: new Date(Date.now() - 1) }),
      {
        poll: jest.fn().mockRejectedValue(new Error('sin red')),
        cancel: jest.fn().mockRejectedValue(new Error('sin red')),
      },
    );

    await service.advance('c1');

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: TerminalChargeStatus.UNKNOWN }),
      }),
    );
  });

  it('un cobro PENDING viejo sin enviar pasa a UNKNOWN', async () => {
    const { service, updateMany } = setup(
      makeCharge({
        status: TerminalChargeStatus.PENDING,
        createdAt: new Date(Date.now() - 120_000),
        expiresAt: null,
      }),
      {},
    );

    await service.advance('c1');

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: TerminalChargeStatus.UNKNOWN }),
      }),
    );
  });

  it('no toca cobros ya finalizados', async () => {
    const { service, updateMany } = setup(
      makeCharge({ status: TerminalChargeStatus.APPROVED }),
      {},
    );

    await service.advance('c1');

    expect(updateMany).not.toHaveBeenCalled();
  });
});
