export const MAX_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024;
export const IMAGE_TOO_LARGE_MESSAGE = 'La imagen no puede superar los 5MB.';
export const IMAGE_TYPE_MESSAGE = 'Solo se aceptan imágenes JPEG, PNG o WEBP.';
export const IMAGE_TYPE_UNSUPPORTED_CODE = 'IMAGE_TYPE_UNSUPPORTED';

export type DetectedImageType = 'image/jpeg' | 'image/png' | 'image/webp';

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

function startsWith(buffer: Buffer, signature: number[], offset = 0) {
  return (
    buffer.length >= offset + signature.length &&
    signature.every((byte, index) => buffer[offset + index] === byte)
  );
}

export function detectImageType(buffer: Buffer): DetectedImageType | null {
  if (startsWith(buffer, JPEG_SIGNATURE)) {
    return 'image/jpeg';
  }

  if (startsWith(buffer, PNG_SIGNATURE)) {
    return 'image/png';
  }

  if (startsWith(buffer, RIFF) && startsWith(buffer, WEBP, 8)) {
    return 'image/webp';
  }

  return null;
}
