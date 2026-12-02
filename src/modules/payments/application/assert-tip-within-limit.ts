import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export function assertTipWithinLimit(
  tip: Prisma.Decimal,
  base: Prisma.Decimal,
): void {
  if (tip.gt(base)) {
    throw new BadRequestException({
      message: 'La propina no puede superar el monto a pagar.',
      code: 'TIP_TOO_HIGH',
    });
  }
}
