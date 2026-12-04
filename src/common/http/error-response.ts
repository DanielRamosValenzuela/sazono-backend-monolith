import { STATUS_CODES } from 'node:http';

import { HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ThrottlerException } from '@nestjs/throttler';

export type ErrorResponse = {
  status: number;
  body: Record<string, unknown>;
  retryAfterSeconds?: number;
  log?: 'warn' | 'error';
};

export const PAYLOAD_TOO_LARGE_CODE = 'PAYLOAD_TOO_LARGE';

const STATUS_ERROR_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  410: 'GONE',
  413: PAYLOAD_TOO_LARGE_CODE,
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
  502: 'BAD_GATEWAY',
  503: 'SERVICE_UNAVAILABLE',
  504: 'GATEWAY_TIMEOUT',
};

const INTERNAL_ERROR_MESSAGE = 'Error interno del servidor. Intenta de nuevo.';
const BAD_REQUEST_STATUS: number = HttpStatus.BAD_REQUEST;
const BUSY_RETRY_SECONDS = 2;
const CONFLICT_RETRY_SECONDS = 1;

function codeForStatus(status: number): string {
  return (
    STATUS_ERROR_CODES[status] ??
    (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST')
  );
}

function errorBody(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    statusCode: status,
    error: STATUS_CODES[status],
    code,
    message,
    ...extra,
  };
}

function uniqueFields(meta: Record<string, unknown> | undefined): string[] {
  const target = meta?.target;

  if (Array.isArray(target)) {
    return target.filter((value): value is string => typeof value === 'string');
  }

  if (typeof target === 'string') {
    return [target];
  }

  const cause = (
    meta?.driverAdapterError as
      { cause?: { constraint?: { fields?: unknown } } } | undefined
  )?.cause;
  const fields = cause?.constraint?.fields;

  return Array.isArray(fields)
    ? fields.filter((value): value is string => typeof value === 'string')
    : [];
}

function fromHttpException(
  exception: HttpException,
  retryAfter: string | undefined,
): ErrorResponse {
  const status = exception.getStatus();
  const raw = exception.getResponse();
  const base: Record<string, unknown> =
    typeof raw === 'string' ? { message: raw } : { ...raw };
  const retryAfterSeconds = Number.parseInt(retryAfter ?? '', 10);

  if (exception instanceof ThrottlerException) {
    return {
      status,
      body: errorBody(
        status,
        'RATE_LIMITED',
        'Demasiadas solicitudes. Espera un momento e inténtalo de nuevo.',
        Number.isFinite(retryAfterSeconds) ? { retryAfterSeconds } : {},
      ),
    };
  }

  const code =
    typeof base.code === 'string'
      ? base.code
      : status === BAD_REQUEST_STATUS && Array.isArray(base.message)
        ? 'VALIDATION_FAILED'
        : codeForStatus(status);
  const bodyRetryAfterSeconds =
    typeof base.retryAfterSeconds === 'number' &&
    Number.isFinite(base.retryAfterSeconds) &&
    base.retryAfterSeconds > 0
      ? Math.ceil(base.retryAfterSeconds)
      : undefined;

  return {
    status,
    ...(bodyRetryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: bodyRetryAfterSeconds }),
    body: {
      ...errorBody(status, code, exception.message),
      ...base,
      code,
      statusCode: status,
    },
  };
}

function fromPrismaKnownError(
  exception: Prisma.PrismaClientKnownRequestError,
): ErrorResponse {
  switch (exception.code) {
    case 'P2002': {
      const fields = uniqueFields(exception.meta);

      return {
        status: HttpStatus.CONFLICT,
        log: 'warn',
        body: errorBody(
          HttpStatus.CONFLICT,
          'UNIQUE_VIOLATION',
          'Ya existe un registro con esos datos.',
          fields.length > 0 ? { fields } : {},
        ),
      };
    }
    case 'P2003':
      return {
        status: HttpStatus.CONFLICT,
        log: 'warn',
        body: errorBody(
          HttpStatus.CONFLICT,
          'FOREIGN_KEY_VIOLATION',
          'La operación depende de un registro que no existe o que todavía está en uso.',
        ),
      };
    case 'P2025':
      return {
        status: HttpStatus.NOT_FOUND,
        log: 'warn',
        body: errorBody(
          HttpStatus.NOT_FOUND,
          'NOT_FOUND',
          'El registro indicado no existe.',
        ),
      };
    case 'P2023':
      return {
        status: HttpStatus.BAD_REQUEST,
        log: 'warn',
        body: errorBody(
          HttpStatus.BAD_REQUEST,
          'INVALID_INPUT',
          'Alguno de los datos enviados no tiene un formato válido.',
        ),
      };
    case 'P2024':
    case 'P2028':
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        retryAfterSeconds: BUSY_RETRY_SECONDS,
        log: 'error',
        body: errorBody(
          HttpStatus.SERVICE_UNAVAILABLE,
          'SERVICE_BUSY',
          'El servicio está ocupado. Intenta de nuevo en unos segundos.',
          { retryAfterSeconds: BUSY_RETRY_SECONDS },
        ),
      };
    case 'P2034':
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        retryAfterSeconds: CONFLICT_RETRY_SECONDS,
        log: 'warn',
        body: errorBody(
          HttpStatus.SERVICE_UNAVAILABLE,
          'WRITE_CONFLICT',
          'Otra operación modificó los mismos datos al mismo tiempo. Intenta de nuevo.',
          { retryAfterSeconds: CONFLICT_RETRY_SECONDS },
        ),
      };
    default:
      return internalError();
  }
}

function internalError(): ErrorResponse {
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    log: 'error',
    body: errorBody(
      HttpStatus.INTERNAL_SERVER_ERROR,
      'INTERNAL_ERROR',
      INTERNAL_ERROR_MESSAGE,
    ),
  };
}

function httpErrorStatus(exception: unknown): number | undefined {
  if (typeof exception !== 'object' || exception === null) {
    return undefined;
  }

  const candidate = exception as { status?: unknown; statusCode?: unknown };
  const status = candidate.statusCode ?? candidate.status;

  return typeof status === 'number' && status >= 400 && status < 500
    ? status
    : undefined;
}

export function buildErrorResponse(
  exception: unknown,
  retryAfter?: string,
): ErrorResponse {
  if (exception instanceof HttpException) {
    return fromHttpException(exception, retryAfter);
  }

  if (exception instanceof Prisma.PrismaClientKnownRequestError) {
    return fromPrismaKnownError(exception);
  }

  if (exception instanceof Prisma.PrismaClientInitializationError) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      retryAfterSeconds: BUSY_RETRY_SECONDS,
      log: 'error',
      body: errorBody(
        HttpStatus.SERVICE_UNAVAILABLE,
        'DATABASE_UNAVAILABLE',
        'No se pudo conectar con la base de datos. Intenta de nuevo en unos segundos.',
        { retryAfterSeconds: BUSY_RETRY_SECONDS },
      ),
    };
  }

  const status = httpErrorStatus(exception);

  if (status === HttpStatus.PAYLOAD_TOO_LARGE) {
    return {
      status,
      body: errorBody(
        status,
        PAYLOAD_TOO_LARGE_CODE,
        'El contenido enviado es demasiado grande.',
      ),
    };
  }

  if (status !== undefined) {
    return {
      status,
      body: errorBody(
        status,
        codeForStatus(status),
        'La solicitud no es válida.',
      ),
    };
  }

  return internalError();
}
