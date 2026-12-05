import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import { RegisterDeviceTokenDto } from '../presentation/http/dto/device-token.dto';
import {
  MAX_DEVICE_TOKENS_PER_USER,
  RegisterDeviceTokenService,
} from './register-device-token.service';

const TOKEN = 'f'.repeat(142);

describe('RegisterDeviceTokenService', () => {
  const tx = {
    staffDeviceToken: {
      deleteMany: jest.fn(),
      upsert: jest.fn(),
      findMany: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const service = new RegisterDeviceTokenService(prisma);

  beforeEach(() => {
    jest.clearAllMocks();
    tx.staffDeviceToken.findMany.mockResolvedValue([]);
  });

  it('moves the token to the last user who registered it', async () => {
    await service.execute('staff-b', { fcmToken: TOKEN, platform: 'android' });

    expect(tx.staffDeviceToken.deleteMany).toHaveBeenCalledWith({
      where: { fcmToken: TOKEN, staffUserId: { not: 'staff-b' } },
    });
    expect(tx.staffDeviceToken.upsert).toHaveBeenCalledWith({
      where: {
        staffUserId_fcmToken: { staffUserId: 'staff-b', fcmToken: TOKEN },
      },
      create: {
        staffUserId: 'staff-b',
        fcmToken: TOKEN,
        platform: 'android',
        locale: 'es',
      },
      update: { platform: 'android' },
    });
    expect(
      tx.staffDeviceToken.deleteMany.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.staffDeviceToken.upsert.mock.invocationCallOrder[0]);
  });

  it('stores the device locale on create and on update when it is sent', async () => {
    await service.execute('staff-a', {
      fcmToken: TOKEN,
      platform: 'android',
      locale: 'en',
    });

    expect(tx.staffDeviceToken.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ locale: 'en' }),
        update: { platform: 'android', locale: 'en' },
      }),
    );
  });

  it('does not overwrite the stored locale when an old client omits it', async () => {
    await service.execute('staff-a', { fcmToken: TOKEN, platform: 'android' });

    const call = tx.staffDeviceToken.upsert.mock.calls[0][0];
    expect(call.update).not.toHaveProperty('locale');
    expect(call.create.locale).toBe('es');
  });

  it('keeps only the most recent tokens of the user', async () => {
    tx.staffDeviceToken.findMany.mockResolvedValue([
      { id: 'old-1' },
      { id: 'old-2' },
    ]);

    await service.execute('staff-a', { fcmToken: TOKEN, platform: 'web' });

    expect(tx.staffDeviceToken.findMany).toHaveBeenCalledWith({
      where: { staffUserId: 'staff-a' },
      orderBy: { lastSeenAt: 'desc' },
      skip: MAX_DEVICE_TOKENS_PER_USER,
      select: { id: true },
    });
    expect(tx.staffDeviceToken.deleteMany).toHaveBeenLastCalledWith({
      where: { id: { in: ['old-1', 'old-2'] } },
    });
  });

  it('does not prune when the user is within the limit', async () => {
    await service.execute('staff-a', { fcmToken: TOKEN, platform: 'web' });

    expect(tx.staffDeviceToken.deleteMany).toHaveBeenCalledTimes(1);
  });
});

describe('RegisterDeviceTokenDto', () => {
  const check = (fcmToken: string, locale?: string) =>
    validate(
      plainToInstance(RegisterDeviceTokenDto, {
        fcmToken,
        platform: 'web',
        ...(locale === undefined ? {} : { locale }),
      }),
    );

  it('rejects one-character and empty tokens', async () => {
    expect(await check('a')).not.toHaveLength(0);
    expect(await check('')).not.toHaveLength(0);
  });

  it('accepts es, en and an omitted locale and rejects anything else', async () => {
    expect(await check(TOKEN, 'en')).toHaveLength(0);
    expect(await check(TOKEN, 'es')).toHaveLength(0);
    expect(await check(TOKEN)).toHaveLength(0);
    expect(await check(TOKEN, 'fr')).not.toHaveLength(0);
  });

  it('accepts a realistic token and rejects an oversized one', async () => {
    expect(await check(TOKEN)).toHaveLength(0);
    expect(await check('x'.repeat(4097))).not.toHaveLength(0);
  });
});
