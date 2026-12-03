import { NotFoundException } from '@nestjs/common';
import { LeadIntent, LeadStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { UpdateLeadStatusService } from './update-lead-status.service';

describe('UpdateLeadStatusService', () => {
  const leadUpdateMock = jest.fn();
  const prisma = {
    lead: { update: leadUpdateMock },
  } as unknown as PrismaService;

  let service: UpdateLeadStatusService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UpdateLeadStatusService(prisma);
  });

  it('stores the new status and returns the lead', async () => {
    leadUpdateMock.mockResolvedValue({
      id: 'lead-1',
      name: 'Ana Diaz',
      email: 'ana@resto.cl',
      phone: null,
      businessName: null,
      intent: LeadIntent.DEMO_REQUEST,
      message: null,
      status: LeadStatus.CONTACTED,
      createdAt: new Date('2026-07-13T12:00:00.000Z'),
    });

    const result = await service.execute('lead-1', {
      status: LeadStatus.CONTACTED,
    });

    expect(leadUpdateMock).toHaveBeenCalledWith({
      where: { id: 'lead-1' },
      data: { status: LeadStatus.CONTACTED },
    });
    expect(result.status).toBe(LeadStatus.CONTACTED);
  });

  it('answers 404 LEAD_NOT_FOUND when the lead does not exist', async () => {
    leadUpdateMock.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('missing', {
        code: 'P2025',
        clientVersion: 'test',
      }),
    );

    const call = service.execute('lead-x', { status: LeadStatus.CLOSED });

    await expect(call).rejects.toBeInstanceOf(NotFoundException);
    await expect(call).rejects.toMatchObject({
      response: { code: 'LEAD_NOT_FOUND' },
    });
  });
});
