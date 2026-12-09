import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import type { Request } from 'express';
import {
  impersonationForbiddenError,
  impersonationReadOnlyError,
} from '../application/impersonation.errors';
import {
  ALLOW_IMPERSONATION_WRITE_KEY,
  NO_IMPERSONATION_KEY,
  type NoImpersonationScope,
} from '../decorators/impersonation.decorators';
import type { MaybeAuthenticatedRequest } from '../interfaces/authenticated-request.interface';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';

const READ_ONLY_METHODS = new Set(['GET', 'HEAD']);

function requestsCsv(request: Request): boolean {
  const format = (request.query as Record<string, unknown> | undefined)?.format;

  return (Array.isArray(format) ? format : [format]).some(
    (value) => typeof value === 'string' && value.toLowerCase() === 'csv',
  );
}

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  handleRequest<TUser = JwtPayload>(
    err: unknown,
    user: unknown,
    info: unknown,
    context: ExecutionContext,
    status?: unknown,
  ): TUser {
    const authenticated = super.handleRequest<TUser>(
      err,
      user,
      info,
      context,
      status,
    );

    if ((authenticated as JwtPayload | undefined)?.imp) {
      context.switchToHttp().getRequest<MaybeAuthenticatedRequest>().user =
        authenticated as JwtPayload;
      this.assertImpersonationAllowed(context);
    }

    return authenticated;
  }

  private assertImpersonationAllowed(context: ExecutionContext): void {
    const request = context.switchToHttp().getRequest<Request>();
    const targets = [context.getHandler(), context.getClass()];

    if (
      !READ_ONLY_METHODS.has(request.method.toUpperCase()) &&
      !this.reflector.getAllAndOverride<boolean | undefined>(
        ALLOW_IMPERSONATION_WRITE_KEY,
        targets,
      )
    ) {
      throw impersonationReadOnlyError();
    }

    const blocked = this.reflector.getAllAndOverride<
      NoImpersonationScope | undefined
    >(NO_IMPERSONATION_KEY, targets);

    if (blocked === 'always' || (blocked === 'csv' && requestsCsv(request))) {
      throw impersonationForbiddenError();
    }
  }
}
