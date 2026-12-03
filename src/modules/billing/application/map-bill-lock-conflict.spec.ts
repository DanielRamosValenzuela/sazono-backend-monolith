import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BILL_BUSY_CODE,
  SERVER_BUSY_CODE,
  mapBillLockConflict,
  toBillLockConflictException,
} from './map-bill-lock-conflict';

const prismaError = (
  code: string,
  message: string,
  meta?: Record<string, unknown>,
) =>
  new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: 'test',
    meta,
  });

describe('toBillLockConflictException', () => {
  it('maps a deadlock surfaced as P2010 to 409 BILL_BUSY', () => {
    const mapped = toBillLockConflictException(
      prismaError('P2010', 'Raw query failed. Code: `40P01`'),
    );

    expect(mapped).toBeInstanceOf(ConflictException);
    expect(mapped?.getResponse()).toMatchObject({ code: BILL_BUSY_CODE });
  });

  it('finds the SQLSTATE inside the error meta as well', () => {
    const mapped = toBillLockConflictException(
      prismaError('P2010', 'Raw query failed', {
        driverAdapterError: { cause: { originalCode: '55P03' } },
      }),
    );

    expect(mapped).toBeInstanceOf(ConflictException);
  });

  it('maps P2034 to 409 BILL_BUSY', () => {
    expect(
      toBillLockConflictException(prismaError('P2034', 'Write conflict')),
    ).toBeInstanceOf(ConflictException);
  });

  it('maps an interactive transaction timeout to 503 SERVER_BUSY', () => {
    const mapped = toBillLockConflictException(
      prismaError('P2028', 'Transaction API error'),
    );

    expect(mapped).toBeInstanceOf(ServiceUnavailableException);
    expect(mapped?.getResponse()).toMatchObject({ code: SERVER_BUSY_CODE });
  });

  it('leaves unrelated errors alone', () => {
    expect(
      toBillLockConflictException(prismaError('P2002', 'Unique constraint')),
    ).toBeNull();
    expect(
      toBillLockConflictException(prismaError('P2010', 'syntax error')),
    ).toBeNull();
    expect(toBillLockConflictException(new Error('boom'))).toBeNull();
  });
});

describe('mapBillLockConflict', () => {
  it('passes results through', async () => {
    await expect(mapBillLockConflict(Promise.resolve(7))).resolves.toBe(7);
  });

  it('rethrows unrelated errors unchanged', async () => {
    const failure = new Error('boom');

    await expect(mapBillLockConflict(Promise.reject(failure))).rejects.toBe(
      failure,
    );
  });

  it('rethrows lock failures as conflicts', async () => {
    await expect(
      mapBillLockConflict(
        Promise.reject(prismaError('P2010', 'deadlock detected')),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
