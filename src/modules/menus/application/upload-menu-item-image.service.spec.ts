import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  MenuStatus,
  PreparationStationStatus,
  PreparationStationType,
} from '@prisma/client';
import { LoginProfileType } from '../../auth/dto/login.dto';
import type { PrismaService } from '../../../common/prisma/prisma.service';
import type { SupabaseService } from '../../../common/supabase/supabase.service';
import type { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import { UploadMenuItemImageService } from './upload-menu-item-image.service';

describe('UploadMenuItemImageService', () => {
  const itemFindUniqueMock = jest.fn();
  const itemFindUniqueOrThrowMock = jest.fn();
  const mediaDeleteManyMock = jest.fn();
  const mediaCreateMock = jest.fn();
  const mediaFindManyMock = jest.fn();
  const removeMock = jest.fn();
  const transactionMock = jest.fn();
  const uploadMock = jest.fn();
  const getPublicUrlMock = jest.fn();
  const fromMock = jest.fn(() => ({
    upload: uploadMock,
    remove: removeMock,
    getPublicUrl: getPublicUrlMock,
  }));

  const prisma = {
    menuItem: {
      findUnique: itemFindUniqueMock,
      findUniqueOrThrow: itemFindUniqueOrThrowMock,
    },
    menuItemMedia: {
      deleteMany: mediaDeleteManyMock,
      create: mediaCreateMock,
      findMany: mediaFindManyMock,
    },
    $transaction: transactionMock,
  } as unknown as PrismaService;

  const supabaseService = {
    adminClient: {
      storage: {
        from: fromMock,
      },
    },
  } as unknown as SupabaseService;

  const ensureAccessMock = jest.fn();
  const branchAccessService = {
    ensureAccess: ensureAccessMock,
  } as unknown as BranchAccessService;

  const authUser = {
    sub: 'auth-1',
    profileType: LoginProfileType.STAFF,
    profileId: 'staff-1',
    restaurantId: 'restaurant-1',
  };

  const photo = (width: number, height: number, seed: number) => {
    const raw = Buffer.alloc(width * height * 3);

    for (let index = 0; index < raw.length; index += 1) {
      raw[index] = (index * 7 + seed + (index >> 6)) & 255;
    }

    return sharp(raw, { raw: { width, height, channels: 3 } });
  };
  let validFile: { buffer: Buffer; mimetype: string; size: number };
  let largeJpeg: Buffer;

  beforeAll(async () => {
    const png = await photo(300, 200, 1).png().toBuffer();
    validFile = { buffer: png, mimetype: 'image/png', size: png.length };
    largeJpeg = await photo(3000, 2000, 2)
      .jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: 'private-gps' } } })
      .toBuffer();
  });

  const updatedItem = () => ({
    id: 'item-1',
    menuCategoryId: 'category-1',
    name: 'Pisco Sour',
    description: null,
    price: { toString: () => '5900' },
    sku: null,
    itemType: 'DRINK',
    isAvailable: true,
    sortOrder: 0,
    media: [{ url: 'https://cdn.example.com/menu-items/item-1/primary' }],
    preparationStation: {
      id: 'station-1',
      name: 'Barra',
      stationType: PreparationStationType.BAR,
      status: PreparationStationStatus.ACTIVE,
    },
    modifierGroups: [],
  });

  let service: UploadMenuItemImageService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new UploadMenuItemImageService(
      prisma,
      supabaseService,
      branchAccessService,
    );
    ensureAccessMock.mockResolvedValue({
      staffUserId: 'staff-1',
      branchId: 'branch-1',
      restaurantId: 'restaurant-1',
    });
    transactionMock.mockResolvedValue([]);
    mediaFindManyMock.mockResolvedValue([]);
    removeMock.mockResolvedValue({ error: null });
  });

  it('rejects when no file is provided', async () => {
    await expect(
      service.execute(authUser, 'item-1', undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a disallowed file type', async () => {
    await expect(
      service.execute(authUser, 'item-1', {
        buffer: Buffer.from('%PDF-1.7'),
        mimetype: 'application/pdf',
        size: 100,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(itemFindUniqueMock).not.toHaveBeenCalled();
  });

  it('rejects bytes that are not an image even when declared as image/png', async () => {
    await expect(
      service.execute(authUser, 'item-1', {
        buffer: Buffer.from('B'.repeat(300)),
        mimetype: 'image/png',
        size: 300,
      }),
    ).rejects.toMatchObject({
      response: { code: 'IMAGE_TYPE_UNSUPPORTED' },
    });
    expect(itemFindUniqueMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('rejects a GIF because only JPEG, PNG and WEBP are accepted', async () => {
    await expect(
      service.execute(authUser, 'item-1', {
        buffer: Buffer.from('GIF89a......'),
        mimetype: 'image/gif',
        size: 12,
      }),
    ).rejects.toMatchObject({
      response: { code: 'IMAGE_TYPE_UNSUPPORTED' },
    });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('rejects a corrupt image with a stable code and uploads nothing', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [],
    });
    const truncated = largeJpeg.subarray(0, 4000);

    await expect(
      service.execute(authUser, 'item-1', {
        buffer: truncated,
        mimetype: 'image/jpeg',
        size: truncated.length,
      }),
    ).rejects.toMatchObject({ response: { code: 'IMAGE_INVALID' } });
    expect(uploadMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it('does not decode the image when the caller has no access', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [],
    });
    ensureAccessMock.mockRejectedValue(new Error('forbidden'));

    await expect(
      service.execute(authUser, 'item-1', {
        buffer: largeJpeg.subarray(0, 4000),
        mimetype: 'image/jpeg',
        size: 4000,
      }),
    ).rejects.toThrow('forbidden');
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('rejects a file larger than 5MB', async () => {
    await expect(
      service.execute(authUser, 'item-1', {
        buffer: Buffer.from('x'),
        mimetype: 'image/png',
        size: 6 * 1024 * 1024,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects uploading on a published menu', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: {
          id: 'menu-1',
          branchId: 'branch-1',
          status: MenuStatus.PUBLISHED,
        },
      },
    });

    await expect(
      service.execute(authUser, 'item-1', validFile),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it('uploads to a content-versioned path with a long cache lifetime and returns the public url', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [],
    });
    uploadMock.mockResolvedValue({ error: null });
    getPublicUrlMock.mockImplementation((path: string) => ({
      data: { publicUrl: `https://cdn.example.com/menu-media/${path}` },
    }));
    itemFindUniqueOrThrowMock.mockResolvedValue(updatedItem());

    const result = await service.execute(authUser, 'item-1', validFile);

    expect(fromMock).toHaveBeenCalledWith('menu-media');
    expect(uploadMock).toHaveBeenCalledWith(
      expect.stringMatching(/^menu-items\/item-1\/[0-9a-f]{16}\.webp$/),
      expect.any(Buffer),
      { contentType: 'image/webp', cacheControl: '31536000', upsert: true },
    );
    expect(removeMock).not.toHaveBeenCalled();
    expect(mediaCreateMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        url: expect.stringMatching(
          /^https:\/\/cdn\.example\.com\/menu-media\/menu-items\/item-1\/[0-9a-f]{16}\.webp\?v=\d+$/,
        ),
      }) as unknown,
    });
    expect(result.imageUrl).toBe(
      'https://cdn.example.com/menu-items/item-1/primary',
    );
  });

  it('gives different content a different path', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [],
    });
    uploadMock.mockResolvedValue({ error: null });
    getPublicUrlMock.mockReturnValue({ data: { publicUrl: 'https://x/y' } });
    itemFindUniqueOrThrowMock.mockResolvedValue(updatedItem());

    await service.execute(authUser, 'item-1', validFile);
    const other = await photo(300, 200, 9).png().toBuffer();
    await service.execute(authUser, 'item-1', { ...validFile, buffer: other });

    const [firstPath] = uploadMock.mock.calls[0] as [string];
    const [secondPath] = uploadMock.mock.calls[1] as [string];

    expect(firstPath).not.toBe(secondPath);
  });

  it('removes the replaced object when no other item references it', async () => {
    const previousUrl =
      'https://cdn.example.com/storage/v1/object/public/menu-media/menu-items/item-1/primary';
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [{ url: previousUrl }],
    });
    uploadMock.mockResolvedValue({ error: null });
    getPublicUrlMock.mockImplementation((path: string) => ({
      data: {
        publicUrl: `https://cdn.example.com/storage/v1/object/public/menu-media/${path}`,
      },
    }));
    itemFindUniqueOrThrowMock.mockResolvedValue(updatedItem());

    await service.execute(authUser, 'item-1', validFile);

    expect(mediaFindManyMock).toHaveBeenCalledWith({
      where: { url: { in: [previousUrl] }, menuItemId: { not: 'item-1' } },
      select: { url: true },
    });
    expect(removeMock).toHaveBeenCalledWith(['menu-items/item-1/primary']);
  });

  it('keeps the replaced object when a duplicated menu still uses it', async () => {
    const previousUrl =
      'https://cdn.example.com/storage/v1/object/public/menu-media/menu-items/item-1/primary';
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [{ url: previousUrl }],
    });
    mediaFindManyMock.mockResolvedValue([{ url: previousUrl }]);
    uploadMock.mockResolvedValue({ error: null });
    getPublicUrlMock.mockImplementation((path: string) => ({
      data: {
        publicUrl: `https://cdn.example.com/storage/v1/object/public/menu-media/${path}`,
      },
    }));
    itemFindUniqueOrThrowMock.mockResolvedValue(updatedItem());

    await service.execute(authUser, 'item-1', validFile);

    expect(removeMock).not.toHaveBeenCalled();
  });

  it('stores the processed WebP, not the original bytes, whatever mime type was declared', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [],
    });
    uploadMock.mockResolvedValue({ error: null });
    getPublicUrlMock.mockImplementation((path: string) => ({
      data: { publicUrl: `https://cdn.example.com/menu-media/${path}` },
    }));
    itemFindUniqueOrThrowMock.mockResolvedValue(updatedItem());

    await service.execute(authUser, 'item-1', {
      buffer: largeJpeg,
      mimetype: 'image/png',
      size: largeJpeg.length,
    });

    const [path, stored, options] = uploadMock.mock.calls[0] as [
      string,
      Buffer,
      { contentType: string },
    ];
    const meta = await sharp(stored).metadata();

    expect(options.contentType).toBe('image/webp');
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(1200);
    expect(meta.exif).toBeUndefined();
    expect(stored.includes(Buffer.from('private-gps'))).toBe(false);
    expect(stored.length).toBeLessThan(largeJpeg.length);
    expect(path).toBe(
      `menu-items/item-1/${createHash('sha256').update(stored).digest('hex').slice(0, 16)}.webp`,
    );
  });

  it('keeps the stored object when the same image is uploaded again for the item', async () => {
    const storagePath = `menu-items/item-1/${createHash('sha256')
      .update(await sharp(validFile.buffer).webp({ quality: 80 }).toBuffer())
      .digest('hex')
      .slice(0, 16)}.webp`;
    const previousUrl = `https://cdn.example.com/storage/v1/object/public/menu-media/${storagePath}?v=1`;
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [{ url: previousUrl }],
    });
    uploadMock.mockResolvedValue({ error: null });
    getPublicUrlMock.mockImplementation((path: string) => ({
      data: {
        publicUrl: `https://cdn.example.com/storage/v1/object/public/menu-media/${path}`,
      },
    }));
    itemFindUniqueOrThrowMock.mockResolvedValue(updatedItem());

    await service.execute(authUser, 'item-1', validFile);

    expect(uploadMock.mock.calls[0]?.[0]).toBe(storagePath);
    expect(removeMock).not.toHaveBeenCalled();
  });

  it('surfaces a storage upload error as a BadRequestException', async () => {
    itemFindUniqueMock.mockResolvedValue({
      id: 'item-1',
      menuCategory: {
        id: 'category-1',
        menu: { id: 'menu-1', branchId: 'branch-1', status: MenuStatus.DRAFT },
      },
      media: [],
    });
    uploadMock.mockResolvedValue({ error: { message: 'bucket unavailable' } });

    await expect(
      service.execute(authUser, 'item-1', validFile),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(transactionMock).not.toHaveBeenCalled();
  });
});
