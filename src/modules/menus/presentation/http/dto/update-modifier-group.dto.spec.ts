import { ValidationPipe } from '@nestjs/common';
import { UpdateModifierGroupDto } from './menus.dto';

describe('UpdateModifierGroupDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const run = (value: unknown) =>
    pipe.transform(value, {
      type: 'body',
      metatype: UpdateModifierGroupDto,
    }) as Promise<UpdateModifierGroupDto>;

  it('accepts a null maximum so a group can go back to unlimited', async () => {
    const result = await run({ maxSelect: null });

    expect(result.maxSelect).toBeNull();
  });

  it('accepts a numeric maximum and minimum', async () => {
    const result = await run({ minSelect: 1, maxSelect: 2 });

    expect(result).toMatchObject({ minSelect: 1, maxSelect: 2 });
  });

  it('rejects a negative maximum', async () => {
    await expect(run({ maxSelect: -1 })).rejects.toBeDefined();
  });
});
