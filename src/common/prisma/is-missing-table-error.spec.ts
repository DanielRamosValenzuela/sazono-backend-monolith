import { Prisma } from '@prisma/client';
import { isMissingTableError } from './is-missing-table-error';

function known(code: string, meta?: Record<string, unknown>, message = 'x') {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: 'test',
    meta,
  });
}

describe('isMissingTableError', () => {
  it('recognizes P2021', () => {
    expect(isMissingTableError(known('P2021'))).toBe(true);
  });

  it('recognizes a raw query on a missing table reported by the pg adapter', () => {
    expect(
      isMissingTableError(
        known('P2010', {
          driverAdapterError: { cause: { originalCode: '42P01' } },
        }),
      ),
    ).toBe(true);
  });

  it('recognizes the does not exist message', () => {
    expect(
      isMissingTableError(
        known('P2010', undefined, 'relation "email_outbox" does not exist'),
      ),
    ).toBe(true);
  });

  it('rejects other raw query failures and other codes', () => {
    expect(
      isMissingTableError(
        known('P2010', {
          driverAdapterError: { cause: { originalCode: '23505' } },
        }),
      ),
    ).toBe(false);
    expect(isMissingTableError(known('P2002'))).toBe(false);
  });

  it('rejects generic errors and non errors', () => {
    expect(isMissingTableError(new Error('does not exist'))).toBe(false);
    expect(isMissingTableError(undefined)).toBe(false);
    expect(isMissingTableError('42P01')).toBe(false);
  });
});
