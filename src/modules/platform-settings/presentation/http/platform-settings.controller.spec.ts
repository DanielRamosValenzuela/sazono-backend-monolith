import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import { PlatformSettingsController } from './platform-settings.controller';

describe('PlatformSettingsController', () => {
  it('guards every route for platform admins at class level', () => {
    expect(
      Reflect.getMetadata('__guards__', PlatformSettingsController),
    ).toEqual([JwtAuthGuard, ProfileTypeGuard]);
    expect(
      Reflect.getMetadata('required_profile_type', PlatformSettingsController),
    ).toBe(LoginProfileType.PLATFORM_ADMIN);
  });

  it('serves under v1/platform and throttles writes to 10 per minute', () => {
    const update = Reflect.get(
      PlatformSettingsController.prototype,
      'update',
    ) as object;

    expect(Reflect.getMetadata('path', PlatformSettingsController)).toBe(
      'v1/platform',
    );
    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', update)).toBe(10);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', update)).toBe(60_000);
  });
});
