import { plainToInstance } from 'class-transformer';
import { IsOptional, validate } from 'class-validator';
import { TrimmedString } from './trimmed-string.decorator';

class Sample {
  @TrimmedString({ max: 5 })
  name!: string;

  @IsOptional()
  @TrimmedString({ max: 8, allowEmpty: true })
  note?: string | null;
}

async function check(plain: Record<string, unknown>) {
  const instance = plainToInstance(Sample, plain);
  const errors = await validate(instance);

  return { instance, errors };
}

describe('TrimmedString', () => {
  it('trims surrounding whitespace before validating', async () => {
    const { instance, errors } = await check({ name: '  Ana  ' });

    expect(errors).toHaveLength(0);
    expect(instance.name).toBe('Ana');
  });

  it('rejects empty and whitespace-only values', async () => {
    expect((await check({ name: '' })).errors).toHaveLength(1);
    expect((await check({ name: '    ' })).errors).toHaveLength(1);
  });

  it('rejects values longer than the maximum after trimming', async () => {
    expect((await check({ name: 'abcdef' })).errors).toHaveLength(1);
    expect((await check({ name: '  abcde  ' })).errors).toHaveLength(0);
  });

  it('rejects non-string values', async () => {
    expect((await check({ name: 123 })).errors).toHaveLength(1);
    expect((await check({ name: null })).errors).toHaveLength(1);
    expect((await check({})).errors).toHaveLength(1);
  });

  it('allows empty text and null when allowEmpty is set', async () => {
    expect((await check({ name: 'Ana', note: '   ' })).errors).toHaveLength(0);
    expect((await check({ name: 'Ana', note: null })).errors).toHaveLength(0);
    expect(
      (await check({ name: 'Ana', note: 'x'.repeat(9) })).errors,
    ).toHaveLength(1);
  });
});
