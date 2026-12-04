import { BadRequestException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export const INVALID_JSON_CODE = 'INVALID_JSON';
export const INVALID_JSON_MESSAGE =
  'El cuerpo de la solicitud no es un JSON válido.';

const BODY_PARSE_FAILED = 'entity.parse.failed';

export function invalidJsonErrorHandler(
  error: unknown,
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const parseFailed =
    typeof error === 'object' &&
    error !== null &&
    (error as { type?: unknown }).type === BODY_PARSE_FAILED;

  next(
    parseFailed
      ? new BadRequestException({
          message: INVALID_JSON_MESSAGE,
          code: INVALID_JSON_CODE,
        })
      : error,
  );
}
