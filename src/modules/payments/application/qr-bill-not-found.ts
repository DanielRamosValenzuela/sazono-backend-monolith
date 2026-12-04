import { NotFoundException } from '@nestjs/common';

export const qrBillNotFound = (): NotFoundException =>
  new NotFoundException({
    message: 'La mesa no tiene una cuenta abierta.',
    code: 'QR_BILL_NOT_FOUND',
  });
