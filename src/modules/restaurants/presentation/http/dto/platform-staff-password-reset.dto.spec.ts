import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PlatformStaffPasswordResetDto } from './platform-staff-password-reset.dto';

const failures = async (body: Record<string, unknown>) => {
  const dto = plainToInstance(PlatformStaffPasswordResetDto, body);
  const errors = await validate(dto);

  return { dto, properties: errors.map((error) => error.property).sort() };
};

describe('PlatformStaffPasswordResetDto', () => {
  const valid = {
    reason: 'Admin sin acceso a su correo',
    confirmEmail: 'a@b.cl',
  };

  it('accepts a reason of 10 to 500 characters and trims both fields', async () => {
    const { dto, properties } = await failures({
      reason: `  ${'x'.repeat(10)}  `,
      confirmEmail: '  ana@resto.cl  ',
    });

    expect(properties).toEqual([]);
    expect(dto.reason).toBe('x'.repeat(10));
    expect(dto.confirmEmail).toBe('ana@resto.cl');
    expect(
      (await failures({ ...valid, reason: 'y'.repeat(500) })).properties,
    ).toEqual([]);
  });

  it.each([
    ['a reason of 9 characters', { reason: 'x'.repeat(9) }, ['reason']],
    [
      'a reason that is short once trimmed',
      { reason: `   ${'x'.repeat(9)}   ` },
      ['reason'],
    ],
    ['a reason of 501 characters', { reason: 'x'.repeat(501) }, ['reason']],
    ['a missing reason', { reason: undefined }, ['reason']],
    ['an empty confirmation', { confirmEmail: '   ' }, ['confirmEmail']],
    ['a missing confirmation', { confirmEmail: undefined }, ['confirmEmail']],
    [
      'a confirmation over 254 characters',
      { confirmEmail: `${'a'.repeat(250)}@b.cl` },
      ['confirmEmail'],
    ],
    ['a non string reason', { reason: 12345678901 }, ['reason']],
  ])('rejects %s', async (_, override, expected) => {
    expect((await failures({ ...valid, ...override })).properties).toEqual(
      expected,
    );
  });
});
