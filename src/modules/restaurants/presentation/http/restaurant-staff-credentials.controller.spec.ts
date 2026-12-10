import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import type { Request } from 'express';
import { REQUIRED_PROFILE_TYPE_KEY } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { PlatformOwnerGuard } from '../../../auth/guards/platform-owner.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import { RestaurantStaffCredentialsController } from './restaurant-staff-credentials.controller';

const RESTAURANT_ID = '9d1f6c0e-1f4e-4d58-8a43-3b5f0f7a2c11';
const STAFF_ID = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';

describe('RestaurantStaffCredentialsController', () => {
  const handler = Reflect.get(
    RestaurantStaffCredentialsController.prototype,
    'resetPassword',
  ) as object;

  it('mounts POST :restaurantId/staff/:staffUserId/password-reset under restaurants', () => {
    expect(
      Reflect.getMetadata('path', RestaurantStaffCredentialsController),
    ).toMatch(/restaurants$/);
    expect(Reflect.getMetadata('path', handler)).toBe(
      ':restaurantId/staff/:staffUserId/password-reset',
    );
    expect(Reflect.getMetadata('method', handler)).toBe(RequestMethod.POST);
  });

  it('runs JwtAuthGuard and ProfileTypeGuard before PlatformOwnerGuard, once, for platform_admin only', () => {
    const guards = Reflect.getMetadata('__guards__', handler) as unknown[];

    expect(guards).toEqual([
      JwtAuthGuard,
      ProfileTypeGuard,
      PlatformOwnerGuard,
    ]);
    expect(Reflect.getMetadata(REQUIRED_PROFILE_TYPE_KEY, handler)).toBe(
      LoginProfileType.PLATFORM_ADMIN,
    );
  });

  it('answers 200, never caches, and allows 5 calls per minute', () => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    expect(Reflect.getMetadata('__headers__', handler)).toEqual([
      { name: 'Cache-Control', value: 'no-store' },
    ]);
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(5);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });

  it('validates both ids as uuids', () => {
    const args = Reflect.getMetadata(
      '__routeArguments__',
      RestaurantStaffCredentialsController,
      'resetPassword',
    ) as Record<string, { data?: string; pipes?: unknown[] }>;
    const params = Object.entries(args)
      .filter(([key]) => key.startsWith(`${RouteParamtypes.PARAM}:`))
      .map(([, arg]) => ({ name: arg.data, pipes: arg.pipes?.length }));

    expect(params).toEqual(
      expect.arrayContaining([
        { name: 'restaurantId', pipes: 1 },
        { name: 'staffUserId', pipes: 1 },
      ]),
    );
  });

  it('hands the caller, both ids, the body and the request origin to the service', async () => {
    const result = {
      staffUserId: STAFF_ID,
      email: 'ana@resto.cl',
      temporaryPassword: 'Abcdefgh2345',
    };
    const execute = jest.fn().mockResolvedValue(result);
    const controller = new RestaurantStaffCredentialsController({
      execute,
    } as never);
    const authUser = { profileId: 'owner-1' } as JwtPayload;
    const dto = { reason: 'Motivo de prueba largo', confirmEmail: 'a@b.cl' };
    const request = {
      ip: '203.0.113.9',
      headers: { 'user-agent': 'jest' },
    } as unknown as Request;

    await expect(
      controller.resetPassword(authUser, request, RESTAURANT_ID, STAFF_ID, dto),
    ).resolves.toBe(result);
    expect(execute).toHaveBeenCalledWith(
      authUser,
      RESTAURANT_ID,
      STAFF_ID,
      dto,
      { ip: '203.0.113.9', userAgent: 'jest' },
    );
  });
});
