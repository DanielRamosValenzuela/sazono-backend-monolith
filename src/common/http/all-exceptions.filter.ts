import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { buildErrorResponse } from './error-response';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionsHandler');

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const context = host.switchToHttp();
    const request = context.getRequest<Request & { id?: unknown }>();
    const response = context.getResponse<Response>();
    const retryAfter = response.getHeader?.('Retry-After');
    const result = buildErrorResponse(
      exception,
      typeof retryAfter === 'string' || typeof retryAfter === 'number'
        ? String(retryAfter)
        : undefined,
    );
    const requestId =
      typeof request.id === 'string' || typeof request.id === 'number'
        ? String(request.id)
        : undefined;

    const prismaCode =
      exception instanceof Prisma.PrismaClientKnownRequestError
        ? exception.code
        : undefined;

    if (result.log === 'error') {
      this.logger.error({ err: exception, requestId, prismaCode });
    } else if (result.log === 'warn') {
      this.logger.warn({
        requestId,
        status: result.status,
        prismaCode,
        message: exception instanceof Error ? exception.message : undefined,
      });
    }

    if (httpAdapter.isHeadersSent(response)) {
      httpAdapter.end(response);

      return;
    }

    if (result.retryAfterSeconds !== undefined) {
      httpAdapter.setHeader(
        response,
        'Retry-After',
        String(result.retryAfterSeconds),
      );
    }

    httpAdapter.reply(
      response,
      requestId && result.status >= 500
        ? { ...result.body, requestId }
        : result.body,
      result.status,
    );
  }
}
