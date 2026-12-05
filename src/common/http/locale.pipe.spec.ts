import { BadRequestException } from '@nestjs/common';
import { LocalePipe } from './locale.pipe';

describe('LocalePipe', () => {
  const pipe = new LocalePipe();

  it.each(['es', 'en', 'EN', 'es_CL', 'pt-BR', 'zh-Hans', 'es-419'])(
    'accepts %s',
    (locale) => {
      expect(pipe.transform(locale)).toBe(locale);
    },
  );

  it.each(['zz1', '', 'e n', ' en', '../x', 'a', 'a'.repeat(300)])(
    'rejects %p with a stable code',
    (locale) => {
      expect(() => pipe.transform(locale)).toThrow(BadRequestException);

      try {
        pipe.transform(locale);
      } catch (error) {
        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: 'TRANSLATION_LOCALE_UNSUPPORTED',
        });
      }
    },
  );
});
