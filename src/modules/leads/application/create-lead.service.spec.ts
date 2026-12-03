import { LeadIntent, LeadStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { CreateLeadService } from './create-lead.service';

describe('CreateLeadService', () => {
  const leadCreateMock = jest.fn();
  const leadFindFirstMock = jest.fn();
  const prisma = {
    lead: {
      create: leadCreateMock,
      findFirst: leadFindFirstMock,
    },
  } as unknown as PrismaService;

  let service: CreateLeadService;

  beforeEach(() => {
    jest.resetAllMocks();
    leadFindFirstMock.mockResolvedValue(null);
    service = new CreateLeadService(prisma);
  });

  it('normalizes email and trims optional fields before persisting', async () => {
    leadCreateMock.mockResolvedValue({
      id: 'lead-1',
      name: 'Ana Diaz',
      email: 'ana@resto.cl',
      phone: '+56911112222',
      businessName: 'Mi Restaurante',
      intent: LeadIntent.DEMO_REQUEST,
      message: 'Quiero una demo',
      status: LeadStatus.NEW,
      createdAt: new Date('2026-07-13T12:00:00.000Z'),
    });

    const result = await service.execute({
      name: '  Ana Diaz  ',
      email: '  Ana@Resto.cl  ',
      phone: '  +56911112222  ',
      businessName: '  Mi Restaurante  ',
      intent: LeadIntent.DEMO_REQUEST,
      message: '  Quiero una demo  ',
    });

    expect(leadCreateMock).toHaveBeenCalledWith({
      data: {
        name: 'Ana Diaz',
        email: 'ana@resto.cl',
        phone: '+56911112222',
        businessName: 'Mi Restaurante',
        intent: LeadIntent.DEMO_REQUEST,
        message: 'Quiero una demo',
      },
    });
    expect(result.leadId).toBe('lead-1');
    expect(result.status).toBe(LeadStatus.NEW);
  });

  it('stores optional fields as null when omitted', async () => {
    leadCreateMock.mockResolvedValue({
      id: 'lead-2',
      name: 'Beto Soto',
      email: 'beto@resto.cl',
      phone: null,
      businessName: null,
      intent: LeadIntent.GENERAL_INQUIRY,
      message: null,
      status: LeadStatus.NEW,
      createdAt: new Date('2026-07-13T12:00:00.000Z'),
    });

    await service.execute({
      name: 'Beto Soto',
      email: 'beto@resto.cl',
      intent: LeadIntent.GENERAL_INQUIRY,
    });

    expect(leadCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        phone: null,
        businessName: null,
        message: null,
      }),
    });
  });
  it('discards bot submissions that fill the honeypot field without touching the database', async () => {
    const result = await service.execute({
      name: 'Bot',
      email: 'bot@spam.test',
      intent: LeadIntent.GENERAL_INQUIRY,
      website: 'http://spam.test',
    });

    expect(leadCreateMock).not.toHaveBeenCalled();
    expect(leadFindFirstMock).not.toHaveBeenCalled();
    expect(result.status).toBe(LeadStatus.NEW);
    expect(result.email).toBe('bot@spam.test');
  });

  it('acknowledges a repeated email and intent within 24 hours without inserting', async () => {
    leadFindFirstMock.mockResolvedValue({ id: 'lead-old' });

    const result = await service.execute({
      name: 'Ana Diaz',
      email: 'ANA@resto.cl',
      intent: LeadIntent.DEMO_REQUEST,
      message: 'otra vez',
    });

    expect(leadFindFirstMock).toHaveBeenCalledWith({
      where: {
        email: 'ana@resto.cl',
        intent: LeadIntent.DEMO_REQUEST,
        createdAt: { gte: expect.any(Date) },
      },
      select: { id: true },
    });
    expect(leadCreateMock).not.toHaveBeenCalled();
    expect(result.leadId).toBe('lead-old');
    expect(result.message).toBe('otra vez');
  });
});
