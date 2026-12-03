import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ResolveTerminalChargeDto } from './card-terminals.dto';

const APPROVER = '3f1c2a52-8f0e-4a55-9d0b-0a7d9f1f6b11';

async function failedProperties(
  value: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(
    plainToInstance(ResolveTerminalChargeDto, value),
  );

  return errors.map((error) => error.property);
}

describe('ResolveTerminalChargeDto approver', () => {
  it.each(['1234', '123456', '0000'])('accepts the PIN "%s"', async (pin) => {
    expect(
      await failedProperties({
        resolution: 'APPROVED',
        approverStaffUserId: APPROVER,
        approverPin: pin,
      }),
    ).toEqual([]);
  });

  it.each(['abcd', '12', '1234567', 'dddd'])(
    'rejects the PIN "%s"',
    async (pin) => {
      expect(
        await failedProperties({
          resolution: 'APPROVED',
          approverStaffUserId: APPROVER,
          approverPin: pin,
        }),
      ).toEqual(['approverPin']);
    },
  );

  it('accepts a resolution without approver fields', async () => {
    expect(await failedProperties({ resolution: 'NOT_CHARGED' })).toEqual([]);
  });
});
