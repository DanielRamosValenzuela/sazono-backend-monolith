import { Prisma } from '@prisma/client';
import { REDACTED_VALUE, redactAuditPayload } from './audit-redaction';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach((child) => deepFreeze(child));
    Object.freeze(value);
  }

  return value;
}

describe('redactAuditPayload', () => {
  it('hides sensitive keys at any depth and for any value type', () => {
    const keys = [
      'password',
      'newPassword',
      'temporaryPassword',
      'accessToken',
      'refresh_token',
      'qrToken',
      'participantToken',
      'tokenHash',
      'apiKey',
      'api-key',
      'Authorization',
      'clientSecret',
      'pairingCode',
      'pin',
      'pinHash',
      'approverPin',
      'newPin',
      'otp',
      'cvv',
      'cardNumber',
      'customerEmail',
      'payerName',
      'phone',
      'phoneNumber',
    ];
    const payload = {
      top: Object.fromEntries(keys.map((key) => [key, 'valor-secreto'])),
      list: [
        { nested: Object.fromEntries(keys.map((key) => [key, 12345])) },
        { nested: Object.fromEntries(keys.map((key) => [key, { a: 1 }])) },
      ],
    };

    const result = redactAuditPayload(payload) as {
      top: Record<string, unknown>;
      list: { nested: Record<string, unknown> }[];
    };

    for (const key of keys) {
      expect(result.top[key]).toBe(REDACTED_VALUE);
      expect(result.list[0].nested[key]).toBe(REDACTED_VALUE);
      expect(result.list[1].nested[key]).toBe(REDACTED_VALUE);
    }
  });

  it('keeps legitimate identifiers and amounts', () => {
    const payload = {
      email: 'ana@example.cl',
      providerRut: '76.123.456-7',
      taxId: '76123456-7',
      childCommerceCode: '597012345678',
      printCode: 'ABC123',
      idempotencyKey: 'refund-1',
      operationNumber: 'OP-1',
      externalAccountId: 'ext-1',
      approverStaffUserId: 'staff-9',
      cashierRefundLimit: 20000,
      tipPresets: [5, 10, 15],
      branchRoles: [{ branchId: 'b1', role: 'ADMIN' }],
      priceChanges: [{ name: 'Bebidas / Café', from: '2500', to: '2800' }],
      restaurantIds: ['r1', 'r2'],
      billId: 'bill-1',
    };

    expect(redactAuditPayload(payload)).toEqual(payload);
  });

  it('keeps booleans under partial-match keys but not under exact-name keys', () => {
    expect(
      redactAuditPayload({
        passwordChanged: true,
        hasPin: false,
        otp: true,
        cvv: false,
      }),
    ).toEqual({
      passwordChanged: true,
      hasPin: false,
      otp: REDACTED_VALUE,
      cvv: REDACTED_VALUE,
    });
  });

  it('keeps null under sensitive keys because it carries no secret', () => {
    expect(redactAuditPayload({ pinHash: null, customerName: null })).toEqual({
      pinHash: null,
      customerName: null,
    });
  });

  it('truncates long strings keeping the limit', () => {
    const result = redactAuditPayload({ note: 'x'.repeat(1200) }) as {
      note: string;
    };

    expect(result.note).toHaveLength(1000);
    expect(result.note.endsWith('…')).toBe(true);
    expect(redactAuditPayload({ note: 'y'.repeat(1000) })).toEqual({
      note: 'y'.repeat(1000),
    });
  });

  it('caps arrays keeping the marker inside the limit', () => {
    const big = redactAuditPayload(
      Array.from({ length: 250 }, (_, index) => index),
    ) as unknown[];

    expect(big).toHaveLength(200);
    expect(big[198]).toBe(198);
    expect(big[199]).toBe('… +51 más');

    const exact = Array.from({ length: 200 }, (_, index) => index);
    expect(redactAuditPayload(exact)).toEqual(exact);
  });

  it('caps objects keeping the marker key inside the limit', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 130 }, (_, index) => [`k${index}`, index]),
    );

    const result = redactAuditPayload(wide) as Record<string, unknown>;

    expect(Object.keys(result)).toHaveLength(100);
    expect(result['…']).toBe('+31 más');
    expect(result.k98).toBe(98);
    expect(result.k99).toBeUndefined();
  });

  it('replaces containers deeper than the limit', () => {
    let deep: unknown = { leaf: true };

    for (let level = 0; level < 12; level += 1) {
      deep = { next: deep };
    }

    const serialized = JSON.stringify(redactAuditPayload(deep));

    expect(serialized).toContain('[profundidad máxima]');
    expect(serialized).not.toContain('leaf');
  });

  it('survives circular references', () => {
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;

    expect(JSON.stringify(redactAuditPayload(circular))).toContain(
      '[profundidad máxima]',
    );
  });

  it('wraps payloads over 20000 characters with a preview', () => {
    const payload = Array.from({ length: 40 }, (_, index) => ({
      index,
      text: 'z'.repeat(900),
    }));

    const result = redactAuditPayload(payload) as {
      truncated: boolean;
      size: number;
      preview: string;
    };

    expect(result.truncated).toBe(true);
    expect(result.size).toBeGreaterThan(20000);
    expect(result.preview).toHaveLength(900);
  });

  it('does not cut the ids of a finalized platform statement run', () => {
    const restaurantIds = Array.from(
      { length: 150 },
      (_, index) =>
        `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );

    expect(redactAuditPayload({ period: '2026-11', restaurantIds })).toEqual({
      period: '2026-11',
      restaurantIds,
    });
  });

  it('normalizes scalar types', () => {
    const result = redactAuditPayload({
      date: new Date('2026-12-04T10:00:00.000Z'),
      amount: new Prisma.Decimal('2800.50'),
      big: BigInt('9007199254740993'),
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      gone: undefined,
      fn: () => 1,
      sym: Symbol('x'),
      none: null,
      list: [undefined, () => 1, 2],
    });

    expect(result).toEqual({
      date: '2026-12-04T10:00:00.000Z',
      amount: '2800.5',
      big: '9007199254740993',
      nan: null,
      inf: null,
      none: null,
      list: [null, null, 2],
    });
  });

  it('handles null and undefined inputs', () => {
    expect(redactAuditPayload(null)).toBeNull();
    expect(redactAuditPayload(undefined)).toBeUndefined();
    expect(redactAuditPayload('texto')).toBe('texto');
    expect(redactAuditPayload(7)).toBe(7);
  });

  it('does not mutate its input', () => {
    const input = deepFreeze({
      password: 'x',
      list: [{ token: 'y', ok: 1 }],
      nested: { a: { b: 'c' } },
    });

    expect(() => redactAuditPayload(input)).not.toThrow();
    expect(input.password).toBe('x');
    expect(input.list[0].token).toBe('y');
  });

  it('is idempotent', () => {
    let deep: unknown = { leaf: 1 };
    for (let level = 0; level < 12; level += 1) {
      deep = { next: deep };
    }

    const samples: unknown[] = [
      Array.from({ length: 250 }, (_, index) => index),
      's'.repeat(5000),
      Object.fromEntries(
        Array.from({ length: 130 }, (_, index) => [`k${index}`, index]),
      ),
      Array.from({ length: 40 }, (_, index) => ({
        index,
        text: 'q"'.repeat(450),
      })),
      deep,
      {
        password: 'x',
        passwordChanged: true,
        otp: true,
        nested: { token: 'y', list: [{ pin: '1234' }] },
        text: 'w'.repeat(1500),
        when: new Date('2026-12-04T10:00:00.000Z'),
      },
      { a: Array.from({ length: 300 }, () => 'item') },
    ];

    for (const sample of samples) {
      const once = redactAuditPayload(sample);
      expect(redactAuditPayload(once)).toEqual(once);
    }
  });

  it('hides the restaurant contact phone in a change record but keeps a cleared value visible as null', () => {
    expect(redactAuditPayload({ contactPhone: '+56912345678' })).toEqual({
      contactPhone: REDACTED_VALUE,
    });
    expect(redactAuditPayload({ contactPhone: null })).toEqual({
      contactPhone: null,
    });
  });
});
