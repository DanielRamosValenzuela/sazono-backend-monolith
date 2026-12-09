import { NotFoundException } from '@nestjs/common';

export const restaurantNotFoundError = () =>
  new NotFoundException({
    code: 'RESTAURANT_NOT_FOUND',
    message: 'El restaurante no existe.',
  });
