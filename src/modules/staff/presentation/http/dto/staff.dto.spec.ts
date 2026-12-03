import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateStaffUserDto, UpdateStaffUserDto } from './staff.dto';

const BRANCH_ROLE = {
  branchId: '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676',
  role: 'WAITER',
};

async function check<T extends object>(
  type: new () => T,
  body: Record<string, unknown>,
) {
  const instance = plainToInstance(type, body, {
    enableImplicitConversion: true,
  });
  const errors = await validate(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  return { instance, fields: errors.map((error) => error.property) };
}

describe('CreateStaffUserDto', () => {
  const valid = {
    email: 'ana@sazono.cl',
    password: 'Temporal123!',
    firstName: 'Ana',
    lastName: 'Diaz',
    branchRoles: [BRANCH_ROLE],
  };

  it('accepts a complete payload and trims the names', async () => {
    const { instance, fields } = await check(CreateStaffUserDto, {
      ...valid,
      firstName: '  Ana ',
      lastName: ' Diaz  ',
    });

    expect(fields).toEqual([]);
    expect(instance.firstName).toBe('Ana');
    expect(instance.lastName).toBe('Diaz');
  });

  it('rejects blank, whitespace-only and over-long names', async () => {
    for (const firstName of ['', '   ', 'a'.repeat(81)]) {
      expect(
        (await check(CreateStaffUserDto, { ...valid, firstName })).fields,
      ).toEqual(['firstName']);
    }
    expect(
      (await check(CreateStaffUserDto, { ...valid, lastName: '   ' })).fields,
    ).toEqual(['lastName']);
  });

  it('bounds the password length', async () => {
    expect(
      (
        await check(CreateStaffUserDto, {
          ...valid,
          password: 'a'.repeat(129),
        })
      ).fields,
    ).toEqual(['password']);
  });
});

describe('UpdateStaffUserDto', () => {
  it('trims names and accepts an empty patch', async () => {
    const { instance, fields } = await check(UpdateStaffUserDto, {
      firstName: '  Ana ',
    });

    expect(fields).toEqual([]);
    expect(instance.firstName).toBe('Ana');
    expect((await check(UpdateStaffUserDto, {})).fields).toEqual([]);
  });

  it('rejects whitespace-only and over-long names', async () => {
    expect(
      (await check(UpdateStaffUserDto, { firstName: '   ' })).fields,
    ).toEqual(['firstName']);
    expect(
      (await check(UpdateStaffUserDto, { lastName: 'a'.repeat(81) })).fields,
    ).toEqual(['lastName']);
  });
});
