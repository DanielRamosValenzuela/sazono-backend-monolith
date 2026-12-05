import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import type { JwtPayload } from '../../../auth/interfaces/jwt-payload.interface';
import type { CreateStaffAlertService } from '../../application/create-staff-alert.service';
import type { ListStaffAlertsService } from '../../application/list-staff-alerts.service';
import { StaffAlertsController } from './staff-alerts.controller';

describe('StaffAlertsController', () => {
  const handlerOf = (name: 'create' | 'list') =>
    Reflect.get(StaffAlertsController.prototype, name) as object;

  it('limits sending to 12 alerts per minute per user', () => {
    const handler = handlerOf('create');

    expect(Reflect.getMetadata(THROTTLER_LIMIT + 'default', handler)).toBe(12);
    expect(Reflect.getMetadata(THROTTLER_TTL + 'default', handler)).toBe(
      60_000,
    );
  });

  it('leaves the list on the general throttle', () => {
    expect(
      Reflect.getMetadata(THROTTLER_LIMIT + 'default', handlerOf('list')),
    ).toBeUndefined();
  });

  it.each(['create', 'list'] as const)(
    'answers %s with Cache-Control private, no-store',
    (name) => {
      const headers = Reflect.getMetadata(
        '__headers__',
        handlerOf(name),
      ) as Array<{ name: string; value: string }>;

      expect(headers).toContainEqual({
        name: 'Cache-Control',
        value: 'private, no-store',
      });
    },
  );

  it('answers create with 201', () => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handlerOf('create'))).toBe(
      201,
    );
  });

  it('delegates to the services with the authenticated user', async () => {
    const created = { alertId: 'a' };
    const listed = [{ alertId: 'b' }];
    const createStaffAlert = {
      execute: jest.fn().mockResolvedValue(created),
    };
    const listStaffAlerts = { execute: jest.fn().mockResolvedValue(listed) };
    const controller = new StaffAlertsController(
      createStaffAlert as unknown as CreateStaffAlertService,
      listStaffAlerts as unknown as ListStaffAlertsService,
    );
    const user = { profileId: 'staff-1' } as JwtPayload;
    const dto = { branchId: 'b1', message: 'x', targetRoles: ['WAITER'] };

    await expect(controller.create(user, dto as never)).resolves.toBe(created);
    await expect(controller.list(user, { branchId: 'b1' })).resolves.toBe(
      listed,
    );
    expect(createStaffAlert.execute).toHaveBeenCalledWith(user, dto);
    expect(listStaffAlerts.execute).toHaveBeenCalledWith(user, {
      branchId: 'b1',
    });
  });
});
