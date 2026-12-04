import {
  applyDecorators,
  ArgumentsHost,
  Catch,
  PayloadTooLargeException,
  UseFilters,
  UseInterceptors,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes } from '@nestjs/swagger';
import { PAYLOAD_TOO_LARGE_CODE } from '../../../../common/http/error-response';
import {
  IMAGE_TOO_LARGE_MESSAGE,
  MAX_IMAGE_FILE_SIZE_BYTES,
} from '../../application/image-signature';

@Catch(PayloadTooLargeException)
export class ImageTooLargeFilter extends BaseExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost) {
    super.catch(
      new PayloadTooLargeException({
        statusCode: 413,
        error: 'Payload Too Large',
        code: PAYLOAD_TOO_LARGE_CODE,
        message: IMAGE_TOO_LARGE_MESSAGE,
      }),
      host,
    );
  }
}

export function ImageUpload() {
  return applyDecorators(
    UseInterceptors(
      FileInterceptor('file', {
        limits: {
          fileSize: MAX_IMAGE_FILE_SIZE_BYTES,
          files: 1,
          fields: 4,
          parts: 5,
        },
      }),
    ),
    UseFilters(ImageTooLargeFilter),
    ApiConsumes('multipart/form-data'),
  );
}
