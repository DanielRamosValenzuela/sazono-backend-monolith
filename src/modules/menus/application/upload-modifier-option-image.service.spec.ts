import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../common/supabase/supabase.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { UploadModifierOptionImageService } from './upload-modifier-option-image.service';

describe('UploadModifierOptionImageService', () => {
  const findUniqueMock = jest.fn();
  const updateMock = jest.fn();
  const uploadMock = jest.fn();
  const removeMock = jest.fn();
  const getPublicUrlMock = jest.fn();
  const ensureAccessMock = jest.fn();

  const prisma = {
    modifierOption: { findUnique: findUniqueMock, update: updateMock },
  } as unknown as PrismaService;
  const supabaseService = {
    adminClient: {
      storage: {
        from: () => ({
          upload: uploadMock,
          remove: removeMock,
          getPublicUrl: getPublicUrlMock,
        }),
      },
    },
  } as unknown as SupabaseService;
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const optionRow = {
    id: 'option-1',
    modifierGroup: { branchId: 'branch-1' },
  };
  const updatedRow = (imageUrl: string | null) => ({
    id: 'option-1',
    name: 'Almendras',
    priceDelta: { toString: () => '1500' },
    isAvailable: true,
    sortOrder: 0,
    imageUrl,
  });

  let service: UploadModifierOptionImageService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UploadModifierOptionImageService(
      prisma,
      supabaseService,
      branchAccessService,
    );
    ensureAccessMock.mockResolvedValue({});
    findUniqueMock.mockResolvedValue(optionRow);
    uploadMock.mockResolvedValue({ error: null });
    removeMock.mockResolvedValue({ error: null });
    getPublicUrlMock.mockReturnValue({ data: { publicUrl: 'https://cdn/x' } });
  });

  const validFile = {
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
    mimetype: 'image/png',
    size: 1024,
  };

  it('uploads to a content-versioned path with a long cache lifetime and stores the public url', async () => {
    getPublicUrlMock.mockImplementation((path: string) => ({
      data: { publicUrl: `https://cdn/menu-media/${path}` },
    }));
    updateMock.mockImplementation(({ data }: { data: { imageUrl: string } }) =>
      Promise.resolve(updatedRow(data.imageUrl)),
    );

    const result = await service.execute(authUser, 'option-1', validFile);

    expect(uploadMock).toHaveBeenCalledWith(
      expect.stringMatching(/^modifier-options\/option-1\/[0-9a-f]{16}\.png$/),
      validFile.buffer,
      { contentType: 'image/png', cacheControl: '31536000', upsert: true },
    );
    expect(result.modifierOptionId).toBe('option-1');
    expect(result.imageUrl).toMatch(
      /^https:\/\/cdn\/menu-media\/modifier-options\/option-1\/[0-9a-f]{16}\.png$/,
    );
    expect(removeMock).not.toHaveBeenCalled();
  });

  it('removes the previous object when the image is replaced', async () => {
    findUniqueMock.mockResolvedValue({
      ...optionRow,
      imageUrl: 'https://cdn/menu-media/modifier-options/option-1/primary?v=1',
    });
    getPublicUrlMock.mockImplementation((path: string) => ({
      data: { publicUrl: `https://cdn/menu-media/${path}` },
    }));
    updateMock.mockImplementation(({ data }: { data: { imageUrl: string } }) =>
      Promise.resolve(updatedRow(data.imageUrl)),
    );

    await service.execute(authUser, 'option-1', validFile);

    expect(removeMock).toHaveBeenCalledWith([
      'modifier-options/option-1/primary',
    ]);
  });

  it('rejects a missing file', async () => {
    await expect(
      service.execute(authUser, 'option-1', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects an unsupported file type', async () => {
    await expect(
      service.execute(authUser, 'option-1', {
        ...validFile,
        buffer: Buffer.from('GIF89a......'),
        mimetype: 'image/gif',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('rejects bytes that are not an image even when declared as image/png', async () => {
    await expect(
      service.execute(authUser, 'option-1', {
        ...validFile,
        buffer: Buffer.from('B'.repeat(300)),
        size: 300,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('uploads with the sniffed content type instead of the declared mime type', async () => {
    updateMock.mockImplementation(({ data }: { data: { imageUrl: string } }) =>
      Promise.resolve(updatedRow(data.imageUrl)),
    );
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    await service.execute(authUser, 'option-1', {
      buffer: jpeg,
      mimetype: 'image/png',
      size: jpeg.length,
    });

    expect(uploadMock).toHaveBeenCalledWith(
      expect.stringMatching(/^modifier-options\/option-1\/[0-9a-f]{16}\.jpg$/),
      jpeg,
      { contentType: 'image/jpeg', cacheControl: '31536000', upsert: true },
    );
  });

  it('rejects a file over 5MB', async () => {
    await expect(
      service.execute(authUser, 'option-1', {
        ...validFile,
        size: 5 * 1024 * 1024 + 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('rejects an option that does not exist', async () => {
    findUniqueMock.mockResolvedValue(null);

    await expect(
      service.execute(authUser, 'missing', validFile),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a user without ADMIN access to the branch', async () => {
    ensureAccessMock.mockRejectedValue(new ForbiddenException());

    await expect(
      service.execute(authUser, 'option-1', validFile),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(uploadMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('does not touch the column when the storage upload fails', async () => {
    uploadMock.mockResolvedValue({ error: { message: 'boom' } });

    await expect(
      service.execute(authUser, 'option-1', validFile),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(updateMock).not.toHaveBeenCalled();
  });
});
