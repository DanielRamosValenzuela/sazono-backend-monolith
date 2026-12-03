import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';

const LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const MAX_LOCALE_LENGTH = 10;

@Injectable()
export class LocalePipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (value.length > MAX_LOCALE_LENGTH || !LOCALE_PATTERN.test(value)) {
      throw new BadRequestException('El idioma indicado no es válido.');
    }

    return value;
  }
}
