import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreatePlatformAdminDto,
  UpdatePlatformAdminDto,
} from './platform-admins.dto';

const validCreate = (overrides: Record<string, unknown> = {}) => ({
  email: '  Soporte@Sazono.cl ',
  firstName: ' Camila ',
  lastName: 'Rojas',
  password: 'Temporal-2026!',
  ...overrides,
});

const errorsOf = async (dto: object) =>
  (await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).map(
    (error) => error.property,
  );

describe('CreatePlatformAdminDto', () => {
  it('accepts a valid payload and normalizes email and names', async () => {
    const dto = plainToInstance(CreatePlatformAdminDto, validCreate());

    expect(await errorsOf(dto)).toEqual([]);
    expect(dto.email).toBe('soporte@sazono.cl');
    expect(dto.firstName).toBe('Camila');
    expect(dto.role).toBeUndefined();
  });

  it('accepts role SUPPORT and rejects OWNER', async () => {
    const support = plainToInstance(
      CreatePlatformAdminDto,
      validCreate({ role: 'SUPPORT' }),
    );
    const owner = plainToInstance(
      CreatePlatformAdminDto,
      validCreate({ role: 'OWNER' }),
    );

    expect(await errorsOf(support)).toEqual([]);
    expect(await errorsOf(owner)).toEqual(['role']);
  });

  it.each([
    ['a short password', { password: 'corta12' }, 'password'],
    ['a password over 72 characters', { password: 'a'.repeat(73) }, 'password'],
    ['a numeric password', { password: 12345678 }, 'password'],
    ['an invalid email', { email: 'no-es-correo' }, 'email'],
    ['a non-string email', { email: 5 }, 'email'],
    ['a blank first name', { firstName: '   ' }, 'firstName'],
    ['a long last name', { lastName: 'x'.repeat(81) }, 'lastName'],
  ])('rejects %s', async (_name, overrides, property) => {
    const dto = plainToInstance(CreatePlatformAdminDto, validCreate(overrides));

    expect(await errorsOf(dto)).toEqual([property]);
  });

  it('rejects unknown properties', async () => {
    const dto = plainToInstance(
      CreatePlatformAdminDto,
      validCreate({ status: 'ACTIVE' }),
    );

    expect(await errorsOf(dto)).toEqual(['status']);
  });
});

describe('UpdatePlatformAdminDto', () => {
  it('accepts status, role and a trimmed reason, all optional', async () => {
    const empty = plainToInstance(UpdatePlatformAdminDto, {});
    const full = plainToInstance(UpdatePlatformAdminDto, {
      status: 'DISABLED',
      role: 'OWNER',
      reason: '  Cambio de equipo ',
    });

    expect(await errorsOf(empty)).toEqual([]);
    expect(await errorsOf(full)).toEqual([]);
    expect(full.reason).toBe('Cambio de equipo');
  });

  it.each([
    ['INVITED status', { status: 'INVITED' }, 'status'],
    ['unknown status', { status: 'BANNED' }, 'status'],
    ['unknown role', { role: 'ADMIN' }, 'role'],
    ['a long reason', { reason: 'x'.repeat(501) }, 'reason'],
    ['a non-string reason', { reason: 7 }, 'reason'],
    ['an unknown property', { email: 'a@b.cl' }, 'email'],
  ])('rejects %s', async (_name, payload, property) => {
    const dto = plainToInstance(UpdatePlatformAdminDto, payload);

    expect(await errorsOf(dto)).toEqual([property]);
  });
});
