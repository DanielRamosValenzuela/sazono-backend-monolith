import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BootstrapRestaurantDto } from './bootstrap-restaurant.dto';
import { UpdateRestaurantDto } from './update-restaurant.dto';

async function fieldsOf<T extends object>(
  type: new () => T,
  body: Record<string, unknown>,
) {
  const errors = await validate(
    plainToInstance(type, body, { enableImplicitConversion: true }),
    { whitelist: true, forbidNonWhitelisted: true },
  );

  return errors.map((error) => error.property);
}

const validBootstrap = () => ({
  restaurant: { name: 'Sazono Demo' },
  admin: {
    email: 'admin@sazono.cl',
    password: 'Sazono1234!',
    firstName: 'Daniel',
    lastName: 'Perez',
  },
});

describe('BootstrapRestaurantDto', () => {
  it('accepts a minimal valid payload and applies defaults', async () => {
    const instance = plainToInstance(BootstrapRestaurantDto, validBootstrap());

    expect(await validate(instance)).toEqual([]);
    expect(instance.restaurant.timezone).toBe('America/Santiago');
    expect(instance.restaurant.currency).toBe('CLP');
    expect(instance.restaurant.defaultLanguage).toBe('es');
  });

  it('rejects an empty body and a missing restaurant or admin', async () => {
    expect(await fieldsOf(BootstrapRestaurantDto, {})).toEqual([
      'restaurant',
      'admin',
    ]);
    expect(
      await fieldsOf(BootstrapRestaurantDto, {
        restaurant: validBootstrap().restaurant,
      }),
    ).toEqual(['admin']);
    expect(
      await fieldsOf(BootstrapRestaurantDto, { admin: validBootstrap().admin }),
    ).toEqual(['restaurant']);
  });

  it('rejects invalid timezone, currency, language, quota and names', async () => {
    for (const restaurant of [
      { name: 'X', timezone: 'Not/AZone' },
      { name: 'X', currency: 'ZZZ' },
      { name: 'X', defaultLanguage: 'klingon' },
      { name: 'X', branchQuota: 101 },
      { name: '   ' },
      { name: 'a'.repeat(121) },
      { name: 'X', legalName: 'a'.repeat(161) },
    ]) {
      expect(
        await fieldsOf(BootstrapRestaurantDto, {
          ...validBootstrap(),
          restaurant,
        }),
      ).toEqual(['restaurant']);
    }
  });

  it('accepts an optional contact phone and rejects garbage', async () => {
    for (const contactPhone of ['+56 9 1234 5678', '9 1234-5678', '']) {
      expect(
        await fieldsOf(BootstrapRestaurantDto, {
          ...validBootstrap(),
          restaurant: { name: 'X', contactPhone },
        }),
      ).toEqual([]);
    }

    for (const contactPhone of [
      'abc',
      '12345',
      '------',
      '+'.padEnd(40, '1'),
    ]) {
      expect(
        await fieldsOf(BootstrapRestaurantDto, {
          ...validBootstrap(),
          restaurant: { name: 'X', contactPhone },
        }),
      ).toEqual(['restaurant']);
    }
  });

  it('rejects blank admin names and trims the valid ones', async () => {
    const blank = {
      ...validBootstrap(),
      admin: { ...validBootstrap().admin, firstName: '   ' },
    };
    expect(await fieldsOf(BootstrapRestaurantDto, blank)).toEqual(['admin']);

    const padded = plainToInstance(BootstrapRestaurantDto, {
      ...validBootstrap(),
      admin: { ...validBootstrap().admin, lastName: ' Perez ' },
    });
    expect(await validate(padded)).toEqual([]);
    expect(padded.admin.lastName).toBe('Perez');
  });
});

describe('UpdateRestaurantDto', () => {
  it('accepts valid partial updates and null to clear legalName', async () => {
    for (const body of [
      {},
      { name: 'Sazono Bistro' },
      { timezone: 'America/Santiago', currency: 'USD', defaultLanguage: 'en' },
      { legalName: null },
      { branchQuota: 5 },
      { contactPhone: '+56 9 1234 5678' },
      { contactPhone: null },
      { contactPhone: '' },
      { contactPhone: '   ' },
    ]) {
      expect(await fieldsOf(UpdateRestaurantDto, body)).toEqual([]);
    }
  });

  it('rejects garbage timezone, currency, language, quota, names and slug', async () => {
    for (const [field, value] of [
      ['timezone', 'Not/AZone'],
      ['currency', 'ZZZ-not'],
      ['defaultLanguage', 'klingon'],
      ['branchQuota', 1_000_000],
      ['name', '   '],
      ['name', 'a'.repeat(121)],
      ['legalName', 'a'.repeat(161)],
      ['slug', 'a'.repeat(61)],
      ['contactPhone', 'llamame'],
      ['contactPhone', '12345'],
      ['contactPhone', '------'],
      ['contactPhone', 56912345678],
    ] as const) {
      expect(await fieldsOf(UpdateRestaurantDto, { [field]: value })).toEqual([
        field,
      ]);
    }
  });
});

describe('UpdateRestaurantDto contact phone transform', () => {
  it('trims the phone and keeps null as null', async () => {
    const padded = plainToInstance(UpdateRestaurantDto, {
      contactPhone: ' +56 9 1234 5678 ',
    });
    const cleared = plainToInstance(UpdateRestaurantDto, {
      contactPhone: null,
    });

    expect(await validate(padded)).toEqual([]);
    expect(padded.contactPhone).toBe('+56 9 1234 5678');
    expect(await validate(cleared)).toEqual([]);
    expect(cleared.contactPhone).toBeNull();
  });
});
