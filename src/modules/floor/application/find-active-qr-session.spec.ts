import { NotFoundException } from '@nestjs/common';
import { TableSessionStatus, TableStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { findActiveQrSession } from './find-active-qr-session';

describe('findActiveQrSession', () => {
  const sessionFindFirstMock = jest.fn();
  const tableFindFirstMock = jest.fn();
  const prisma = {
    tableSession: { findFirst: sessionFindFirstMock },
    table: { findFirst: tableFindFirstMock },
  } as unknown as PrismaService;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns the active session of the token table in a single query', async () => {
    sessionFindFirstMock.mockResolvedValue({ id: 'session-1' });

    const result = await findActiveQrSession(prisma, 'qr-token', {
      id: true,
    });

    expect(result).toEqual({ id: 'session-1' });
    expect(tableFindFirstMock).not.toHaveBeenCalled();
    expect(sessionFindFirstMock).toHaveBeenCalledWith({
      where: {
        status: {
          in: [TableSessionStatus.OPEN, TableSessionStatus.PAYMENT_COMPLETED],
        },
        table: {
          qrToken: 'qr-token',
          isVirtual: false,
          status: { not: TableStatus.DISABLED },
        },
      },
      select: { id: true },
      relationLoadStrategy: 'join',
    });
  });

  it('returns null when the table exists but has no active session', async () => {
    sessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue({ id: 'table-1' });

    await expect(
      findActiveQrSession(prisma, 'qr-token', { id: true }),
    ).resolves.toBeNull();
  });

  it('throws NotFoundException when no available table matches the token', async () => {
    sessionFindFirstMock.mockResolvedValue(null);
    tableFindFirstMock.mockResolvedValue(null);

    await expect(
      findActiveQrSession(prisma, 'bad-token', { id: true }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
