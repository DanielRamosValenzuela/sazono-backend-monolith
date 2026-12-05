import {
  cleanText,
  hasInvalidChars,
  normalizeKey,
  stripAccents,
} from './menu-transfer-text';

describe('menu-transfer-text', () => {
  it('normalizes composed and decomposed accents to the same key', () => {
    const composed = 'Caf\u00e9 Cort\u00e1do';
    const decomposed = 'Cafe\u0301 Corta\u0301do';

    expect(normalizeKey(composed)).toBe(normalizeKey(decomposed));
    expect(normalizeKey(`  ${composed}  `)).toBe('caf\u00e9 cort\u00e1do');
    expect(cleanText(decomposed)).toBe(composed);
  });

  it('is case insensitive', () => {
    expect(normalizeKey('COCINA')).toBe(normalizeKey('cocina'));
  });

  it('flags U+0000 and control characters', () => {
    expect(hasInvalidChars('a\u0000b')).toBe(true);
    expect(hasInvalidChars('a\u0001b')).toBe(true);
    expect(hasInvalidChars('a\u007Fb')).toBe(true);
    expect(hasInvalidChars('limpio')).toBe(false);
  });

  it('rejects tab and line breaks by default and allows them in descriptions', () => {
    expect(hasInvalidChars('a\tb')).toBe(true);
    expect(hasInvalidChars('a\nb')).toBe(true);
    expect(hasInvalidChars('a\tb\r\nc', true)).toBe(false);
    expect(hasInvalidChars('a\u0000b', true)).toBe(true);
  });

  it('strips accents', () => {
    expect(stripAccents('Categor\u00eda')).toBe('Categoria');
  });
});
