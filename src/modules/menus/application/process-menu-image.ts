import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

export const MENU_IMAGE_MAX_DIMENSION = 1200;
export const MENU_IMAGE_WEBP_QUALITY = 80;
export const MENU_IMAGE_MAX_INPUT_PIXELS = 40_000_000;
export const IMAGE_INVALID_CODE = 'IMAGE_INVALID';
export const IMAGE_DIMENSIONS_TOO_LARGE_CODE = 'IMAGE_DIMENSIONS_TOO_LARGE';
export const IMAGE_INVALID_MESSAGE =
  'No se pudo leer la imagen. El archivo está dañado o incompleto.';
export const IMAGE_DIMENSIONS_TOO_LARGE_MESSAGE =
  'La imagen tiene demasiados píxeles. Reduce su resolución e inténtalo de nuevo.';

export type ProcessedMenuImage = {
  buffer: Buffer;
  mimetype: 'image/webp';
};

export async function processMenuImage(
  input: Buffer,
): Promise<ProcessedMenuImage> {
  try {
    const buffer = await sharp(input, {
      limitInputPixels: MENU_IMAGE_MAX_INPUT_PIXELS,
      failOn: 'error',
    })
      .rotate()
      .resize({
        width: MENU_IMAGE_MAX_DIMENSION,
        height: MENU_IMAGE_MAX_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: MENU_IMAGE_WEBP_QUALITY })
      .toBuffer();

    return { buffer, mimetype: 'image/webp' };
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
