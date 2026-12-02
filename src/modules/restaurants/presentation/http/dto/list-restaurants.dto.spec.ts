import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListLeadsQueryDto } from '../../../../leads/presentation/http/dto/leads.dto';
import { ListRestaurantsQueryDto } from './list-restaurants.dto';

const invalidFields = async <T extends object>(
  type: new () => T,
  query: Record<string, unknown>,
) => {
  const errors = await validate(
    plainToInstance(type, query, { enableImplicitConversion: true }),
    { whitelist: true, forbidNonWhitelisted: true },
  );

  return errors.map((error) => error.property);
};

describe.each([
  ['ListRestaurantsQueryDto', ListRestaurantsQueryDto, 'INACTIVE'],
  ['ListLeadsQueryDto', ListLeadsQueryDto, 'CONTACTED'],
] as Array<[string, new () => object & { q?: string }, string]>)(
  '%s',
  (_name, type, validStatus) => {
    it('accepts no parameters and a full set of valid ones', async () => {
      expect(await invalidFields(type, {})).toEqual([]);
      expect(
        await invalidFields(type, {
          q: ' beli ',
          status: validStatus,
          limit: '50',
          offset: '100',
        }),
      ).toEqual([]);
    });

    it('trims the search text', () => {
      const dto = plainToInstance(type, { q: '  beli  ' });

      expect(dto.q).toBe('beli');
    });

    it.each([
      [{ limit: 0 }, 'limit'],
      [{ limit: 201 }, 'limit'],
      [{ limit: 1.5 }, 'limit'],
      [{ offset: -1 }, 'offset'],
      [{ status: 'UNKNOWN' }, 'status'],
      [{ q: 'x'.repeat(81) }, 'q'],
    ])('rejects %j', async (query, field) => {
      expect(await invalidFields(type, query)).toContain(field);
    });
  },
);
