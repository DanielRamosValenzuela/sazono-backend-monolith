import { Logger } from '@nestjs/common';
import { TerminalChargeStatus } from '@prisma/client';
import { TerminalChargeReconcilerService } from './terminal-charge-reconciler.service';

function setup(charges: Array<{ id: string }>) {
  const prisma = {
    terminalCharge: { findMany: jest.fn().mockResolvedValue(charges) },
  };
  const advance = { advance: jest.fn().mockResolvedValue(null) };
  const config = { batchSize: 20 };
  const service = new TerminalChargeReconcilerService(
    prisma as never,
    advance as never,
    config as never,
  );

  return { service, prisma, advance };
}

describe('TerminalChargeReconcilerService', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  it('avanza cada cobro pendiente o enviado en orden de creacion', async () => {
    const { service, prisma, advance } = setup([{ id: 'c1' }, { id: 'c2' }]);

    const count = await service.runOnce();

    expect(count).toBe(2);
    expect(prisma.terminalCharge.findMany).toHaveBeenCalledWith({
      where: {
        status: {
          in: [TerminalChargeStatus.PENDING, TerminalChargeStatus.SENT],
        },
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    expect(advance.advance.mock.calls).toEqual([['c1'], ['c2']]);
  });

  it('un cobro que falla no detiene al resto del lote', async () => {
    const { service, advance } = setup([
      { id: 'c1' },
      { id: 'c2' },
      { id: 'c3' },
    ]);
    advance.advance
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('terminal sin red'))
      .mockResolvedValueOnce(null);

    const count = await service.runOnce();

    expect(count).toBe(3);
    expect(advance.advance).toHaveBeenCalledTimes(3);
    expect(advance.advance).toHaveBeenLastCalledWith('c3');
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('c2'));
  });

  it('un valor lanzado que no es Error tambien se absorbe', async () => {
    const { service, advance } = setup([{ id: 'c1' }, { id: 'c2' }]);
    advance.advance.mockRejectedValueOnce('boom').mockResolvedValueOnce(null);

    await expect(service.runOnce()).resolves.toBe(2);
    expect(advance.advance).toHaveBeenCalledTimes(2);
  });

  it('sin cobros pendientes no hace nada', async () => {
    const { service, advance } = setup([]);

    await expect(service.runOnce()).resolves.toBe(0);
    expect(advance.advance).not.toHaveBeenCalled();
  });
});
