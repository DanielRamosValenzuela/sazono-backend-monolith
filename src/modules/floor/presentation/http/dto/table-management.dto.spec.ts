import { ValidationPipe } from '@nestjs/common';
import { TableStatus } from '@prisma/client';
import { UpdateTableDto } from './table-management.dto';

describe('UpdateTableDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  });
  const run = (value: unknown) =>
    pipe.transform(value, { type: 'body', metatype: UpdateTableDto });

  it('trims strings and accepts a partial payload', async () => {
    await expect(
      run({ code: '  T-1 ', name: ' Terraza ', capacity: 6 }),
    ).resolves.toMatchObject({ code: 'T-1', name: 'Terraza', capacity: 6 });
  });

  it('accepts DISABLED and AVAILABLE but not OCCUPIED', async () => {
    await expect(run({ status: TableStatus.DISABLED })).resolves.toBeDefined();
    await expect(run({ status: TableStatus.AVAILABLE })).resolves.toBeDefined();
    await expect(run({ status: TableStatus.OCCUPIED })).rejects.toBeDefined();
  });

  it('caps the capacity at 24 and rejects blank names', async () => {
    await expect(run({ capacity: 25 })).rejects.toBeDefined();
    await expect(run({ capacity: 0 })).rejects.toBeDefined();
    await expect(run({ name: '   ' })).rejects.toBeDefined();
    await expect(run({ code: 'x'.repeat(21) })).rejects.toBeDefined();
  });
});
