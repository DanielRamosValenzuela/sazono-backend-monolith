import { LeadIntent, LeadStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ListLeadsService } from './list-leads.service';

describe('ListLeadsService', () => {
  const leadFindManyMock = jest.fn();
  const leadGroupByMock = jest.fn();
  const prisma = {
    lead: {
      findMany: leadFindManyMock,
      groupBy: leadGroupByMock,
    },
  } as unknown as PrismaService;

  let service: ListLeadsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListLeadsService(prisma);
  });

  it('lists leads ordered by most recent first with the default page size', async () => {
    leadFindManyMock.mockResolvedValue([
      {
        id: 'lead-1',
        name: 'Ana Diaz',
        email: 'ana@resto.cl',
        phone: null,
        businessName: 'Mi Restaurante',
        intent: LeadIntent.DEMO_REQUEST,
        message: null,
        status: LeadStatus.NEW,
        createdAt: new Date('2026-07-13T12:00:00.000Z'),
      },
    ]);

    const result = await service.execute();

    expect(leadFindManyMock).toHaveBeenCalledWith({
      where: undefined,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
      skip: 0,
    });
    expect(result).toHaveLength(1);
    expect(result[0].leadId).toBe('lead-1');
  });

  it('filters by status and pages with take and skip', async () => {
    leadFindManyMock.mockResolvedValue([]);

    await service.execute({ status: LeadStatus.CONTACTED, take: 25, skip: 50 });

    expect(leadFindManyMock).toHaveBeenCalledWith({
      where: { status: LeadStatus.CONTACTED },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 25,
      skip: 50,
    });
  });

  it('summarizes counts per status filling the missing ones with zero', async () => {
    leadGroupByMock.mockResolvedValue([
      { status: LeadStatus.NEW, _count: { _all: 3 } },
      { status: LeadStatus.CLOSED, _count: { _all: 2 } },
    ]);

    await expect(service.summary()).resolves.toEqual({
      NEW: 3,
      CONTACTED: 0,
      CLOSED: 2,
      total: 5,
    });
  });
});
