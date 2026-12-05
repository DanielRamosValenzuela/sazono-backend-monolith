import { HttpStatus } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { REQUIRED_PROFILE_TYPE_KEY } from '../../../auth/decorators/require-profile-type.decorator';
import { LoginProfileType } from '../../../auth/dto/login.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ProfileTypeGuard } from '../../../auth/guards/profile-type.guard';
import type { SavedViewsService } from '../../application/saved-views.service';
import type {
  ImportSavedViewsDto,
  SavedViewBodyDto,
} from './dto/reports-saved-views.dto';
import { ReportsSavedViewsController } from './reports-saved-views.controller';

const authUser = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'restaurant-1',
};
const BRANCH = '11111111-1111-4111-8111-111111111111';
const VIEW = '22222222-2222-4222-8222-222222222222';

describe('ReportsSavedViewsController', () => {
  const list = jest.fn();
  const save = jest.fn();
  const importViews = jest.fn();
  const remove = jest.fn();
  const controller = new ReportsSavedViewsController({
    list,
    save,
    import: importViews,
    remove,
  } as unknown as SavedViewsService);

  beforeEach(() => jest.resetAllMocks());

  it('delegates every route with the auth user and branch', async () => {
    const body = { name: 'x', filters: {} } as SavedViewBodyDto;
    const batch: ImportSavedViewsDto = { views: [body] };

    list.mockResolvedValue('list');
    save.mockResolvedValue('save');
    importViews.mockResolvedValue('import');
    remove.mockResolvedValue(undefined);

    await expect(controller.list(authUser, BRANCH)).resolves.toBe('list');
    await expect(controller.save(authUser, BRANCH, body)).resolves.toBe('save');
    await expect(controller.import(authUser, BRANCH, batch)).resolves.toBe(
      'import',
    );
    await controller.remove(authUser, BRANCH, VIEW);

    expect(list).toHaveBeenCalledWith(authUser, BRANCH);
    expect(save).toHaveBeenCalledWith(authUser, BRANCH, body);
    expect(importViews).toHaveBeenCalledWith(authUser, BRANCH, batch.views);
    expect(remove).toHaveBeenCalledWith(authUser, BRANCH, VIEW);
  });

  it.each(['list', 'save', 'import', 'remove'] as const)(
    'guards %s with JWT and the staff profile',
    (name) => {
      const handler = Reflect.get(
        ReportsSavedViewsController.prototype,
        name,
      ) as object;

      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        JwtAuthGuard,
        ProfileTypeGuard,
      ]);
      expect(Reflect.getMetadata(REQUIRED_PROFILE_TYPE_KEY, handler)).toBe(
        LoginProfileType.STAFF,
      );
    },
  );

  it('returns 204 on delete', () => {
    expect(
      Reflect.getMetadata(
        '__httpCode__',
        Reflect.get(ReportsSavedViewsController.prototype, 'remove') as object,
      ),
    ).toBe(HttpStatus.NO_CONTENT);
  });

  it('throttles import to 10 per minute', () => {
    const handler = Reflect.get(
      ReportsSavedViewsController.prototype,
      'import',
    ) as object;

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(10);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });
});
