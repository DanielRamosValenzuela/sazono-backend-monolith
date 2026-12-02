import { Role } from '@prisma/client';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { TerminalChargesService } from './terminal-charges.service';

const authUser = { profileId: 'staff-1' } as unknown as JwtPayload;
const ID = '11111111-1111-1111-1111-111111111111';

function build() {
  const prisma = {
    terminalCharge: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const branchAccess = { ensureAccess: jest.fn().mockResolvedValue({}) };
  const service = new TerminalChargesService(
    prisma as never,
    branchAccess as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  return { service, prisma, branchAccess };
}

describe('TerminalChargesService.list', () => {
  it('keeps the old defaults: newest 50, scoped to the branch, id as tie-break', async () => {
    const { service, prisma, branchAccess } = build();

    await service.list(authUser, 'br-1', {});

    expect(branchAccess.ensureAccess).toHaveBeenCalledWith(
      authUser,
      'br-1',
      expect.arrayContaining([Role.ADMIN, Role.CASHIER]),
    );
    expect(prisma.terminalCharge.findMany).toHaveBeenCalledWith({
      where: { branchId: 'br-1' },
      include: { terminal: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
  });

  it('pages with a (createdAt, id) keyset and honours the page size', async () => {
    const { service, prisma } = build();
    const before = '2026-11-19T15:00:00.000Z';

    await service.list(authUser, 'br-1', {
      billId: 'bill-1',
      before,
      beforeId: ID,
      limit: 20,
    });

    expect(prisma.terminalCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          branchId: 'br-1',
          billId: 'bill-1',
          AND: [
            {
              OR: [
                { createdAt: { lt: new Date(before) } },
                { createdAt: new Date(before), id: { lt: ID } },
              ],
            },
          ],
        },
        take: 20,
      }),
    );
  });

  it('accepts a bare before cursor', async () => {
    const { service, prisma } = build();
    const before = '2026-11-19T15:00:00.000Z';

    await service.list(authUser, 'br-1', { before });

    expect(prisma.terminalCharge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          branchId: 'br-1',
          AND: [{ createdAt: { lt: new Date(before) } }],
        },
      }),
    );
  });
});
