const TAB = 9;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const FIRST_PRINTABLE = 32;
const DELETE = 127;

export function cleanText(value: string): string {
  return value.trim().normalize('NFC');
}

export function normalizeKey(value: string): string {
  return cleanText(value).toLowerCase();
}

export function hasInvalidChars(
  value: string,
  allowWhitespaceControls = false,
): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const whitespaceControl =
      code === TAB || code === LINE_FEED || code === CARRIAGE_RETURN;

    if (
      code === DELETE ||
      (code < FIRST_PRINTABLE &&
        !(allowWhitespaceControls && whitespaceControl))
    ) {
      return true;
    }
  }

  return false;
}

export function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '');
}
