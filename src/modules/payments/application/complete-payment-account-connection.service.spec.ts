import { CompletePaymentAccountConnectionService } from './complete-payment-account-connection.service';

const FUTURE = new Date(Date.now() + 60_000);

function makeState(overrides: Record<string, unknown> = {}) {
  return {
    id: 'state-1',
    restaurantId: 'restaurant-1',
    createdByStaffUserId: 'staff-1',
    codeVerifier: 'verifier-1',
    consumedAt: null,
    expiresAt: FUTURE,
    ...overrides,
  };
}

function setup() {
  const prisma = {
    paymentOAuthState: {
      findUnique: jest.fn().mockResolvedValue(makeState()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const oauth = {
    exchangeAuthorizationCode: jest
      .fn()
      .mockResolvedValue({ accessToken: 'a' }),
  };
  const accounts = {
    upsertFromOAuthTokens: jest.fn().mockResolvedValue(undefined),
    markError: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new CompletePaymentAccountConnectionService(
    prisma as never,
    oauth as never,
    accounts as never,
    audit as never,
  );

  return { service, prisma, oauth, accounts, audit };
}

describe('CompletePaymentAccountConnectionService', () => {
  it.each([
    ['proveedor informa error', { state: 's', code: 'c', error: 'denied' }],
    ['falta state', { code: 'c' }],
    ['falta code', { state: 's' }],
  ])('devuelve error sin tocar la base cuando %s', async (_name, query) => {
    const { service, prisma, oauth } = setup();

    await expect(service.execute(query)).resolves.toBe('error');
    expect(prisma.paymentOAuthState.findUnique).not.toHaveBeenCalled();
    expect(oauth.exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it('devuelve error si el state no existe', async () => {
    const { service, prisma, oauth } = setup();
    prisma.paymentOAuthState.findUnique.mockResolvedValue(null);

    await expect(service.execute({ state: 's', code: 'c' })).resolves.toBe(
      'error',
    );
    expect(oauth.exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it('devuelve error si el state ya fue consumido', async () => {
    const { service, prisma, oauth } = setup();
    prisma.paymentOAuthState.findUnique.mockResolvedValue(
      makeState({ consumedAt: new Date() }),
    );

    await expect(service.execute({ state: 's', code: 'c' })).resolves.toBe(
      'error',
    );
    expect(prisma.paymentOAuthState.updateMany).not.toHaveBeenCalled();
    expect(oauth.exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it('devuelve error si el state vencio', async () => {
    const { service, prisma, oauth } = setup();
    prisma.paymentOAuthState.findUnique.mockResolvedValue(
      makeState({ expiresAt: new Date(Date.now() - 1) }),
    );

    await expect(service.execute({ state: 's', code: 'c' })).resolves.toBe(
      'error',
    );
    expect(oauth.exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it('si otra solicitud consumio el state primero no intercambia el codigo', async () => {
    const { service, prisma, oauth } = setup();
    prisma.paymentOAuthState.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.execute({ state: 's', code: 'c' })).resolves.toBe(
      'error',
    );
    expect(prisma.paymentOAuthState.updateMany).toHaveBeenCalledWith({
      where: { id: 'state-1', consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
    expect(oauth.exchangeAuthorizationCode).not.toHaveBeenCalled();
  });

  it('conecta la cuenta del restaurante del state con el verificador PKCE', async () => {
    const { service, oauth, accounts } = setup();

    await expect(service.execute({ state: 's', code: 'c' })).resolves.toBe(
      'connected',
    );
    expect(oauth.exchangeAuthorizationCode).toHaveBeenCalledWith(
      'c',
      'verifier-1',
    );
    expect(accounts.upsertFromOAuthTokens).toHaveBeenCalledWith(
      'restaurant-1',
      { accessToken: 'a' },
    );
    expect(accounts.markError).not.toHaveBeenCalled();
  });

  it('audita la conexion con el staff que inicio el flujo', async () => {
    const { service, oauth, audit } = setup();
    oauth.exchangeAuthorizationCode.mockResolvedValue({
      accessToken: 'a',
      userId: 4455,
      liveMode: false,
    });

    await service.execute({ state: 's', code: 'c' });

    expect(audit.record).toHaveBeenCalledWith(null, {
      restaurantId: 'restaurant-1',
      branchId: null,
      actorStaffUserId: 'staff-1',
      actorRole: 'ADMIN',
      action: 'PAYMENT_ACCOUNT_CONNECTED',
      entityType: 'PaymentAccount',
      entityId: 'MERCADO_PAGO',
      after: {
        provider: 'MERCADO_PAGO',
        externalAccountId: '4455',
        liveMode: false,
      },
    });
  });

  it('si falla la auditoria la cuenta sigue conectada', async () => {
    const { service, accounts, audit } = setup();
    audit.record.mockRejectedValue(new Error('db down'));

    await expect(service.execute({ state: 's', code: 'c' })).resolves.toBe(
      'connected',
    );
    expect(accounts.markError).not.toHaveBeenCalled();
  });

  it('no audita cuando el intercambio falla', async () => {
    const { service, oauth, audit } = setup();
    oauth.exchangeAuthorizationCode.mockRejectedValue(new Error('invalid'));

    await service.execute({ state: 's', code: 'c' });

    expect(audit.record).not.toHaveBeenCalled();
  });

  it('sin verificador PKCE intercambia el codigo sin el', async () => {
    const { service, prisma, oauth } = setup();
    prisma.paymentOAuthState.findUnique.mockResolvedValue(
      makeState({ codeVerifier: null }),
    );

    await service.execute({ state: 's', code: 'c' });

    expect(oauth.exchangeAuthorizationCode).toHaveBeenCalledWith(
      'c',
      undefined,
    );
  });

  it('si falla el intercambio marca la cuenta con error y no la conecta', async () => {
    const { service, oauth, accounts } = setup();
    oauth.exchangeAuthorizationCode.mockRejectedValue(
      new Error('invalid_grant'),
    );

    await expect(service.execute({ state: 's', code: 'c' })).resolves.toBe(
      'error',
    );
    expect(accounts.upsertFromOAuthTokens).not.toHaveBeenCalled();
    expect(accounts.markError).toHaveBeenCalledWith(
      'restaurant-1',
      'invalid_grant',
    );
  });

  it('un error que no es Error usa un mensaje generico', async () => {
    const { service, oauth, accounts } = setup();
    oauth.exchangeAuthorizationCode.mockRejectedValue('boom');

    await service.execute({ state: 's', code: 'c' });

    expect(accounts.markError).toHaveBeenCalledWith(
      'restaurant-1',
      'Error desconocido al conectar Mercado Pago.',
    );
  });
});
