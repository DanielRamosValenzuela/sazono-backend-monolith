import type { ArgumentsHost } from '@nestjs/common';
import { ConflictException, HttpException, Logger } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter';

function setup(options: { headersSent?: boolean; retryAfter?: string } = {}) {
  const adapter = {
    reply: jest.fn(),
    setHeader: jest.fn(),
    end: jest.fn(),
    isHeadersSent: jest.fn().mockReturnValue(options.headersSent ?? false),
  };
  const response = {
    getHeader: jest.fn().mockReturnValue(options.retryAfter),
  };
  const request = { id: 'req-1' };
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  const filter = new AllExceptionsFilter({
    httpAdapter: adapter,
  } as unknown as HttpAdapterHost);

  return { adapter, response, host, filter };
}

describe('AllExceptionsFilter', () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('replies with the normalized body and the exception status', () => {
    const { adapter, host, filter } = setup();

    filter.catch(
      new ConflictException({ code: 'X', message: 'Conflicto.' }),
      host,
    );

    expect(adapter.reply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ statusCode: 409, code: 'X' }),
      409,
    );
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('logs unexpected errors and returns an opaque 500 with the request id', () => {
    const { adapter, host, filter } = setup();

    filter.catch(new Error('db password in message'), host);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const [, body, status] = adapter.reply.mock.calls[0] as [
      unknown,
      Record<string, unknown>,
      number,
    ];

    expect(status).toBe(500);
    expect(body).toMatchObject({ code: 'INTERNAL_ERROR', requestId: 'req-1' });
    expect(JSON.stringify(body)).not.toContain('password');
  });

  it('sets Retry-After from the retryAfterSeconds of a locked login', () => {
    const { adapter, host, filter } = setup();

    filter.catch(
      new HttpException(
        { code: 'LOGIN_LOCKED', message: 'Bloqueado.', retryAfterSeconds: 840 },
        429,
      ),
      host,
    );

    expect(adapter.setHeader).toHaveBeenCalledWith(
      expect.anything(),
      'Retry-After',
      '840',
    );
    expect(adapter.reply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ code: 'LOGIN_LOCKED', retryAfterSeconds: 840 }),
      429,
    );
  });

  it('sets Retry-After for pool saturation', () => {
    const { adapter, host, filter } = setup();

    filter.catch(
      new Prisma.PrismaClientKnownRequestError('timeout', {
        code: 'P2028',
        clientVersion: 'test',
      }),
      host,
    );

    expect(adapter.setHeader).toHaveBeenCalledWith(
      expect.anything(),
      'Retry-After',
      '2',
    );
    expect(adapter.reply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ code: 'SERVICE_BUSY', requestId: 'req-1' }),
      503,
    );
  });

  it('warns on mapped prisma conflicts without a request id in the body', () => {
    const { adapter, host, filter } = setup();

    filter.catch(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'test',
        meta: { target: ['code'] },
      }),
      host,
    );

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(adapter.reply).toHaveBeenCalledWith(
      expect.anything(),
      expect.not.objectContaining({ requestId: expect.anything() }),
      409,
    );
  });

  it('closes the response when headers were already sent', () => {
    const { adapter, host, filter } = setup({ headersSent: true });

    filter.catch(new Error('late'), host);

    expect(adapter.end).toHaveBeenCalledTimes(1);
    expect(adapter.reply).not.toHaveBeenCalled();
  });
});
