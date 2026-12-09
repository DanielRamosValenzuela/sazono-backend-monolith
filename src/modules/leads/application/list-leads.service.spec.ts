import { LeadIntent, LeadStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { ListLeadsService } from './list-leads.service';

describe('ListLeadsService', () => {
  const leadFindManyMock = jest.fn();
  const leadCountMock = jest.fn();
  const leadGroupByMock = jest.fn();
  const prisma = {
    lead: {
      findMany: leadFindManyMock,
      count: leadCountMock,
      groupBy: leadGroupByMock,
    },
  } as unknown as PrismaService;

  const leadRow = {
    id: 'lead-1',
    name: 'Ana Diaz',
    email: 'ana@resto.cl',
    phone: null,
    businessName: 'Mi Restaurante',
    intent: LeadIntent.DEMO_REQUEST,
    message: null,
    status: LeadStatus.NEW,
    createdAt: new Date('2026-07-13T12:00:00.000Z'),
  };

  let service: ListLeadsService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListLeadsService(prisma);
    leadFindManyMock.mockResolvedValue([leadRow]);
    leadCountMock.mockResolvedValue(1);
  });

  it('without parameters returns a bounded array, most recent first', async () => {
    const result = await service.execute();

    expect(leadFindManyMock).toHaveBeenCalledWith({
      where: {},
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 200,
      skip: 0,
    });
    expect(leadCountMock).not.toHaveBeenCalled();
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(1);
    expect((result as Array<{ leadId: string }>)[0].leadId).toBe('lead-1');
  });

  it('with a filter returns a page with the total and the default size', async () => {
    leadCountMock.mockResolvedValue(73);

    const result = await service.execute({ status: LeadStatus.NEW });

    expect(leadFindManyMock).toHaveBeenCalledWith({
      where: { status: LeadStatus.NEW },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 50,
      skip: 0,
    });
    expect(leadCountMock).toHaveBeenCalledWith({
      where: { status: LeadStatus.NEW },
    });
    expect(result).toEqual({
      items: [expect.objectContaining({ leadId: 'lead-1' })],
      total: 73,
      limit: 50,
      offset: 0,
    });
  });

  it('searches name, email, business and phone case-insensitively and honors limit and offset', async () => {
    await service.execute({ q: 'ana', limit: 20, offset: 40 });

    const where = {
      OR: [
        { name: { contains: 'ana', mode: 'insensitive' } },
        { email: { contains: 'ana', mode: 'insensitive' } },
        { businessName: { contains: 'ana', mode: 'insensitive' } },
        { phone: { contains: 'ana', mode: 'insensitive' } },
      ],
    };

    expect(leadFindManyMock).toHaveBeenCalledWith({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 20,
      skip: 40,
    });
    expect(leadCountMock).toHaveBeenCalledWith({ where });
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
