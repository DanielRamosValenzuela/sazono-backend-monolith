export const WEAK_PIN_CODE = 'WEAK_PIN';

export const WEAK_PIN_MESSAGE =
  'El PIN es muy fácil de adivinar. Evita repeticiones y secuencias como 1111 o 1234.';

export function isWeakPin(pin: string): boolean {
  const digits = [...pin].map(Number);
  const steps = new Set(
    digits.slice(1).map((digit, index) => (digit - digits[index] + 10) % 10),
  );

  return steps.size === 1 && (steps.has(0) || steps.has(1) || steps.has(9));
}
