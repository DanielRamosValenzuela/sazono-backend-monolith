import { ParseUUIDPipe } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import type { Request } from 'express';
import { ALLOW_IMPERSONATION_WRITE_KEY } from '../../../auth/decorators/impersonation.decorators';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { PlatformOwnerGuard } from '../../../auth/guards/platform-owner.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import type { SupportSessionsService } from '../../application/support-sessions.service';
import { PlatformSupportSessionsController } from './platform-support-sessions.controller';
import { SupportSessionsController } from './support-sessions.controller';

const SESSION_ID = '0f6c1f6e-3b1d-4d57-9a55-6f0d1d6b6a10';
const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';

const metadataOf = (controller: { prototype: object }, method: string) =>
  Reflect.get(controller.prototype, method) as object;

describe('PlatformSupportSessionsController', () => {
  const service = { start: jest.fn(), end: jest.fn(), list: jest.fn() };
  const controller = new PlatformSupportSessionsController(
    service as unknown as SupportSessionsService,
  );
  const authUser: JwtPayload = {
    sub: 'auth-admin-1',
    profileType: LoginProfileType.PLATFORM_ADMIN,
    profileId: 'admin-1',
  };
  const request = {
    ip: '10.0.0.1',
    headers: { 'user-agent': 'jest' },
  } as unknown as Request;
  const meta = { ip: '10.0.0.1', userAgent: 'jest' };

  beforeEach(() => jest.resetAllMocks());

  it('serves under v1/platform/support-sessions for platform admins (OWNER or SUPPORT)', () => {
    expect(Reflect.getMetadata('path', PlatformSupportSessionsController)).toBe(
      'v1/platform/support-sessions',
    );
    expect(
      Reflect.getMetadata('__guards__', PlatformSupportSessionsController),
    ).toEqual([JwtAuthGuard, ProfileTypeGuard]);
    expect(
      Reflect.getMetadata(
        'required_profile_type',
        PlatformSupportSessionsController,
      ),
    ).toBe(LoginProfileType.PLATFORM_ADMIN);
  });

  it('restricts only the history to owners', () => {
    const guardsOf = (method: string) =>
      (Reflect.getMetadata(
        '__guards__',
        metadataOf(PlatformSupportSessionsController, method),
      ) ?? []) as unknown[];

    expect(guardsOf('list')).toEqual([PlatformOwnerGuard]);
    expect(guardsOf('start')).toEqual([]);
    expect(guardsOf('end')).toEqual([]);
  });

  it('throttles start to 10 per minute', () => {
    const handler = metadataOf(PlatformSupportSessionsController, 'start');

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(10);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });

  it('answers 200 on end and validates :sessionId as a uuid', () => {
    const args = Reflect.getMetadata(
      '__routeArguments__',
      PlatformSupportSessionsController,
      'end',
    ) as Record<string, { data?: string; pipes?: unknown[] }>;
    const param = Object.entries(args).find(([key]) =>
      key.startsWith(`${RouteParamtypes.PARAM}:`),
    )?.[1];

    expect(
      Reflect.getMetadata(
        '__httpCode__',
        metadataOf(PlatformSupportSessionsController, 'end'),
      ),
    ).toBe(200);
    expect(param?.data).toBe('sessionId');
    expect(param?.pipes).toContain(ParseUUIDPipe);
  });

  it('never allows writes with a support token on any of its routes', () => {
    for (const method of ['start', 'end', 'list']) {
      expect(
        Reflect.getMetadata(
          ALLOW_IMPERSONATION_WRITE_KEY,
          metadataOf(PlatformSupportSessionsController, method),
        ),
      ).toBeUndefined();
    }
  });

  it('delegates with the request metadata', async () => {
    const dto = { restaurantId: RESTAURANT_ID, reason: 'Cliente reporta caja' };

    service.start.mockResolvedValue('started');
    service.end.mockResolvedValue('ended');
    service.list.mockResolvedValue('listed');

    await expect(controller.start(authUser, request, dto)).resolves.toBe(
      'started',
    );
    await expect(controller.end(authUser, request, SESSION_ID)).resolves.toBe(
      'ended',
    );
    await expect(controller.list({ limit: 5 })).resolves.toBe('listed');
    expect(service.start).toHaveBeenCalledWith(authUser, dto, meta);
    expect(service.end).toHaveBeenCalledWith(authUser, SESSION_ID, meta);
    expect(service.list).toHaveBeenCalledWith({ limit: 5 });
  });
});

describe('SupportSessionsController', () => {
  it('serves POST v1/support-sessions/current/end for staff profile tokens', () => {
    expect(Reflect.getMetadata('path', SupportSessionsController)).toBe(
      'v1/support-sessions',
    );
    expect(
      Reflect.getMetadata('__guards__', SupportSessionsController),
    ).toEqual([JwtAuthGuard, ProfileTypeGuard]);
    expect(
      Reflect.getMetadata('required_profile_type', SupportSessionsController),
    ).toBe(LoginProfileType.STAFF);
    expect(
      Reflect.getMetadata(
        'path',
        metadataOf(SupportSessionsController, 'endCurrent'),
      ),
    ).toBe('current/end');
  });

  it('is the single handler that allows a write with a support token, and answers 200', () => {
    const handler = metadataOf(SupportSessionsController, 'endCurrent');

    expect(Reflect.getMetadata(ALLOW_IMPERSONATION_WRITE_KEY, handler)).toBe(
      true,
    );
    expect(Reflect.getMetadata('__httpCode__', handler)).toBe(200);
  });

  it('delegates with the request metadata', async () => {
    const service = { endCurrent: jest.fn().mockResolvedValue('ended') };
    const controller = new SupportSessionsController(
      service as unknown as SupportSessionsService,
    );
    const authUser = { sub: 'a' } as JwtPayload;

    await expect(
      controller.endCurrent(authUser, {
        ip: '10.0.0.1',
        headers: { 'user-agent': 'jest' },
      } as unknown as Request),
    ).resolves.toBe('ended');
    expect(service.endCurrent).toHaveBeenCalledWith(authUser, {
      ip: '10.0.0.1',
      userAgent: 'jest',
    });
  });
});
