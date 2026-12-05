import { Logger } from '@nestjs/common';
import { LeadIntent, LeadStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { CreateLeadService } from './create-lead.service';
import type { LeadNotificationService } from './lead-notification.service';

describe('CreateLeadService', () => {
  const leadCreateMock = jest.fn();
  const leadFindFirstMock = jest.fn();
  const notifyMock = jest.fn();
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
    notifyMock.mockResolvedValue(undefined);
    service = new CreateLeadService(prisma, {
      notify: notifyMock,
    } as unknown as LeadNotificationService);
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

  describe('duplicate submissions', () => {
    const input = {
      name: 'Ana Diaz',
      email: 'ana@resto.cl',
      intent: LeadIntent.DEMO_REQUEST,
      message: 'Quiero una demo',
    };

    const leadRow = (id: string) => ({
      id,
      name: 'Ana Diaz',
      email: 'ana@resto.cl',
      phone: null,
      businessName: null,
      intent: LeadIntent.DEMO_REQUEST,
      message: 'Quiero una demo',
      status: LeadStatus.NEW,
      createdAt: new Date('2026-07-13T12:00:00.000Z'),
    });

    beforeEach(() => {
      jest.useFakeTimers({ now: new Date('2026-07-13T12:00:00.000Z') });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('creates one lead for identical submissions fired together', async () => {
      leadCreateMock.mockResolvedValue(leadRow('lead-1'));

      const [first, second] = await Promise.all([
        service.execute(input),
        service.execute({ ...input, email: '  ANA@resto.cl ' }),
      ]);

      expect(leadCreateMock).toHaveBeenCalledTimes(1);
      expect(first.leadId).toBe('lead-1');
      expect(second.leadId).toBe('lead-1');
    });

    it('creates a second lead when the message differs', async () => {
      leadCreateMock
        .mockResolvedValueOnce(leadRow('lead-1'))
        .mockResolvedValueOnce(leadRow('lead-2'));

      await service.execute(input);
      const second = await service.execute({ ...input, message: 'Otra cosa' });

      expect(leadCreateMock).toHaveBeenCalledTimes(2);
      expect(second.leadId).toBe('lead-2');
    });

    it('accepts the same submission again after the duplicate window', async () => {
      leadCreateMock
        .mockResolvedValueOnce(leadRow('lead-1'))
        .mockResolvedValueOnce(leadRow('lead-2'));

      await service.execute(input);
      jest.setSystemTime(new Date('2026-07-13T12:01:01.000Z'));
      const again = await service.execute(input);

      expect(leadCreateMock).toHaveBeenCalledTimes(2);
      expect(again.leadId).toBe('lead-2');
    });

    it('lets the user retry after a failed save', async () => {
      leadCreateMock
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValueOnce(leadRow('lead-1'));

      await expect(service.execute(input)).rejects.toThrow('db down');
      const retry = await service.execute(input);

      expect(leadCreateMock).toHaveBeenCalledTimes(2);
      expect(retry.leadId).toBe('lead-1');
    });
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

  describe('notification', () => {
    const created = {
      id: 'lead-9',
      name: 'Ana Diaz',
      email: 'ana@resto.cl',
      phone: '+56911112222',
      businessName: 'Mi Restaurante',
      intent: LeadIntent.DEMO_REQUEST,
      message: 'Quiero una demo',
      status: LeadStatus.NEW,
      createdAt: new Date('2026-07-13T12:00:00.000Z'),
    };
    const input = {
      name: 'Ana Diaz',
      email: 'ana@resto.cl',
      intent: LeadIntent.DEMO_REQUEST,
    };

    it('notifies once with the created lead', async () => {
      leadCreateMock.mockResolvedValue(created);

      await service.execute(input);

      expect(notifyMock).toHaveBeenCalledTimes(1);
      expect(notifyMock).toHaveBeenCalledWith(created);
    });

    it('does not notify for honeypot, coalesced or 24 hour duplicate submissions', async () => {
      await service.execute({ ...input, website: 'http://spam.test' });
      expect(notifyMock).not.toHaveBeenCalled();

      leadFindFirstMock.mockResolvedValue({ id: 'lead-old' });
      await service.execute({ ...input, email: 'otro@resto.cl' });
      expect(notifyMock).not.toHaveBeenCalled();

      leadFindFirstMock.mockResolvedValue(null);
      leadCreateMock.mockResolvedValue(created);
      await Promise.all([
        service.execute({ ...input, email: 'nuevo@resto.cl' }),
        service.execute({ ...input, email: 'nuevo@resto.cl' }),
      ]);
      expect(notifyMock).toHaveBeenCalledTimes(1);
    });

    it('still resolves with the lead when the notification fails', async () => {
      leadCreateMock.mockResolvedValue(created);
      notifyMock.mockRejectedValue(new Error('mail down ana@resto.cl'));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();

      await expect(service.execute(input)).resolves.toMatchObject({
        leadId: 'lead-9',
      });
      await new Promise((resolve) => setImmediate(resolve));

      expect(warn).toHaveBeenCalledWith(
        'No se pudo preparar el aviso del lead.',
      );
      expect(
        JSON.stringify([...warn.mock.calls, ...log.mock.calls]),
      ).not.toMatch(/ana@resto\.cl|Ana Diaz|\+569/);
      warn.mockRestore();
      log.mockRestore();
    });
  });
});
