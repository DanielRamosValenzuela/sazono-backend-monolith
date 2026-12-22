import { TipAgreementsService } from './tip-agreements.service';

const accept = async (latestPasswordAction: string | null) => {
  const agreement = {
    id: 'v1',
    version: 1,
    status: 'PENDING',
    createdAt: new Date(),
    members: [
      { staffUserId: 'ana', acceptedAt: null },
      { staffUserId: 'beto', acceptedAt: null },
    ],
  };
  const tx = {
    $executeRaw: jest.fn(),
    tipAgreement: { findFirst: jest.fn().mockResolvedValue(agreement) },
    tipAgreementMember: { update: jest.fn() },
    auditLog: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          latestPasswordAction ? { action: latestPasswordAction } : null,
        ),
    },
  };
  const service = new TipAgreementsService(
    {
      $transaction: (work: (client: unknown) => unknown) => work(tx),
    } as never,
    {
      access: jest.fn().mockResolvedValue({ staffUserId: 'ana' }),
      audit: jest.fn(),
    } as never,
  );

  await service.decide({} as never, 'branch', 'v1', 'accept', {
    ip: null,
    userAgent: null,
  });

  return tx.tipAgreementMember.update;
};

describe('TipAgreementsService accept', () => {
  it('refuses while the password is the one an admin set', async () => {
    await expect(accept('STAFF_PASSWORD_RESET')).rejects.toMatchObject({
      response: { code: 'TIP_PASSWORD_CHANGE_REQUIRED' },
    });
    await expect(accept('PLATFORM_STAFF_PASSWORD_RESET')).rejects.toMatchObject(
      {
        response: { code: 'TIP_PASSWORD_CHANGE_REQUIRED' },
      },
    );
  });

  it('accepts once the member changed it, or was never reset', async () => {
    expect(await accept('STAFF_PASSWORD_CHANGED')).toHaveBeenCalled();
    expect(await accept(null)).toHaveBeenCalled();
  });
});

describe('TipAgreementsService end', () => {
  const end = async (activatedAt: Date | null) => {
    const agreement = {
      id: 'v1',
      version: 1,
      status: activatedAt ? 'ACTIVE' : 'PENDING',
      createdAt: new Date(),
      activatedAt,
      members: [],
    };
    const tx = {
      $executeRaw: jest.fn(),
      tipAgreement: {
        findFirst: jest.fn().mockResolvedValue(agreement),
        update: jest.fn().mockResolvedValue(agreement),
      },
      payment: { updateMany: jest.fn() },
    };
    const service = new TipAgreementsService(
      {
        $transaction: (work: (client: unknown) => unknown) => work(tx),
      } as never,
      {
        access: jest.fn().mockResolvedValue({ staffUserId: 'boss' }),
        audit: jest.fn(),
      } as never,
    );

    await service.end({} as never, 'branch', 'v1', {
      ip: null,
      userAgent: null,
    });

    return tx.payment.updateMany;
  };

  it('keeps money nobody served with the version that pooled it', async () => {
    expect(await end(new Date())).toHaveBeenCalledWith({
      where: {
        bill: { branchId: 'branch' },
        tipAssignedAt: { not: null },
        tipAgreementId: null,
        tipStaffUserId: null,
      },
      data: { tipAgreementId: 'v1' },
    });
  });

  it('pools nothing when a proposal is cancelled', async () => {
    expect(await end(null)).not.toHaveBeenCalled();
  });
});
