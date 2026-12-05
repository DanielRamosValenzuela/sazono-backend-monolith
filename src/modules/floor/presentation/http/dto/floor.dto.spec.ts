import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateTableDto,
  CreateTableZoneDto,
  ListCounterSessionsQueryDto,
  MergeTableSessionsDto,
  MoveTableSessionDto,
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

describe('move and merge DTOs', () => {
  const uuid = '5b1f6a38-6d6b-4d8e-9b5c-0f1d2c3b4a59';
  const other = '7c2e1b49-1f6c-4a2b-8d3e-2a4b6c8d0e1f';
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const check = <T>(type: new () => T, value: unknown) =>
    pipe.transform(value, { type: 'body', metatype: type });

  it('accepts a move with only the target and with the expected table', async () => {
    await expect(
      check(MoveTableSessionDto, { targetTableId: uuid }),
    ).resolves.toMatchObject({ targetTableId: uuid });
    await expect(
      check(MoveTableSessionDto, {
        targetTableId: uuid,
        expectedTableId: other,
      }),
    ).resolves.toMatchObject({ expectedTableId: other });
  });

  it.each([
    [{}],
    [{ targetTableId: '' }],
    [{ targetTableId: 'abc' }],
    [{ targetTableId: uuid, expectedTableId: 'abc' }],
    [{ targetTableId: uuid, extra: true }],
  ])('rejects the invalid move body %j', async (body) => {
    await expect(check(MoveTableSessionDto, body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('accepts a merge with a target session and rejects anything else', async () => {
    await expect(
      check(MergeTableSessionsDto, { targetTableSessionId: uuid }),
    ).resolves.toMatchObject({ targetTableSessionId: uuid });

    for (const body of [
      {},
      { targetTableSessionId: '' },
      { targetTableSessionId: 'abc' },
      { targetTableSessionId: uuid, extra: 1 },
    ]) {
      await expect(check(MergeTableSessionsDto, body)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
  });
});
