import { BadRequestException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { AuditService } from '../../../common/audit/audit.service';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { SupabaseService } from '../../../common/supabase/supabase.service';
import {
  detectImageType,
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_TYPE_MESSAGE,
  IMAGE_TYPE_UNSUPPORTED_CODE,
  MAX_IMAGE_FILE_SIZE_BYTES,
} from '../../menus/application/image-signature';
import {
  MENU_MEDIA_BUCKET,
  MENU_MEDIA_CACHE_CONTROL,
  buildMediaStoragePath,
  removeStoredMedia,
} from '../../menus/application/menu-media-storage';
import {
  IMAGE_DIMENSIONS_TOO_LARGE_CODE,
  IMAGE_DIMENSIONS_TOO_LARGE_MESSAGE,
  IMAGE_INVALID_CODE,
  IMAGE_INVALID_MESSAGE,
  MENU_IMAGE_MAX_INPUT_PIXELS,
} from '../../menus/application/process-menu-image';
import { AuthenticatedProfileDto } from '../dto/auth-response.dto';
import { LoginProfileType } from '../dto/login.dto';
import { UpdateProfileDto } from '../dto/update-profile.dto';
import type { JwtPayload } from '../interfaces/jwt-payload.interface';
import { AuthService } from '../auth.service';

const AVATAR_SIZE = 256;
const AVATAR_WEBP_QUALITY = 82;

type UploadedFile = { buffer: Buffer; mimetype: string; size: number };

type ProfileRow = {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  avatarUrl: string | null;
};

@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly supabaseService: SupabaseService,
    private readonly auditService: AuditService,
    private readonly authService: AuthService,
  ) {}

  async update(
    user: JwtPayload,
    dto: UpdateProfileDto,
  ): Promise<AuthenticatedProfileDto> {
    const before = await this.find(user);
    const data = {
      firstName: dto.firstName,
      lastName: dto.lastName,
      ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
    };

    await this.save(user, data);
    await this.audit(user, 'PROFILE_UPDATED', {
      before: { firstName: before.firstName, lastName: before.lastName },
      after: { firstName: data.firstName, lastName: data.lastName },
    });

    return this.authService.getCurrentUser(user, { verifyFamily: true });
  }

  async uploadAvatar(
    user: JwtPayload,
    file: UploadedFile | undefined,
  ): Promise<AuthenticatedProfileDto> {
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

    const before = await this.find(user);
    const processed = {
      buffer: await this.toSquareWebp(file.buffer),
      mimetype: 'image/webp',
    };
    const storagePath = buildMediaStoragePath(
      'avatars',
      user.profileId,
      processed,
    );

    const { error } = await this.supabaseService.adminClient.storage
      .from(MENU_MEDIA_BUCKET)
      .upload(storagePath, processed.buffer, {
        contentType: processed.mimetype,
        cacheControl: MENU_MEDIA_CACHE_CONTROL,
        upsert: true,
      });

    if (error) {
      throw new BadRequestException(
        `No se pudo subir la imagen: ${error.message}`,
      );
    }

    const { data } = this.supabaseService.adminClient.storage
      .from(MENU_MEDIA_BUCKET)
      .getPublicUrl(storagePath);

    await this.save(user, { avatarUrl: `${data.publicUrl}?v=${Date.now()}` });
    await removeStoredMedia(this.supabaseService, [
      before.avatarUrl && !before.avatarUrl.includes(storagePath)
        ? before.avatarUrl
        : null,
    ]);
    await this.audit(user, 'PROFILE_AVATAR_CHANGED', {});

    return this.authService.getCurrentUser(user, { verifyFamily: true });
  }

  async removeAvatar(user: JwtPayload): Promise<AuthenticatedProfileDto> {
    const before = await this.find(user);

    await this.save(user, { avatarUrl: null });
    await removeStoredMedia(this.supabaseService, [before.avatarUrl]);
    await this.audit(user, 'PROFILE_AVATAR_REMOVED', {});

    return this.authService.getCurrentUser(user, { verifyFamily: true });
  }

  private async toSquareWebp(input: Buffer): Promise<Buffer> {
    try {
      return await sharp(input, {
        limitInputPixels: MENU_IMAGE_MAX_INPUT_PIXELS,
        failOn: 'error',
      })
        .rotate()
        .resize({ width: AVATAR_SIZE, height: AVATAR_SIZE, fit: 'cover' })
        .webp({ quality: AVATAR_WEBP_QUALITY })
        .toBuffer();
    } catch (error) {
      throw error instanceof Error && /pixel limit/i.test(error.message)
        ? new BadRequestException({
            code: IMAGE_DIMENSIONS_TOO_LARGE_CODE,
            message: IMAGE_DIMENSIONS_TOO_LARGE_MESSAGE,
          })
        : new BadRequestException({
            code: IMAGE_INVALID_CODE,
            message: IMAGE_INVALID_MESSAGE,
          });
    }
  }

  private isStaff(user: JwtPayload): boolean {
    return user.profileType === LoginProfileType.STAFF;
  }

  private async find(user: JwtPayload): Promise<ProfileRow> {
    const select = {
      id: true,
      firstName: true,
      lastName: true,
      phone: true,
      avatarUrl: true,
    };

    return this.isStaff(user)
      ? this.prisma.staffUser.findUniqueOrThrow({
          where: { id: user.profileId },
          select,
        })
      : this.prisma.platformAdmin.findUniqueOrThrow({
          where: { id: user.profileId },
          select,
        });
  }

  private async save(
    user: JwtPayload,
    data: Partial<Omit<ProfileRow, 'id'>>,
  ): Promise<void> {
    if (this.isStaff(user)) {
      await this.prisma.staffUser.update({
        where: { id: user.profileId },
        data,
      });
      return;
    }

    await this.prisma.platformAdmin.update({
      where: { id: user.profileId },
      data,
    });
  }

  private audit(
    user: JwtPayload,
    action: string,
    payload: {
      before?: Prisma.InputJsonObject;
      after?: Prisma.InputJsonObject;
    },
  ): Promise<void> {
    const isStaff = this.isStaff(user);

    return this.auditService.record(null, {
      restaurantId: user.restaurantId ?? null,
      branchId: null,
      actorStaffUserId: isStaff ? user.profileId : null,
      actorPlatformAdminId: isStaff ? null : user.profileId,
      actorRole: null,
      action,
      entityType: isStaff ? 'StaffUser' : 'PlatformAdmin',
      entityId: user.profileId,
      ...(payload.before ? { before: payload.before } : {}),
      ...(payload.after ? { after: payload.after } : {}),
    });
  }
}
