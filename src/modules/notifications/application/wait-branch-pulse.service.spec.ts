import { ForbiddenException, Logger } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import type { PlatformSettingsService } from '../../platform-settings/application/platform-settings.service';
import type { BranchPulseHub } from './branch-pulse.hub';
import { WaitBranchPulseService } from './wait-branch-pulse.service';

describe('WaitBranchPulseService', () => {
  const ensureAccessMock = jest.fn();
  const waitMock = jest.fn();
  const configGetMock = jest.fn();
  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  } as JwtPayload;
  const branchId = '4a8bd1b7-6473-4ae9-92bd-0c476b8ca676';
  let service: WaitBranchPulseService;

  beforeEach(() => {
    jest.resetAllMocks();
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      restaurantId: 'restaurant-1',
      branchId,
      roles: [Role.KITCHEN],
    });
    waitMock.mockResolvedValue({ cursor: 10, changed: ['kitchen'] });
    configGetMock.mockReturnValue(true);
    service = new WaitBranchPulseService(
      { wait: waitMock } as unknown as BranchPulseHub,
      { ensureAccess: ensureAccessMock } as unknown as BranchAccessService,
      { get: configGetMock } as unknown as PlatformSettingsService,
    );
  });

  it('checks access on the queried branch with the six roles before waiting', async () => {
    await service.execute(authUser, { branchId, cursor: 5 });

    expect(ensureAccessMock).toHaveBeenCalledWith(authUser, branchId, [
      Role.ADMIN,
      Role.SUPERVISOR,
      Role.CASHIER,
      Role.WAITER,
      Role.KITCHEN,
      Role.BAR,
    ]);
    expect(ensureAccessMock.mock.invocationCallOrder[0]).toBeLessThan(
      waitMock.mock.invocationCallOrder[0],
    );
  });

  it('waits on the hub with the cursor, 25 seconds by default and the signal', async () => {
    const signal = new AbortController().signal;

    const result = await service.execute(
      authUser,
      { branchId, cursor: 5 },
      signal,
    );

    expect(waitMock).toHaveBeenCalledWith(branchId, 5, 25_000, signal);
    expect(result).toEqual({ enabled: true, cursor: 10, changed: ['kitchen'] });
  });

  it('passes an undefined cursor through so the hub answers at once', async () => {
    await service.execute(authUser, { branchId });

    expect(waitMock).toHaveBeenCalledWith(
      branchId,
      undefined,
      25_000,
      undefined,
    );
  });

  it('honours a shorter wait and caps a longer one at 28 seconds', async () => {
    await service.execute(authUser, { branchId, cursor: 5, wait: 3 });
    await service.execute(authUser, { branchId, cursor: 5, wait: 99 });
    await service.execute(authUser, { branchId, cursor: 5, wait: 0 });

    expect(waitMock.mock.calls.map((call) => call[2])).toEqual([
      3000, 28_000, 0,
    ]);
  });

  it('answers disabled without waiting when the live branch setting is off', async () => {
    configGetMock.mockReturnValue(false);

    await expect(
      service.execute(authUser, { branchId, cursor: 5 }),
    ).resolves.toEqual({ enabled: false, cursor: 0, changed: [] });
    expect(configGetMock).toHaveBeenCalledWith('realtime.branchPulseEnabled');
    expect(waitMock).not.toHaveBeenCalled();
  });

  it('still checks access when the channel is disabled', async () => {
    configGetMock.mockReturnValue(false);
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, { branchId }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('propagates an access error and never registers a wait', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, { branchId, cursor: 5 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(waitMock).not.toHaveBeenCalled();
  });

  it.each([
    [true, 'habilitado'],
    [false, 'deshabilitado'],
  ])('logs at startup whether the channel is on (%s)', (enabled, word) => {
    configGetMock.mockReturnValue(enabled);
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);

    service.onModuleInit();

    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain(word);
    log.mockRestore();
  });
});
