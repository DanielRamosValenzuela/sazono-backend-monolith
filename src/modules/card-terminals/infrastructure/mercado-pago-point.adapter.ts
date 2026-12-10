import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CardTerminalAdapter } from '@prisma/client';
import { RestaurantPaymentAccountRepository } from '../../payments/infrastructure/mercado-pago/restaurant-payment-account.repository';
import { CardTerminalsConfigService } from '../application/card-terminals-config.service';
import {
  TerminalNotDeliveredError,
  type CardTerminalPort,
  type TerminalChargeRequest,
  type TerminalPollResult,
  type TerminalStartResult,
} from '../application/ports/card-terminal.port';
import {
  POINT_DEFAULT_PRINT,
  buildPointOrderBody,
  mapPointOrder,
  type PointOrder,
} from '../domain/mercado-pago-point';

const API_BASE = 'https://api.mercadopago.com';
const DEFAULT_TIMEOUT_MS = 15000;
const TERMINAL_PAGE_SIZE = 50;
const MAX_TERMINAL_PAGES = 4;

type PointResponse = { status: number; body: unknown };

@Injectable()
export class MercadoPagoPointAdapter implements CardTerminalPort {
  readonly adapter = CardTerminalAdapter.MERCADO_PAGO_POINT;

  constructor(
    private readonly config: ConfigService,
    private readonly terminalsConfig: CardTerminalsConfigService,
    private readonly accounts: RestaurantPaymentAccountRepository,
  ) {}

  async start(request: TerminalChargeRequest): Promise<TerminalStartResult> {
    const terminalId = request.terminal.externalId;

    if (!terminalId) {
      throw new TerminalNotDeliveredError(
        'El terminal no tiene configurado su ID de Mercado Pago Point.',
      );
    }

    const token = await this.tokenFor(request);
    const printOnTerminal = request.terminal.config.printOnTerminal;
    const response = await this.call(
      'POST',
      '/v1/orders',
      token,
      request.chargeId,
      buildPointOrderBody({
        chargeId: request.chargeId,
        totalAmount: request.totalAmount,
        terminalId,
        timeoutMs: this.terminalsConfig.chargeTimeoutMs,
        printOnTerminal:
          typeof printOnTerminal === 'string'
            ? printOnTerminal
            : POINT_DEFAULT_PRINT,
      }),
    );

    if (response.status >= 200 && response.status < 300) {
      const order = response.body as PointOrder;

      if (!order.id) {
        throw new Error('Mercado Pago no devolvio el id de la orden.');
      }

      return { providerReference: order.id };
    }

    if (response.status >= 400 && response.status < 500) {
      throw new TerminalNotDeliveredError(this.describe(response));
    }

    throw new Error(
      `Mercado Pago respondio ${response.status} al crear la orden.`,
    );
  }

  async poll(request: TerminalChargeRequest): Promise<TerminalPollResult> {
    const orderId = this.orderIdOf(request);
    const token = await this.tokenFor(request);
    const response = await this.call('GET', `/v1/orders/${orderId}`, token);

    if (response.status !== 200) {
      throw new Error(
        `Mercado Pago respondio ${response.status} al consultar la orden.`,
      );
    }

    return mapPointOrder(response.body as PointOrder);
  }

  async cancel(
    request: TerminalChargeRequest,
  ): Promise<{ cancelled: boolean }> {
    const orderId = this.orderIdOf(request);
    const token = await this.tokenFor(request);
    const response = await this.call(
      'POST',
      `/v1/orders/${orderId}/cancel`,
      token,
      `${request.chargeId}-cancel`,
    );

    if (response.status >= 200 && response.status < 300) {
      return { cancelled: true };
    }

    if (response.status >= 400 && response.status < 500) {
      return { cancelled: false };
    }

    throw new Error(
      `Mercado Pago respondio ${response.status} al cancelar la orden.`,
    );
  }

  async terminalExists(
    restaurantId: string,
    externalId: string,
  ): Promise<boolean | null> {
    try {
      const token = await this.accounts.getValidAccessToken(restaurantId);

      if (!token) {
        return null;
      }

      for (let page = 0; page < MAX_TERMINAL_PAGES; page += 1) {
        const response = await this.call(
          'GET',
          `/terminals/v1/list?limit=${TERMINAL_PAGE_SIZE}&offset=${page * TERMINAL_PAGE_SIZE}`,
          token,
        );
        const terminals = (
          response.body as { data?: { terminals?: { id?: string }[] } } | null
        )?.data?.terminals;

        if (response.status !== 200 || !Array.isArray(terminals)) {
          return null;
        }

        if (terminals.some((terminal) => terminal.id === externalId)) {
          return true;
        }

        if (terminals.length < TERMINAL_PAGE_SIZE) {
          return false;
        }
      }

      return null;
    } catch {
      return null;
    }
  }

  private orderIdOf(request: TerminalChargeRequest): string {
    if (!request.providerReference) {
      throw new Error('El cobro no tiene orden de Mercado Pago asociada.');
    }

    return request.providerReference;
  }

  private async tokenFor(request: TerminalChargeRequest): Promise<string> {
    if (request.terminal.config.testMode === true) {
      if (!this.terminalsConfig.testModeAllowed) {
        throw new TerminalNotDeliveredError(
          'El modo de prueba de los terminales no está permitido en producción.',
        );
      }

      const testToken = this.config.get<string>(
        'MERCADOPAGO_POINT_TEST_ACCESS_TOKEN',
      );

      if (!testToken) {
        throw new TerminalNotDeliveredError(
          'Falta MERCADOPAGO_POINT_TEST_ACCESS_TOKEN para el terminal de prueba.',
        );
      }

      return testToken;
    }

    const token = await this.accounts.getValidAccessToken(request.restaurantId);

    if (!token) {
      throw new TerminalNotDeliveredError(
        'El restaurante no tiene una cuenta de Mercado Pago conectada.',
      );
    }

    return token;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    token: string,
    idempotencyKey?: string,
    body?: unknown,
  ): Promise<PointResponse> {
    const timeout =
      this.config.get<number>('MERCADOPAGO_TIMEOUT_MS') ?? DEFAULT_TIMEOUT_MS;
    const response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeout),
    });
    const text = await response.text();
    let parsed: unknown = null;

    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    return { status: response.status, body: parsed };
  }

  private describe(response: PointResponse): string {
    const body = response.body as {
      errors?: { code?: string; message?: string }[];
      message?: string;
    } | null;
    const first = body?.errors?.[0];
    const text = first?.message ?? body?.message ?? `HTTP ${response.status}`;

    return `Mercado Pago rechazo el envio: ${first?.code ? `${first.code} - ` : ''}${text}`.slice(
      0,
      280,
    );
  }
}
