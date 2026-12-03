import { BadRequestException } from '@nestjs/common';
import { LocalePipe } from './locale.pipe';

describe('LocalePipe', () => {
  const pipe = new LocalePipe();

  it.each(['es', 'en', 'pt-BR', 'zh-Hans'])('accepts %s', (locale) => {
    expect(pipe.transform(locale)).toBe(locale);
  });

  it.each(['zz1', '', 'e n', '../x', 'a'.repeat(300), 'EN', 'es_CL'])(
    'rejects %p',
    (locale) => {
      expect(() => pipe.transform(locale)).toThrow(BadRequestException);
    },
  );
});
