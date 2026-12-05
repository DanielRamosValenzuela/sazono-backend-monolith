import 'reflect-metadata';
import {
  RequestMethod,
  StreamableFile,
  ValidationPipe,
  type ArgumentMetadata,
} from '@nestjs/common';
import {
  GUARDS_METADATA,
  HEADERS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { validationExceptionFactory } from '../../../../common/http/validation-exception.factory';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { CopyMenuToBranchService } from '../../application/copy-menu-to-branch.service';
import type { ExportMenuService } from '../../application/export-menu.service';
import type { ImportMenuService } from '../../application/import-menu.service';
import {
  CopyMenuToBranchDto,
  ExportMenuQueryDto,
  ImportMenuDto,
} from './dto/menu-transfer.dto';
import { MenuTransferController } from './menu-transfer.controller';
import { MenusController } from './menus.controller';

const UUID = '8f14e45f-ceea-4672-9a4d-0f0fd5b3b1c2';

const handlers = (controller: { prototype: object }) =>
  Object.getOwnPropertyNames(controller.prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => {
      const handler = Reflect.get(controller.prototype, name) as object;

      return {
        name,
        handler,
        path: Reflect.getMetadata(PATH_METADATA, handler) as string,
        method: Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod,
      };
    });

const segmentsMatch = (pattern: string, concrete: string): boolean => {
  const left = pattern.split('/');
  const right = concrete.split('/');

  return (
    left.length === right.length &&
    left.every((part, index) => part.startsWith(':') || part === right[index])
  );
};

describe('MenuTransferController', () => {
  const routes = handlers(MenuTransferController);
  const route = (name: string) => {
    const found = routes.find((entry) => entry.name === name);

    if (!found) {
      throw new Error(`Missing route ${name}`);
    }

    return found;
  };

  it('declares the five documented routes with their methods', () => {
    expect(
      routes.map((entry) => [
        RequestMethod[entry.method],
        entry.path,
        entry.name,
      ]),
    ).toEqual([
      ['GET', ':menuId/export', 'exportMenu'],
      ['POST', 'import/preview', 'previewImport'],
      ['POST', 'import', 'importMenu'],
      ['POST', ':menuId/copy-to-branch/preview', 'previewCopy'],
      ['POST', ':menuId/copy-to-branch', 'copyToBranch'],
    ]);
  });

  it('answers 200 for previews and the default status elsewhere', () => {
    const status = (name: string) =>
      Reflect.getMetadata(HTTP_CODE_METADATA, route(name).handler) as
        number | undefined;

    expect(status('previewImport')).toBe(200);
    expect(status('previewCopy')).toBe(200);
    expect(status('importMenu')).toBeUndefined();
    expect(status('copyToBranch')).toBeUndefined();
    expect(status('exportMenu')).toBeUndefined();
  });

  it('forbids caching the exported file', () => {
    expect(
      Reflect.getMetadata(HEADERS_METADATA, route('exportMenu').handler),
    ).toEqual([{ name: 'Cache-Control', value: 'private, no-store' }]);
  });

  it.each([
    ['exportMenu', 20],
    ['previewImport', 20],
    ['previewCopy', 20],
    ['importMenu', 6],
    ['copyToBranch', 6],
  ])('throttles %s at %i per minute', (name, limit) => {
    const { handler } = route(name);

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(
      limit,
    );
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });

  it('protects every route with the staff guards', () => {
    for (const { handler } of routes) {
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        JwtAuthGuard,
        ProfileTypeGuard,
      ]);
    }
  });

  it('validates the menuId parameter as a UUID on every route that has one', () => {
    for (const name of ['exportMenu', 'previewCopy', 'copyToBranch']) {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        MenuTransferController,
        name,
      ) as Record<string, { data?: string; pipes: unknown[] }>;
      const param = Object.values(args).find(
        (entry) => entry.data === 'menuId',
      );

      expect(param?.pipes).toHaveLength(1);
    }
  });

  it('is not shadowed by any route of MenusController, which is registered first', () => {
    const existing = handlers(MenusController);

    for (const { path, method } of routes) {
      const concrete = path.replace(':menuId', UUID);

      for (const other of existing.filter((entry) => entry.method === method)) {
        expect([other.path, segmentsMatch(other.path, concrete)]).toEqual([
          other.path,
          false,
        ]);
      }
    }
  });

  describe('handlers', () => {
    const exportExecute = jest.fn();
    const importPreview = jest.fn();
    const importApply = jest.fn();
    const copyPreview = jest.fn();
    const copyApply = jest.fn();
    const controller = new MenuTransferController(
      { execute: exportExecute } as unknown as ExportMenuService,
      {
        preview: importPreview,
        apply: importApply,
      } as unknown as ImportMenuService,
      {
        preview: copyPreview,
        apply: copyApply,
      } as unknown as CopyMenuToBranchService,
    );
    const authUser = { profileId: 'staff-1' } as never;

    beforeEach(() => jest.clearAllMocks());

    it('streams the export as an attachment with the right type', async () => {
      exportExecute.mockResolvedValue({
        content: 'a;b\n',
        filename: 'carta-x-v1.csv',
        contentType: 'text/csv; charset=utf-8',
      });

      const file = await controller.exportMenu(authUser, UUID, {
        format: 'csv',
      });

      expect(file).toBeInstanceOf(StreamableFile);
      expect(file.getHeaders()).toEqual({
        type: 'text/csv; charset=utf-8',
        disposition: 'attachment; filename="carta-x-v1.csv"',
        length: 4,
      });
      expect(exportExecute).toHaveBeenCalledWith(authUser, UUID, 'csv');
    });

    it('exports json when the query has no format', async () => {
      exportExecute.mockResolvedValue({
        content: '{}',
        filename: 'f.json',
        contentType: 'application/json; charset=utf-8',
      });

      await controller.exportMenu(authUser, UUID, {});

      expect(exportExecute).toHaveBeenCalledWith(authUser, UUID, 'json');
    });

    it('delegates previews and applies with the same arguments', async () => {
      const upload = { buffer: Buffer.from('x'), size: 1 } as never;
      const importDto = { branchId: UUID } as ImportMenuDto;
      const copyDto = { targetBranchId: UUID } as CopyMenuToBranchDto;

      await controller.previewImport(authUser, upload, importDto);
      await controller.importMenu(authUser, upload, importDto);
      await controller.previewCopy(authUser, UUID, copyDto);
      await controller.copyToBranch(authUser, UUID, copyDto);

      expect(importPreview).toHaveBeenCalledWith(authUser, upload, importDto);
      expect(importApply).toHaveBeenCalledWith(authUser, upload, importDto);
      expect(copyPreview).toHaveBeenCalledWith(authUser, UUID, copyDto);
      expect(copyApply).toHaveBeenCalledWith(authUser, UUID, copyDto);
    });
  });

  describe('request validation', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
      exceptionFactory: validationExceptionFactory,
      transformOptions: { enableImplicitConversion: true },
    });
    const run = <T>(
      type: new () => T,
      value: unknown,
      kind: ArgumentMetadata['type'] = 'body',
    ) =>
      pipe.transform(value, {
        type: kind,
        metatype: type,
        data: '',
      }) as Promise<T>;

    it('accepts the multipart import fields as strings', async () => {
      const dto = await run(ImportMenuDto, {
        branchId: UUID,
        name: '  Carta nueva  ',
        createMissingStations: 'true',
        defaultStationId: UUID,
      });

      expect(dto.name).toBe('Carta nueva');
      expect(dto.createMissingStations).toBe('true');
    });

    it.each([
      ['yes', { branchId: UUID, createMissingStations: 'yes' }],
      ['an unknown field', { branchId: UUID, extra: 1 }],
      ['a bad branch id', { branchId: 'x' }],
      ['an empty name', { branchId: UUID, name: '   ' }],
      ['a name over 120', { branchId: UUID, name: 'n'.repeat(121) }],
    ])('rejects an import body with %s', async (_label, body) => {
      await expect(run(ImportMenuDto, body)).rejects.toMatchObject({
        response: { code: 'VALIDATION_FAILED' },
      });
    });

    it('accepts a copy body and keeps the boolean strict', async () => {
      const dto = await run(CopyMenuToBranchDto, {
        targetBranchId: UUID,
        createMissingStations: false,
      });

      expect(dto.createMissingStations).toBe(false);
      await expect(
        run(CopyMenuToBranchDto, {
          targetBranchId: UUID,
          createMissingStations: 'false',
        }),
      ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
      await expect(run(CopyMenuToBranchDto, {})).rejects.toMatchObject({
        response: { code: 'VALIDATION_FAILED' },
      });
    });

    it('accepts json and csv as export formats and nothing else', async () => {
      expect(
        (await run(ExportMenuQueryDto, {}, 'query')).format,
      ).toBeUndefined();
      expect(
        (await run(ExportMenuQueryDto, { format: 'csv' }, 'query')).format,
      ).toBe('csv');
      await expect(
        run(ExportMenuQueryDto, { format: 'xlsx' }, 'query'),
      ).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    });
  });
});
