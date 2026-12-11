import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import { LoginProfileType } from '../dto/login.dto';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';
import { ProfileService } from './profile.service';

function build() {
  const staffUser = {
    findUniqueOrThrow: jest.fn().mockResolvedValue({
      id: 'staff-1',
      firstName: 'Ana',
      lastName: 'Soto',
      phone: null,
      avatarUrl:
        'https://x.supabase.co/storage/v1/object/public/menu-media/avatars/staff-1/old.webp?v=1',
    }),
    update: jest.fn().mockResolvedValue({}),
  };
  const platformAdmin = {
    findUniqueOrThrow: jest.fn().mockResolvedValue({
      id: 'admin-1',
      firstName: 'Ana',
      lastName: 'Soto',
      phone: null,
      avatarUrl: null,
    }),
    update: jest.fn().mockResolvedValue({}),
  };
  const upload = jest.fn().mockResolvedValue({ error: null });
  const remove = jest.fn().mockResolvedValue({});
  const supabase = {
    adminClient: {
      storage: {
        from: () => ({
          upload,
          remove,
          getPublicUrl: (path: string) => ({
            data: {
              publicUrl: `https://x.supabase.co/storage/v1/object/public/menu-media/${path}`,
            },
          }),
        }),
      },
    },
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const auth = { getCurrentUser: jest.fn().mockResolvedValue('profile') };
  const service = new ProfileService(
    { staffUser, platformAdmin } as never,
    supabase as never,
    audit as never,
    auth as never,
  );

  return { service, staffUser, platformAdmin, upload, remove, audit, auth };
}

const staff = {
  sub: 'auth-1',
  profileType: LoginProfileType.STAFF,
  profileId: 'staff-1',
  restaurantId: 'rest-1',
} as JwtPayload;

const platform = {
  sub: 'auth-2',
  profileType: LoginProfileType.PLATFORM_ADMIN,
  profileId: 'admin-1',
} as JwtPayload;

describe('ProfileService', () => {
  it('updates a staff profile and keeps the phone untouched when it is not sent', async () => {
    const { service, staffUser, audit } = build();

    await expect(
      service.update(staff, { firstName: 'Belén', lastName: 'Ríos' }),
    ).resolves.toBe('profile');
    expect(staffUser.update).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { firstName: 'Belén', lastName: 'Ríos' },
    });
    expect(audit.record).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        action: 'PROFILE_UPDATED',
        actorStaffUserId: 'staff-1',
      }),
    );
  });

  it('clears the phone with null and writes platform admins to their own table', async () => {
    const { service, platformAdmin, staffUser } = build();

    await service.update(platform, {
      firstName: 'Ana',
      lastName: 'Soto',
      phone: null,
    });

    expect(platformAdmin.update).toHaveBeenCalledWith({
      where: { id: 'admin-1' },
      data: { firstName: 'Ana', lastName: 'Soto', phone: null },
    });
    expect(staffUser.update).not.toHaveBeenCalled();
  });

  it('rejects a missing file and non-image content before touching storage', async () => {
    const { service, upload } = build();

    await expect(service.uploadAvatar(staff, undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.uploadAvatar(staff, {
        buffer: Buffer.from('not an image'),
        mimetype: 'image/png',
        size: 12,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(upload).not.toHaveBeenCalled();
  });

  it('stores a 256px square WebP, saves the url and removes the previous photo', async () => {
    const { service, staffUser, upload, remove } = build();
    const png = await sharp({
      create: {
        width: 600,
        height: 300,
        channels: 3,
        background: { r: 200, g: 40, b: 40 },
      },
    })
      .png()
      .toBuffer();

    await service.uploadAvatar(staff, {
      buffer: png,
      mimetype: 'image/png',
      size: png.length,
    });

    const [path, buffer] = upload.mock.calls[0] as [string, Buffer];
    const meta = await sharp(buffer).metadata();

    expect(path).toMatch(/^avatars\/staff-1\/[0-9a-f]{16}\.webp$/);
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 256, 256]);
    expect(staffUser.update).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { avatarUrl: expect.stringContaining(`/menu-media/${path}?v=`) },
    });
    expect(remove).toHaveBeenCalledWith(['avatars/staff-1/old.webp']);
  });

  it('removes the photo from the profile and from storage', async () => {
    const { service, staffUser, remove } = build();

    await service.removeAvatar(staff);

    expect(staffUser.update).toHaveBeenCalledWith({
      where: { id: 'staff-1' },
      data: { avatarUrl: null },
    });
    expect(remove).toHaveBeenCalledWith(['avatars/staff-1/old.webp']);
  });
});
