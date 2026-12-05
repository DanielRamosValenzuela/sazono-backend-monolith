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
import { ApiBody, ApiConsumes } from '@nestjs/swagger';
import { PAYLOAD_TOO_LARGE_CODE } from '../../../../common/http/error-response';
import { MENU_TRANSFER_MAX_FILE_BYTES } from '../../domain/menu-transfer';

export const MENU_IMPORT_TOO_LARGE_MESSAGE = 'El archivo supera 1 MB.';

@Catch(PayloadTooLargeException)
export class MenuImportTooLargeFilter extends BaseExceptionFilter {
  catch(_exception: PayloadTooLargeException, host: ArgumentsHost) {
    super.catch(
      new PayloadTooLargeException({
        statusCode: 413,
        error: 'Payload Too Large',
        code: PAYLOAD_TOO_LARGE_CODE,
        message: MENU_IMPORT_TOO_LARGE_MESSAGE,
      }),
      host,
    );
  }
}

export function MenuImportUpload() {
  return applyDecorators(
    UseInterceptors(
      FileInterceptor('file', {
        limits: {
          fileSize: MENU_TRANSFER_MAX_FILE_BYTES,
          files: 1,
          fields: 6,
          parts: 7,
        },
      }),
    ),
    UseFilters(MenuImportTooLargeFilter),
    ApiConsumes('multipart/form-data'),
    ApiBody({
      schema: {
        type: 'object',
        required: ['file', 'branchId'],
        properties: {
          file: {
            type: 'string',
            format: 'binary',
            description: 'Archivo JSON de Sazono o CSV, hasta 1 MB.',
          },
          branchId: { type: 'string', format: 'uuid' },
          name: { type: 'string', maxLength: 120 },
          createMissingStations: { type: 'string', enum: ['true', 'false'] },
          defaultStationId: { type: 'string', format: 'uuid' },
        },
      },
    }),
  );
}
