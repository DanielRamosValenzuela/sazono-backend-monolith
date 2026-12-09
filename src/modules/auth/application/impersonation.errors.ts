import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

export const IMPERSONATION_READ_ONLY_CODE = 'IMPERSONATION_READ_ONLY';
export const IMPERSONATION_READ_ONLY_MESSAGE =
  'Estás viendo este restaurante como soporte: la sesión es de solo lectura y no puede cambiar nada.';
export const IMPERSONATION_FORBIDDEN_CODE = 'IMPERSONATION_FORBIDDEN';
export const IMPERSONATION_FORBIDDEN_MESSAGE =
  'Esta información no está disponible en una sesión de soporte.';
export const SUPPORT_SESSION_NOT_FOUND_CODE = 'SUPPORT_SESSION_NOT_FOUND';
export const SUPPORT_SESSION_NOT_FOUND_MESSAGE =
  'La sesión de soporte indicada no existe.';
export const SUPPORT_SESSION_ENDED_CODE = 'SUPPORT_SESSION_ENDED';
export const SUPPORT_SESSION_ENDED_MESSAGE =
  'La sesión de soporte terminó. Inicia "Ver como" otra vez desde la plataforma.';
export const SUPPORT_SESSION_LIMIT_CODE = 'SUPPORT_SESSION_LIMIT';

export const impersonationReadOnlyError = () =>
  new ForbiddenException({
    statusCode: 403,
    code: IMPERSONATION_READ_ONLY_CODE,
    error: 'Forbidden',
    message: IMPERSONATION_READ_ONLY_MESSAGE,
  });

export const impersonationForbiddenError = () =>
  new ForbiddenException({
    statusCode: 403,
    code: IMPERSONATION_FORBIDDEN_CODE,
    error: 'Forbidden',
    message: IMPERSONATION_FORBIDDEN_MESSAGE,
  });

export const supportSessionNotFoundError = () =>
  new NotFoundException({
    statusCode: 404,
    code: SUPPORT_SESSION_NOT_FOUND_CODE,
    error: 'Not Found',
    message: SUPPORT_SESSION_NOT_FOUND_MESSAGE,
  });

export const supportSessionEndedError = () =>
  new UnauthorizedException({
    statusCode: 401,
    code: SUPPORT_SESSION_ENDED_CODE,
    error: 'Unauthorized',
    message: SUPPORT_SESSION_ENDED_MESSAGE,
  });

export const supportSessionLimitError = (limit: number) =>
  new ConflictException({
    statusCode: 409,
    code: SUPPORT_SESSION_LIMIT_CODE,
    error: 'Conflict',
    message: `Ya tienes ${limit} sesiones de soporte abiertas. Cierra una para abrir otra.`,
  });
