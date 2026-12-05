import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { MailScheduler } from '../infrastructure/mail.scheduler';
import type { EnqueueEmailInput } from '../mail.types';
import type { MailConfigService } from './mail-config.service';
import { MailService } from './mail.service';

const input: EnqueueEmailInput = {
  template: 'PASSWORD_RESET',
  to: ' Persona@Example.com ',
  locale: 'es',
  payload: { resetUrl: 'https://x.test', expiresMinutes: 30 },
  dedupeKey: 'dedupe-1',
  expiresAt: new Date('2026-12-05T12:20:00.000Z'),
};

function missingTableError() {
  return new Prisma.PrismaClientKnownRequestError('x', {
    code: 'P2010',
    clientVersion: 'test',
    meta: { driverAdapterError: { cause: { originalCode: '42P01' } } },
  });
}

function build(enabled = true) {
  const createMany = jest.fn().mockResolvedValue({ count: 1 });
  const prisma = { emailOutbox: { createMany } };
  const scheduler = { kick: jest.fn() };
  const service = new MailService(
    prisma as unknown as PrismaService,
    { enabled } as unknown as MailConfigService,
    scheduler as unknown as MailScheduler,
  );

  return { service, createMany, scheduler, prisma };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('MailService.enqueue', () => {
  it('does nothing when the mail channel is disabled', async () => {
    const { service, createMany, scheduler } = build(false);

    await expect(service.enqueue(input)).resolves.toEqual({
      queued: false,
      reason: 'DISABLED',
    });
    expect(service.enabled).toBe(false);
    expect(createMany).not.toHaveBeenCalled();
    expect(scheduler.kick).not.toHaveBeenCalled();
  });

  it.each([
    'sin-arroba',
    'a@b',
    'a@c.cl\nbcc: x@y.cl',
    `${'a'.repeat(260)}@c.cl`,
  ])('rejects the invalid address %j', async (to) => {
    const { service, createMany } = build();

    await expect(service.enqueue({ ...input, to })).resolves.toEqual({
      queued: false,
      reason: 'INVALID_ADDRESS',
    });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('inserts a normalized row with skipDuplicates and kicks the worker', async () => {
    const { service, createMany, scheduler } = build();

    await expect(service.enqueue(input)).resolves.toEqual({ queued: true });

    expect(createMany).toHaveBeenCalledWith({
      data: [
        {
          template: 'PASSWORD_RESET',
          locale: 'es',
          toAddress: 'persona@example.com',
          payload: input.payload,
          dedupeKey: 'dedupe-1',
          expiresAt: input.expiresAt,
        },
      ],
      skipDuplicates: true,
    });
    expect(scheduler.kick).toHaveBeenCalledTimes(1);
  });

  it('uses the transaction client and leaves the kick to the caller', async () => {
    const { service, createMany, scheduler } = build();
    const txCreateMany = jest.fn().mockResolvedValue({ count: 1 });

    await expect(
      service.enqueue(input, {
        emailOutbox: { createMany: txCreateMany },
      } as never),
    ).resolves.toEqual({ queued: true });

    expect(txCreateMany).toHaveBeenCalledTimes(1);
    expect(createMany).not.toHaveBeenCalled();
    expect(scheduler.kick).not.toHaveBeenCalled();

    service.kick();
    expect(scheduler.kick).toHaveBeenCalledTimes(1);
  });

  it('reports a duplicate when the dedupe key already exists', async () => {
    const { service, createMany, scheduler } = build();
    createMany.mockResolvedValue({ count: 0 });

    await expect(service.enqueue(input)).resolves.toEqual({
      queued: false,
      reason: 'DUPLICATE',
    });
    expect(scheduler.kick).not.toHaveBeenCalled();
  });

  it('tolerates a missing table, warning once per hour without personal data', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, createMany } = build();
    createMany.mockRejectedValue(missingTableError());

    await expect(service.enqueue(input)).resolves.toEqual({
      queued: false,
      reason: 'TABLE_MISSING',
    });
    await expect(service.enqueue(input)).resolves.toEqual({
      queued: false,
      reason: 'TABLE_MISSING',
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('example.com');
  });

  it('rethrows unexpected database errors', async () => {
    const { service, createMany } = build();
    createMany.mockRejectedValue(new Error('boom'));

    await expect(service.enqueue(input)).rejects.toThrow('boom');
  });
});
