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

function setup(token: string | null = 'TEST-TOKEN') {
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
    { chargeTimeoutMs: 120_000 } as never,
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
});
