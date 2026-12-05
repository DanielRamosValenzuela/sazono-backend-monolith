import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BranchPulseQueryDto } from './branch-pulse.dto';

const BRANCH = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';

const validate = (plain: Record<string, unknown>) => {
  const dto = plainToInstance(BranchPulseQueryDto, plain, {
    enableImplicitConversion: true,
  });

  return {
    dto,
    errors: validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }),
  };
};

describe('BranchPulseQueryDto', () => {
  it('accepts only the branch id', () => {
    expect(validate({ branchId: BRANCH }).errors).toHaveLength(0);
  });

  it('parses cursor and wait from the query string', () => {
    const { dto, errors } = validate({
      branchId: BRANCH,
      cursor: '1764936000000',
      wait: '28',
    });

    expect(errors).toHaveLength(0);
    expect(dto.cursor).toBe(1764936000000);
    expect(dto.wait).toBe(28);
  });

  it('accepts cursor 0 and wait 0', () => {
    expect(
      validate({ branchId: BRANCH, cursor: '0', wait: '0' }).errors,
    ).toHaveLength(0);
  });

  it.each([
    ['branchId is not a uuid', { branchId: 'abc' }],
    ['cursor is negative', { branchId: BRANCH, cursor: '-1' }],
    ['cursor is decimal', { branchId: BRANCH, cursor: '1.5' }],
    ['cursor is not numeric', { branchId: BRANCH, cursor: 'abc' }],
    [
      'cursor exceeds the safe integer range',
      { branchId: BRANCH, cursor: '9999999999999999' },
    ],
    ['wait is 29', { branchId: BRANCH, wait: '29' }],
    ['wait is negative', { branchId: BRANCH, wait: '-1' }],
    ['wait is decimal', { branchId: BRANCH, wait: '2.5' }],
    ['an extra parameter is sent', { branchId: BRANCH, foo: '1' }],
  ])('rejects when %s', (_label, plain) => {
    expect(validate(plain).errors.length).toBeGreaterThan(0);
  });
});
