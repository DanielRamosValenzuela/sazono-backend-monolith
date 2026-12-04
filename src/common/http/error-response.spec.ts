import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ThrottlerException } from '@nestjs/throttler';
import { buildErrorResponse } from './error-response';

function prismaError(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError('boom', {
    code,
    clientVersion: 'test',
    meta,
  });
}

describe('buildErrorResponse', () => {
  describe('http exceptions', () => {
    it('adds a stable code and keeps the original message', () => {
      const result = buildErrorResponse(
        new NotFoundException('La carta indicada no existe.'),
      );

      expect(result.status).toBe(404);
      expect(result.body).toEqual({
        statusCode: 404,
        error: 'Not Found',
        code: 'NOT_FOUND',
        message: 'La carta indicada no existe.',
      });
    });

    it('marks class-validator failures and keeps the message array', () => {
      const result = buildErrorResponse(
        new BadRequestException({
          message: ['email must be an email'],
          error: 'Bad Request',
          statusCode: 400,
        }),
      );

      expect(result.body).toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        message: ['email must be an email'],
      });
    });

    it('keeps a domain code and every extra field of object bodies', () => {
      const result = buildErrorResponse(
        new ConflictException({
          code: 'REFUND_REQUIRED',
          message: 'Reembolsa primero.',
          paidAmount: '1000',
        }),
      );

      expect(result.status).toBe(409);
      expect(result.body).toEqual({
        statusCode: 409,
        error: 'Conflict',
        code: 'REFUND_REQUIRED',
        message: 'Reembolsa primero.',
        paidAmount: '1000',
      });
    });

    it('does not override a code that the exception already carries', () => {
      const result = buildErrorResponse(
        new HttpException(
          {
            statusCode: 429,
            message: 'Demasiados intentos.',
            code: 'PAIRING_THROTTLED',
            retryAfterSeconds: 30,
          },
          429,
        ),
      );

      expect(result.body).toMatchObject({
        code: 'PAIRING_THROTTLED',
        retryAfterSeconds: 30,
        message: 'Demasiados intentos.',
      });
    });

    it('exposes a positive retryAfterSeconds of the body so the filter can send Retry-After', () => {
      const locked = buildErrorResponse(
        new HttpException(
          { code: 'LOGIN_LOCKED', message: 'x', retryAfterSeconds: 61.2 },
          429,
        ),
      );

      expect(locked.retryAfterSeconds).toBe(62);
      expect(locked.body).toMatchObject({ retryAfterSeconds: 61.2 });
      expect(
        buildErrorResponse(new HttpException({ code: 'A', message: 'x' }, 429)),
      ).not.toHaveProperty('retryAfterSeconds');
      expect(
        buildErrorResponse(
          new HttpException(
            { code: 'A', message: 'x', retryAfterSeconds: 0 },
            429,
          ),
        ),
      ).not.toHaveProperty('retryAfterSeconds');
      expect(
        buildErrorResponse(
          new HttpException(
            { code: 'A', message: 'x', retryAfterSeconds: '5' },
            429,
          ),
        ),
      ).not.toHaveProperty('retryAfterSeconds');
    });

    it('wraps string responses and passport style 401 bodies', () => {
      expect(
        buildErrorResponse(new UnauthorizedException()).body,
      ).toMatchObject({
        statusCode: 401,
        error: 'Unauthorized',
        code: 'UNAUTHORIZED',
        message: 'Unauthorized',
      });
      expect(
        buildErrorResponse(new HttpException('Teapot', 418)).body,
      ).toMatchObject({
        statusCode: 418,
        code: 'BAD_REQUEST',
        message: 'Teapot',
      });
    });

    it('translates the throttler message and exposes the wait time', () => {
      const result = buildErrorResponse(new ThrottlerException(), '12');

      expect(result.status).toBe(429);
      expect(result.body).toEqual({
        statusCode: 429,
        error: 'Too Many Requests',
        code: 'RATE_LIMITED',
        message:
          'Demasiadas solicitudes. Espera un momento e inténtalo de nuevo.',
        retryAfterSeconds: 12,
      });
      expect(
        buildErrorResponse(new ThrottlerException()).body,
      ).not.toHaveProperty('retryAfterSeconds');
    });
  });

  describe('prisma errors', () => {
    it('maps unique violations to 409 with the offending fields', () => {
      const viaTarget = buildErrorResponse(
        prismaError('P2002', { target: ['branch_id', 'code'] }),
      );
      const viaAdapter = buildErrorResponse(
        prismaError('P2002', {
          driverAdapterError: {
            cause: { constraint: { fields: ['branch_id', 'name'] } },
          },
        }),
      );
      const bare = buildErrorResponse(prismaError('P2002'));

      expect(viaTarget.status).toBe(409);
      expect(viaTarget.body).toMatchObject({
        code: 'UNIQUE_VIOLATION',
        fields: ['branch_id', 'code'],
      });
      expect(viaAdapter.body).toMatchObject({ fields: ['branch_id', 'name'] });
      expect(bare.body).not.toHaveProperty('fields');
      expect(bare.log).toBe('warn');
    });

    it('maps missing records, bad references and malformed values to 4xx', () => {
      expect(buildErrorResponse(prismaError('P2025'))).toMatchObject({
        status: 404,
        body: { code: 'NOT_FOUND' },
      });
      expect(buildErrorResponse(prismaError('P2003'))).toMatchObject({
        status: 409,
        body: { code: 'FOREIGN_KEY_VIOLATION' },
      });
      expect(buildErrorResponse(prismaError('P2023'))).toMatchObject({
        status: 400,
        body: { code: 'INVALID_INPUT' },
      });
    });

    it('maps pool saturation and write conflicts to 503 with a retry hint', () => {
      for (const code of ['P2024', 'P2028']) {
        const result = buildErrorResponse(prismaError(code));

        expect(result).toMatchObject({
          status: 503,
          retryAfterSeconds: 2,
          log: 'error',
          body: { code: 'SERVICE_BUSY', retryAfterSeconds: 2 },
        });
      }

      expect(buildErrorResponse(prismaError('P2034'))).toMatchObject({
        status: 503,
        retryAfterSeconds: 1,
        body: { code: 'WRITE_CONFLICT' },
      });
    });

    it('maps an unreachable database to 503', () => {
      const result = buildErrorResponse(
        new Prisma.PrismaClientInitializationError('down', 'test'),
      );

      expect(result.status).toBe(503);
      expect(result.body).toMatchObject({ code: 'DATABASE_UNAVAILABLE' });
    });

    it('keeps unknown prisma codes as opaque 500s', () => {
      const result = buildErrorResponse(prismaError('P9999'));

      expect(result.status).toBe(500);
      expect(result.body).toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(JSON.stringify(result.body)).not.toContain('boom');
    });
  });

  describe('other errors', () => {
    it('hides the details of unexpected errors', () => {
      const result = buildErrorResponse(new Error('secret db detail'));

      expect(result).toMatchObject({ status: 500, log: 'error' });
      expect(result.body).toEqual({
        statusCode: 500,
        error: 'Internal Server Error',
        code: 'INTERNAL_ERROR',
        message: 'Error interno del servidor. Intenta de nuevo.',
      });
      expect(buildErrorResponse('string').status).toBe(500);
      expect(buildErrorResponse(undefined).status).toBe(500);
    });

    it('maps body parser style errors by status', () => {
      expect(
        buildErrorResponse(
          Object.assign(new Error('request entity too large'), {
            status: 413,
            statusCode: 413,
            type: 'entity.too.large',
          }),
        ),
      ).toMatchObject({
        status: 413,
        body: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'El contenido enviado es demasiado grande.',
        },
      });
      expect(
        buildErrorResponse(
          Object.assign(new Error('unsupported'), { statusCode: 415 }),
        ),
      ).toMatchObject({
        status: 415,
        body: { code: 'UNSUPPORTED_MEDIA_TYPE' },
      });
    });
  });
});
