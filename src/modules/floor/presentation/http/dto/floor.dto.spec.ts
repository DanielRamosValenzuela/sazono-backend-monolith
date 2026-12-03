import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateTableDto,
  CreateTableZoneDto,
  ListCounterSessionsQueryDto,
  RenameTableZoneDto,
} from './floor.dto';

describe('ListCounterSessionsQueryDto', () => {
  const parse = (mine?: string) =>
    plainToInstance(
      ListCounterSessionsQueryDto,
      { branchId: 'b', mine },
      { enableImplicitConversion: true },
    ).mine;

  it('parses mine from the raw query string', () => {
    expect(parse('true')).toBe(true);
    expect(parse('false')).toBe(false);
    expect(parse(undefined)).toBeUndefined();
  });
});

describe('table and zone name normalization', () => {
  const branchId = '5b1f6a38-6d6b-4d8e-9b5c-0f1d2c3b4a59';

  it('trims zone names on create and rename', async () => {
    const created = plainToInstance(CreateTableZoneDto, {
      branchId,
      name: '  Terraza  ',
    });
    const renamed = plainToInstance(RenameTableZoneDto, { name: ' Patio ' });

    expect(created.name).toBe('Terraza');
    expect(renamed.name).toBe('Patio');
    expect(await validate(created)).toHaveLength(0);
    expect(await validate(renamed)).toHaveLength(0);
  });

  it('rejects blank zone names', async () => {
    const created = plainToInstance(CreateTableZoneDto, {
      branchId,
      name: '   ',
    });
    const renamed = plainToInstance(RenameTableZoneDto, { name: '' });

    expect(await validate(created)).not.toHaveLength(0);
    expect(await validate(renamed)).not.toHaveLength(0);
  });

  it('rejects zone names over 60 characters', async () => {
    const created = plainToInstance(CreateTableZoneDto, {
      branchId,
      name: 'a'.repeat(61),
    });

    expect(await validate(created)).not.toHaveLength(0);
  });

  it('trims table code and name', async () => {
    const table = plainToInstance(CreateTableDto, {
      branchId,
      code: ' m01 ',
      name: ' Mesa 1 ',
    });

    expect(table.code).toBe('m01');
    expect(table.name).toBe('Mesa 1');
    expect(await validate(table)).toHaveLength(0);
  });

  it('rejects blank or oversized table codes and names', async () => {
    const blankCode = plainToInstance(CreateTableDto, {
      branchId,
      code: '   ',
      name: 'Mesa 1',
    });
    const longCode = plainToInstance(CreateTableDto, {
      branchId,
      code: 'x'.repeat(21),
      name: 'Mesa 1',
    });
    const blankName = plainToInstance(CreateTableDto, {
      branchId,
      code: 'M01',
      name: ' ',
    });

    expect(await validate(blankCode)).not.toHaveLength(0);
    expect(await validate(longCode)).not.toHaveLength(0);
    expect(await validate(blankName)).not.toHaveLength(0);
  });
});
