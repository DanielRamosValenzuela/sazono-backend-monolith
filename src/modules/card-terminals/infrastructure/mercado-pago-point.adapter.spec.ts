import { TerminalNotDeliveredError } from '../application/ports/card-terminal.port';
import { MercadoPagoPointAdapter } from './mercado-pago-point.adapter';

const request = {
  chargeId: 'c1',
  restaurantId: 'r1',
  totalAmount: 5000,
  currency: 'CLP',
  providerReference: 'ORD1',
  sentAt: null,
  terminal: {
    id: 't1',
    externalId: 'NEWLAND_N950__SBX0000001',
    config: { testMode: true } as Record<string, unknown>,
  },
};

function setup(token: string | null = 'TEST-TOKEN', testModeAllowed = true) {
  const config = {
    get: jest.fn((key: string) =>
      key === 'MERCADOPAGO_POINT_TEST_ACCESS_TOKEN'
        ? (token ?? undefined)
        : undefined,
    ),
  };
  const accounts = {
    getValidAccessToken: jest.fn().mockResolvedValue('OAUTH'),
  };
  const adapter = new MercadoPagoPointAdapter(
    config as never,
    { chargeTimeoutMs: 120_000, testModeAllowed } as never,
    accounts as never,
  );

  return { adapter, accounts };
}

function mockFetch(status: number, body: unknown) {
  const fn = jest.fn().mockResolvedValue({
    status,
    text: () => Promise.resolve(body === null ? '' : JSON.stringify(body)),
  });

  global.fetch = fn as never;

  return fn;
}

describe('MercadoPagoPointAdapter', () => {
  const original = global.fetch;

  afterEach(() => {
    global.fetch = original;
  });

  it('crea la orden con idempotencia y el token de prueba', async () => {
    const fetchMock = mockFetch(201, { id: 'ORD9' });
    const { adapter } = setup();

    const result = await adapter.start(request);

    expect(result).toEqual({ providerReference: 'ORD9' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url).toBe('https://api.mercadopago.com/v1/orders');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer TEST-TOKEN',
      'X-Idempotency-Key': 'c1',
    });
  });

  it('usa el token OAuth del restaurante fuera de modo prueba', async () => {
    mockFetch(201, { id: 'ORD9' });
    const { adapter, accounts } = setup(null);

    await adapter.start({
      ...request,
      terminal: { ...request.terminal, config: {} },
    });

    expect(accounts.getValidAccessToken).toHaveBeenCalledWith('r1');
  });

  it('un 4xx al crear significa que no llego al terminal', async () => {
    mockFetch(409, { errors: [{ code: 'already_queued_order_for_terminal' }] });
    const { adapter } = setup();

    await expect(adapter.start(request)).rejects.toBeInstanceOf(
      TerminalNotDeliveredError,
    );
  });

  it('un 5xx al crear es ambiguo y no se trata como no entregado', async () => {
    mockFetch(503, null);
    const { adapter } = setup();

    const error = await adapter.start(request).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TerminalNotDeliveredError);
  });

  it('sin token de prueba no envia nada', async () => {
    const fetchMock = mockFetch(201, { id: 'x' });
    const { adapter } = setup(null);

    await expect(adapter.start(request)).rejects.toBeInstanceOf(
      TerminalNotDeliveredError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('en produccion rechaza el modo prueba sin enviar nada ni usar el token de prueba', async () => {
    const fetchMock = mockFetch(201, { id: 'x' });
    const { adapter, accounts } = setup('TEST-TOKEN', false);

    const error = await adapter.start(request).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TerminalNotDeliveredError);
    expect((error as Error).message).toContain('producción');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(accounts.getValidAccessToken).not.toHaveBeenCalled();
    await expect(adapter.poll(request)).rejects.toBeInstanceOf(
      TerminalNotDeliveredError,
    );
  });

  it('en produccion un terminal real sigue usando el token OAuth del restaurante', async () => {
    mockFetch(201, { id: 'ORD9' });
    const { adapter, accounts } = setup(null, false);

    await adapter.start({
      ...request,
      terminal: { ...request.terminal, config: {} },
    });

    expect(accounts.getValidAccessToken).toHaveBeenCalledWith('r1');
  });

  it('consulta la orden y mapea el estado', async () => {
    mockFetch(200, { id: 'ORD1', status: 'at_terminal' });
    const { adapter } = setup();

    await expect(adapter.poll(request)).resolves.toEqual({ kind: 'WAITING' });
  });

  it('cancelar un cobro ya tomado por el terminal devuelve false', async () => {
    mockFetch(409, { message: 'not cancelable' });
    const { adapter } = setup();

    await expect(adapter.cancel(request)).resolves.toEqual({
      cancelled: false,
    });
  });

  it('cancelar con exito devuelve true', async () => {
    mockFetch(200, { id: 'ORD1', status: 'canceled' });
    const { adapter } = setup();

    await expect(adapter.cancel(request)).resolves.toEqual({ cancelled: true });
  });

  describe('terminalExists', () => {
    const list = (ids: string[]) => ({
      data: { terminals: ids.map((id) => ({ id })) },
      paging: { total: ids.length, offset: 0, limit: 50 },
    });

    it('confirma un terminal presente en la cuenta conectada', async () => {
      const fetchMock = mockFetch(
        200,
        list(['PAX_A910__SMARTPOS1', 'NEWLAND_N950__X1']),
      );
      const { adapter, accounts } = setup();

      await expect(
        adapter.terminalExists('r1', 'NEWLAND_N950__X1'),
      ).resolves.toBe(true);
      expect(accounts.getValidAccessToken).toHaveBeenCalledWith('r1');
      const [url, init] = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(url).toBe(
        'https://api.mercadopago.com/terminals/v1/list?limit=50&offset=0',
      );
      expect(init.headers.Authorization).toBe('Bearer OAUTH');
    });

    it('responde false cuando el ID no esta en la lista completa', async () => {
      mockFetch(200, list(['PAX_A910__SMARTPOS1']));
      const { adapter } = setup();

      await expect(adapter.terminalExists('r1', 'TYPO')).resolves.toBe(false);
    });

    it('responde null cuando no se puede verificar', async () => {
      const { adapter, accounts } = setup();

      mockFetch(403, { message: 'forbidden' });
      await expect(adapter.terminalExists('r1', 'X')).resolves.toBeNull();

      mockFetch(200, { unexpected: true });
      await expect(adapter.terminalExists('r1', 'X')).resolves.toBeNull();

      global.fetch = jest.fn().mockRejectedValue(new Error('timeout')) as never;
      await expect(adapter.terminalExists('r1', 'X')).resolves.toBeNull();

      accounts.getValidAccessToken.mockResolvedValue(null);
      await expect(adapter.terminalExists('r1', 'X')).resolves.toBeNull();
    });
  });
});
