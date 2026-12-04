import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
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
import { mapModifierOption } from './menu-mapper';
import { processMenuImage } from './process-menu-image';
import {
  MENU_MEDIA_BUCKET,
  MENU_MEDIA_CACHE_CONTROL,
  buildMediaStoragePath,
  removeStoredMedia,
} from './menu-media-storage';
import type { ModifierOptionResponseDto } from '../presentation/http/dto/menus.dto';

type UploadedFile = {
  buffer: Buffer;
  mimetype: string;
  size: number;
};

@Injectable()
export class UploadModifierOptionImageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly branchAccessService: BranchAccessService,
  ) {}

  async execute(
    authUser: JwtPayload,
    modifierOptionId: string,
    file: UploadedFile | undefined,
  ): Promise<ModifierOptionResponseDto> {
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

    const option = await this.prisma.modifierOption.findUnique({
      where: { id: modifierOptionId },
      include: { modifierGroup: true },
    });

    if (!option) {
      throw new NotFoundException({
        message: 'La opción de modificador indicada no existe.',
        code: 'MODIFIER_OPTION_NOT_FOUND',
      });
    }

    await this.branchAccessService.ensureAccess(
      authUser,
      option.modifierGroup.branchId,
      [Role.ADMIN],
    );

    const processed = await processMenuImage(file.buffer);
    const storagePath = buildMediaStoragePath(
      'modifier-options',
      modifierOptionId,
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

    const updated = await this.prisma.modifierOption.update({
      where: { id: modifierOptionId },
      data: { imageUrl: publicUrlData.publicUrl },
    });

    if (option.imageUrl !== publicUrlData.publicUrl) {
      await removeStoredMedia(this.supabaseService, [option.imageUrl]);
    }

    return mapModifierOption(updated);
  }
}
