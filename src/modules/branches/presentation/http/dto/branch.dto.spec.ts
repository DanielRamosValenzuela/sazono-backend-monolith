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
