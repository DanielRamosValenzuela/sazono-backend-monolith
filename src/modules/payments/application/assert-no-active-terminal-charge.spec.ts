import { TerminalChargeStatus } from '@prisma/client';
import { assertNoActiveTerminalCharge } from './assert-no-active-terminal-charge';

function buildClient(active: { status: TerminalChargeStatus } | null) {
  const findFirst = jest.fn().mockResolvedValue(active);

  return { client: { terminalCharge: { findFirst } } as never, findFirst };
}

describe('assertNoActiveTerminalCharge', () => {
  it('lets the payment through when no terminal charge is active', async () => {
    const { client, findFirst } = buildClient(null);

    await expect(
      assertNoActiveTerminalCharge(client, 'bill-1'),
    ).resolves.toBeUndefined();

    expect(findFirst).toHaveBeenCalledWith({
      where: {
        billId: 'bill-1',
        status: {
          in: expect.arrayContaining([
            TerminalChargeStatus.PENDING,
            TerminalChargeStatus.SENT,
            TerminalChargeStatus.UNKNOWN,
          ]),
        },
      },
      select: { status: true },
    });
  });

  it('does not treat finished charges as active', async () => {
    const { client, findFirst } = buildClient(null);

    await assertNoActiveTerminalCharge(client, 'bill-1');

    const where = (
      findFirst.mock.calls[0] as [{ where: { status: { in: string[] } } }]
    )[0].where;
    expect(where.status.in).not.toContain(TerminalChargeStatus.APPROVED);
    expect(where.status.in).not.toContain(TerminalChargeStatus.DECLINED);
    expect(where.status.in).not.toContain(TerminalChargeStatus.CANCELLED);
    expect(where.status.in).not.toContain(TerminalChargeStatus.EXPIRED);
  });

  it('answers 409 BILL_HAS_ACTIVE_CHARGE while the customer is paying on the terminal', async () => {
    const { client } = buildClient({ status: TerminalChargeStatus.SENT });

    await expect(
      assertNoActiveTerminalCharge(client, 'bill-1'),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'BILL_HAS_ACTIVE_CHARGE',
        message: expect.stringContaining('en curso'),
      },
    });
  });

  it('tells the cashier to resolve an UNKNOWN charge instead of waiting or cancelling', async () => {
    const { client } = buildClient({ status: TerminalChargeStatus.UNKNOWN });

    await expect(
      assertNoActiveTerminalCharge(client, 'bill-1'),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'BILL_HAS_ACTIVE_CHARGE',
        message: expect.stringContaining('sin confirmar'),
      },
    });
  });
});
