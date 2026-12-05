const ADDRESS_PATTERN =
  /^[^\s@<>"',;()[\]\\]+@[^\s@<>"',;()[\]\\]+\.[^\s@<>"',;()[\]\\]+$/;
const NAMED_ADDRESS_PATTERN = /^[^<>\r\n]{1,100}\s<([^<>\s]+)>$/;

export const MAX_EMAIL_ADDRESS_LENGTH = 254;
export const MAX_MAIL_FROM_LENGTH = 200;

export function isEmailAddress(value: string): boolean {
  return (
    value.length <= MAX_EMAIL_ADDRESS_LENGTH &&
    !/[\r\n]/.test(value) &&
    ADDRESS_PATTERN.test(value)
  );
}

export function isMailFrom(value: string): boolean {
  if (value.length > MAX_MAIL_FROM_LENGTH) {
    return false;
  }

  const named = NAMED_ADDRESS_PATTERN.exec(value);

  return isEmailAddress(named ? named[1] : value);
}
