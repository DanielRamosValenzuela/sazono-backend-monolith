import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateStaffAlertDto } from './staff-alert.dto';

const BRANCH = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';

const check = (overrides: Record<string, unknown> = {}) => {
  const dto = plainToInstance(
    CreateStaffAlertDto,
    {
      branchId: BRANCH,
      message: 'Agotado: salmón',
      targetRoles: ['WAITER'],
      ...overrides,
    },
    { enableImplicitConversion: true },
  );

  return {
    dto,
    errors: validateSync(dto, {
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  };
};

describe('CreateStaffAlertDto', () => {
  it('accepts a normal alert', () => {
    expect(check().errors).toHaveLength(0);
  });

  it('accepts 1 and exactly 140 characters', () => {
    expect(check({ message: 'a' }).errors).toHaveLength(0);
    expect(check({ message: 'a'.repeat(140) }).errors).toHaveLength(0);
  });

  it('accepts emoji and ZWJ sequences', () => {
    const { dto, errors } = check({ message: 'AUD-D02 👨‍🍳 listo' });

    expect(errors).toHaveLength(0);
    expect(dto.message).toBe('AUD-D02 👨‍🍳 listo');
  });

  it('trims and collapses runs of two or more spaces', () => {
    expect(check({ message: '  AUD-D02 1   2  ' }).dto.message).toBe(
      'AUD-D02 1 2',
    );
    expect(check({ message: 'AUD-D02 1  2' }).dto.message).toBe('AUD-D02 1 2');
  });

  it.each([
    ['empty', ''],
    ['only spaces', '    '],
    ['141 characters', 'a'.repeat(141)],
    ['a line break', 'a\nb'],
    ['a carriage return', 'a\rb'],
    ['a tab', 'a\tb'],
    ['NUL', 'a\u0000b'],
    ['BEL', 'a\u0007b'],
    ['a C1 control (U+0085)', 'a\u0085b'],
    ['U+2028', 'a\u2028b'],
    ['U+2029', 'a\u2029b'],
    ['a right-to-left override (U+202E)', 'a\u202Eb'],
    ['a bidirectional isolate (U+2067)', 'a\u2067b'],
  ])('rejects a message that is %s', (_label, message) => {
    expect(check({ message }).errors.length).toBeGreaterThan(0);
  });

  it('reports a Spanish message for control characters', () => {
    const [error] = check({ message: 'a\nb' }).errors;

    expect(Object.values(error.constraints ?? {})).toContain(
      'message: no puede contener saltos de línea, tabulaciones ni caracteres de control',
    );
  });

  it('accepts one to six distinct valid roles', () => {
    expect(
      check({
        targetRoles: [
          'ADMIN',
          'SUPERVISOR',
          'CASHIER',
          'WAITER',
          'KITCHEN',
          'BAR',
        ],
      }).errors,
    ).toHaveLength(0);
    expect(check({ targetRoles: ['BAR'] }).errors).toHaveLength(0);
  });

  it.each([
    ['empty roles', []],
    ['repeated roles', ['WAITER', 'WAITER']],
    ['an unknown role', ['BOSS']],
    [
      'seven roles',
      ['ADMIN', 'SUPERVISOR', 'CASHIER', 'WAITER', 'KITCHEN', 'BAR', 'WAITER'],
    ],
    ['a non array value', 'WAITER'],
  ])('rejects %s', (_label, targetRoles) => {
    expect(check({ targetRoles }).errors.length).toBeGreaterThan(0);
  });

  it('rejects a branch that is not a uuid', () => {
    expect(check({ branchId: 'abc' }).errors.length).toBeGreaterThan(0);
  });

  it('rejects extra fields', () => {
    expect(check({ foo: 'bar' }).errors.length).toBeGreaterThan(0);
  });
});
