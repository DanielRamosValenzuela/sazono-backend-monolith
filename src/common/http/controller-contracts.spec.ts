import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { ParseUUIDPipe } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { getMetadataStorage } from 'class-validator';

type RouteArgument = { index: number; data?: unknown; pipes?: unknown[] };
type ControllerClass = { name: string; prototype: object };
type DtoClass = { name: string; prototype: object };

const MODULES_DIR = join(__dirname, '..', '..', 'modules');

function controllerFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      return controllerFiles(path);
    }

    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

function loadControllers(): ControllerClass[] {
  return controllerFiles(MODULES_DIR).flatMap((file) =>
    Object.values(jest.requireActual<Record<string, unknown>>(file)).filter(
      (value): value is ControllerClass =>
        typeof value === 'function' &&
        Reflect.getMetadata('path', value) !== undefined,
    ),
  );
}

function routeArguments(controller: ControllerClass, paramtype: number) {
  return Object.getOwnPropertyNames(controller.prototype).flatMap((method) => {
    const args = Reflect.getMetadata(
      '__routeArguments__',
      controller,
      method,
    ) as Record<string, RouteArgument> | undefined;

    return Object.entries(args ?? {})
      .filter(([key]) => key.startsWith(`${paramtype}:`))
      .map(([, arg]) => ({ method, arg }));
  });
}

function usesParseUuidPipe(pipes: unknown[] = []) {
  return pipes.some(
    (pipe) => pipe === ParseUUIDPipe || pipe instanceof ParseUUIDPipe,
  );
}

function validatedProperties(dto: DtoClass): string[] {
  return getMetadataStorage()
    .getTargetValidationMetadatas(
      dto as never,
      undefined as never,
      false,
      false,
    )
    .map((metadata) => metadata.propertyName);
}

function documentedProperties(dto: DtoClass): string[] {
  const entries = (Reflect.getMetadata(
    'swagger/apiModelPropertiesArray',
    dto.prototype,
  ) ?? []) as string[];

  return entries.map((entry) => entry.replace(/^:/, ''));
}

describe('controller contracts', () => {
  const controllers = loadControllers();

  it('validates every path param named *Id with ParseUUIDPipe', () => {
    const missing = controllers.flatMap((controller) =>
      routeArguments(controller, RouteParamtypes.PARAM)
        .filter(
          ({ arg }) =>
            typeof arg.data === 'string' &&
            arg.data.endsWith('Id') &&
            !usesParseUuidPipe(arg.pipes),
        )
        .map(
          ({ method, arg }) =>
            `${controller.name}.${method}(${String(arg.data)})`,
        ),
    );

    expect(controllers.length).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it('documents every validated query dto property in OpenAPI', () => {
    const undocumented = controllers.flatMap((controller) =>
      routeArguments(controller, RouteParamtypes.QUERY)
        .filter(({ arg }) => arg.data === undefined)
        .flatMap(({ method, arg }) => {
          const types = Reflect.getMetadata(
            'design:paramtypes',
            controller.prototype,
            method,
          ) as DtoClass[] | undefined;
          const dto = types?.[arg.index];

          if (!dto || dto === Object) {
            return [];
          }

          const documented = documentedProperties(dto);

          return [...new Set(validatedProperties(dto))]
            .filter((property) => !documented.includes(property))
            .map((property) => `${dto.name}.${property}`);
        }),
    );

    expect(undocumented).toEqual([]);
  });
});
