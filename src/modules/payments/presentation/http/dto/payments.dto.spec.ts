import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateBillSplitParticipantDto,
  PayBillDto,
  PayBillSplitParticipantDto,
  PayQrOrderDto,
  StartRedirectBillPaymentDto,
  StartRedirectOrderPaymentDto,
  StartRedirectSplitParticipantPaymentDto,
} from './payments.dto';

async function failedProperties(
  type: new () => object,
  value: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(type, value));

  return errors.map((error) => error.property);
}

describe('payment money DTOs', () => {
  describe('amount', () => {
    it.each([
      '1000.5',
      '-5',
      '1e3',
      '',
      '0',
      '0100',
      '+10',
      '1000000000',
      '99999999999999999999',
    ])('rejects "%s"', async (amount) => {
      expect(await failedProperties(PayBillDto, { amount })).toEqual([
        'amount',
      ]);
      expect(
        await failedProperties(StartRedirectBillPaymentDto, {
          provider: 'TRANSBANK',
          amount,
        }),
      ).toEqual(['amount']);
      expect(
        await failedProperties(CreateBillSplitParticipantDto, { amount }),
      ).toEqual(['amount']);
    });

    it.each(['1', '1000', '999999999'])('accepts "%s"', async (amount) => {
      expect(await failedProperties(PayBillDto, { amount })).toEqual([]);
    });
  });

  describe('tipAmount', () => {
    const types: Array<[string, new () => object, Record<string, unknown>]> = [
      ['PayBillDto', PayBillDto, { amount: '1000' }],
      ['PayQrOrderDto', PayQrOrderDto, {}],
      ['PayBillSplitParticipantDto', PayBillSplitParticipantDto, {}],
      [
        'StartRedirectOrderPaymentDto',
        StartRedirectOrderPaymentDto,
        { provider: 'TRANSBANK' },
      ],
      [
        'StartRedirectBillPaymentDto',
        StartRedirectBillPaymentDto,
        { provider: 'TRANSBANK', amount: '1000' },
      ],
      [
        'StartRedirectSplitParticipantPaymentDto',
        StartRedirectSplitParticipantPaymentDto,
        { provider: 'TRANSBANK' },
      ],
    ];

    it.each(types)(
      '%s rejects fractional, signed and huge tips',
      async (_name, type, base) => {
        for (const tipAmount of [
          '150.5',
          '-1',
          '1e5',
          '',
          '00',
          '099',
          '100000000',
          '99999999999999999999',
        ]) {
          expect(await failedProperties(type, { ...base, tipAmount })).toEqual([
            'tipAmount',
          ]);
        }
      },
    );

    it.each(types)(
      '%s accepts zero and whole-peso tips',
      async (_name, type, base) => {
        for (const tipAmount of ['0', '1350', '99999999']) {
          expect(await failedProperties(type, { ...base, tipAmount })).toEqual(
            [],
          );
        }

        expect(await failedProperties(type, base)).toEqual([]);
      },
    );
  });
});
