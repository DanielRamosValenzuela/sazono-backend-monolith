import { normalizeRut } from '../../billing/domain/chilean-rut';

export const RESTAURANT_COUNTRIES = [
  'CL',
  'AR',
  'CO',
  'MX',
  'PE',
  'UY',
  'US',
  'ES',
  'ZZ',
] as const;

export const DEFAULT_COUNTRY = 'CL';

const TAX_ID_LABELS: Record<string, string> = {
  CL: 'RUT',
  AR: 'CUIT',
  CO: 'NIT',
  MX: 'RFC',
  PE: 'RUC',
  UY: 'RUT',
  US: 'EIN',
  ES: 'NIF',
};

export function taxIdLabel(country: string): string {
  return TAX_ID_LABELS[country] ?? 'ID tributario';
}

export function normalizeTaxId(country: string, raw: string): string | null {
  return country === DEFAULT_COUNTRY ? normalizeRut(raw) : raw.trim() || null;
}
