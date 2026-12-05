import { ValidationPipe } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  ImportSavedViewsDto,
  SavedViewBodyDto,
} from './reports-saved-views.dto';

function errorsOf<T extends object>(cls: new () => T, body: unknown) {
  const instance = plainToInstance(cls, body, {
    enableImplicitConversion: true,
  });

  return validateSync(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}

const valid = {
  name: 'Con propina',
  tab: 'payments',
  filters: { hasTip: 'true' },
};

describe('SavedViewBodyDto', () => {
  it('accepts a valid body, with and without optional fields', () => {
    expect(errorsOf(SavedViewBodyDto, valid)).toHaveLength(0);
    expect(errorsOf(SavedViewBodyDto, { name: 'x', filters: {} })).toHaveLength(
      0,
    );
    expect(
      errorsOf(SavedViewBodyDto, {
        ...valid,
        tab: null,
        sort: { field: 'tip', direction: 'asc' },
      }),
    ).toHaveLength(0);
  });

  it.each([
    ['empty name', { ...valid, name: '' }],
    ['blank name', { ...valid, name: '   ' }],
    ['41 chars', { ...valid, name: 'a'.repeat(41) }],
    ['control chars', { ...valid, name: 'a\u0007b' }],
    ['tab dailyZ', { ...valid, tab: 'dailyZ' }],
    ['tab foo', { ...valid, tab: 'foo' }],
    ['extra staffUserId', { ...valid, staffUserId: 'x' }],
    ['unknown filter', { ...valid, filters: { foo: 'x' } }],
    ['missing filters', { name: 'x' }],
    [
      'bad sort field',
      { ...valid, sort: { field: 'amount', direction: 'asc' } },
    ],
    [
      'bad sort direction',
      { ...valid, sort: { field: 'date', direction: 'up' } },
    ],
  ])('rejects %s', (_label, body) => {
    expect(errorsOf(SavedViewBodyDto, body).length).toBeGreaterThan(0);
  });

  it('trims the name', () => {
    const instance = plainToInstance(SavedViewBodyDto, {
      ...valid,
      name: '  Hola  ',
    });

    expect(instance.name).toBe('Hola');
  });

  it('uses isSavedViewFilters as the constraint name', () => {
    const [error] = errorsOf(SavedViewBodyDto, {
      ...valid,
      filters: { foo: 'x' },
    });

    expect(Object.keys(error.constraints ?? {})).toContain(
      'isSavedViewFilters',
    );
  });
});

describe('ImportSavedViewsDto', () => {
  const view = (index: number) => ({ name: `v${index}`, filters: {} });

  it('accepts 1 to 20 views', () => {
    expect(errorsOf(ImportSavedViewsDto, { views: [view(1)] })).toHaveLength(0);
    expect(
      errorsOf(ImportSavedViewsDto, {
        views: Array.from({ length: 20 }, (_, index) => view(index)),
      }),
    ).toHaveLength(0);
  });

  it('rejects 0 and 21 views', () => {
    expect(errorsOf(ImportSavedViewsDto, { views: [] }).length).toBeGreaterThan(
      0,
    );
    expect(
      errorsOf(ImportSavedViewsDto, {
        views: Array.from({ length: 21 }, (_, index) => view(index)),
      }).length,
    ).toBeGreaterThan(0);
  });

  it('rejects the whole batch when one view is invalid', () => {
    expect(
      errorsOf(ImportSavedViewsDto, {
        views: [view(1), { name: '', filters: {} }, view(3)],
      }).length,
    ).toBeGreaterThan(0);
  });

  it('works through the global ValidationPipe options', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    await expect(
      pipe.transform(
        { views: [view(1)] },
        { type: 'body', metatype: ImportSavedViewsDto },
      ),
    ).resolves.toBeInstanceOf(ImportSavedViewsDto);
  });
});
