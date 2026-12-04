import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, MenuStatus } from '@prisma/client';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../common/supabase/supabase.service';
import type { JwtPayload } from '../../auth/interfaces/jwt-payload.interface';
import { BranchAccessService } from '../../../common/branch-access/branch-access.service';
import {
  detectImageType,
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_TYPE_MESSAGE,
  IMAGE_TYPE_UNSUPPORTED_CODE,
  MAX_IMAGE_FILE_SIZE_BYTES,
} from './image-signature';
import { mapMenuItemModifierGroups } from './menu-mapper';
import {
  MENU_MEDIA_BUCKET,
  MENU_MEDIA_CACHE_CONTROL,
  buildMediaStoragePath,
  removeUnsharedMenuItemMedia,
  storagePathFromPublicUrl,
} from './menu-media-storage';
import { MODIFIER_GROUP_TREE_INCLUDE } from './modifier-group-include';
import { processMenuImage } from './process-menu-image';
import type { MenuItemResponseDto } from '../presentation/http/dto/menus.dto';

type UploadedFile = {
  buffer: Buffer;
  mimetype: string;
  size: number;
};

@Injectable()
export class UploadMenuItemImageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    menuItemId: string,
    file: UploadedFile | undefined,
  ): Promise<MenuItemResponseDto> {
    if (!file) {
      throw new BadRequestException('Debes adjuntar un archivo de imagen.');
    }

    if (file.size > MAX_IMAGE_FILE_SIZE_BYTES) {
      throw new BadRequestException(IMAGE_TOO_LARGE_MESSAGE);
    }

    if (!detectImageType(file.buffer)) {
      throw new BadRequestException({
        code: IMAGE_TYPE_UNSUPPORTED_CODE,
        message: IMAGE_TYPE_MESSAGE,
      });
    }

    const item = await this.prisma.menuItem.findUnique({
      where: {
        id: menuItemId,
      },
      include: {
        menuCategory: {
          include: {
            menu: true,
          },
        },
        media: {
          select: {
            url: true,
          },
        },
      },
    });

    if (!item) {
      throw new NotFoundException({
        message: 'El ítem indicado no existe.',
        code: 'MENU_ITEM_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      item.menuCategory.menu.branchId,
      [Role.ADMIN],
    );

    if (item.menuCategory.menu.status !== MenuStatus.DRAFT) {
      throw new ConflictException(
        'Solo se pueden editar imagenes sobre una carta en estado DRAFT.',
      );
    }

    const processed = await processMenuImage(file.buffer);
    const storagePath = buildMediaStoragePath(
      'menu-items',
      menuItemId,
      processed,
    );

    const { error: uploadError } =
      await this.supabaseService.adminClient.storage
        .from(MENU_MEDIA_BUCKET)
        .upload(storagePath, processed.buffer, {
          contentType: processed.mimetype,
          cacheControl: MENU_MEDIA_CACHE_CONTROL,
          upsert: true,
        });

    if (uploadError) {
      throw new BadRequestException(
        `No se pudo subir la imagen: ${uploadError.message}`,
      );
    }

    const { data: publicUrlData } = this.supabaseService.adminClient.storage
      .from(MENU_MEDIA_BUCKET)
      .getPublicUrl(storagePath);

    await this.prisma.$transaction([
      this.prisma.menuItemMedia.deleteMany({
        where: {
          menuItemId,
        },
      }),
      this.prisma.menuItemMedia.create({
        data: {
          menuItemId,
          mediaType: 'IMAGE',
          url: `${publicUrlData.publicUrl}?v=${Date.now()}`,
          sortOrder: 0,
        },
      }),
    ]);

    await removeUnsharedMenuItemMedia(
      this.prisma,
      this.supabaseService,
      menuItemId,
      item.media
        .map((row) => row.url)
        .filter((url) => storagePathFromPublicUrl(url) !== storagePath),
    );

    const updated = await this.prisma.menuItem.findUniqueOrThrow({
      relationLoadStrategy: 'join',
      where: {
        id: menuItemId,
      },
      include: {
        preparationStation: true,
        media: {
          orderBy: {
            sortOrder: 'asc',
          },
        },
        modifierGroups: {
          orderBy: { sortOrder: 'asc' },
          include: {
            modifierGroup: { include: MODIFIER_GROUP_TREE_INCLUDE },
          },
        },
      },
    });

    return {
      menuItemId: updated.id,
      menuCategoryId: updated.menuCategoryId,
      name: updated.name,
      description: updated.description,
      price: updated.price.toString(),
      sku: updated.sku,
      itemType: updated.itemType,
      isAvailable: updated.isAvailable,
      sortOrder: updated.sortOrder,
      imageUrl: updated.media[0]?.url ?? null,
      dietaryTags: updated.dietaryTags,
      preparationStation: {
        preparationStationId: updated.preparationStation.id,
        name: updated.preparationStation.name,
        stationType: updated.preparationStation.stationType,
        status: updated.preparationStation.status,
      },
      modifierGroups: mapMenuItemModifierGroups(updated.modifierGroups),
    };
  }
}
