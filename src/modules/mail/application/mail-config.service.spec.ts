import type { ConfigService } from '@nestjs/config';
import type { PlatformSettingsService } from '../../platform-settings/application/platform-settings.service';
import {
  SETTING_DEFINITIONS,
  type SettingKey,
} from '../../platform-settings/application/settings-registry';
import { MailConfigService } from './mail-config.service';

const build = (
  values: Record<string, unknown>,
  stored: Partial<Record<SettingKey, unknown>> = {},
) =>
  new MailConfigService(
    {
      get: (key: string) => values[key],
    } as unknown as ConfigService,
    {
      get: (key: SettingKey) => {
        if (key in stored) {
          return stored[key];
        }

        const definition = SETTING_DEFINITIONS[key];

        return (
          definition.fromEnv(values[definition.env]) ?? definition.defaultValue
        );
      },
    } as unknown as PlatformSettingsService,
  );

const complete = {
  MAIL_API_KEY: 're_test_key',
  MAIL_FROM: 'Sazono <no-responder@sazono.test>',
  UI_PUBLIC_URL: 'https://app.sazono.test/',
};

describe('MailConfigService', () => {
  it('is enabled only with key, sender and public url', () => {
    expect(build(complete).enabled).toBe(true);
    expect(build({ ...complete, MAIL_API_KEY: undefined }).enabled).toBe(false);
    expect(build({ ...complete, MAIL_FROM: undefined }).enabled).toBe(false);
    expect(build({ ...complete, UI_PUBLIC_URL: undefined }).enabled).toBe(
      false,
    );
    expect(build({}).enabled).toBe(false);
  });

  it('strips trailing slashes from the urls', () => {
    const config = build({
      ...complete,
      MAIL_API_BASE_URL: 'https://mail.test//',
    });

    expect(config.uiPublicUrl).toBe('https://app.sazono.test');
    expect(config.baseUrl).toBe('https://mail.test');
    expect(build({}).baseUrl).toBe('https://api.resend.com');
  });

  it('keeps the worker off under NODE_ENV=test, when disabled or when switched off', () => {
    expect(build({ ...complete, NODE_ENV: 'test' }).workerEnabled).toBe(false);
    expect(build({ NODE_ENV: 'production' }).workerEnabled).toBe(false);
    expect(
      build({
        ...complete,
        NODE_ENV: 'production',
        MAIL_WORKER_ENABLED: false,
      }).workerEnabled,
    ).toBe(false);
    expect(build({ ...complete, NODE_ENV: 'production' }).workerEnabled).toBe(
      true,
    );
  });

  it('normalizes the lead notification list', () => {
    expect(
      build({
        LEAD_NOTIFY_EMAILS:
          ' Hola@Sazono.cl , socio@sazono.cl,,hola@sazono.cl ',
      }).leadNotifyEmails,
    ).toEqual(['hola@sazono.cl', 'socio@sazono.cl']);
    expect(build({}).leadNotifyEmails).toEqual([]);
  });

  it('prefers the platform setting over the environment', () => {
    const config = build(complete, {
      'mail.from': 'Sazono <hola@db.test>',
      'mail.replyTo': 'responder@db.test',
      'mail.leadNotifyEmails': ['db@sazono.test'],
    });

    expect(config.from).toBe('Sazono <hola@db.test>');
    expect(config.replyTo).toBe('responder@db.test');
    expect(config.leadNotifyEmails).toEqual(['db@sazono.test']);
  });

  it('becomes enabled with a sender that only exists in the platform settings', () => {
    const withoutEnvSender = { ...complete, MAIL_FROM: undefined };

    expect(build(withoutEnvSender).enabled).toBe(false);
    expect(
      build(withoutEnvSender, { 'mail.from': 'Sazono <hola@db.test>' }).enabled,
    ).toBe(true);
  });

  it('schedules the worker before mail is configured but only runs it once it is', () => {
    const waiting = build({ NODE_ENV: 'production', MAIL_API_KEY: 're_x' });

    expect(waiting.workerScheduled).toBe(true);
    expect(waiting.workerEnabled).toBe(false);
    expect(build({ NODE_ENV: 'test' }).workerScheduled).toBe(false);
  });

  it('keeps the lease above the longest serial batch', () => {
    expect(build({}).leaseSeconds).toBe(130);
    expect(
      build({ MAIL_WORKER_BATCH_SIZE: 50, MAIL_TIMEOUT_MS: 10_000 })
        .leaseSeconds,
    ).toBe(530);
    expect(
      build({ MAIL_WORKER_BATCH_SIZE: 1, MAIL_TIMEOUT_MS: 1000 }).leaseSeconds,
    ).toBe(120);
  });

  it('exposes sane defaults', () => {
    const config = build({});

    expect(config.timeoutMs).toBe(10_000);
    expect(config.intervalMs).toBe(10_000);
    expect(config.batchSize).toBe(10);
    expect(config.maxAttempts).toBe(6);
    expect(config.retryBaseMs).toBe(30_000);
    expect(config.replyTo).toBeUndefined();
  });
});
