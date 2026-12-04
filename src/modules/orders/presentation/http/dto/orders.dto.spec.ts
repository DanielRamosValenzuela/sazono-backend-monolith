import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateQrOrderDto, CreateWaiterOrderDto } from './orders.dto';

const MENU_ITEM_ID = '0b7f6d6e-5a41-4b8a-9c53-2f0e8a1d4c11';
const SESSION_ID = '1c8a7e7f-6b52-4c9b-8d64-3a1f9b2e5d22';

const lines = (count: number) =>
  Array.from({ length: count }, () => ({
    menuItemId: MENU_ITEM_ID,
    quantity: 1,
  }));

const invalidProperties = async <T extends object>(
  type: new () => T,
  body: Record<string, unknown>,
) =>
  (await validate(plainToInstance(type, body))).map((error) => error.property);

describe('CreateQrOrderDto', () => {
  it('accepts up to 30 lines and rejects 31', async () => {
    expect(
      await invalidProperties(CreateQrOrderDto, { items: lines(30) }),
    ).toEqual([]);
    expect(
      await invalidProperties(CreateQrOrderDto, { items: lines(31) }),
    ).toEqual(['items']);
  });

  it('keeps rejecting an empty order', async () => {
    expect(await invalidProperties(CreateQrOrderDto, { items: [] })).toEqual([
      'items',
    ]);
  });
});

describe('CreateWaiterOrderDto', () => {
  it('keeps the 50 line limit for staff orders', async () => {
    expect(
      await invalidProperties(CreateWaiterOrderDto, {
        tableSessionId: SESSION_ID,
        items: lines(50),
      }),
    ).toEqual([]);
    expect(
      await invalidProperties(CreateWaiterOrderDto, {
        tableSessionId: SESSION_ID,
        items: lines(51),
      }),
    ).toEqual(['items']);
  });
});
