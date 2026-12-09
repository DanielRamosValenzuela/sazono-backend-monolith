import { ParseUUIDPipe } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import type { Request } from 'express';
import { PlatformAdminStatus, PlatformRole } from '@prisma/client';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { PlatformOwnerGuard } from '../../../auth/guards/platform-owner.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import type { PlatformAdminsService } from '../../application/platform-admins.service';
import { PlatformAdminsController } from './platform-admins.controller';

const AUTH_USER: JwtPayload = {
  sub: 'auth-owner-1',
  profileType: LoginProfileType.PLATFORM_ADMIN,
  profileId: 'owner-1',
};
const ACTOR = { profileId: 'owner-1', authUserId: 'auth-owner-1' };
const ADMIN_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';

describe('PlatformAdminsController', () => {
  const service = {
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
  const controller = new PlatformAdminsController(
    service as unknown as PlatformAdminsService,
  );
  const request = {
    ip: '10.0.0.1',
    headers: { 'user-agent': 'jest' },
  } as unknown as Request;
  const meta = { ip: '10.0.0.1', userAgent: 'jest' };

  beforeEach(() => jest.resetAllMocks());

  it('serves under v1/platform/admins for owners only, after the jwt and profile guards', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      PlatformAdminsController,
    ) as unknown[];

    expect(Reflect.getMetadata('path', PlatformAdminsController)).toBe(
      'v1/platform/admins',
    );
    expect(guards).toEqual([
      JwtAuthGuard,
      ProfileTypeGuard,
      PlatformOwnerGuard,
    ]);
    expect(
      Reflect.getMetadata('required_profile_type', PlatformAdminsController),
    ).toBe(LoginProfileType.PLATFORM_ADMIN);
  });

  it('throttles both writes to 10 per minute', () => {
    for (const method of ['create', 'update'] as const) {
      const handler = Reflect.get(
        PlatformAdminsController.prototype,
        method,
      ) as object;

      expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(
        10,
      );
      expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
        60_000,
      );
    }
  });

  it('validates :adminId as a uuid', () => {
    const args = Reflect.getMetadata(
      '__routeArguments__',
      PlatformAdminsController,
      'update',
    ) as Record<string, { data?: unknown; pipes?: unknown[] }>;
    const param = args[`${RouteParamtypes.PARAM}:1`];

    expect(param.data).toBe('adminId');
    expect(
      param.pipes?.some(
        (pipe) => pipe === ParseUUIDPipe || pipe instanceof ParseUUIDPipe,
      ),
    ).toBe(true);
  });

  it('lists with the caller as actor', async () => {
    service.list.mockResolvedValue({ items: [] });

    await expect(controller.list(AUTH_USER)).resolves.toEqual({ items: [] });
    expect(service.list).toHaveBeenCalledWith(ACTOR);
  });

  it('creates with the caller as actor and the request metadata', async () => {
    const dto = {
      email: 'soporte@sazono.cl',
      firstName: 'Camila',
      lastName: 'Rojas',
      password: 'Temporal-2026!',
    };
    service.create.mockResolvedValue({ id: 'admin-2' });

    await expect(controller.create(AUTH_USER, request, dto)).resolves.toEqual({
      id: 'admin-2',
    });
    expect(service.create).toHaveBeenCalledWith(ACTOR, dto, meta);
  });

  it('updates the admin from the path with the caller as actor', async () => {
    const dto = {
      status: PlatformAdminStatus.DISABLED,
      role: PlatformRole.SUPPORT,
    };
    service.update.mockResolvedValue({ id: ADMIN_ID });

    await expect(
      controller.update(AUTH_USER, ADMIN_ID, request, dto),
    ).resolves.toEqual({ id: ADMIN_ID });
    expect(service.update).toHaveBeenCalledWith(ACTOR, ADMIN_ID, dto, meta);
  });
});
