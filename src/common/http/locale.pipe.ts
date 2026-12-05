import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

const LOCALE_PATTERN = /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})?$/;
const MAX_LOCALE_LENGTH = 10;

@Injectable()
export class LocalePipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (value.length > MAX_LOCALE_LENGTH || !LOCALE_PATTERN.test(value)) {
      throw new BadRequestException({
        message: 'El idioma indicado no es válido.',
        code: 'TRANSLATION_LOCALE_UNSUPPORTED',
      });
    }

    return value;
  }
}
