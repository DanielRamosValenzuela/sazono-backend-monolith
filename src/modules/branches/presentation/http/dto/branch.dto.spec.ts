import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateBranchDto } from './create-branch.dto';
import { UpdateBranchDto } from './branch.dto';

const fieldsOf = async <T extends object>(
  type: new () => T,
  body: Record<string, unknown>,
) => {
  const errors = await validate(
    plainToInstance(type, body, { enableImplicitConversion: true }),
    { whitelist: true, forbidNonWhitelisted: true },
  );

  return JSON.stringify(errors);
};

describe.each([
  ['UpdateBranchDto', UpdateBranchDto],
  ['CreateBranchDto', CreateBranchDto],
] as const)('%s refund settings', (_name, type) => {
  const body = (settings: Record<string, unknown>) => ({
    name: 'Sucursal',
    settings,
  });

  it('accepts a limit of zero, a positive limit and null', async () => {
    for (const cashierRefundLimit of [0, 20000, null]) {
      expect(
        await fieldsOf(type as new () => object, body({ cashierRefundLimit })),
      ).toBe('[]');
    }
  });

  it('rejects a negative or fractional limit', async () => {
    for (const cashierRefundLimit of [-1, 10.5, 10_000_000_000]) {
      expect(
        await fieldsOf(type as new () => object, body({ cashierRefundLimit })),
      ).toContain('cashierRefundLimit');
    }
  });

  it('accepts the tip default', async () => {
    expect(
      await fieldsOf(
        type as new () => object,
        body({ refundTipDefault: true }),
      ),
    ).toBe('[]');
  });
});

describe.each([
  ['UpdateBranchDto', UpdateBranchDto],
  ['CreateBranchDto', CreateBranchDto],
] as const)('%s qr payment mode and auto delivery', (_name, type) => {
  const body = (settings: Record<string, unknown>) => ({
    name: 'Sucursal',
    settings,
  });

  it('only accepts prepaid_order as the qr payment mode', async () => {
    expect(
      await fieldsOf(
        type as new () => object,
        body({ qrPaymentMode: 'prepaid_order' }),
      ),
    ).toBe('[]');

    for (const qrPaymentMode of ['postpaid_bill', 'garbage-mode', '']) {
      expect(
        await fieldsOf(type as new () => object, body({ qrPaymentMode })),
      ).toContain('qrPaymentMode');
    }
  });

  it('caps the auto delivery delay at one day', async () => {
    for (const autoDeliverAfterMinutes of [1, 1440, null]) {
      expect(
        await fieldsOf(
          type as new () => object,
          body({ autoDeliverAfterMinutes }),
        ),
      ).toBe('[]');
    }

    for (const autoDeliverAfterMinutes of [0, 1441, 100000]) {
      expect(
        await fieldsOf(
          type as new () => object,
          body({ autoDeliverAfterMinutes }),
        ),
      ).toContain('autoDeliverAfterMinutes');
    }
  });
});

describe('UpdateBranchDto tip settings', () => {
  const body = (settings: Record<string, unknown>) => ({ settings });

  it('accepts a default and a list of presets between 0 and 30', async () => {
    expect(
      await fieldsOf(
        UpdateBranchDto,
        body({ tipDefaultPercent: 10, tipPresets: [0, 5, 10, 15] }),
      ),
    ).toBe('[]');
  });

  it('rejects out of range, repeated, empty or too many presets', async () => {
    for (const tipPresets of [
      [0, 31],
      [-1, 5],
      [5, 5],
      [],
      [0, 5, 10, 15, 20, 25, 30],
      [2.5],
    ]) {
      expect(await fieldsOf(UpdateBranchDto, body({ tipPresets }))).toContain(
        'tipPresets',
      );
    }
  });

  it('rejects a default outside 0 to 30', async () => {
    for (const tipDefaultPercent of [-1, 31, 7.5]) {
      expect(
        await fieldsOf(UpdateBranchDto, body({ tipDefaultPercent })),
      ).toContain('tipDefaultPercent');
    }
  });
});

describe('UpdateBranchDto opening hours', () => {
  const window = { day: 1, open: '08:00', close: '20:00' };
  const body = (openingHours: unknown) => ({
    settings: { openingHours },
  });

  it('accepts a list of windows, null and an omitted key', async () => {
    expect(await fieldsOf(UpdateBranchDto, body([window]))).toBe('[]');
    expect(await fieldsOf(UpdateBranchDto, body(null))).toBe('[]');
    expect(await fieldsOf(UpdateBranchDto, { settings: {} })).toBe('[]');
    expect(
      await fieldsOf(UpdateBranchDto, {
        settings: { openingHours: undefined },
      }),
    ).toBe('[]');
  });

  it('lets an empty list reach the service, which answers OPENING_HOURS_EMPTY', async () => {
    expect(await fieldsOf(UpdateBranchDto, body([]))).toBe('[]');
  });

  it('accepts a window that closes after midnight and 28 windows', async () => {
    expect(
      await fieldsOf(
        UpdateBranchDto,
        body([{ day: 5, open: '20:00', close: '02:00' }]),
      ),
    ).toBe('[]');
    expect(
      await fieldsOf(
        UpdateBranchDto,
        body(Array.from({ length: 28 }, () => window)),
      ),
    ).toBe('[]');
  });

  it.each([
    ['29 windows', Array.from({ length: 29 }, () => window)],
    ['a day of 0', [{ ...window, day: 0 }]],
    ['a day of 8', [{ ...window, day: 8 }]],
    ['a fractional day', [{ ...window, day: 1.5 }]],
    ['24:00', [{ ...window, close: '24:00' }]],
    ['a one digit hour', [{ ...window, open: '8:00' }]],
    ['a missing close', [{ day: 1, open: '08:00' }]],
    ['an unknown key inside a window', [{ ...window, extra: true }]],
    ['a value that is not a list', 'abierto'],
    ['a list of strings', ['08:00']],
  ])('rejects %s', async (_label, openingHours) => {
    expect(await fieldsOf(UpdateBranchDto, body(openingHours))).toContain(
      'openingHours',
    );
  });

  it('rejects opening hours on CreateBranchDto because creation does not take them', async () => {
    expect(
      await fieldsOf(CreateBranchDto, {
        name: 'Sucursal',
        settings: { openingHours: [window] },
      }),
    ).toContain('openingHours');
  });
});
