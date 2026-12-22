import { normalizeTaxId, taxIdLabel } from './country';

describe('restaurant country', () => {
  it('validates and formats the RUT only for Chile', () => {
    expect(normalizeTaxId('CL', '770727456')).toBe('77.072.745-6');
    expect(normalizeTaxId('CL', '77.072.745-0')).toBeNull();
    expect(normalizeTaxId('AR', ' 30-71234567-8 ')).toBe('30-71234567-8');
  });

  it('names the tax id by country', () => {
    expect(taxIdLabel('PE')).toBe('RUC');
    expect(taxIdLabel('ZZ')).toBe('ID tributario');
  });
});
