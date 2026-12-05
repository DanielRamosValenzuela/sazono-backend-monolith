import {
  ISSUE_CATALOG,
  ISSUE_MESSAGES,
  makeIssue,
  renderIssueMessage,
  type ImportIssueCode,
} from './menu-transfer';

describe('menu transfer issue catalog', () => {
  const codes = Object.keys(ISSUE_CATALOG) as ImportIssueCode[];

  it('has a message for every code and no extra messages', () => {
    expect(Object.keys(ISSUE_MESSAGES).sort()).toEqual([...codes].sort());
  });

  it('only uses declared params in each template and declares every param it uses', () => {
    for (const code of codes) {
      const used = [...ISSUE_MESSAGES[code].matchAll(/\{(\w+)\}/g)].map(
        (match) => match[1],
      );
      const declared: readonly string[] = ISSUE_CATALOG[code].params;

      for (const param of used) {
        expect(declared).toContain(param);
      }
    }
  });

  it('writes every message in Spanish with the correct accents', () => {
    expect(ISSUE_MESSAGES.CATEGORY_NAME_DUPLICATE).toContain('categoría');
    expect(ISSUE_MESSAGES.DIETARY_TAG_UNKNOWN).toContain('dietética');
    expect(ISSUE_MESSAGES.STATION_NOT_FOUND).toContain('estación');

    for (const message of Object.values(ISSUE_MESSAGES)) {
      expect(message).not.toMatch(/\b(categoria|estacion|dietetica)\b/);
    }
  });

  it('renders params and labels the limit noun in Spanish', () => {
    expect(renderIssueMessage('TOO_LONG', { max: 120 })).toBe(
      'El texto supera el máximo de 120 caracteres.',
    );
    expect(
      renderIssueMessage('LIMIT_EXCEEDED', { limit: 500, what: 'items' }),
    ).toBe('El archivo supera el límite de 500 productos.');
    expect(
      renderIssueMessage('LIMIT_EXCEEDED', { limit: 3, what: 'other' }),
    ).toBe('El archivo supera el límite de 3 other.');
  });

  it('builds issues with only the location that applies', () => {
    expect(makeIssue('REQUIRED', { path: 'a.b' })).toEqual({
      code: 'REQUIRED',
      message: 'Este dato es obligatorio.',
      path: 'a.b',
    });
    expect(
      makeIssue('PRICE_INVALID', { row: 3, column: 'precio' }),
    ).toMatchObject({ row: 3, column: 'precio' });
  });
});
