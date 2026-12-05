import { Logger } from '@nestjs/common';
import { EmailOutboxStatus, Prisma } from '@prisma/client';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { MailConfigService } from './mail-config.service';
import { EmailWorkerService } from './email-worker.service';
import { MailSendError } from './ports/mail-transport.port';

const NOW = new Date('2026-12-05T12:00:00.000Z');
const TOKEN = 'B'.repeat(43);
const RECIPIENT = 'persona@example.com';

const config = {
  batchSize: 10,
  leaseSeconds: 130,
  maxAttempts: 6,
  retryBaseMs: 30_000,
} as unknown as MailConfigService;

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'mail-1',
    template: 'PASSWORD_RESET',
    locale: 'es',
    toAddress: RECIPIENT,
    payload: {
      resetUrl: `https://app.sazono.test/es/restablecer#token=${TOKEN}`,
      expiresMinutes: 30,
    },
    attempts: 1,
    expiresAt: new Date(NOW.getTime() + 20 * 60_000),
    ...overrides,
  };
}

function build(rows: unknown[] = [row()]) {
  const queryRaw = jest.fn().mockResolvedValue(rows);
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const deleteMany = jest.fn().mockResolvedValue({ count: 0 });
  const send = jest.fn().mockResolvedValue({ providerMessageId: 'msg-1' });
  const prisma = {
    $queryRaw: queryRaw,
    emailOutbox: { updateMany, deleteMany },
  };
  const worker = new EmailWorkerService(
    prisma as unknown as PrismaService,
    config,
    { send },
  );

  return { worker, queryRaw, updateMany, deleteMany, send };
}

function terminalUpdates(updateMany: jest.Mock) {
  return updateMany.mock.calls
    .map(
      ([arg]) =>
        arg as { where: { id?: string }; data: Record<string, unknown> },
    )
    .filter((arg) => arg.where.id !== undefined);
}

let logSpies: jest.SpyInstance[];

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['setImmediate', 'nextTick'] });
  logSpies = [
    jest.spyOn(Logger.prototype, 'log').mockImplementation(),
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(),
    jest.spyOn(Logger.prototype, 'error').mockImplementation(),
  ];
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('EmailWorkerService.claim', () => {
  it('claims with a single skip-locked statement using the configured batch and lease', async () => {
    const { worker, queryRaw } = build([]);

    await worker.runOnce();

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const statement = queryRaw.mock.calls[0][0] as Prisma.Sql;

    expect(statement.sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(statement.sql).toContain('attempts = e.attempts + 1');
    expect(statement.sql).toContain('RETURNING');
    expect(statement.values).toEqual([10, 130]);
  });

  it('does not throw and logs once per hour when the table is missing', async () => {
    const { worker, queryRaw } = build();
    queryRaw.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('x', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { driverAdapterError: { cause: { originalCode: '42P01' } } },
      }),
    );

    await expect(worker.runOnce()).resolves.toMatchObject({ claimed: 0 });
    await expect(worker.runOnce()).resolves.toMatchObject({ claimed: 0 });

    expect(logSpies[1]).toHaveBeenCalledTimes(1);
    expect(logSpies[2]).not.toHaveBeenCalled();
  });

  it('rethrows other claim failures to the scheduler', async () => {
    const { worker, queryRaw } = build();
    queryRaw.mockRejectedValue(new Error('connection lost'));

    await expect(worker.runOnce()).rejects.toThrow('connection lost');
  });
});

describe('EmailWorkerService.runOnce delivery', () => {
  it('sends, marks SENT, clears the payload and uses the row id as idempotency key', async () => {
    const { worker, updateMany, send } = build();

    await expect(worker.runOnce()).resolves.toEqual({
      claimed: 1,
      sent: 1,
      failed: 0,
      retried: 0,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toBe('mail-1');
    expect(send.mock.calls[0][0]).toMatchObject({
      to: RECIPIENT,
      subject: 'Restablece tu contraseña de Sazono',
    });
    expect(terminalUpdates(updateMany)[0]).toEqual({
      where: { id: 'mail-1', status: EmailOutboxStatus.PENDING },
      data: {
        status: EmailOutboxStatus.SENT,
        sentAt: NOW,
        providerMessageId: 'msg-1',
        lastError: null,
        payload: {},
      },
    });
  });

  it('renders the english copy for en rows', async () => {
    const { worker, send } = build([row({ locale: 'en' })]);

    await worker.runOnce();

    expect(send.mock.calls[0][0].subject).toBe('Reset your Sazono password');
  });

  it('reschedules a retryable failure with the exponential backoff', async () => {
    const { worker, updateMany, send } = build([row({ attempts: 3 })]);
    send.mockRejectedValue(
      new MailSendError('MAIL_PROVIDER_ERROR', 'El proveedor falló.', true),
    );

    await expect(worker.runOnce()).resolves.toMatchObject({
      retried: 1,
      failed: 0,
    });

    const update = terminalUpdates(updateMany)[0];

    expect(update.data.status).toBeUndefined();
    expect(update.data.payload).toBeUndefined();
    expect(update.data.nextAttemptAt).toEqual(
      new Date(NOW.getTime() + 120_000),
    );
    expect(update.data.lastError).toBe(
      '[MAIL_PROVIDER_ERROR] El proveedor falló.',
    );
  });

  it('honors a longer Retry-After than the backoff', async () => {
    const { worker, updateMany, send } = build();
    send.mockRejectedValue(
      new MailSendError('MAIL_RATE_LIMITED', 'Límite.', true, 20_000),
    );

    await worker.runOnce();

    expect(terminalUpdates(updateMany)[0].data.nextAttemptAt).toEqual(
      new Date(NOW.getTime() + 30_000),
    );

    const second = build([row()]);
    second.send.mockRejectedValue(
      new MailSendError('MAIL_QUOTA_DAILY', 'Cuota.', true, 3_600_000),
    );
    await second.worker.runOnce();

    expect(terminalUpdates(second.updateMany)[0].data.nextAttemptAt).toEqual(
      new Date(NOW.getTime() + 3_600_000),
    );
  });

  it('fails a non retryable error at once and wipes the payload', async () => {
    const { worker, updateMany, send } = build();
    send.mockRejectedValue(
      new MailSendError('MAIL_REJECTED', 'Rechazado.', false),
    );

    await expect(worker.runOnce()).resolves.toMatchObject({ failed: 1 });

    expect(terminalUpdates(updateMany)[0].data).toEqual({
      status: EmailOutboxStatus.FAILED,
      lastError: '[MAIL_REJECTED] Rechazado.',
      payload: {},
    });
  });

  it('fails when a retryable error hits the last attempt', async () => {
    const { worker, updateMany, send } = build([row({ attempts: 6 })]);
    send.mockRejectedValue(
      new MailSendError('MAIL_PROVIDER_ERROR', 'Falló.', true),
    );

    await expect(worker.runOnce()).resolves.toMatchObject({ failed: 1 });

    expect(terminalUpdates(updateMany)[0].data.status).toBe(
      EmailOutboxStatus.FAILED,
    );
    expect(terminalUpdates(updateMany)[0].data.payload).toEqual({});
  });

  it('treats an unexpected transport error as retryable', async () => {
    const { worker, send } = build();
    send.mockRejectedValue(new Error('weird'));

    await expect(worker.runOnce()).resolves.toMatchObject({ retried: 1 });
  });

  it('fails rows that were claimed more than the maximum without sending', async () => {
    const { worker, updateMany, send } = build([row({ attempts: 7 })]);

    await expect(worker.runOnce()).resolves.toMatchObject({ failed: 1 });

    expect(send).not.toHaveBeenCalled();
    expect(terminalUpdates(updateMany)[0].data.lastError).toContain(
      '[MAX_ATTEMPTS]',
    );
    expect(terminalUpdates(updateMany)[0].data.payload).toEqual({});
  });

  it('fails expired rows without sending and wipes the payload', async () => {
    const { worker, updateMany, send } = build([
      row({ expiresAt: new Date(NOW.getTime() - 1000) }),
    ]);

    await expect(worker.runOnce()).resolves.toMatchObject({ failed: 1 });

    expect(send).not.toHaveBeenCalled();
    expect(terminalUpdates(updateMany)[0].data.lastError).toContain(
      '[EXPIRED]',
    );
    expect(terminalUpdates(updateMany)[0].data.payload).toEqual({});
  });

  it('fails rows whose template cannot be rendered', async () => {
    const { worker, updateMany, send } = build([
      row({ payload: { resetUrl: 'nope' } }),
      row({ id: 'mail-2', template: 'GHOST' }),
    ]);

    await expect(worker.runOnce()).resolves.toMatchObject({ failed: 2 });

    expect(send).not.toHaveBeenCalled();
    expect(
      terminalUpdates(updateMany).map((update) => update.data.lastError),
    ).toEqual([
      expect.stringContaining('[RENDER_FAILED]'),
      expect.stringContaining('[RENDER_FAILED]'),
    ]);
  });

  it('keeps processing the other rows when one blows up unexpectedly', async () => {
    const { worker, updateMany, send } = build([row(), row({ id: 'mail-2' })]);
    updateMany.mockRejectedValueOnce(new Error('db down'));

    await expect(worker.runOnce()).resolves.toMatchObject({
      claimed: 2,
      sent: 1,
    });

    expect(send).toHaveBeenCalledTimes(2);
  });

  it('never logs the recipient, the link or the content', async () => {
    const { worker, send } = build([row(), row({ id: 'mail-2', attempts: 7 })]);
    send.mockRejectedValueOnce(
      new MailSendError(
        'MAIL_AUTH_FAILED',
        'El proveedor respondió 401.',
        false,
      ),
    );

    await worker.runOnce();

    const logged = JSON.stringify(
      logSpies.flatMap((spy) => spy.mock.calls as unknown[]),
    );

    expect(logged).toContain('mail-1');
    expect(logged).not.toContain(RECIPIENT);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('restablecer');
  });

  it('raises the credential alert once per hour', async () => {
    const { worker, send } = build([row(), row({ id: 'mail-2' })]);
    send.mockRejectedValue(
      new MailSendError(
        'MAIL_AUTH_FAILED',
        'El proveedor respondió 401.',
        false,
      ),
    );

    await worker.runOnce();

    expect(logSpies[2]).toHaveBeenCalledTimes(1);
  });
});

describe('EmailWorkerService maintenance', () => {
  it('purges old finished rows and expires stale pending ones at most once per hour', async () => {
    const { worker, updateMany, deleteMany } = build([]);

    await worker.runOnce();
    await worker.runOnce();

    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany.mock.calls[0][0]).toEqual({
      where: {
        status: { in: [EmailOutboxStatus.SENT, EmailOutboxStatus.FAILED] },
        createdAt: { lt: new Date(NOW.getTime() - 30 * 86_400_000) },
      },
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0][0]).toEqual({
      where: {
        status: EmailOutboxStatus.PENDING,
        createdAt: { lt: new Date(NOW.getTime() - 86_400_000) },
      },
      data: {
        status: EmailOutboxStatus.FAILED,
        lastError: expect.stringContaining('[STALE]'),
        payload: {},
      },
    });

    jest.setSystemTime(new Date(NOW.getTime() + 3_600_001));
    await worker.runOnce();

    expect(deleteMany).toHaveBeenCalledTimes(2);
  });

  it('does not fail the tick when maintenance fails', async () => {
    const { worker, deleteMany } = build([]);
    deleteMany.mockRejectedValue(new Error('db down'));

    await expect(worker.runOnce()).resolves.toMatchObject({ claimed: 0 });
  });
});
