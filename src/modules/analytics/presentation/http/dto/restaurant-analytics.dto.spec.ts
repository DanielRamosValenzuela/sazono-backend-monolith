import { ValidationPipe } from '@nestjs/common';
import {
  RestaurantStatusQueryDto,
  RestaurantSummaryQueryDto,
} from './restaurant-analytics.dto';

const UUID = '11111111-1111-4111-8111-111111111111';

describe('restaurant analytics query dto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const summary = (value: unknown) =>
    pipe.transform(value, {
      type: 'query',
      metatype: RestaurantSummaryQueryDto,
    });
  const status = (value: unknown) =>
    pipe.transform(value, {
      type: 'query',
      metatype: RestaurantStatusQueryDto,
    });
  const ids = (n: number) =>
    Array.from(
      { length: n },
      (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`,
    ).join(',');

  it('accepts one, twenty and twenty one uuids and upper case', async () => {
    await expect(summary({ branchIds: UUID })).resolves.toBeDefined();
    await expect(
      summary({ branchIds: UUID.toUpperCase() }),
    ).resolves.toBeDefined();
    await expect(summary({ branchIds: ids(20) })).resolves.toBeDefined();
    await expect(summary({ branchIds: ids(21) })).resolves.toBeDefined();
    await expect(status({ branchIds: UUID })).resolves.toBeDefined();
  });

  it.each(['x', '', `${UUID} `, `${UUID},`, `,${UUID}`])(
    'rejects branchIds %p',
    async (branchIds) => {
      await expect(summary({ branchIds })).rejects.toBeDefined();
    },
  );

  it('rejects repeated branchIds', async () => {
    await expect(summary({ branchIds: [UUID, UUID] })).rejects.toBeDefined();
  });

  it('validates period, compare, format, locale and dates', async () => {
    await expect(
      summary({
        period: 'last7',
        compare: 'previous',
        format: 'csv',
        locale: 'en',
      }),
    ).resolves.toBeDefined();
    await expect(
      summary({ from: '2026-12-01', to: '2026-12-02' }),
    ).resolves.toBeDefined();

    for (const bad of [
      { period: 'custom' },
      { period: 'forever' },
      { compare: 'next' },
      { format: 'xml' },
      { locale: 'fr' },
      { from: '2026/12/01' },
      { to: '12-01-2026' },
    ]) {
      await expect(summary(bad)).rejects.toBeDefined();
    }
  });

  it('rejects unknown parameters', async () => {
    await expect(summary({ restaurantId: UUID })).rejects.toBeDefined();
    await expect(status({ branchId: UUID })).rejects.toBeDefined();
    await expect(status({ period: 'today' })).rejects.toBeDefined();
  });
});
