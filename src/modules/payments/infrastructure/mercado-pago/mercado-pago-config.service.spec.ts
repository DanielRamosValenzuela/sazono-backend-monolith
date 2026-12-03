import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { validateEnvironment } from '../../../../common/config/validate-environment';
import { MercadoPagoConfigService } from './mercado-pago-config.service';

const buildService = (values: Record<string, unknown>) =>
  new MercadoPagoConfigService({
    get: (key: string) => values[key],
  } as unknown as ConfigService);

describe('MercadoPagoConfigService qrGatewayRequired', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('defaults to true when the variable is unset', () => {
    expect(buildService({}).qrGatewayRequired).toBe(true);
    expect(validateEnvironment({}).PAYMENTS_QR_GATEWAY_REQUIRED).toBe(true);
  });

  it('keeps an explicit false and parses it from the environment', () => {
    expect(
      validateEnvironment({ PAYMENTS_QR_GATEWAY_REQUIRED: 'false' })
        .PAYMENTS_QR_GATEWAY_REQUIRED,
    ).toBe(false);
    expect(
      buildService({ PAYMENTS_QR_GATEWAY_REQUIRED: false }).qrGatewayRequired,
    ).toBe(false);
  });

  it('warns loudly at boot when the flag is false in production without refusing to start', () => {
    buildService({
      NODE_ENV: 'production',
      PAYMENTS_QR_GATEWAY_REQUIRED: false,
    });

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('PAYMENTS_QR_GATEWAY_REQUIRED=false'),
    );
  });

  it('does not warn about the flag when it is true or outside production', () => {
    buildService({
      NODE_ENV: 'production',
      PAYMENTS_QR_GATEWAY_REQUIRED: true,
    });
    buildService({
      NODE_ENV: 'development',
      PAYMENTS_QR_GATEWAY_REQUIRED: false,
    });

    expect(
      warnSpy.mock.calls.filter(([message]) =>
        String(message).includes('PAYMENTS_QR_GATEWAY_REQUIRED'),
      ),
    ).toHaveLength(0);
  });
});
